import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { deleteRoom, HostelError, updateRoom } from "@/lib/hostel";

/**
 * PATCH /api/hostel/rooms/[id] — rename / change the monthly fee
 * (principal / admin). A fee change affects FUTURE bills only — bills
 * already generated keep their recorded hostelFeeAmount (spec §14).
 * DELETE — remove an empty room (principal / admin). A room with beds
 * is 409 — delete the beds first.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("کمرے کا id ضروری ہے۔", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid room data.", 400);
  try {
    await updateRoom(getDb(), r.user.schoolId, id, {
      name: body.name !== undefined ? String(body.name) : undefined,
      monthlyFee: body.monthlyFee !== undefined ? (body.monthlyFee as number) : undefined,
    });
    return ok({ ok: true });
  } catch (e) {
    if (e instanceof HostelError) return err(e.message, e.status);
    throw e;
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("کمرے کا id ضروری ہے۔", 400);
  try {
    await deleteRoom(getDb(), r.user.schoolId, id);
    return ok({ ok: true });
  } catch (e) {
    if (e instanceof HostelError) return err(e.message, e.status);
    throw e;
  }
}
