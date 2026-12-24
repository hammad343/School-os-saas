import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { hostelAllotments, hostelBeds, hostelRooms, students } from "@/db/schema";
import { type CurrentUser } from "./auth";
import { visibleStudentIds } from "./scope";
import { todayForSchool } from "./dates";
import { parseRsAmount } from "./money";
import { logAudit, type DbTx } from "./audit";

/**
 * hostel.ts — hostel rooms, beds, allotments (spec §14, v6).
 *
 * Roles (deny-by-default, enforced in the routes AND here where the
 * read is scoped): principal/admin write everything; teacher and
 * accountant read-only; parent sees ONLY their own linked child's
 * allotment (parentStudents join — the same pattern as the existing
 * parent scoping in lib/scope.ts).
 *
 * Double-allotment safety is TWO layers, because neither alone is
 * enough: (1) the transaction below locks the bed row FOR UPDATE and
 * re-checks for an active allotment inside the transaction; (2) the
 * partial unique indexes on hostel_allotments (one active per student,
 * one active per bed) are the backstop — on real Postgres a concurrent
 * second allotment fails on the index instead of silently overwriting.
 * pg-mem in tests does not enforce FOR UPDATE (proven in P1), so the
 * strict race guarantee is proven by the real-Postgres smoke, not by
 * the unit suite — the unit test pins the sequential double-allot
 * rejection (409) and the index existence.
 */

export class HostelError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "HostelError";
    this.status = status;
  }
}

function requireDate(value: unknown, field: string): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) {
    throw new HostelError(`${field} درست تاریخ (YYYY-MM-DD) نہیں ہے۔`, 400);
  }
  return s;
}

/** A room with the school predicate — 404 when it belongs to another school (row-id trap). */
export async function loadSchoolRoom(db: Db, roomId: number, schoolId: number) {
  const [row] = await db
    .select()
    .from(hostelRooms)
    .where(and(eq(hostelRooms.id, roomId), eq(hostelRooms.schoolId, schoolId)))
    .limit(1);
  return row ?? null;
}

/** A bed with the school predicate — 404 when it belongs to another school. */
export async function loadSchoolBed(db: Db, bedId: number, schoolId: number) {
  const [row] = await db
    .select()
    .from(hostelBeds)
    .where(and(eq(hostelBeds.id, bedId), eq(hostelBeds.schoolId, schoolId)))
    .limit(1);
  return row ?? null;
}

/** An allotment with the school predicate — 404 when it belongs to another school. */
export async function loadSchoolAllotment(db: Db, allotmentId: number, schoolId: number) {
  const [row] = await db
    .select()
    .from(hostelAllotments)
    .where(and(eq(hostelAllotments.id, allotmentId), eq(hostelAllotments.schoolId, schoolId)))
    .limit(1);
  return row ?? null;
}

export async function createRoom(
  db: Db,
  schoolId: number,
  input: { name: string; monthlyFee: number },
  actor?: CurrentUser | null,
) {
  const name = input.name.trim();
  if (!name) throw new HostelError("کمرے کا نام ضروری ہے۔", 400);
  const monthlyFee = parseRsAmount(input.monthlyFee);
  if (monthlyFee === null) throw new HostelError("ماہانہ فیس درست نہیں ہے۔", 400);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(hostelRooms)
      .values({ schoolId, name, monthlyFee })
      .returning({ id: hostelRooms.id });
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "hostel_room_created",
        entityType: "hostel_rooms",
        entityId: row.id,
        detail: `ہاسٹل کمرہ ${name} — ماہانہ فیس Rs ${monthlyFee.toLocaleString("en-PK")}`,
      });
    }
    return row;
  });
}

export async function updateRoom(
  db: Db,
  schoolId: number,
  roomId: number,
  input: { name?: string; monthlyFee?: number },
) {
  const room = await loadSchoolRoom(db, roomId, schoolId);
  if (!room) throw new HostelError("کمرہ نہیں ملا۔", 404);
  const patch: { name?: string; monthlyFee?: number } = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new HostelError("کمرے کا نام ضروری ہے۔", 400);
    patch.name = name;
  }
  if (input.monthlyFee !== undefined) {
    const monthlyFee = parseRsAmount(input.monthlyFee);
    if (monthlyFee === null) throw new HostelError("ماہانہ فیس درست نہیں ہے۔", 400);
    patch.monthlyFee = monthlyFee;
  }
  if (Object.keys(patch).length === 0) throw new HostelError("تبدیل کرنے کے لیے کچھ نہیں ہے۔", 400);
  await db
    .update(hostelRooms)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(hostelRooms.id, roomId), eq(hostelRooms.schoolId, schoolId)));
  return { id: roomId };
}

