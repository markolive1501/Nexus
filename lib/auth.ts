import { NextResponse } from "next/server";

export function getRequestIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }

  return "127.0.0.1";
}

export function requireUserId(request: Request): { userId: string } | { error: NextResponse } {
  const userId = request.headers.get("x-user-id");
  if (!userId) {
    return { error: NextResponse.json({ error: "missing x-user-id header" }, { status: 401 }) };
  }

  return { userId };
}
