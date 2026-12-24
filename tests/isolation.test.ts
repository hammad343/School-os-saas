import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, seedSecondSchool, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { auditLog, classes, feeBills, students } from "@/db/schema";
import { createStudent, deleteClass, linkParentStudents, listStudents } from "@/lib/students";
import { loadSchoolRow } from "@/lib/route-helpers";
import { createFeeHead, generateBills, payBill, allocateChallanNo, allocateReceiptNo } from "@/lib/fees";
import { createAttendanceCode, useAttendanceCode } from "@/lib/attendance";
import { maskStudentForRole, visibleStudentIds } from "@/lib/scope";
import { FeeError } from "@/lib/fees";

describe("cross-school isolation", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let second: Awaited<ReturnType<typeof seedSecondSchool>>;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    second = await seedSecondSchool(db);
  });

  it("each school lists only its own students", async () => {
    const [s1] = await Promise.all([
      createStudent(db, TEST_SCHOOL_ID, {
        name: "School One Kid",
        classId: base.classAId,
        admissionDate: "2026-01-05",
      }),
    ]);
    expect(s1.id).toBeGreaterThan(0);
    const mine = await listStudents(db, base.principal);
    const theirs = await listStudents(db, second.principal);
    expect(mine.map((s) => s.name)).toContain("School One Kid");
    expect(theirs.map((s) => s.name)).not.toContain("School One Kid");
    expect(theirs).toHaveLength(0);
  });

  it("row-id trap: a wrong-school student id is invisible to loadSchoolRow", async () => {
    const [s1] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Trap Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    // Same row, looked up under the OTHER school's id -> null (404 at the route)
    const row = await loadSchoolRow(db, students, s1.id, second.schoolId);
    expect(row).toBeNull();
    const own = await loadSchoolRow(db, students, s1.id, TEST_SCHOOL_ID);
    expect(own).not.toBeNull();
  });

  it("a student cannot be created in another school's class", async () => {
    await expect(
      createStudent(db, second.schoolId, {
        name: "Cross Kid",
        classId: base.classAId, // belongs to school 1
        admissionDate: "2026-01-05",
      }),
    ).rejects.toThrow();
  });

  it("a class with students cannot be deleted; an empty one can", async () => {
    await createStudent(db, TEST_SCHOOL_ID, {
      name: "Keeps Class Alive",
      classId: base.classAId,
      admissionDate: "2026-01-05",
    });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId)).rejects.toThrow();
    await deleteClass(db, TEST_SCHOOL_ID, base.classBId);
    const gone = await loadSchoolRow(db, classes, base.classBId, TEST_SCHOOL_ID);
    expect(gone).toBeNull();
  });

  it("challan + receipt series restart per school", async () => {
    // P1: numbers come from the per-school atomic counter, allocated
    // inside a transaction — the old load-all-max helpers are gone.
    const nextChallanNo = (schoolId: number) =>
      db.transaction(async (tx) => allocateChallanNo(tx, schoolId));
    const nextReceiptNo = (schoolId: number) =>
      db.transaction(async (tx) => allocateReceiptNo(tx, schoolId));
    expect(await nextChallanNo(TEST_SCHOOL_ID)).toBe("CH-000001");
    expect(await nextChallanNo(second.schoolId)).toBe("CH-000001");
    expect(await nextReceiptNo(TEST_SCHOOL_ID)).toBe("RCP-000001");

    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await createStudent(db, TEST_SCHOOL_ID, {
      name: "Fee Kid",
      classId: base.classAId,
      admissionDate: "2026-01-05",
    });
    const gen = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" });
    expect(gen.created).toBe(1);
    // The bill took the next number after the peek (CH-000002); the
    // next allocation is CH-000003.
    const [bill] = await db.select().from(feeBills).where(eq(feeBills.schoolId, TEST_SCHOOL_ID));
    expect(bill.challanNo).toBe("CH-000002");
    expect(await nextChallanNo(TEST_SCHOOL_ID)).toBe("CH-000003");
    // School 2 still starts at its own 1 — its series is independent
    expect(await nextChallanNo(second.schoolId)).toBe("CH-000002");
    expect(await nextReceiptNo(second.schoolId)).toBe("RCP-000001");
  });

  it("fees: concession applied, arrears carried, overpayment rejected", async () => {
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    const [st] = await db
      .insert(students)
      .values({
        schoolId: TEST_SCHOOL_ID,
        classId: base.classAId,
        name: "Concession Kid",
        admissionDate: "2026-01-05",
        concessionPercent: 10,
      })
      .returning({ id: students.id });
    await generateBills(db, TEST_SCHOOL_ID, { month: "2026-11" }, base.principal);
    const [nov] = await db.select().from(feeBills).where(eq(feeBills.studentId, st.id));
    expect(nov.totalAmount).toBe(2700); // 10% off 3000
    expect(nov.challanNo).toBe("CH-000001");

    // Pay partially, then December carries the arrears — and the old
    // bill is CLOSED (P1 ledger rule): it can no longer be paid.
    const paid = await payBill(db, TEST_SCHOOL_ID, nov.id, { amount: 2000, method: "cash" }, base.accountant);
    expect(paid.receiptNo).toBe("RCP-000001");
    const gen = await generateBills(db, TEST_SCHOOL_ID, { month: "2026-12" }, base.principal);
    expect(gen.carriedBills).toBe(1);
    expect(gen.carriedTotal).toBe(700);
    const dec = (await db.select().from(feeBills).where(eq(feeBills.month, "2026-12")))[0];
    expect(dec.totalAmount).toBe(2700 + 700); // new bill + 700 arrears
    expect(dec.arrearsCarried).toBe(700);
    const [novAfter] = await db.select().from(feeBills).where(eq(feeBills.id, nov.id));
    expect(novAfter.status).toBe("carried");
    expect(novAfter.carriedIntoBillId).toBe(dec.id);
    // The carried bill cannot be paid any more — its debt lives in Dec.
    await expect(
      payBill(db, TEST_SCHOOL_ID, nov.id, { amount: 100, method: "cash" }),
    ).rejects.toThrow(FeeError);

    // Overpayment is rejected (remaining is 3400)
    await expect(
      payBill(db, TEST_SCHOOL_ID, dec.id, { amount: dec.totalAmount + 1, method: "cash" }),
    ).rejects.toThrow(FeeError);
    // Exact remaining pays in full — and settles the whole debt.
    const full = await payBill(db, TEST_SCHOOL_ID, dec.id, { amount: dec.totalAmount, method: "cash" });
    expect(full.status).toBe("paid");
    // Audit rows were written in the same transactions as the actions.
    const audits = await db.select().from(auditLog).where(eq(auditLog.schoolId, TEST_SCHOOL_ID));
    expect(audits.some((a) => a.action === "fee_payment")).toBe(true);
    expect(audits.some((a) => a.action === "bills_generated")).toBe(true);
  });

  it("attendance code: second use by the same student is alreadyMarked", async () => {
    const [st] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Code Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    // P0: only the linked parent may use a code (the old test used the
    // principal — that was the leak).
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [st.id]);
    const { code } = await createAttendanceCode(db, base.principal, base.classAId, "2026-12-21");
    expect(code).toMatch(/^\d{6}$/);
    const first = await useAttendanceCode(db, base.parent, {
      classId: base.classAId,
      date: "2026-12-21",
      code,
      studentId: st.id,
    });
    expect(first).toEqual({ ok: true, status: "marked" });
    const secondUse = await useAttendanceCode(db, base.parent, {
      classId: base.classAId,
      date: "2026-12-21",
      code,
      studentId: st.id,
    });
    expect(secondUse.ok).toBe(false);
    expect(secondUse.status).toBe("alreadyMarked");
    const wrong = await useAttendanceCode(db, base.parent, {
      classId: base.classAId,
      date: "2026-12-21",
      code: "000000",
      studentId: st.id,
    });
    expect(wrong.status).toBe("invalidCode");
  });
});

