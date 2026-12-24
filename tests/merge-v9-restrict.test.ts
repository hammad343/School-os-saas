import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import {
  attendance,
  biseEntries,
  exams,
  examSubjects,
  feeBills,
  feeHeads,
  feePayments,
  homework,
  homeworkSubmissions,
  hostelBeds,
  hostelAllotments,
  lessonPlans,
  marks,
  papers,
  staffAttendance,
  students,
  timetable,
} from "@/db/schema";
import { createFeeHead, generateBills, payBill, reversePayment, voidBill } from "@/lib/fees";
import { managementReport } from "@/lib/reports";
import { createStaff, deleteStaff, PayrollError } from "@/lib/payroll";
import { archiveClass, createStudent, deleteClass, deleteStudent, StudentError } from "@/lib/students";
import { allotStudent, createBed, createRoom } from "@/lib/hostel";
import { currentMonthInTimezone } from "@/lib/dates";
import { signDriveState, verifyDriveState } from "@/lib/drive";

/**
 * merge-v9-restrict.test.ts — coordinator merge work for School v9.
 *
 * 0006 completes C4/C5: the academic FKs (attendance / marks / BISE /
 * homework -> student; exams / timetable / homework / lesson plans /
 * papers / attendance -> class; staff_attendance -> staff) are RESTRICT
 * now, and the service layer refuses the delete first with a clean
 * 409/400 (archive instead). pg-mem does NOT enforce foreign keys, so
 * what is proved here is the service refusal; the RESTRICT itself is
 * proved by the real-Postgres smoke (like Worker B's 0005 note).
 *
 * Also proved here: reports exclude voided bills + reversed payments
 * (Worker B residual gap), and the admin Drive state uses the same
 * HMAC signing as the school flow (Worker C flag).
 */

