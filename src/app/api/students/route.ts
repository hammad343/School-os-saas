import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { createStudent, listStudents, StudentError } from "@/lib/students";

/** GET /api/students — role-scoped list (teacher: assigned classes, masked; parent: linked children; branch-scoped: own branch only). ?branchId= filters (principal only; null = main campus). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const params = new URL(req.url).searchParams;
  const classId = params.get("classId") ? Number(params.get("classId")) : undefined;
  const branchRaw = params.get("branchId");
  const branchId = branchRaw === null ? undefined : branchRaw === "" ? null : Number(branchRaw);
  if (branchId !== undefined && branchId !== null && !Number.isInteger(branchId)) return err("branchId is not valid.", 400);
  try {
    const rows = await listStudents(getDb(), r.user, classId && Number.isInteger(classId) ? classId : undefined, branchId);
    return ok({ students: rows });
  } catch (e) {
    if (e instanceof StudentError) return err(e.message, e.status);
    throw e;
  }
}

/** POST /api/students — create a student (principal / admin). Branch-scoped actors create only in their own branch. */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid student data.", 400);
  try {
    const row = await createStudent(getDb(), r.user.schoolId, {
      classId: Number(body.classId),
      name: String(body.name ?? ""),
      rollNo: String(body.rollNo ?? ""),
      guardianName: String(body.guardianName ?? ""),
      guardianPhone: String(body.guardianPhone ?? ""),
      bForm: body.bForm ? String(body.bForm) : null,
      dob: body.dob ? String(body.dob) : null,
      address: body.address ? String(body.address) : null,
      admissionDate: String(body.admissionDate ?? ""),
      concessionPercent: Number(body.concessionPercent ?? 0),
      concessionFixed: Number(body.concessionFixed ?? 0),
      scholarshipNote: body.scholarshipNote ? String(body.scholarshipNote) : null,
      photoData: body.photoData ? String(body.photoData) : null,
      branchId: body.branchId === null || body.branchId === undefined || body.branchId === "" ? undefined : Number(body.branchId),
    }, r.user);
    return ok({ ok: true, studentId: row.id }, 201);
  } catch (e) {
    if (e instanceof StudentError) return err(e.message, e.status);
    throw e;
  }
}