/** Delete a room only when it has NO beds (a room with beds is 409 — delete the beds first). */
export async function deleteRoom(db: Db, schoolId: number, roomId: number) {
  const room = await loadSchoolRoom(db, roomId, schoolId);
  if (!room) throw new HostelError("کمرہ نہیں ملا۔", 404);
  const beds = await db
    .select({ id: hostelBeds.id })
    .from(hostelBeds)
    .where(eq(hostelBeds.roomId, roomId))
    .limit(1);
  if (beds.length > 0) {
    throw new HostelError("اس کمرے میں بستر موجود ہیں — پہلے بستر ہٹائیں۔", 409);
  }
  await db.delete(hostelRooms).where(and(eq(hostelRooms.id, roomId), eq(hostelRooms.schoolId, schoolId)));
  return { id: roomId };
}

export async function createBed(db: Db, schoolId: number, roomId: number, bedNo: string) {
  const room = await loadSchoolRoom(db, roomId, schoolId);
  if (!room) throw new HostelError("کمرہ نہیں ملا۔", 404);
  const label = bedNo.trim();
  if (!label) throw new HostelError("بستر کا نمبر/نام ضروری ہے۔", 400);
  try {
    const [row] = await db
      .insert(hostelBeds)
      .values({ schoolId, roomId, bedNo: label })
      .returning({ id: hostelBeds.id });
    return row;
  } catch {
    throw new HostelError("اس کمرے میں یہ بستر پہلے سے موجود ہے۔", 409);
  }
}

/** Delete a bed only while it is free (an occupied bed is 409 — vacate the allotment first). */
export async function deleteBed(db: Db, schoolId: number, bedId: number) {
  const bed = await loadSchoolBed(db, bedId, schoolId);
  if (!bed) throw new HostelError("بستر نہیں ملا۔", 404);
  if (bed.status !== "free") {
    throw new HostelError("یہ بستر مصروف ہے — پہلے طالب علم کو خالی کریں۔", 409);
  }
  await db.delete(hostelBeds).where(and(eq(hostelBeds.id, bedId), eq(hostelBeds.schoolId, schoolId)));
  return { id: bedId };
}

/**
 * Allot a student to a bed. ONE transaction: the bed row is locked
 * FOR UPDATE, then the active-allotment checks run inside the
 * transaction, then the allotment is inserted and the bed marked
 * occupied together — a failure anywhere rolls everything back.
 * The student must belong to this school (row-id trap) and be active.
 */
