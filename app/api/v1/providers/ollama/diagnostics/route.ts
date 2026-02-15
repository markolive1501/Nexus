import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { getOllamaDiagnostics } from "@/lib/server-store";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  return NextResponse.json(await getOllamaDiagnostics(auth.userId));
}
