import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getOllamaModels } from "@/lib/server-store";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  try {
    const models = await getOllamaModels(auth.userId);
    return NextResponse.json({ models });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to list Ollama models";
    return NextResponse.json(
      {
        error: "OLLAMA_UNREACHABLE",
        message,
      },
      { status: 502 },
    );
  }
}
