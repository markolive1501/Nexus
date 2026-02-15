import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { parseProvider } from "@/lib/providers";
import { validateProvider } from "@/lib/server-store";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const { provider: providerParam } = await context.params;
  const provider = parseProvider(providerParam);
  if (!provider) {
    return NextResponse.json({ error: "unsupported provider" }, { status: 400 });
  }

  const result = await validateProvider(auth.userId, provider);

  return NextResponse.json({
    provider,
    valid: result.valid,
    status: result.status,
    checked_at: new Date().toISOString(),
  });
}
