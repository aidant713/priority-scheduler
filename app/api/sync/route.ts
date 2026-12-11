import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { runSync } from "@/lib/sync/runSync";
import { isInvalidGrant } from "@/lib/google/calendar";

export const dynamic = "force-dynamic";

// POST /api/sync — rebuild the calendar from the signed-in user's task list.
// The heavy lifting lives in runSync() so the background calendar watcher can
// reuse it (see /api/calendar/check).
export async function POST() {
  try {
    const user = await requireUser();
    const supabase = createClient();
    try {
      const blocks = await runSync(supabase, user.id);
      return NextResponse.json({ blocks });
    } catch (e) {
      if (isInvalidGrant(e)) {
        // Token revoked/expired (e.g. the 7-day limit on "Testing" OAuth apps).
        // Disconnect so the UI prompts a reconnect and clear stale sync tokens.
        await supabase.from("user_settings").update({ google_refresh_token: null }).eq("user_id", user.id);
        await supabase.from("calendar_sync_state").delete().eq("user_id", user.id);
        return NextResponse.json(
          { error: "Google Calendar disconnected — please reconnect in Settings." },
          { status: 401 },
        );
      }
      throw e;
    }
  } catch (e) {
    return errorResponse(e);
  }
}
