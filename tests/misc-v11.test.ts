import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { makeTestDb, seedBase, seedSecondSchool, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { advances, attendance, feeBills, payroll, students, timetable } from "@/db/schema";
import { getT } from "@/lib/i18n/dict";
import { voidBill } from "@/lib/fees";
import { createFeeHead } from "@/lib/fees";
import { deleteClass, StudentError } from "@/lib/students";
import {
  BACKUP_STALE_AFTER_DAYS,
  backupAgeDays,
  buildSchoolDump,
  cleanupInvalidTimetableTeacherIds,
  getLastBackup,
  isBackupStale,
  recordBackup,
} from "@/lib/backup";
import { createStaff, giveAdvance, runPayroll } from "@/lib/payroll";

/**
 * misc-v11.test.ts — the misc + backup cluster of School OS SaaS v11
 * (v9 re-review): N4 (voided bills look payable), N6 (error messages
 * name an archive control that does not exist), N7 (backup download
 * mutates live data), N8 (payroll re-run un-marks another month's
 * recovery), M9 (no automatic backups — honest staleness nudge only).
 * N9 (deploy notes) is a file, verified by inspection, not by a test.
 */
describe("v11 misc + backup cluster", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-misc-v11-signing-secret";
    delete process.env.BACKUP_SIGNING_KEY;
  });

  // ---------------------------------------------------------------- N4
  describe("N4: voided bills must not look payable", () => {
    it("a voided bill carries voidedAt, and the label is localised in both languages", async () => {
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      const [st] = await db
        .insert(students)
        .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Void Kid", admissionDate: "2026-01-05" })
        .returning({ id: students.id });
      const [bill] = await db
        .insert(feeBills)
        .values({ schoolId: TEST_SCHOOL_ID, studentId: st.id, month: "2026-10", totalAmount: 3000, challanNo: "CH-1" })
        .returning({ id: feeBills.id });
      await voidBill(db, TEST_SCHOOL_ID, bill.id, "غلط بل", base.principal);
      const [after] = await db.select().from(feeBills).where(eq(feeBills.id, bill.id));
      // The stored status is stale ("unpaid") — voidedAt is the truth.
      expect(after.voidedAt).not.toBeNull();
      expect(after.status).toBe("unpaid");
      // The label the student page shows for it, in both languages.
      expect(getT("ur")("students.billVoided")).toBe("منسوخ");
      expect(getT("en")("students.billVoided")).toBe("Voided");
      // The page itself must branch on voidedAt, not on status.
      const page = readFileSync(
        join(process.cwd(), "src/app/(app)/students/[id]/page.tsx"),
        "utf8",
      );
      expect(page).toContain("voidedAt");
      expect(page).toContain('students.billVoided');
      // A live bill still shows its stored status (no voidedAt).
      const [live] = await db
        .insert(feeBills)
        .values({ schoolId: TEST_SCHOOL_ID, studentId: st.id, month: "2026-11", totalAmount: 3000, challanNo: "CH-2" })
        .returning();
      expect(live.voidedAt).toBeNull();
      expect(live.status).toBe("unpaid");
    });
  });

  // ---------------------------------------------------------------- N6
  describe("N6: delete-class errors must not name a control that does not exist", () => {
    it("archiveClass exists in lib but no route or screen calls it", () => {
      const lib = readFileSync(join(process.cwd(), "src/lib/students.ts"), "utf8");
      expect(lib).toContain("export async function archiveClass");
      // No API route and no page references it.
      const route = readFileSync(join(process.cwd(), "src/app/api/students/classes/route.ts"), "utf8");
      expect(route).not.toContain("archiveClass");
      const classesPage = readFileSync(
        join(process.cwd(), "src/app/(app)/students/classes/page.tsx"),
        "utf8",
      );
      expect(classesPage).not.toContain("archive");
    });

    it("the fee-head and attendance blocks name no archive action", async () => {
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      // Class-specific fee head (even a deactivated one blocks: the FK
      // is RESTRICT, so the message must not promise a removal that
      // does not exist either).
      await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000, classId: base.classAId });
      await expect(deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal)).rejects.toThrow(StudentError);
      try {
        await deleteClass(db, TEST_SCHOOL_ID, base.classAId, base.principal);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(StudentError);
        expect((e as Error).message).toBe("اس کلاس کی فیس ہیڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔");
        expect((e as Error).message).not.toContain("آرکائیو");
      }
      // Attendance history: same rule, no archive pointer.
      const t2 = makeTestDb();
      const db2 = t2.db;
      const base2 = await seedBase(db2);
      const [st2] = await db2
        .insert(students)
        .values({ schoolId: TEST_SCHOOL_ID, classId: base2.classAId, name: "Att Kid", admissionDate: "2026-01-05" })
        .returning({ id: students.id });
      await db2.insert(attendance).values({
        schoolId: TEST_SCHOOL_ID,
        studentId: st2.id,
        classId: base2.classAId,
        date: "2026-01-05",
        status: "present",
      });
      // The class must hold 0 students for the check to reach the
      // attendance guard (deleteClass refuses first while students
      // are enrolled). Remove the student row directly — pg-mem does
      // not enforce FKs, so the attendance history survives, which is
      // exactly the state the guard exists for.
      await db2.delete(students).where(eq(students.id, st2.id));
      try {
        await deleteClass(db2, TEST_SCHOOL_ID, base2.classAId, base2.principal);
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(StudentError);
        expect((e as Error).message).toBe("اس کلاس کی حاضری کا ریکارڈ موجود ہے — کلاس حذف نہیں ہو سکتی۔");
        expect((e as Error).message).not.toContain("آرکائیو");
      }
    });
  });

  // ---------------------------------------------------------------- N7
  describe("N7: a backup download is read-only", () => {
    it("two dumps in a row leave live timetable data byte-identical; the dump itself is sanitised", async () => {
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      const second = await seedSecondSchool(db);
      await db.insert(timetable).values([
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Math", teacherId: second.principal.id },
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 2, subject: "Science", teacherId: base.teacher.id },
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 3, subject: "Art", teacherId: 99999 },
      ]);
      const snapshot = async () =>
        (await db.select().from(timetable).where(eq(timetable.schoolId, TEST_SCHOOL_ID)))
          .map((r) => `${r.id}:${r.subject}:${r.teacherId}`)
          .sort()
          .join("|");
      const before = await snapshot();
      const dump1 = await buildSchoolDump(db, TEST_SCHOOL_ID);
      expect(await snapshot()).toBe(before);
      const dump2 = await buildSchoolDump(db, TEST_SCHOOL_ID);
      expect(await snapshot()).toBe(before);
      // The two dumps differ only in exportedAt (and therefore the
      // signature) — the dumped TABLES must be identical.
      const tables1 = (JSON.parse(dump1.content) as { tables: unknown }).tables;
      const tables2 = (JSON.parse(dump2.content) as { tables: unknown }).tables;
      expect(tables2).toEqual(tables1);
      // The DUMP copy nulls the bad references (so it stays
      // restorable) while the live rows keep their bad teacherIds.
      const d = JSON.parse(dump2.content) as { tables: { timetable: Record<string, unknown>[] } };
      const slots = d.tables.timetable;
      expect(slots.find((s) => s.subject === "Math")!.teacherId).toBeNull();
      expect(slots.find((s) => s.subject === "Science")!.teacherId).toBe(base.teacher.id);
      expect(slots.find((s) => s.subject === "Art")!.teacherId).toBeNull();
      // The live cleanup still exists — but only as an explicit call.
      expect(await cleanupInvalidTimetableTeacherIds(db, TEST_SCHOOL_ID)).toBe(2);
      expect(await cleanupInvalidTimetableTeacherIds(db, TEST_SCHOOL_ID)).toBe(0);
      const after = await db.select().from(timetable).where(eq(timetable.schoolId, TEST_SCHOOL_ID));
      expect(after.find((s) => s.subject === "Math")!.teacherId).toBeNull();
      expect(after.find((s) => s.subject === "Science")!.teacherId).toBe(base.teacher.id);
    });
  });

  // ---------------------------------------------------------------- N8
  describe("N8: recovery is derived from ALL payroll rows", () => {
    it("re-running a legacy month does not un-mark another month's recovery (two-month scenario)", async () => {
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      const member = await createStaff(db, TEST_SCHOOL_ID, { name: "N8 Staff", salary: 30000 }, base.principal);
      await giveAdvance(db, TEST_SCHOOL_ID, { staffId: member.id, amount: 8000, date: "2026-09-01" }, base.principal);
      // Month A (v9 run): deducts 5000, marks 5000 recovered.
      await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: "2026-10", advanceDeduction: 5000 }, base.principal);
      // Month B (legacy v8 row): deducted 3000 in salary but NEVER
      // marked recovery — inserted directly, as v8 left it.
      await db.insert(payroll).values({
        schoolId: TEST_SCHOOL_ID,
        staffId: member.id,
        month: "2026-11",
        baseSalary: 30000,
        absentDeduction: 0,
        advanceDeduction: 3000,
        netPay: 27000,
      });
      const recovered = async () => {
        const [adv] = await db.select().from(advances).where(eq(advances.staffId, member.id));
        return adv.recovered;
      };
      expect(await recovered()).toBe(5000);
      // Re-run the legacy month with 0: the OLD code reversed 3000
      // out of the 5000 month A had recovered (leaving 2000). The
      // new code derives recovery from all rows: 5000 + 0 = 5000.
      await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: "2026-11", advanceDeduction: 0 }, base.principal);
      expect(await recovered()).toBe(5000);
      const rows = await db.select().from(payroll).where(eq(payroll.staffId, member.id));
      expect(rows.find((r) => r.month === "2026-10")!.advanceDeduction).toBe(5000);
      expect(rows.find((r) => r.month === "2026-11")!.advanceDeduction).toBe(0);
      // Re-running month A with a smaller deduction re-derives too.
      await runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: "2026-10", advanceDeduction: 2000 }, base.principal);
      expect(await recovered()).toBe(2000);
      // And the guard still holds: only 6000 of the 8000 advance is
      // free after month A's 2000 (other months deduct 0 now).
      await expect(
        runPayroll(db, TEST_SCHOOL_ID, { staffId: member.id, month: "2026-12", advanceDeduction: 6001 }, base.principal),
      ).rejects.toThrow();
    });
  });

  // ---------------------------------------------------------------- M9
  describe("M9: last-backup timestamp + stale warning (no fake automation)", () => {
    it("a recorded backup is returned as the last backup", async () => {
      const t = makeTestDb();
      const db = t.db;
      await seedBase(db);
      expect(await getLastBackup(db, "school", TEST_SCHOOL_ID)).toBeNull();
      await recordBackup(db, {
        scope: "school",
        schoolId: TEST_SCHOOL_ID,
        filename: "school-backup-2026-12-25.json",
        destination: "download",
        sizeBytes: 1234,
      });
      const last = await getLastBackup(db, "school", TEST_SCHOOL_ID);
      expect(last).not.toBeNull();
      expect(last!.filename).toBe("school-backup-2026-12-25.json");
      expect(last!.destination).toBe("download");
      expect(Date.now() - new Date(last!.createdAt).getTime()).toBeLessThan(60_000);
    });

    it("stale means none yet, or older than 7 days — never fresh", () => {
      expect(BACKUP_STALE_AFTER_DAYS).toBe(7);
      const now = new Date("2026-12-25T12:00:00Z");
      expect(isBackupStale(null, now)).toBe(true);
      expect(isBackupStale("2026-12-25T11:00:00Z", now)).toBe(false);
      expect(isBackupStale("2026-12-18T12:00:00Z", now)).toBe(false); // exactly 7 days
      expect(backupAgeDays("2026-12-18T12:00:00Z", now)).toBe(7);
      expect(isBackupStale("2026-12-17T12:00:00Z", now)).toBe(true); // 8 days
      expect(backupAgeDays("2026-12-17T12:00:00Z", now)).toBe(8);
      expect(isBackupStale("2026-12-26T12:00:00Z", now)).toBe(false); // future / clock skew
    });

    it("the Backup section shows the no-backup warning and the 7-day rule", () => {
      const section = readFileSync(
        join(process.cwd(), "src/app/(app)/settings/BackupSection.tsx"),
        "utf8",
      );
      expect(section).toContain("settings.noBackupYet");
      expect(section).toContain("settings.backupStaleDays");
      expect(section).toContain("> 7");
      expect(section).toContain("settings.createBackup");
      // And it says plainly that there is no automatic backup.
      expect(section).toContain("settings.noAutoBackup");
    });
  });
});
