import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { exportUserData } from "@/lib/server-store";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const exported = await exportUserData(auth.userId);

  return NextResponse.json({
    job_id: crypto.randomUUID(),
    status: "queued",
    exported,
  });
}
