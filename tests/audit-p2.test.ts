import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { auditLog, examSubjects, exams, marks, students, users } from "@/db/schema";
import { listAuditLog } from "@/lib/audit";
import { saveMark, MarksError } from "@/lib/marks";
import { adminCreateSchoolUser } from "@/lib/admin-users";
import { adminResetUserPin, changeOwnPin, resetStaffPin, PinError } from "@/lib/pins";
import { hashPin } from "@/lib/auth";
import { loginWithPin } from "@/lib/setup";

/**
 * audit-p2.test.ts — P2 audit wiring (Claude fix note §P2).
 * Every write path that matters — marks entry, user creation, PIN
 * reset/change — records its audit row in the SAME transaction as the
 * change itself. The audit row is the proof the action happened, so a
 * failed action must leave NO audit row either.
 */
describe("P2 audit: marks, users and PINs are audited in the same tx", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let examId: number;
  let subjectId: number;
  let studentId: number;

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    const [st] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Audit Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    studentId = st.id;
    const [ex] = await db
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Midterm", date: "2026-12-01" })
      .returning({ id: exams.id });
    examId = ex.id;
    const [sub] = await db
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId, name: "Maths", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    subjectId = sub.id;
  });

  const auditCount = async () => (await db.select().from(auditLog)).length;

  const setRealPin = async (userId: number, pin: string) => {
    await db.update(users).set({ pinHash: await hashPin(pin) }).where(eq(users.id, userId));
  };

  it("marks entry writes a marks_entry audit row (actor + detail)", async () => {
    const before = await auditCount();
    const { markId, updated } = await saveMark(db, base.principal, examId, {
      subjectId,
      studentId,
      obtained: 78,
    });
    expect(updated).toBe(false);
    const rows = await listAuditLog(db, TEST_SCHOOL_ID);
    expect(rows.length).toBe(before + 1);
    expect(rows[0].action).toBe("marks_entry");
    expect(rows[0].actorName).toBe("Principal Test");
    expect(rows[0].entityId).toBe(markId);
    expect(rows[0].detail).toContain("Audit Kid");
    expect(rows[0].detail).toContain("78/100");
    const [mark] = await db.select().from(marks).where(eq(marks.id, markId));
    expect(mark.obtained).toBe(78);
  });

  it("updating a mark writes a second audit row", async () => {
    await saveMark(db, base.teacher, examId, { subjectId, studentId, obtained: 60 });
    const { updated } = await saveMark(db, base.teacher, examId, { subjectId, studentId, obtained: 90 });
    expect(updated).toBe(true);
    const rows = await listAuditLog(db, TEST_SCHOOL_ID, { action: "marks_entry" });
    expect(rows.length).toBe(2);
    expect(rows[0].detail).toContain("90/100");
    expect(rows[0].detail).toContain("اپڈیٹ");
  });

  it("a teacher marking another class's exam fails with NO audit row and NO mark", async () => {
    const before = await auditCount();
    const [exB] = await db
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classBId, name: "Other Exam", date: "2026-12-01" })
      .returning({ id: exams.id });
    const [subB] = await db
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exB.id, name: "Maths", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    const [stB] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classBId, name: "Other Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    await expect(
      saveMark(db, base.teacher, exB.id, { subjectId: subB.id, studentId: stB.id, obtained: 50 }),
    ).rejects.toThrowError(MarksError);
    expect(await auditCount()).toBe(before);
    expect(await db.select().from(marks)).toHaveLength(0);
  });

  it("admin user creation writes a user_created audit row (with actor) and none without", async () => {
    const created = await adminCreateSchoolUser(
      db,
      TEST_SCHOOL_ID,
      { name: "New Teacher", role: "teacher", pin: "2222" },
      { kind: "admin", name: "Smoke Admin" },
    );
    expect(created.userId).toBeGreaterThan(0);
    const rows = await listAuditLog(db, TEST_SCHOOL_ID, { action: "user_created" });
    expect(rows.length).toBe(1);
    expect(rows[0].actorName).toBe("Smoke Admin");
    expect(rows[0].actorRole).toBe("super-admin");
    expect(rows[0].entityId).toBe(created.userId);
    expect(rows[0].detail).toContain("New Teacher");
    // No-actor call (old callers): user created, no audit row.
    await adminCreateSchoolUser(db, TEST_SCHOOL_ID, { name: "No Audit User", role: "teacher", pin: "3333" });
    expect((await listAuditLog(db, TEST_SCHOOL_ID, { action: "user_created" })).length).toBe(1);
  });

  it("principal PIN reset + own PIN change write pin_reset / pin_changed rows", async () => {
    await setRealPin(base.teacher.id, "1111");
    const reset = await resetStaffPin(db, base.principal, base.teacher.id, "5555");
    expect(reset.name).toBe("Teacher Test");
    const loginAfterReset = await loginWithPin(base.teacher.id, "5555", TEST_SCHOOL_ID);
    expect(loginAfterReset.ok).toBe(true);
    expect(loginAfterReset.userId).toBe(base.teacher.id);

    await setRealPin(base.principal.id, "4321");
    await changeOwnPin(db, base.principal, "4321", "9876");
    const loginAfterChange = await loginWithPin(base.principal.id, "9876", TEST_SCHOOL_ID);
    expect(loginAfterChange.ok).toBe(true);
    expect(loginAfterChange.userId).toBe(base.principal.id);

    const resets = await listAuditLog(db, TEST_SCHOOL_ID, { action: "pin_reset" });
    expect(resets.length).toBe(1);
    expect(resets[0].detail).toContain("Teacher Test");
    const changes = await listAuditLog(db, TEST_SCHOOL_ID, { action: "pin_changed" });
    expect(changes.length).toBe(1);
    expect(changes[0].actorName).toBe("Principal Test");
  });

  it("a failed PIN change (wrong old PIN) writes NO audit row", async () => {
    const before = await auditCount();
    await setRealPin(base.principal.id, "4321");
    await expect(changeOwnPin(db, base.principal, "0000", "9876")).rejects.toThrowError(PinError);
    expect(await auditCount()).toBe(before);
  });

  it("admin PIN reset writes a pin_reset row with the admin actor", async () => {
    await adminResetUserPin(db, TEST_SCHOOL_ID, base.teacher.id, "7777", {
      kind: "admin",
      name: "Smoke Admin",
    });
    const rows = await listAuditLog(db, TEST_SCHOOL_ID, { action: "pin_reset" });
    expect(rows.length).toBe(1);
    expect(rows[0].actorName).toBe("Smoke Admin");
    expect(rows[0].actorRole).toBe("super-admin");
    const login = await loginWithPin(base.teacher.id, "7777", TEST_SCHOOL_ID);
    expect(login.ok).toBe(true);
    expect(login.userId).toBe(base.teacher.id);
  });

  it("listAuditLog filter + newest-first ordering", async () => {
    await saveMark(db, base.principal, examId, { subjectId, studentId, obtained: 40 });
    await adminCreateSchoolUser(
      db,
      TEST_SCHOOL_ID,
      { name: "Filter User", role: "teacher", pin: "4444" },
      { kind: "admin", name: "Smoke Admin" },
    );
    const all = await listAuditLog(db, TEST_SCHOOL_ID);
    expect(all.length).toBe(2);
    expect(all[0].action).toBe("user_created"); // newest first
    expect(all[1].action).toBe("marks_entry");
    const onlyMarks = await listAuditLog(db, TEST_SCHOOL_ID, { action: "marks_entry" });
    expect(onlyMarks).toHaveLength(1);
  });
});
