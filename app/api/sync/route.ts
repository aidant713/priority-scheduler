import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { runSync } from "@/lib/sync/runSync";

export const dynamic = "force-dynamic";

// POST /api/sync — rebuild the calendar from the signed-in user's task list.
// The heavy lifting lives in runSync() so the background calendar watcher can
// reuse it (see /api/calendar/check).
export async function POST() {
  try {
    const user = await requireUser();
    const supabase = createClient();
    const blocks = await runSync(supabase, user.id);
    return NextResponse.json({ blocks });
  } catch (e) {
    return errorResponse(e);
  }
}