describe("role scoping + masking", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
  });

  it("teacher sees only assigned-class students, with B-Form/DOB/address masked", async () => {
    const [inA] = await db
      .insert(students)
      .values({
        schoolId: TEST_SCHOOL_ID,
        classId: base.classAId,
        name: "In A",
        admissionDate: "2026-01-05",
        bForm: "1234567890123",
        dob: "2015-03-01",
        address: "Street 1",
      })
      .returning({ id: students.id });
    await db.insert(students).values({
      schoolId: TEST_SCHOOL_ID,
      classId: base.classBId,
      name: "In B",
      admissionDate: "2026-01-05",
    });
    const seen = await listStudents(db, base.teacher);
    expect(seen.map((s) => s.name)).toEqual(["In A"]);
    const masked = maskStudentForRole(
      (await db.select().from(students).where(eq(students.id, inA.id)))[0],
      base.teacher,
    );
    expect(masked.bForm).toBe("****");
    expect(masked.dob).toBe("****");
    expect(masked.address).toBe("****");
    // Principal sees the real values
    const plain = maskStudentForRole(
      (await db.select().from(students).where(eq(students.id, inA.id)))[0],
      base.principal,
    );
    expect(plain.bForm).toBe("1234567890123");
  });

  it("parent sees only linked children", async () => {

    const [kid1, kid2] = await db
      .insert(students)
      .values([
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid One", admissionDate: "2026-01-05" },
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Kid Two", admissionDate: "2026-01-05" },
      ])
      .returning({ id: students.id });
    await linkParentStudents(db, TEST_SCHOOL_ID, base.parent.id, [kid1.id]);
    const visible = await visibleStudentIds(db, base.parent);
    expect(visible).toEqual([kid1.id]);
    const seen = await listStudents(db, base.parent);
    expect(seen.map((s) => s.id)).toEqual([kid1.id]);
    expect(seen.map((s) => s.name)).not.toContain("Kid Two");
    void kid2;
  });
});
