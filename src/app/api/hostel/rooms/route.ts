import { getDb } from "@/db";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { createRoom, HostelError, listRoomsWithBeds } from "@/lib/hostel";

/**
 * GET /api/hostel/rooms — rooms with their beds (every logged-in role
 * reads; writes are principal/admin only).
 * POST /api/hostel/rooms — create a room (principal / admin).
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const rooms = await listRoomsWithBeds(getDb(), r.user.schoolId);
  return ok({ rooms });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid room data.", 400);
  try {
    const row = await createRoom(
      getDb(),
      r.user.schoolId,
      { name: String(body.name ?? ""), monthlyFee: body.monthlyFee as number },
      r.user,
    );
    return ok({ ok: true, roomId: row.id }, 201);
  } catch (e) {
    if (e instanceof HostelError) return err(e.message, e.status);
    throw e;
  }
}