export async function allotStudent(
  db: Db,
  schoolId: number,
  input: { studentId: number; bedId: number; fromDate?: string | null },
  actor?: CurrentUser | null,
) {
  const fromDate = input.fromDate ? requireDate(input.fromDate, "شروع کی تاریخ") : await todayForSchool(db, schoolId);
  return db.transaction(async (tx) => {
    const [student] = await tx
      .select()
      .from(students)
      .where(and(eq(students.id, input.studentId), eq(students.schoolId, schoolId)))
      .limit(1);
    if (!student) throw new HostelError("طالب علم نہیں ملا۔", 404);
    if (student.status !== "active") throw new HostelError("صرف فعال طالب علم کو بستر دیا جا سکتا ہے۔", 400);
    const [bed] = await tx
      .select()
      .from(hostelBeds)
      .where(and(eq(hostelBeds.id, input.bedId), eq(hostelBeds.schoolId, schoolId)))
      .for("update")
      .limit(1);
    if (!bed) throw new HostelError("بستر نہیں ملا۔", 404);
    if (bed.status !== "free") {
      throw new HostelError("یہ بستر پہلے سے مصروف ہے۔", 409);
    }
    const [bedActive] = await tx
      .select({ id: hostelAllotments.id })
      .from(hostelAllotments)
      .where(and(eq(hostelAllotments.bedId, input.bedId), eq(hostelAllotments.status, "active")))
      .limit(1);
    if (bedActive) throw new HostelError("یہ بستر پہلے سے مصروف ہے۔", 409);
    const [studentActive] = await tx
      .select({ id: hostelAllotments.id })
      .from(hostelAllotments)
      .where(and(eq(hostelAllotments.studentId, input.studentId), eq(hostelAllotments.status, "active")))
      .limit(1);
    if (studentActive) throw new HostelError("اس طالب علم کو پہلے سے بستر ملا ہوا ہے۔", 409);
    let allotmentId: number;
    try {
      const [row] = await tx
        .insert(hostelAllotments)
        .values({
          schoolId,
          studentId: input.studentId,
          bedId: input.bedId,
          roomId: bed.roomId,
          fromDate,
          status: "active",
        })
        .returning({ id: hostelAllotments.id });
      allotmentId = row.id;
    } catch {
      // The partial unique index fired (a concurrent allotment won the
      // race between our check and our insert) — report it as a
      // conflict, never as a 500.
      throw new HostelError("یہ بستر یا طالب علم ابھی مصروف ہو گیا ہے — دوبارہ کوشش کریں۔", 409);
    }
    await tx
      .update(hostelBeds)
      .set({ status: "occupied" })
      .where(and(eq(hostelBeds.id, input.bedId), eq(hostelBeds.schoolId, schoolId)));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "hostel_allotted",
        entityType: "hostel_allotments",
        entityId: allotmentId,
        detail: `طالب علم ${student.name} کو بستر ${bed.bedNo} دیا گیا (${fromDate} سے)`,
      });
    }
    return { allotmentId, studentId: input.studentId, bedId: input.bedId, roomId: bed.roomId, fromDate };
  });
}

/**
 * Vacate an allotment: sets toDate (today in the school's timezone)
 * + status vacated, and frees the bed — in ONE transaction.
 */
export async function vacateAllotment(
  db: Db,
  schoolId: number,
  allotmentId: number,
  actor?: CurrentUser | null,
) {
  const toDate = await todayForSchool(db, schoolId);
  return db.transaction(async (tx) => {
    const [allotment] = await tx
      .select()
      .from(hostelAllotments)
      .where(and(eq(hostelAllotments.id, allotmentId), eq(hostelAllotments.schoolId, schoolId)))
      .for("update")
      .limit(1);
    if (!allotment) throw new HostelError("الاٹمنٹ نہیں ملی۔", 404);
    if (allotment.status !== "active") throw new HostelError("یہ الاٹمنٹ پہلے سے خالی ہو چکی ہے۔", 409);
    await tx
      .update(hostelAllotments)
      .set({ status: "vacated", toDate })
      .where(eq(hostelAllotments.id, allotmentId));
    await tx
      .update(hostelBeds)
      .set({ status: "free" })
      .where(and(eq(hostelBeds.id, allotment.bedId), eq(hostelBeds.schoolId, schoolId)));
    if (actor) {
      await logAudit(tx, {
        schoolId,
        actor: { kind: "user", user: actor },
        action: "hostel_vacated",
        entityType: "hostel_allotments",
        entityId: allotmentId,
        detail: `الاٹمنٹ خالی کر دی گئی (${toDate})`,
      });
    }
    return { allotmentId, toDate };
  });
}

export interface RoomVacancy {
  roomId: number;
  roomName: string;
  monthlyFee: number;
  totalBeds: number;
  occupiedBeds: number;
  freeBeds: number;
}

export interface HostelVacancy {
  rooms: RoomVacancy[];
  totalBeds: number;
  occupiedBeds: number;
  freeBeds: number;
}

/** Vacancy per room + whole hostel. Capacity = bed count (derived, never stored). */
export async function getVacancy(db: Db, schoolId: number): Promise<HostelVacancy> {
  const rooms = await db
    .select()
    .from(hostelRooms)
    .where(eq(hostelRooms.schoolId, schoolId))
    .orderBy(asc(hostelRooms.name));
  const beds = await db.select().from(hostelBeds).where(eq(hostelBeds.schoolId, schoolId));
  const out: RoomVacancy[] = rooms.map((r) => {
    const roomBeds = beds.filter((b) => b.roomId === r.id);
    const occupied = roomBeds.filter((b) => b.status === "occupied").length;
    return {
      roomId: r.id,
      roomName: r.name,
      monthlyFee: r.monthlyFee,
      totalBeds: roomBeds.length,
      occupiedBeds: occupied,
      freeBeds: roomBeds.length - occupied,
    };
  });
  return {
    rooms: out,
    totalBeds: beds.length,
    occupiedBeds: beds.filter((b) => b.status === "occupied").length,
    freeBeds: beds.filter((b) => b.status === "free").length,
  };
}

