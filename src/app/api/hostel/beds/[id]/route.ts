import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { deleteBed, HostelError } from "@/lib/hostel";

/** DELETE /api/hostel/beds/[id] — remove a FREE bed (principal / admin). An occupied bed is 409. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("بستر کا id ضروری ہے۔", 400);
  try {
    await deleteBed(getDb(), r.user.schoolId, id);
    return ok({ ok: true });
  } catch (e) {
    if (e instanceof HostelError) return err(e.message, e.status);
    throw e;
  }
}
