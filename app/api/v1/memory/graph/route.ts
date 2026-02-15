import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getMemoryGraph } from "@/lib/server-store";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const url = new URL(request.url);
  const minConfidence = Number(url.searchParams.get("min_confidence") || "0.35");
  const limitNodes = Number(url.searchParams.get("limit_nodes") || "200");

  const graph = await getMemoryGraph(auth.userId, {
    minConfidence: Number.isFinite(minConfidence) ? minConfidence : 0.35,
    limitNodes: Number.isFinite(limitNodes) ? limitNodes : 200,
  });

  return NextResponse.json(graph);
}
