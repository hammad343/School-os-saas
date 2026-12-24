import { getDb } from "@/db";
import { authRole, err, ok, parseId } from "@/lib/route-helpers";
import { createBed, HostelError } from "@/lib/hostel";

/** POST /api/hostel/rooms/[id]/beds — add a bed to a room (principal / admin). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const roomId = parseId((await params).id);
  if (roomId === null) return err("کمرے کا id ضروری ہے۔", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid bed data.", 400);
  try {
    const row = await createBed(getDb(), r.user.schoolId, roomId, String(body.bedNo ?? ""));
    return ok({ ok: true, bedId: row.id }, 201);
  } catch (e) {
    if (e instanceof HostelError) return err(e.message, e.status);
    throw e;
  }
}
