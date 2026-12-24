import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { attendance, expenses, feeBills, payroll, staff, students } from "@/db/schema";
import { createClass, linkParentStudents } from "@/lib/students";
import { createFeeHead, generateBills, payBill } from "@/lib/fees";
import { scopedReport } from "@/lib/reports";
import { createAttendanceCode, useAttendanceCode } from "@/lib/attendance";
import { assertExamVisible, assertStudentVisible } from "@/lib/scope";

/**
 * role-matrix.test.ts — P0 (Claude review 22 Dec, verified 23 Dec).
 * The old code let any logged-in role read payroll, staff salaries,
 * expenses, defaulters, any bill, any student's BISE/marks, and any
 * attendance code use. These tests pin the role matrix at the lib level
 * (the routes enforce the same rules; the real-Postgres smoke covers
 * them over HTTP per role).
 */
describe("P0 role matrix — scoped report", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let kidAId: number;
  let kidBId: number;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    // Kid A in the teacher's class (Class 5), Kid B in Class 6.
    const [a] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [b] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classBId, name: "Kid B", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    kidAId = a.id;
    kidBId = b.id;
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidAId]);
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    // Kid A pays in full (3000); Kid B pays nothing.
    const [billA] = await db
      .select()
      .from(feeBills)
      .where(eq(feeBills.studentId, kidAId));
    await payBill(db, TEST_SCHOOL_ID, billA.id, { amount: 3000, method: "cash" });
    // One staff member + one payroll row + one expense (whole-school).
    const [member] = await db
      .insert(staff)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Staff One", jobTitle: "Teacher", salary: 26000, phone: "03000000000" })
      .returning({ id: staff.id });
    await db.insert(payroll).values({
      schoolId: TEST_SCHOOL_ID,
      staffId: member.id,
      month: "2026-12",
      baseSalary: 26000,
      absentDeduction: 0,
      advanceDeduction: 0,
      netPay: 26000,
    });
    await db.insert(expenses).values({
      schoolId: TEST_SCHOOL_ID,
      category: "bijli",
      amount: 5000,
      date: "2026-12-05",
    });
    await db.insert(attendance).values([
      { schoolId: TEST_SCHOOL_ID, studentId: kidAId, classId: base.classAId, date: "2026-12-01", status: "present", markedBy: base.teacher.id },
      { schoolId: TEST_SCHOOL_ID, studentId: kidBId, classId: base.classBId, date: "2026-12-01", status: "absent", markedBy: base.teacher.id },
    ]);
  });

  it("principal sees everything, including payroll + expenses", async () => {
    const r = await scopedReport(db, base.principal, "2026-12");
    expect(r.students.total).toBe(2);
    expect(r.fees.billed).toBe(6000);
    expect(r.fees.collected).toBe(3000);
    expect(r.fees.outstanding).toBe(3000);
    expect(r.payroll?.monthTotal).toBe(26000);
    expect(r.expenses?.total).toBe(5000);
    expect(r.staff).toBe(1);
  });

  it("accountant sees fees + expenses but NO payroll", async () => {
    const r = await scopedReport(db, base.accountant, "2026-12");
    expect(r.fees.billed).toBe(6000);
    expect(r.expenses?.total).toBe(5000);
    expect(r.payroll).toBeNull();
    expect(r.staff).toBeNull();
  });

  it("teacher sees only assigned-class numbers, no payroll/expenses", async () => {
    const r = await scopedReport(db, base.teacher, "2026-12");
    expect(r.students.total).toBe(1); // Kid A only
    expect(r.fees.billed).toBe(3000);
    expect(r.fees.collected).toBe(3000);
    expect(r.fees.outstanding).toBe(0);
    expect(r.attendance.percent).toBe(100);
    expect(r.payroll).toBeNull();
    expect(r.expenses).toBeNull();
    expect(r.staff).toBeNull();
  });

  it("parent sees only linked children, no payroll/expenses", async () => {
    const r = await scopedReport(db, base.parent, "2026-12");
    expect(r.students.total).toBe(1); // Kid A only
    expect(r.fees.billed).toBe(3000);
    expect(r.fees.collected).toBe(3000);
    expect(r.fees.outstanding).toBe(0);
    expect(r.attendance.percent).toBe(100);
    expect(r.payroll).toBeNull();
    expect(r.expenses).toBeNull();
  });
});

describe("P0 role matrix — student / exam visibility", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let kidAId: number;
  let kidBId: number;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    const [a] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [b] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classBId, name: "Kid B", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    kidAId = a.id;
    kidBId = b.id;
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidAId]);
  });

  it("teacher sees assigned-class students only; parent sees linked children only", async () => {
    expect(await assertStudentVisible(db, base.teacher, { id: kidAId, classId: base.classAId })).toBe(true);
    expect(await assertStudentVisible(db, base.teacher, { id: kidBId, classId: base.classBId })).toBe(false);
    expect(await assertStudentVisible(db, base.parent, { id: kidAId, classId: base.classAId })).toBe(true);
    expect(await assertStudentVisible(db, base.parent, { id: kidBId, classId: base.classBId })).toBe(false);
    expect(await assertStudentVisible(db, base.accountant, { id: kidBId, classId: base.classBId })).toBe(true);
  });

  it("exam visibility: teacher own class, parent child's class, accountant never", async () => {
    expect(await assertExamVisible(db, base.teacher, { classId: base.classAId })).toBe(true);
    expect(await assertExamVisible(db, base.teacher, { classId: base.classBId })).toBe(false);
    expect(await assertExamVisible(db, base.parent, { classId: base.classAId })).toBe(true);
    expect(await assertExamVisible(db, base.parent, { classId: base.classBId })).toBe(false);
    expect(await assertExamVisible(db, base.accountant, { classId: base.classAId })).toBe(false);
    expect(await assertExamVisible(db, base.principal, { classId: base.classBId })).toBe(true);
  });
});

