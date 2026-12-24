import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import {
  attendance,
  biseEntries,
  classes,
  homework,
  inventoryItems,
  inventoryMoves,
  libraryBooks,
  libraryIssues,
  schools,
  students,
  timetable,
  users,
} from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";
import { isSchoolWide } from "@/lib/scope";
import { listStudents, linkParentStudents } from "@/lib/students";
import { createBranch } from "@/lib/branches";
import { listAllotments, allotStudent, createBed, createRoom } from "@/lib/hostel";
import {
  _resetAttendanceCodeAttemptsForTests,
  ATTENDANCE_CODE_MAX_ATTEMPTS,
  createAttendanceCode,
  markAttendance,
  useAttendanceCode,
} from "@/lib/attendance";
import { logAudit } from "@/lib/audit";
import { setSchoolTimezone, todayInTimezone } from "@/lib/dates";
import { createSchool } from "@/lib/setup";

// Route handlers are tested with the session layer stubbed: requireUser
// returns whatever the test sets as `currentUser` (or throws the real
// UnauthorizedError), so the route's own role/branch gates are what is
// exercised — no cookies, no Next.js request context.
const mockedAuth = vi.hoisted(() => ({ currentUser: null as CurrentUser | null }));
vi.mock("@/lib/auth", async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>;
  return {
    ...orig,
    requireUser: vi.fn(async () => {
      if (!mockedAuth.currentUser) throw new (orig.UnauthorizedError as new () => Error)();
      return mockedAuth.currentUser;
    }),
  };
});
vi.mock("@/lib/admin-auth", async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>;
  return {
    ...orig,
    requireAdmin: vi.fn(async () => undefined),
    getCurrentAdmin: vi.fn(async () => ({ id: 1, name: "Super Admin" })),
  };
});

import { GET as backupGet, POST as backupPost } from "@/app/api/backup/route";
import { GET as biseGet, POST as bisePost } from "@/app/api/bise/route";
import { GET as biseExportGet } from "@/app/api/bise/export/route";
import { GET as alumniGet } from "@/app/api/alumni/route";
import { GET as auditLogGet } from "@/app/api/audit-log/route";
import { GET as homeworkGet, POST as homeworkPost } from "@/app/api/homework/route";
import { DELETE as homeworkDelete } from "@/app/api/homework/[id]/route";
import { POST as homeworkSubmit } from "@/app/api/homework/[id]/submit/route";
import { POST as lessonPlanPost } from "@/app/api/lesson-plans/route";
import { DELETE as timetableDelete } from "@/app/api/timetable/[id]/route";
import { POST as libraryIssuePost, PATCH as libraryReturnPatch } from "@/app/api/library/issues/route";
import { POST as inventoryMovePost } from "@/app/api/inventory/moves/route";
import { GET as attendanceTodayGet } from "@/app/api/attendance/today/route";
import { POST as adminSchoolsPost } from "@/app/api/admin/schools/route";
import { PATCH as timezonePatch } from "@/app/api/admin/schools/[id]/timezone/route";

/**
 * worker-d-v9.test.ts — Worker D (scoping / leaks / timezone / config).
 * One test per fix; each test first shows the leak/gap (the call that
 * used to succeed) and then asserts the fixed behaviour. Route tests
 * run the real handlers against the pg-mem test DB with a stubbed
 * session (see the vi.mock block above).
 */

