import { NextResponse } from "next/server";
import { requireUserId } from "@/lib/auth";
import { deleteUserData } from "@/lib/server-store";

export const runtime = "nodejs";

export async function DELETE(request: Request): Promise<NextResponse> {
  const auth = requireUserId(request);
  if ("error" in auth) {
    return auth.error;
  }

  const receipt = await deleteUserData(auth.userId);

  return NextResponse.json({
    deletion_receipt_id: receipt.deletion_receipt_id,
    status: "completed",
    message: "User SQL, vector, and cache artifacts deleted (prototype file store).",
  });
}
