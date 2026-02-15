import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { persistFeedback } from "@/lib/server-store";
import { ChatFeedback } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const payload = (await request.json()) as ChatFeedback;
  if (!payload.conversation_id || !payload.message_id || !payload.signal_type || !payload.score) {
    return NextResponse.json({ error: "conversation_id, message_id, signal_type and score are required" }, { status: 400 });
  }

  if (payload.score !== 1 && payload.score !== -1) {
    return NextResponse.json({ error: "score must be 1 or -1" }, { status: 400 });
  }

  const persisted = await persistFeedback(auth.userId, payload);
  if (!persisted) {
    return NextResponse.json({ error: "conversation not found" }, { status: 404 });
  }

  return NextResponse.json(
    {
      status: "accepted",
      feedback_event_id: persisted.event.id,
      duplicate: persisted.duplicate,
      learning_profile: {
        avg_score: persisted.profile.avg_score,
        recent_score_window: persisted.profile.recent_score_window,
        last_micro_update_at: persisted.profile.last_micro_update_at,
      },
    },
    { status: 202 },
  );
}
