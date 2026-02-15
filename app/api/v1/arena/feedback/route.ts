import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { persistArenaFeedback } from "@/lib/server-store";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const payload = (await request.json()) as {
    runId?: string;
    laneId?: string;
    winnerLaneId?: string;
    thumbs?: "up" | "down";
    ratings?: Array<{ laneId: string; score: -1 | 1 }>;
    contenders?: Array<{ laneId: string; model: string; personaId: string; latencyMs: number; ok: boolean }>;
    prompt?: string;
  };

  if (!payload.runId || !payload.contenders || payload.contenders.length === 0) {
    return NextResponse.json({ error: "runId and contenders are required" }, { status: 400 });
  }

  const ratings = payload.ratings || (payload.laneId && payload.thumbs
    ? [{ laneId: payload.laneId, score: payload.thumbs === "up" ? 1 : -1 }]
    : []);

  await persistArenaFeedback({
    userId: auth.userId,
    runId: payload.runId,
    winnerLaneId: payload.winnerLaneId,
    ratings,
    contenders: payload.contenders,
    promptFingerprint: createHash("sha256").update((payload.prompt || "").slice(0, 500)).digest("hex").slice(0, 16),
  });

  return NextResponse.json({ ok: true });
}