/** The ACTIVE allotment of one student (if any) — the hostel fee source for billing. */
export async function activeAllotmentForStudent(db: Db, schoolId: number, studentId: number) {
  const [row] = await db
    .select()
    .from(hostelAllotments)
    .where(
      and(
        eq(hostelAllotments.studentId, studentId),
        eq(hostelAllotments.schoolId, schoolId),
        eq(hostelAllotments.status, "active"),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The room's monthly fee for a student's active allotment (0 when the student has none). */
export async function hostelFeeForStudent(db: Db, schoolId: number, studentId: number): Promise<number> {
  const allotment = await activeAllotmentForStudent(db, schoolId, studentId);
  if (!allotment) return 0;
  const [room] = await db
    .select({ monthlyFee: hostelRooms.monthlyFee })
    .from(hostelRooms)
    .where(and(eq(hostelRooms.id, allotment.roomId), eq(hostelRooms.schoolId, schoolId)))
    .limit(1);
  return room?.monthlyFee ?? 0;
}

export interface AllotmentView {
  id: number;
  studentId: number;
  studentName: string;
  bedId: number;
  bedNo: string;
  roomId: number;
  roomName: string;
  monthlyFee: number;
  fromDate: string;
  toDate: string | null;
  status: "active" | "vacated";
}

/**
 * List allotments, scoped by role (deny-by-default): principal /
 * school-wide admin see the whole school; a parent sees ONLY their
 * linked children's allotments; a teacher only their assigned
 * classes' boarders; a branch-scoped user (branch-admin, branch
 * accountant) only their branch's boarders. Pass `user` — never list
 * unscoped. (M1 branch scope + M4 teacher/accountant scope, both via
 * visibleStudentIds, which is role- and branch-aware.)
 */
export async function listAllotments(db: Db, user: CurrentUser): Promise<AllotmentView[]> {
  const studentFilter = await visibleStudentIds(db, user);
  if (studentFilter !== null && studentFilter.length === 0) return [];
  const rows = await db
    .select()
    .from(hostelAllotments)
    .where(eq(hostelAllotments.schoolId, user.schoolId))
    .orderBy(asc(hostelAllotments.id));
  const filtered = studentFilter === null ? rows : rows.filter((r) => studentFilter.includes(r.studentId));
  const out: AllotmentView[] = [];
  for (const r of filtered) {
    const [st] = await db.select({ name: students.name }).from(students).where(eq(students.id, r.studentId)).limit(1);
    const [bed] = await db.select({ bedNo: hostelBeds.bedNo }).from(hostelBeds).where(eq(hostelBeds.id, r.bedId)).limit(1);
    const [room] = await db
      .select({ name: hostelRooms.name, monthlyFee: hostelRooms.monthlyFee })
      .from(hostelRooms)
      .where(eq(hostelRooms.id, r.roomId))
      .limit(1);
    out.push({
      id: r.id,
      studentId: r.studentId,
      studentName: st?.name ?? "—",
      bedId: r.bedId,
      bedNo: bed?.bedNo ?? "—",
      roomId: r.roomId,
      roomName: room?.name ?? "—",
      monthlyFee: room?.monthlyFee ?? 0,
      fromDate: r.fromDate,
      toDate: r.toDate,
      status: r.status,
    });
  }
  return out;
}

/** Rooms + their beds for the page / API (all roles read; writes are principal/admin only). */
export async function listRoomsWithBeds(db: Db, schoolId: number) {
  const rooms = await db
    .select()
    .from(hostelRooms)
    .where(eq(hostelRooms.schoolId, schoolId))
    .orderBy(asc(hostelRooms.name));
  const beds = await db.select().from(hostelBeds).where(eq(hostelBeds.schoolId, schoolId));
  return rooms.map((r) => ({
    ...r,
    beds: beds.filter((b) => b.roomId === r.id).sort((a, b) => a.bedNo.localeCompare(b.bedNo)),
  }));
}
