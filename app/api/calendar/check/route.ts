import { NextRequest, NextResponse } from "next/server";
import { DateTime } from "luxon";
import { createAdminClient } from "@/lib/supabase/admin";
import { errorResponse } from "@/lib/api";
import { decrypt } from "@/lib/crypto";
import { runSync } from "@/lib/sync/runSync";
import {
  calendarFor,
  listCalendarIds,
  initSyncToken,
  listChangesSince,
  isInvalidGrant,
} from "@/lib/google/calendar";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/calendar/check — the background watcher hits this on a timer.
// For every user with Google connected, ask Google "what changed since last
// check?" per calendar. If a REAL (non-app) event was added/edited/deleted,
// run a sync so tasks reshuffle around it. The app's own event-writing is
// filtered out; and because runSync is idempotent when nothing real changed,
// any stray trigger self-terminates instead of looping.
export async function POST(req: NextRequest) {
  try {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.get("x-cron-secret") !== secret) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }

    const admin = createAdminClient();
    const { data: users } = await admin
      .from("user_settings")
      .select("user_id, google_refresh_token")
      .not("google_refresh_token", "is", null);

    // Track future changes; changes to long-past events don't affect scheduling.
    const timeMin = DateTime.now().minus({ days: 1 }).toISO()!;

    let synced = 0;
    const report: { user: string; realChange: boolean; synced: boolean }[] = [];

    for (const u of users ?? []) {
      const userId = u.user_id as string;
      // Isolate each user: a bad token or flaky account must not sink the tick.
      try {
        const cal = calendarFor(decrypt(u.google_refresh_token as string));

        const { data: stateRows } = await admin
          .from("calendar_sync_state")
          .select("calendar_id, sync_token")
          .eq("user_id", userId);
        const tokenByCal = new Map<string, string | null>(
          (stateRows ?? []).map((r) => [r.calendar_id as string, r.sync_token as string | null]),
        );

        const calendarIds = await listCalendarIds(cal);
        const nextTokens = new Map<string, string | undefined>();
        let realChange = false;

        for (const calId of calendarIds) {
          try {
            const stored = tokenByCal.get(calId);
            if (!stored) {
              // First time we've seen this calendar — just record a baseline, no sync.
              nextTokens.set(calId, await initSyncToken(cal, calId, timeMin));
              continue;
            }
            const res = await listChangesSince(cal, calId, stored);
            if (res.expired) {
              nextTokens.set(calId, await initSyncToken(cal, calId, timeMin));
              realChange = true; // we lost the thread; sync once to be safe
              continue;
            }
            nextTokens.set(calId, res.nextSyncToken ?? stored);
            // A real change = any changed event that isn't one of our own blocks.
            if (res.changed.some((c) => !c.owned)) realChange = true;
          } catch (e) {
            if (isInvalidGrant(e)) throw e; // dead token — let the outer handler disconnect
            // One flaky calendar shouldn't sink the whole tick — keep the old token.
            console.error(`[calendar/check] calendar ${calId} check failed:`, e);
          }
        }

        let didSync = false;
        if (realChange) {
          try {
            await runSync(admin, userId);
            didSync = true;
            synced++;
            // Consume our own writes (new/deleted blocks) so the next tick doesn't
            // see them and re-trigger. Advances each token past this sync.
            for (const calId of calendarIds) {
              const t = nextTokens.get(calId);
              if (!t) continue;
              const after = await listChangesSince(cal, calId, t);
              if (!after.expired && after.nextSyncToken) nextTokens.set(calId, after.nextSyncToken);
            }
          } catch (e) {
            if (isInvalidGrant(e)) throw e; // dead token — let the outer handler disconnect
            // Missing settings etc. — log and move on.
            console.error(`[calendar/check] sync failed for ${userId}:`, e);
          }
        }

        // Persist advanced tokens.
        const upserts = calendarIds
          .filter((calId) => nextTokens.get(calId))
          .map((calId) => ({ user_id: userId, calendar_id: calId, sync_token: nextTokens.get(calId)! }));
        if (upserts.length) {
          await admin.from("calendar_sync_state").upsert(upserts, { onConflict: "user_id,calendar_id" });
        }

        report.push({ user: userId, realChange, synced: didSync });
      } catch (e) {
        if (isInvalidGrant(e)) {
          // Token is revoked/expired (e.g. the 7-day limit on "Testing" OAuth apps).
          // Disconnect so the watcher stops hammering Google and the UI prompts a
          // reconnect; also clear stale sync tokens so reconnect starts clean.
          await admin.from("user_settings").update({ google_refresh_token: null }).eq("user_id", userId);
          await admin.from("calendar_sync_state").delete().eq("user_id", userId);
          console.error(`[calendar/check] ${userId}: refresh token invalid (invalid_grant) — disconnected Google; user must reconnect in Settings.`);
        } else {
          console.error(`[calendar/check] ${userId}: check failed:`, e);
        }
        report.push({ user: userId, realChange: false, synced: false });
      }
    }

    return NextResponse.json({ ok: true, checked: report.length, synced, report });
  } catch (e) {
    return errorResponse(e);
  }
}