describe("v9 merge — 0006 academic RESTRICT + reports + admin Drive state", () => {
  let db: ReturnType<typeof makeTestDb>["db"];
  let base: Awaited<ReturnType<typeof seedBase>>;
  let cur: string;
  let prevSessionSecret: string | undefined;

  // The Drive state helpers sign with SESSION_SECRET (same as Worker C's
  // H9 test).
  beforeAll(() => {
    prevSessionSecret = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "test-session-secret-for-v9";
  });
  afterAll(() => {
    if (prevSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prevSessionSecret;
  });

  beforeEach(async () => {
    const t = makeTestDb();
    db = t.db;
    base = await seedBase(db);
    cur = currentMonthInTimezone("Asia/Karachi");
  });

  async function mkStudent(name = "Test Student") {
    const [st] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name, admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    return st.id;
  }

  async function mkExam() {
    const [exam] = await db
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Midterm", classId: base.classAId, date: "2026-12-05" })
      .returning({ id: exams.id });
    const [subject] = await db
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, name: "Math", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    return { examId: exam.id, subjectId: subject.id };
  }

  it("deleteStudent refuses (409) when the student has an attendance row", async () => {
    const s = await mkStudent();
    await db.insert(attendance).values({
      schoolId: TEST_SCHOOL_ID,
      studentId: s,
      classId: base.classAId,
      date: "2026-12-01",
      status: "present",
    });
    await expect(deleteStudent(db, TEST_SCHOOL_ID, s, base.principal)).rejects.toMatchObject({
      status: 409,
    });
    // And the row is still there.
    const rows = await db.select().from(students).where(eq(students.id, s));
    expect(rows.length).toBe(1);
  });

  it("deleteStudent refuses (409) when the student has marks / BISE / homework records", async () => {
    const { examId, subjectId } = await mkExam();
    const sMarks = await mkStudent("Marks Kid");
    await db.insert(marks).values({
      schoolId: TEST_SCHOOL_ID,
      examId,
      subjectId,
      studentId: sMarks,
      obtained: 85,
    });
    await expect(deleteStudent(db, TEST_SCHOOL_ID, sMarks, base.principal)).rejects.toMatchObject({
      status: 409,
    });

    const sBise = await mkStudent("BISE Kid");
    await db.insert(biseEntries).values({ schoolId: TEST_SCHOOL_ID, studentId: sBise, examYear: 2026 });
    await expect(deleteStudent(db, TEST_SCHOOL_ID, sBise, base.principal)).rejects.toMatchObject({
      status: 409,
    });

    const sHw = await mkStudent("HW Kid");
    const [hw] = await db
      .insert(homework)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, subject: "Math", title: "Ch 1", dueDate: "2026-12-10" })
      .returning({ id: homework.id });
    await db.insert(homeworkSubmissions).values({
      schoolId: TEST_SCHOOL_ID,
      homeworkId: hw.id,
      studentId: sHw,
      submitted: true,
    });
    await expect(deleteStudent(db, TEST_SCHOOL_ID, sHw, base.principal)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("deleteStudent still deletes a boarder (bed freed in the same transaction) when no history blocks it", async () => {
    const s = await mkStudent("Boarder Kid");
    const room = await createRoom(db, TEST_SCHOOL_ID, { name: "Room 1", monthlyFee: 1000 }, base.principal);
    const bed = await createBed(db, TEST_SCHOOL_ID, room.id, "B1");
    await allotStudent(db, TEST_SCHOOL_ID, { studentId: s, bedId: bed.id }, base.principal);
    const res = await deleteStudent(db, TEST_SCHOOL_ID, s, base.principal);
    expect(res.bedsVacated).toBe(1);
    const [bedRow] = await db.select().from(hostelBeds).where(eq(hostelBeds.id, bed.id));
    expect(bedRow.status).toBe("free");
    const [allot] = await db.select().from(hostelAllotments).where(eq(hostelAllotments.studentId, s));
    expect(allot.status).toBe("vacated");
  });

  it("deleteClass refuses (400) when the class has timetable / homework / lesson-plan / paper rows", async () => {
    // Timetable slot.
    await db.insert(timetable).values({
      schoolId: TEST_SCHOOL_ID,
      classId: base.classAId,
      day: 0,
      period: 1,
      subject: "Math",
      teacherId: base.teacher.id,
    });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    await db.delete(timetable).where(eq(timetable.classId, base.classAId));

    // Homework.
    await db.insert(homework).values({
      schoolId: TEST_SCHOOL_ID,
      classId: base.classAId,
      subject: "Math",
      title: "Ch 1",
      dueDate: "2026-12-10",
    });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    await db.delete(homework).where(eq(homework.classId, base.classAId));

    // Lesson plan.
    await db.insert(lessonPlans).values({
      schoolId: TEST_SCHOOL_ID,
      classId: base.classAId,
      subject: "Math",
      weekStart: "2026-12-01",
      topic: "Fractions",
      objectives: "",
    });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    await db.delete(lessonPlans).where(eq(lessonPlans.classId, base.classAId));

    // Paper.
    await db.insert(papers).values({
      schoolId: TEST_SCHOOL_ID,
      classId: base.classAId,
      subject: "Math",
      title: "Midterm Paper",
      totalMarks: 100,
    });
    await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
    await db.delete(papers).where(eq(papers.classId, base.classAId));

    // With all four gone (and no students/heads/attendance/exams), the
    // archive path still works.
    const archived = await archiveClass(db, TEST_SCHOOL_ID, base.classAId, base.principal);
    expect(archived.archived).toBe(true);
  });

  it("deleteStaff refuses (409) when the staff member has an attendance row", async () => {
    const member = await createStaff(db, TEST_SCHOOL_ID, { name: "Att Staff", salary: 50000 }, base.principal);
    await db.insert(staffAttendance).values({
      schoolId: TEST_SCHOOL_ID,
      staffId: member.id,
      date: "2026-12-01",
      status: "present",
    });
    await expect(deleteStaff(db, TEST_SCHOOL_ID, member.id, base.principal)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("reports exclude a voided bill from billed/collected/outstanding", async () => {
    const s = await mkStudent("Report Kid");
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const before = await managementReport(db, TEST_SCHOOL_ID, cur);
    expect(before.fees.billed).toBe(3000);
    const [bill] = await db.select().from(feeBills).where(eq(feeBills.studentId, s));
    await voidBill(db, TEST_SCHOOL_ID, bill.id, "wrong head", base.principal);
    const after = await managementReport(db, TEST_SCHOOL_ID, cur);
    expect(after.fees.billed).toBe(0);
    expect(after.fees.outstanding).toBe(0);
    expect(after.fees.collected).toBe(0);
  });

  it("reports exclude a reversed payment from collectedAllTime", async () => {
    const s = await mkStudent("Pay Kid");
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await generateBills(db, TEST_SCHOOL_ID, { month: cur });
    const [bill] = await db.select().from(feeBills).where(eq(feeBills.studentId, s));
    const pay = await payBill(db, TEST_SCHOOL_ID, bill.id, { amount: 3000, method: "cash" }, base.principal);
    const mid = await managementReport(db, TEST_SCHOOL_ID, cur);
    expect(mid.fees.collectedAllTime).toBe(3000);
    await reversePayment(db, TEST_SCHOOL_ID, pay.paymentId, "wrong student", base.principal);
    const after = await managementReport(db, TEST_SCHOOL_ID, cur);
    expect(after.fees.collectedAllTime).toBe(0);
    // The bill itself is live again (unpaid), so billed/outstanding count it.
    expect(after.fees.billed).toBe(3000);
    expect(after.fees.outstanding).toBe(3000);
  });

  it("admin Drive state: signed, bound to the admin; forgeries fail", () => {
    const state = signDriveState({ nonce: "a1", kind: "admin", userId: 3, adminUserId: 3 });
    const verified = verifyDriveState(state);
    expect(verified).toMatchObject({ nonce: "a1", kind: "admin", userId: 3, adminUserId: 3 });
    // A school-kind state is not an admin state.
    const schoolState = signDriveState({ nonce: "s1", kind: "school", userId: 7, schoolId: 1 });
    expect(verifyDriveState(schoolState)?.kind).toBe("school");
    // Forged payload / bad signature / bare nonce all fail.
    const [body, sig] = state.split(".");
    const forged = Buffer.from(JSON.stringify({ nonce: "a1", kind: "admin", userId: 99, adminUserId: 99 }), "utf8").toString("base64url");
    expect(verifyDriveState(`${forged}.${sig}`)).toBeNull();
    expect(verifyDriveState(`${body}.${"0".repeat(sig.length)}`)).toBeNull();
    expect(verifyDriveState("a1")).toBeNull();
  });
});
