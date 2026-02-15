import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getUserSettings, patchUserSettings } from "@/lib/server-store";
import { UserSettings } from "@/lib/types";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  return NextResponse.json(await getUserSettings(auth.userId));
}

export async function PATCH(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const payload = (await request.json()) as Partial<UserSettings>;

  if (typeof payload.temperature === "number" && (payload.temperature < 0 || payload.temperature > 1)) {
    return NextResponse.json({ error: "temperature must be between 0 and 1" }, { status: 400 });
  }

  if (typeof payload.retention_days === "number" && (payload.retention_days < 1 || payload.retention_days > 3650)) {
    return NextResponse.json({ error: "retention_days out of allowed range" }, { status: 400 });
  }

  if (typeof payload.default_model === "string" && payload.default_model.trim().length === 0) {
    return NextResponse.json({ error: "default_model cannot be empty" }, { status: 400 });
  }

  if (typeof payload.ollama_base_url === "string") {
    const value = payload.ollama_base_url.trim();
    if (!/^https?:\/\//i.test(value)) {
      return NextResponse.json({ error: "ollama_base_url must start with http:// or https://" }, { status: 400 });
    }
  }

  return NextResponse.json(await patchUserSettings(auth.userId, payload));
}
