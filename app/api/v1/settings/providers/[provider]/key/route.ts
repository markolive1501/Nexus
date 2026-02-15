import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { parseProvider } from "@/lib/providers";
import { removeProviderKey, upsertProviderKey } from "@/lib/server-store";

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

  const payload = (await request.json()) as { api_key?: string; default_model?: string };
  if (!payload.api_key) {
    return NextResponse.json({ error: "api_key required" }, { status: 400 });
  }

  const updated = await upsertProviderKey(auth.userId, provider, payload.api_key, payload.default_model);

  return NextResponse.json({
    provider: updated.provider,
    status: updated.status,
    fingerprint_suffix: updated.fingerprint_suffix,
    last_validated_at: updated.last_validated_at,
  });
}

export async function DELETE(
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

  await removeProviderKey(auth.userId, provider);

  return NextResponse.json({ provider, status: "deleted" });
}
