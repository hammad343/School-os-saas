import { getDb } from "@/db";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { allotStudent, HostelError, listAllotments } from "@/lib/hostel";

/**
 * GET /api/hostel/allotments — allotments, role-scoped: a parent sees
 * ONLY their linked children's allotments; every other role sees the
 * whole school (read-only for teacher/accountant — writes below are
 * principal/admin only).
 * POST /api/hostel/allotments — allot a student to a bed
 * (principal / admin). 409 when the student already has an active
 * allotment or the bed is already occupied.
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const allotments = await listAllotments(getDb(), r.user);
  return ok({ allotments });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid allotment data.", 400);
  const studentId = Number(body.studentId);
  const bedId = Number(body.bedId);
  if (!Number.isInteger(studentId) || studentId <= 0) return err("طالب علم کا id ضروری ہے۔", 400);
  if (!Number.isInteger(bedId) || bedId <= 0) return err("بستر کا id ضروری ہے۔", 400);
  try {
    const result = await allotStudent(
      getDb(),
      r.user.schoolId,
      {
        studentId,
        bedId,
        fromDate: body.fromDate !== undefined && body.fromDate !== null ? String(body.fromDate) : null,
      },
      r.user,
    );
    return ok({ ok: true, ...result }, 201);
  } catch (e) {
    if (e instanceof HostelError) return err(e.message, e.status);
    throw e;
  }
}
