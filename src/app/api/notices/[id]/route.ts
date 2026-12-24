import { NextResponse } from "next/server";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { deleteNotice } from "@/lib/notices";
import { getDb } from "@/db";

/** DELETE /api/notices/[id] — principal / admin. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Notice id is required.", 400);
  const deleted = await deleteNotice(getDb(), r.user, id);
  if (!deleted) return err("نوٹس نہیں ملا۔", 404);
  return ok({ ok: true });
}