describe("P0 attendance codes — parent-only, linked child only, secure random", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let kidAId: number;
  let kidBId: number;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    const [a] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [b] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid B", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    kidAId = a.id;
    kidBId = b.id;
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kidAId]);
  });

  it("codes are 6 digits and distinct across generations (crypto.randomInt, not Math.random)", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const { code } = await createAttendanceCode(db, base.teacher, base.classAId, "2026-12-23");
      expect(code).toMatch(/^\d{6}$/);
      seen.add(code);
    }
    // 20 fresh codes from a 900k space must not all collide (and the
    // generator no longer uses Math.random — see attendance.ts).
    expect(seen.size).toBeGreaterThan(15);
  });

  it("teacher and principal cannot use a code; only the linked parent can, for their own child", async () => {
    const { code } = await createAttendanceCode(db, base.teacher, base.classAId, "2026-12-23");
    const input = { classId: base.classAId, date: "2026-12-23", code, studentId: kidAId };
    expect(await useAttendanceCode(db, base.teacher, input)).toMatchObject({ ok: false });
    expect(await useAttendanceCode(db, base.principal, input)).toMatchObject({ ok: false });
    // Parent marking ANOTHER family's child in the same class: refused.
    expect(
      await useAttendanceCode(db, base.parent, { ...input, studentId: kidBId }),
    ).toMatchObject({ ok: false, status: "notFound" });
    // Linked parent marking their own child: works, second use alreadyMarked.
    expect(await useAttendanceCode(db, base.parent, input)).toMatchObject({ ok: true, status: "marked" });
    expect(await useAttendanceCode(db, base.parent, input)).toMatchObject({ ok: false, status: "alreadyMarked" });
  });
});

describe("P0 teacher assignment — createClass writes the scoping join", () => {
  it("a teacher picked at class creation can actually see the class (bills, reports, exams)", async () => {
    const { db } = makeTestDb();
    const base = await seedBase(db);
    // seedBase already assigns the teacher to Class 5 via the join; here
    // we prove createClass does the same on its own (the old code set
    // only classes.teacherId and left the teacher with an empty scope).
    const created = await createClass(db, TEST_SCHOOL_ID, {
      name: "Class 7",
      section: "C",
      teacherId: base.teacher.id,
    });
    const { getTeacherClassIds } = await import("@/lib/auth");
    const ids = await getTeacherClassIds(base.teacher.id);
    expect(ids).toContain(created.id);
    expect(ids).toContain(base.classAId);
    // And deleting the class drops its join row.
    const { deleteClass } = await import("@/lib/students");
    await deleteClass(db, TEST_SCHOOL_ID, created.id);
    const after = await getTeacherClassIds(base.teacher.id);
    expect(after).not.toContain(created.id);
    expect(after).toContain(base.classAId);
  });
});

describe("P0 marks — teacher check runs inside the transaction (PGlite hang fix)", () => {
  it("teacher marking another class's student gets 403; own class works", async () => {
    const { db } = makeTestDb();
    const base = await seedBase(db);
    const { exams, examSubjects } = await import("@/db/schema");
    const { saveMark, MarksError } = await import("@/lib/marks");
    const [exam] = await db
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Midterm", classId: base.classAId, date: "2026-12-21" })
      .returning({ id: exams.id });
    const [subject] = await db
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, name: "Math", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    const [kidA] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid A", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [kidB] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classBId, name: "Kid B", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    // Regression (23 Dec 2026): saveMark's teacher check used to read
    // via the global getDb() — a second connection — inside the
    // transaction. On PGlite that blocks forever behind the open
    // transaction's write lock and wedges every later write; on real
    // Postgres (pool) it worked, which is why only PGlite hung. The
    // check now runs on the transaction's own client.
    // The teacher IS assigned to Class 5 (exam's class) but NOT to
    // Class 6 — marking a Class 6 exam is 403; marking the own-class
    // exam works, including the upsert.
    const [examB] = await db
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Midterm B", classId: base.classBId, date: "2026-12-21" })
      .returning({ id: exams.id });
    const [subjectB] = await db
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId: examB.id, name: "Math", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    await expect(
      saveMark(db, base.teacher, examB.id, { subjectId: subjectB.id, studentId: kidB.id, obtained: 50 }),
    ).rejects.toMatchObject({ status: 403 });
    const ok = await saveMark(db, base.teacher, exam.id, { subjectId: subject.id, studentId: kidA.id, obtained: 85 });
    expect(ok.markId).toBeGreaterThan(0);
    expect(ok.updated).toBe(false);
    await expect(
      saveMark(db, base.teacher, exam.id, { subjectId: subject.id, studentId: kidA.id, obtained: 90 }),
    ).resolves.toMatchObject({ updated: true });
    expect(MarksError).toBeDefined();
  });
});