function req(url: string, init?: RequestInit): Request {
  return new Request(url, init);
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

function postJson(url: string, body: unknown): Request {
  return req(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

describe("Worker D — v9 scoping / leaks / timezone / config", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;

  beforeEach(async () => {
    db = makeTestDb().db;
    base = await seedBase(db);
    mockedAuth.currentUser = null;
    _resetAttendanceCodeAttemptsForTests();
  });

  async function mkBranchUser(role: CurrentUser["role"], branchId: number, name = "Branch User"): Promise<CurrentUser> {
    const [u] = await db
      .insert(users)
      .values({ schoolId: TEST_SCHOOL_ID, name, role, pinHash: "test-hash", branchId })
      .returning({ id: users.id });
    return { id: u.id, schoolId: TEST_SCHOOL_ID, name, role, branchId };
  }

  async function mkStudent(name: string, classId: number, branchId: number | null = null, status = "active") {
    const [s] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId, name, admissionDate: "2026-01-05", branchId, status: status as never })
      .returning({ id: students.id });
    return s.id;
  }

  async function mkBranchClass(name: string, branchId: number | null) {
    const [c] = await db
      .insert(classes)
      .values({ schoolId: TEST_SCHOOL_ID, name, section: "", branchId })
      .returning({ id: classes.id });
    return c.id;
  }

  // H1 — parent lists only their own children on the id-cards page.
  it("H1: listStudents gives a parent only linked children, never the whole school", async () => {
    const kidA = await mkStudent("Kid A", base.classAId);
    await mkStudent("Kid B", base.classAId);
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidA]);
    const rows = await listStudents(db, base.parent);
    expect(rows.map((r) => r.id)).toEqual([kidA]);
    // An unlinked parent sees nobody.
    const [u] = await db
      .insert(users)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Lonely Parent", role: "parent", pinHash: "test-hash" })
      .returning({ id: users.id });
    expect(await listStudents(db, { id: u.id, schoolId: TEST_SCHOOL_ID, name: "Lonely Parent", role: "parent", branchId: null })).toEqual([]);
  });

  // H2 — branch admin cannot download the whole school's backup.
  it("H2: backup GET + POST are 403 for a branch-admin, isSchoolWide gates them", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    const branchAdmin = await mkBranchUser("admin", b.branchId, "Branch Admin");
    expect(isSchoolWide(branchAdmin)).toBe(false);
    expect(isSchoolWide(base.principal)).toBe(true);
    expect(isSchoolWide(base.admin)).toBe(true);
    mockedAuth.currentUser = branchAdmin;
    expect((await backupGet()).status).toBe(403);
    expect((await backupPost()).status).toBe(403);
  });

  // M1 — BISE list/export, alumni, audit log, hostel allotments: branch scope.
  it("M1: BISE list + export show a branch-admin only their branch's entries", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    const kidBranch = await mkStudent("Branch Kid", base.classAId, b.branchId);
    const kidMain = await mkStudent("Main Kid", base.classAId, null);
    await db.insert(biseEntries).values([
      { schoolId: TEST_SCHOOL_ID, studentId: kidBranch, examYear: 2026 },
      { schoolId: TEST_SCHOOL_ID, studentId: kidMain, examYear: 2026 },
    ]);
    const branchAdmin = await mkBranchUser("admin", b.branchId, "Branch Admin");
    mockedAuth.currentUser = branchAdmin;
    const list = await json(await biseGet(req("http://localhost/api/bise?year=2026")));
    expect((list.entries as { studentId: number }[]).map((e) => e.studentId)).toEqual([kidBranch]);
    const csv = await (await biseExportGet(req("http://localhost/api/bise/export?year=2026"))).text();
    expect(csv).toContain("Branch Kid");
    expect(csv).not.toContain("Main Kid");
    // Principal still sees both.
    mockedAuth.currentUser = base.principal;
    const all = await json(await biseGet(req("http://localhost/api/bise?year=2026")));
    expect((all.entries as unknown[]).length).toBe(2);
  });

  it("M1: BISE create for another branch's student is 404 for a branch-admin", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    const kidMain = await mkStudent("Main Kid", base.classAId, null);
    const kidBranch = await mkStudent("Branch Kid", base.classAId, b.branchId);
    const branchAdmin = await mkBranchUser("admin", b.branchId, "Branch Admin");
    mockedAuth.currentUser = branchAdmin;
    const denied = await bisePost(postJson("http://localhost/api/bise", { studentId: kidMain, examYear: 2026 }));
    expect(denied.status).toBe(404);
    const allowed = await bisePost(postJson("http://localhost/api/bise", { studentId: kidBranch, examYear: 2026 }));
    expect(allowed.status).toBe(201);
  });

  it("M1: alumni list is branch-scoped", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    await mkStudent("Branch Alum", base.classAId, b.branchId, "alumni");
    await mkStudent("Main Alum", base.classAId, null, "alumni");
    mockedAuth.currentUser = await mkBranchUser("admin", b.branchId, "Branch Admin");
    const data = await json(await alumniGet());
    expect((data.alumni as { name: string }[]).map((a) => a.name)).toEqual(["Branch Alum"]);
  });

  it("M1: audit log shows a branch-admin only rows written by their branch's users", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    const branchAdmin = await mkBranchUser("admin", b.branchId, "Branch Admin");
    await logAudit(db, { schoolId: TEST_SCHOOL_ID, actor: { kind: "user", user: base.principal }, action: "branch_created", detail: "principal row" });
    await logAudit(db, { schoolId: TEST_SCHOOL_ID, actor: { kind: "user", user: branchAdmin }, action: "branch_created", detail: "branch row" });
    mockedAuth.currentUser = branchAdmin;
    const data = await json(await auditLogGet(req("http://localhost/api/audit-log")));
    const details = (data.rows as { detail: string }[]).map((r) => r.detail);
    expect(details).toEqual(["branch row"]);
    // A branch with no users sees nothing (not an error).
    const b2 = await createBranch(db, base.principal, { name: "Branch 2" });
    mockedAuth.currentUser = await mkBranchUser("admin", b2.branchId, "Empty Branch Admin");
    const empty = await json(await auditLogGet(req("http://localhost/api/audit-log")));
    expect(empty.rows).toEqual([]);
  });

  it("M1+M4: hostel allotments are scoped to teacher classes and to the reader's branch", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room A", monthlyFee: 1000 }, base.principal);
    const bed1 = await createBed(db, TEST_SCHOOL_ID, room.id, "B1");
    const bed2 = await createBed(db, TEST_SCHOOL_ID, room.id, "B2");
    const bed3 = await createBed(db, TEST_SCHOOL_ID, room.id, "B3");
    const kidA = await mkStudent("Kid A", base.classAId, null); // teacher's class, main campus
    const kidB = await mkStudent("Kid B", base.classBId, null); // NOT the teacher's class
    const kidBranch = await mkStudent("Branch Kid", base.classAId, b.branchId);
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidA, bedId: bed1.id }, base.principal);
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidB, bedId: bed2.id }, base.principal);
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: kidBranch, bedId: bed3.id }, base.principal);
    // Teacher (assigned class A only): Kid A + Branch Kid, not Kid B.
    expect((await listAllotments(db, base.teacher)).map((a) => a.studentId).sort()).toEqual([kidA, kidBranch].sort());
    // Branch-admin: only their branch's boarder.
    const branchAdmin = await mkBranchUser("admin", b.branchId, "Branch Admin");
    expect((await listAllotments(db, branchAdmin)).map((a) => a.studentId)).toEqual([kidBranch]);
    // Branch accountant: same branch scope (M4).
    const branchAcct = await mkBranchUser("accountant", b.branchId, "Branch Accountant");
    expect((await listAllotments(db, branchAcct)).map((a) => a.studentId)).toEqual([kidBranch]);
    // Principal: all three.
    expect((await listAllotments(db, base.principal)).length).toBe(3);
  });

  // M2 — branch admin cannot write/delete another branch's homework / lesson plans.
  it("M2: homework + lesson-plan writes are blocked across branches", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    const classBranch = await mkBranchClass("Branch Class", b.branchId);
    const classMain = await mkBranchClass("Main Class", null);
    const branchAdmin = await mkBranchUser("admin", b.branchId, "Branch Admin");
    mockedAuth.currentUser = branchAdmin;
    const hwOther = await homeworkPost(
      postJson("http://localhost/api/homework", { classId: classMain, subject: "Urdu", title: "X", dueDate: "2026-12-30" }),
    );
    expect(hwOther.status).toBe(403);
    const hwOwn = await homeworkPost(
      postJson("http://localhost/api/homework", { classId: classBranch, subject: "Urdu", title: "Y", dueDate: "2026-12-30" }),
    );
    expect(hwOwn.status).toBe(201);
    const lpOther = await lessonPlanPost(
      postJson("http://localhost/api/lesson-plans", { classId: classMain, subject: "Urdu", weekStart: "2026-12-28", topic: "X" }),
    );
    expect(lpOther.status).toBe(403);
    const lpOwn = await lessonPlanPost(
      postJson("http://localhost/api/lesson-plans", { classId: classBranch, subject: "Urdu", weekStart: "2026-12-28", topic: "Y" }),
    );
    expect(lpOwn.status).toBe(201);
    // Homework GET for the branch-admin lists only their branch's classes.
    const list = await json(await homeworkGet(req("http://localhost/api/homework")));
    expect((list.homework as { classId: number }[]).every((h) => h.classId === classBranch)).toBe(true);
    expect((list.homework as unknown[]).length).toBe(1);
  });

  it("M2: homework delete + submit are blocked across branches", async () => {
    const b = await createBranch(db, base.principal, { name: "Branch 1" });
    const classBranch = await mkBranchClass("Branch Class", b.branchId);
    const classMain = await mkBranchClass("Main Class", null);
    const [hwMain] = await db
      .insert(homework)
      .values({ schoolId: TEST_SCHOOL_ID, classId: classMain, subject: "Urdu", title: "Main HW", dueDate: "2026-12-30", createdBy: base.principal.id })
      .returning({ id: homework.id });
    const [hwBranch] = await db
      .insert(homework)
      .values({ schoolId: TEST_SCHOOL_ID, classId: classBranch, subject: "Urdu", title: "Branch HW", dueDate: "2026-12-30", createdBy: base.principal.id })
      .returning({ id: homework.id });
    const kidMain = await mkStudent("Main Kid", classMain, null);
    const branchAdmin = await mkBranchUser("admin", b.branchId, "Branch Admin");
    mockedAuth.currentUser = branchAdmin;
    expect((await homeworkDelete(req("http://localhost/api/homework/1"), { params: Promise.resolve({ id: String(hwMain.id) }) })).status).toBe(403);
    expect((await homeworkDelete(req("http://localhost/api/homework/1"), { params: Promise.resolve({ id: String(hwBranch.id) }) })).status).toBe(200);
    expect(
      (await homeworkSubmit(postJson("http://localhost/api/homework/1/submit", { studentId: kidMain }), { params: Promise.resolve({ id: String(hwMain.id) }) })).status,
    ).toBe(403);
  });

  // M3 — a teacher with no classes cannot delete any timetable slot.
  it("M3: timetable delete needs an assigned class (teacher) and the right branch", async () => {
    const [slotA] = await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Urdu" })
      .returning({ id: timetable.id });
    const [slotB] = await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classBId, day: 0, period: 1, subject: "Maths" })
      .returning({ id: timetable.id });
    // A teacher with NO class assignments.
    const [u] = await db
      .insert(users)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Unassigned Teacher", role: "teacher", pinHash: "test-hash" })
      .returning({ id: users.id });
    const noClassTeacher: CurrentUser = { id: u.id, schoolId: TEST_SCHOOL_ID, name: "Unassigned Teacher", role: "teacher", branchId: null };
    mockedAuth.currentUser = noClassTeacher;
    expect((await timetableDelete(req("http://localhost/api/timetable/1"), { params: Promise.resolve({ id: String(slotA.id) }) })).status).toBe(403);
    // Assigned teacher: own class yes, other class no.
    mockedAuth.currentUser = base.teacher;
    expect((await timetableDelete(req("http://localhost/api/timetable/1"), { params: Promise.resolve({ id: String(slotB.id) }) })).status).toBe(403);
    expect((await timetableDelete(req("http://localhost/api/timetable/1"), { params: Promise.resolve({ id: String(slotA.id) }) })).status).toBe(200);
    // Principal can delete.
    const [slotC] = await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classBId, day: 1, period: 1, subject: "Science" })
      .returning({ id: timetable.id });
    mockedAuth.currentUser = base.principal;
    expect((await timetableDelete(req("http://localhost/api/timetable/1"), { params: Promise.resolve({ id: String(slotC.id) }) })).status).toBe(200);
  });

  // M7 — parent attendance code: attempt limit + never override a staff mark.
  it("M7: 5 wrong code guesses lock the parent out (6th, even correct, is refused)", async () => {
    const kidA = await mkStudent("Kid A", base.classAId);
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidA]);
    const { code } = await createAttendanceCode(db, base.teacher, base.classAId, "2026-12-24");
    const input = { classId: base.classAId, date: "2026-12-24", code: "000000", studentId: kidA };
    for (let i = 0; i < ATTENDANCE_CODE_MAX_ATTEMPTS; i++) {
      expect(await useAttendanceCode(db, base.parent, input)).toMatchObject({ ok: false, status: "invalidCode" });
    }
    // Even the right code is refused while locked out.
    expect(await useAttendanceCode(db, base.parent, { ...input, code })).toMatchObject({ ok: false, status: "tooManyAttempts" });
    // A fresh window (bucket reset) lets the right code through.
    _resetAttendanceCodeAttemptsForTests();
    expect(await useAttendanceCode(db, base.parent, { ...input, code })).toMatchObject({ ok: true, status: "marked" });
  });

  it("M7: a parent code never overwrites a teacher's absent mark", async () => {
    const kidA = await mkStudent("Kid A", base.classAId);
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidA]);
    await markAttendance(db, base.teacher, { classId: base.classAId, date: "2026-12-24", marks: [{ studentId: kidA, status: "absent" }] });
    const { code } = await createAttendanceCode(db, base.teacher, base.classAId, "2026-12-24");
    const res = await useAttendanceCode(db, base.parent, { classId: base.classAId, date: "2026-12-24", code, studentId: kidA });
    expect(res).toMatchObject({ ok: false, status: "alreadyMarked" });
    const [row] = await db.select().from(attendance).where(eq(attendance.studentId, kidA));
    expect(row.status).toBe("absent");
  });

  // M8 — library + inventory stock: conditional atomic update, never negative.
  it("M8: issuing the last copy twice leaves stock at 0 with one issue row", async () => {
    const [book] = await db
      .insert(libraryBooks)
      .values({ schoolId: TEST_SCHOOL_ID, title: "Book", qty: 1, available: 1 })
      .returning({ id: libraryBooks.id });
    const kidA = await mkStudent("Kid A", base.classAId);
    mockedAuth.currentUser = base.principal;
    const first = await libraryIssuePost(postJson("http://localhost/api/library/issues", { bookId: book.id, studentId: kidA }));
    expect(first.status).toBe(201);
    const second = await libraryIssuePost(postJson("http://localhost/api/library/issues", { bookId: book.id, studentId: kidA }));
    expect(second.status).toBe(400);
    const [after] = await db.select().from(libraryBooks).where(eq(libraryBooks.id, book.id));
    expect(after.available).toBe(0);
    expect(await db.select().from(libraryIssues)).toHaveLength(1);
    // The conditional decrement itself: a second guarded decrement
    // returns zero rows instead of driving stock negative.
    const [guarded] = await db
      .update(libraryBooks)
      .set({ available: sql`${libraryBooks.available} - 1` })
      .where(and(eq(libraryBooks.id, book.id), sql`${libraryBooks.available} > 0`))
      .returning({ id: libraryBooks.id });
    expect(guarded).toBeUndefined();
    // Return once increments; a second return is refused, no double count.
    const [issue] = await db.select().from(libraryIssues);
    const ret1 = await libraryReturnPatch(req(`http://localhost/api/library/issues?id=${issue.id}`, { method: "PATCH" }));
    expect(ret1.status).toBe(200);
    const ret2 = await libraryReturnPatch(req(`http://localhost/api/library/issues?id=${issue.id}`, { method: "PATCH" }));
    expect(ret2.status).toBe(400);
    const [final] = await db.select().from(libraryBooks).where(eq(libraryBooks.id, book.id));
    expect(final.available).toBe(1);
  });

  it("M8: inventory out-moves cannot overdraw stock; the failed move leaves no row", async () => {
    const [item] = await db
      .insert(inventoryItems)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Chalk", qty: 3 })
      .returning({ id: inventoryItems.id });
    mockedAuth.currentUser = base.principal;
    const over = await inventoryMovePost(postJson("http://localhost/api/inventory/moves", { itemId: item.id, qty: 5, type: "out", date: "2026-12-24" }));
    expect(over.status).toBe(400);
    const okMove = await inventoryMovePost(postJson("http://localhost/api/inventory/moves", { itemId: item.id, qty: 3, type: "out", date: "2026-12-24" }));
    expect(okMove.status).toBe(201);
    const again = await inventoryMovePost(postJson("http://localhost/api/inventory/moves", { itemId: item.id, qty: 1, type: "out", date: "2026-12-24" }));
    expect(again.status).toBe(400);
    const [after] = await db.select().from(inventoryItems).where(eq(inventoryItems.id, item.id));
    expect(after.qty).toBe(0);
    expect(await db.select().from(inventoryMoves)).toHaveLength(1);
    const back = await inventoryMovePost(postJson("http://localhost/api/inventory/moves", { itemId: item.id, qty: 2, type: "in", date: "2026-12-24" }));
    expect(back.status).toBe(201);
    const [restocked] = await db.select().from(inventoryItems).where(eq(inventoryItems.id, item.id));
    expect(restocked.qty).toBe(2);
  });

  // M15 — server "today" in the school's timezone.
  it("M15: /api/attendance/today returns the school's today, not UTC", async () => {
    await db.update(schools).set({ timezone: "America/New_York" }).where(eq(schools.id, TEST_SCHOOL_ID));
    mockedAuth.currentUser = base.principal;
    const data = await json(await attendanceTodayGet());
    expect(typeof data.today).toBe("string");
    expect(data.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(data.today).toBe(todayInTimezone("America/New_York"));
  });

  // M16 — timezone setting: lib setter, create default, create with value, PATCH edit.
  it("M16: setSchoolTimezone saves a valid zone and rejects a bogus one", async () => {
    expect(await setSchoolTimezone(db, TEST_SCHOOL_ID, "America/New_York")).toBe("America/New_York");
    const [row] = await db.select({ timezone: schools.timezone }).from(schools).where(eq(schools.id, TEST_SCHOOL_ID));
    expect(row.timezone).toBe("America/New_York");
    await expect(setSchoolTimezone(db, TEST_SCHOOL_ID, "Bogus/Zone")).rejects.toThrow();
    await expect(setSchoolTimezone(db, 99999, "UTC")).rejects.toThrow();
  });

  it("M16: createSchool defaults to Asia/Karachi and accepts an explicit timezone", async () => {
    const def = await createSchool({ schoolName: "Default TZ School", principalName: "P One", pin: "1234", phone: "03000000001" });
    const [dRow] = await db.select({ timezone: schools.timezone }).from(schools).where(eq(schools.id, def.schoolId));
    expect(dRow.timezone).toBe("Asia/Karachi");
    const ny = await createSchool({ schoolName: "NY School", principalName: "P Two", pin: "1234", phone: "03000000002", timezone: "America/New_York" });
    const [nRow] = await db.select({ timezone: schools.timezone }).from(schools).where(eq(schools.id, ny.schoolId));
    expect(nRow.timezone).toBe("America/New_York");
    // An invalid timezone on create falls back to the default, never saved bogus.
    const bad = await createSchool({ schoolName: "Bad TZ School", principalName: "P Three", pin: "1234", phone: "03000000003", timezone: "Bogus/Zone" });
    const [bRow] = await db.select({ timezone: schools.timezone }).from(schools).where(eq(schools.id, bad.schoolId));
    expect(bRow.timezone).toBe("Asia/Karachi");
  });

  it("M16: PATCH timezone route updates the school and rejects a bogus zone", async () => {
    const res = await timezonePatch(postJson("http://localhost/api/admin/schools/1/timezone", { timezone: "Europe/London" }), {
      params: Promise.resolve({ id: String(TEST_SCHOOL_ID) }),
    });
    expect(res.status).toBe(200);
    expect((await json(res)).timezone).toBe("Europe/London");
    const bad = await timezonePatch(postJson("http://localhost/api/admin/schools/1/timezone", { timezone: "Not/AZone" }), {
      params: Promise.resolve({ id: String(TEST_SCHOOL_ID) }),
    });
    expect(bad.status).toBe(400);
    const missing = await timezonePatch(postJson("http://localhost/api/admin/schools/1/timezone", { timezone: "UTC" }), {
      params: Promise.resolve({ id: "99999" }),
    });
    expect(missing.status).toBe(404);
  });

  it("M16: admin create-school API accepts a timezone", async () => {
    const res = await adminSchoolsPost(
      postJson("http://localhost/api/admin/schools", {
        schoolName: "API TZ School",
        principalName: "P Four",
        phone: "03000000004",
        pin: "1234",
        timezone: "Asia/Dubai",
      }),
    );
    expect(res.status).toBe(201);
    const data = await json(res);
    const [row] = await db.select({ timezone: schools.timezone }).from(schools).where(eq(schools.id, data.schoolId as number));
    expect(row.timezone).toBe("Asia/Dubai");
  });

  // LOW — no madrasa_os references left in the dev config.
  it("LOW: .env.example and docker-compose.yml point at school_os, never madrasa_os", () => {
    const root = join(__dirname, "..");
    for (const file of [".env.example", "docker-compose.yml"]) {
      const text = readFileSync(join(root, file), "utf8");
      expect(text).not.toContain("madrasa_os");
      expect(text).not.toContain("madrasa-os");
      expect(text).not.toContain("madrasa");
    }
    expect(readFileSync(join(root, ".env.example"), "utf8")).toContain("school_os");
    expect(readFileSync(join(root, "docker-compose.yml"), "utf8")).toContain("school_os");
  });
});
