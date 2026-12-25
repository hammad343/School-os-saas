import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, sql } from "drizzle-orm";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import { getDb, type Db } from "@/db";
import { migratePGlite } from "@/db/migrate-pglite";
import * as schema from "@/db/schema";
import {
  attendance,
  examSubjects,
  exams,
  feeBills,
  feePayments,
  marks,
  students,
  timetable,
  users,
} from "@/db/schema";
import { seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { buildSchoolDump } from "@/lib/backup";
import { restoreBackup, RestoreError } from "@/lib/restore";
import { createFeeHead, generateBills, payBill } from "@/lib/fees";
import { currentMonthForSchool } from "@/lib/dates";
import { hashPin } from "@/lib/auth";

// The restore route is tested with the session layer stubbed (the
// worker-d pattern): requireAdmin returns a fake super-admin, so the
// route's own body handling + restore call are what is exercised — no
// cookies, no Next.js request context.
vi.mock("@/lib/admin-auth", async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown>;
  return {
    ...orig,
    requireAdmin: vi.fn(async () => ({ id: 1, name: "Super Admin", email: "admin@test.local" })),
    getCurrentAdmin: vi.fn(async () => ({ id: 1, name: "Super Admin", email: "admin@test.local" })),
  };
});

import { POST as restorePost } from "@/app/api/backup/restore/route";

/**
 * restore-v11.test.ts — School OS SaaS v11 restore cluster (C3, N3, H7).
 *
 * Everything here runs on REAL PGlite (real Postgres), not the pg-mem
 * harness: pg-mem does not enforce FKs, does not roll transactions
 * back, and OOMs above ~25k rows in one restore transaction — so none
 * of these bugs can even be seen there. Each test opens its own
 * PGlite dir (migrated with the real migrator) and closes it after.
 *
 * - C3: a full year of attendance (~70,000 rows) restores in both
 *   modes, and the route handler itself accepts a >10 MB backup file.
 *   The live HTTP check above 10 MB still needs the middleware
 *   matcher exclusion (the coordinator's change — see the route's
 *   header comment); the handler cannot be reached over HTTP here.
 * - N3: "replace" deletes children first (reverse BACKUP_TABLES
 *   order), so a new admission with a bill + attendance no longer
 *   fails on the v9 RESTRICT rules.
 * - H7: "merge" sweeps live rows re-added after the backup (same
 *   natural key, new id) for timetable slots and every other table
 *   with that pattern — and refuses cleanly when a live row still
 *   references the conflicting row (use replace instead).
 */
describe("v11 restore cluster (C3, N3, H7) — real PGlite", () => {
  const dirs: string[] = [];
  const clients: PGlite[] = [];

  beforeAll(() => {
    process.env.SESSION_SECRET = "test-backup-signing-secret";
    delete process.env.BACKUP_SIGNING_KEY;
    delete process.env.DATABASE_URL;
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      await client.close().catch(() => undefined);
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  interface PGliteHandle {
    dir: string;
    client: PGlite;
    db: Db;
  }

  /** Fresh migrated PGlite DB with school 1 seeded (the pg-mem
   * harness seeds it in makeTestDb; PGlite starts empty). */
  async function makePGliteDb(): Promise<PGliteHandle> {
    const dir = mkdtempSync(join(tmpdir(), "school-restore-v11-"));
    dirs.push(dir);
    process.env.PGLITE_DIR = dir;
    await migratePGlite();
    const client = new PGlite(dir);
    await client.waitReady;
    clients.push(client);
    const db = drizzle(client, { schema }) as unknown as Db;
    await db.insert(schema.schools).values({
      name: "Test School",
      city: "Multan",
      principalName: "Test Principal",
      code: "TestCode1234",
      status: "trial",
    });
    return { dir, client, db };
  }

  async function countRows(db: Db, table: AnyPgTable): Promise<number> {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(table as never);
    return (row as { n: number }).n;
  }

  /** Weekdays (Mon–Fri) from 2026-01-05 (a Monday). */
  function schoolDays(count: number): string[] {
    const out: string[] = [];
    const d = new Date("2026-01-05T00:00:00Z");
    while (out.length < count) {
      const wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10));
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  }

  /**
   * Bulk-seed a full school year of attendance: `studentCount`
   * students x 190 weekdays, in two statements (generate_series).
   * Returns the student ids.
   */
  async function seedYear(h: PGliteHandle, classId: number, studentCount: number): Promise<number[]> {
    const days = schoolDays(190);
    const before = await countRows(h.db, attendance);
    const res = await h.client.query<{ id: number }>(
      `INSERT INTO students (school_id, class_id, name, admission_date) ` +
        `SELECT 1, ${classId}, 'Year Kid ' || g, '2026-01-05' FROM generate_series(0, ${studentCount - 1}) AS g RETURNING id`,
    );
    const stuIds = res.rows.map((r) => r.id);
    expect(stuIds).toHaveLength(studentCount);
    await h.client.query(
      `INSERT INTO attendance (school_id, student_id, class_id, date, status, marked_by) ` +
        `SELECT 1, s.id, ${classId}, d::date, 'present', NULL ` +
        `FROM students s, generate_series('${days[0]}'::date, '${days[days.length - 1]}'::date, interval '1 day') AS d ` +
        `WHERE s.id IN (${stuIds.join(",")}) AND extract(isodow from d) BETWEEN 1 AND 5`,
    );
    expect(await countRows(h.db, attendance)).toBe(before + studentCount * 190);
    return stuIds;
  }

  // ---------------------------------------------------------------- C3
  it("C3 drill: a full year (~70,000 attendance rows) merges into a fresh DB, then merges again over live data", async () => {
    const src = await makePGliteDb();
    const base = await seedBase(src.db);
    await seedYear(src, base.classAId, 368); // 368 x 190 = 69,920 rows
    const dump = await buildSchoolDump(src.db, TEST_SCHOOL_ID);
    const bytes = Buffer.byteLength(dump.content, "utf8");
    // The old 5 MB route cap would have refused a dump the app itself produced.
    expect(bytes).toBeGreaterThan(5 * 1024 * 1024);

    const fresh = await makePGliteDb();
    const r1 = await restoreBackup(fresh.db, TEST_SCHOOL_ID, dump.content);
    expect(r1.mode).toBe("merge");
    expect(r1.rowsRestored.attendance).toBe(69920);
    expect(await countRows(fresh.db, attendance)).toBe(69920);
    expect(await countRows(fresh.db, students)).toBe(368);

    // Merge AGAIN over the live 70k rows: the same chunked upserts
    // over live data must stay an upsert, not a duplicate.
    const r2 = await restoreBackup(fresh.db, TEST_SCHOOL_ID, dump.content);
    expect(r2.rowsRestored.attendance).toBe(69920);
    expect(await countRows(fresh.db, attendance)).toBe(69920);
    expect(await countRows(fresh.db, students)).toBe(368);
  }, 600000);

  it("C3 drill: replace over live data deletes ~5,700 stale attendance rows in chunks and restores the dump", async () => {
    const src = await makePGliteDb();
    const base = await seedBase(src.db);
    await seedYear(src, base.classAId, 368); // 69,920 rows
    const dump = await buildSchoolDump(src.db, TEST_SCHOOL_ID);

    // Live state = the dump's rows PLUS 30 extra students x 190 days.
    const live = await makePGliteDb();
    await restoreBackup(live.db, TEST_SCHOOL_ID, dump.content);
    const [liveClass] = await live.db.select({ id: schema.classes.id }).from(schema.classes).where(eq(schema.classes.schoolId, TEST_SCHOOL_ID)).limit(1);
    await seedYear(live, liveClass.id, 30); // +5,700 attendance rows
    expect(await countRows(live.db, attendance)).toBe(69920 + 5700);
    expect(await countRows(live.db, students)).toBe(368 + 30);

    const r = await restoreBackup(live.db, TEST_SCHOOL_ID, dump.content, { mode: "replace" });
    expect(r.mode).toBe("replace");
    expect(r.rowsDeleted.attendance).toBe(5700);
    expect(r.rowsDeleted.students).toBe(30);
    expect(await countRows(live.db, attendance)).toBe(69920);
    expect(await countRows(live.db, students)).toBe(368);
  }, 600000);

  // ------------------------------------------------------- N3 + H7 live
  interface LiveAfterBackup {
    h: PGliteHandle;
    db: Db;
    base: Awaited<ReturnType<typeof seedBase>>;
    dumpText: string;
    month: string;
    dumpSlotId: number;
    readdedSlotId: number;
    kidId: number;
    newKidId: number;
    billId: number;
    newBillId: number;
    teacherPinHash: string;
  }

  /**
   * Live state for the N3/H7 tests: a dump, then rows added AFTER it —
   * a new admission with a bill + attendance, a timetable slot deleted
   * + re-added (new id, same class/day/period), and a live-only slot.
   */
  async function seedLiveAfterBackup(): Promise<LiveAfterBackup> {
    const h = await makePGliteDb();
    const db = h.db;
    const base = await seedBase(db);
    // The teacher gets a REAL PIN (seedBase uses a dummy hash), so the
    // tests can prove the PIN survives both modes.
    await db.update(users).set({ pinHash: await hashPin("5555") }).where(eq(users.id, base.teacher.id));
    const [teacherBefore] = await db.select().from(users).where(eq(users.id, base.teacher.id));
    const month = await currentMonthForSchool(db, TEST_SCHOOL_ID);
    const day = `${month}-01`;
    const [kid] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Backup Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await generateBills(db, TEST_SCHOOL_ID, { month }, base.principal);
    const [bill] = await db.select().from(feeBills).where(eq(feeBills.studentId, kid.id));
    await payBill(db, TEST_SCHOOL_ID, bill.id, { amount: 1000, method: "cash" }, base.accountant);
    await db
      .insert(attendance)
      .values({ schoolId: TEST_SCHOOL_ID, studentId: kid.id, classId: base.classAId, date: day, status: "present", markedBy: null });
    const [slot] = await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Math", teacherId: base.teacher.id })
      .returning({ id: timetable.id });
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    // --- rows added AFTER the backup ---
    const [newKid] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "After Backup Kid", admissionDate: "2026-12-02" })
      .returning({ id: students.id });
    await generateBills(db, TEST_SCHOOL_ID, { month }, base.principal); // bills only the new kid
    const [newBill] = await db.select().from(feeBills).where(eq(feeBills.studentId, newKid.id));
    await db
      .insert(attendance)
      .values({ schoolId: TEST_SCHOOL_ID, studentId: newKid.id, classId: base.classAId, date: day, status: "present", markedBy: null });
    await db.delete(timetable).where(eq(timetable.id, slot.id));
    const [readded] = await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Math", teacherId: base.teacher.id })
      .returning({ id: timetable.id });
    await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 1, period: 1, subject: "English", teacherId: base.teacher.id });
    return {
      h,
      db,
      base,
      dumpText: dump.content,
      month,
      dumpSlotId: slot.id,
      readdedSlotId: readded.id,
      kidId: kid.id,
      newKidId: newKid.id,
      billId: bill.id,
      newBillId: newBill.id,
      teacherPinHash: teacherBefore.pinHash,
    };
  }

  it("N3 + H7: merge over live data succeeds — post-backup rows survive, the re-added slot is the dump's again", async () => {
    const s = await seedLiveAfterBackup();
    const result = await restoreBackup(s.db, TEST_SCHOOL_ID, s.dumpText);
    expect(result.mode).toBe("merge");
    expect(result.rowsDeleted).toEqual({});
    expect(result.rowsSwept.timetable).toBe(1); // the re-added slot
    // The re-added slot is gone; the dump's slot id is back; the
    // live-only slot survives (merge keeps rows the dump never had).
    const slots = await s.db.select().from(timetable).where(eq(timetable.classId, s.base.classAId));
    expect(slots).toHaveLength(2);
    expect(slots.find((x) => x.subject === "Math")!.id).toBe(s.dumpSlotId);
    expect(slots.find((x) => x.subject === "English")).toBeDefined();
    // The post-backup admission + bill + attendance SURVIVE merge.
    expect(await s.db.select().from(students).where(eq(students.id, s.newKidId))).toHaveLength(1);
    expect(await s.db.select().from(feeBills).where(eq(feeBills.id, s.newBillId))).toHaveLength(1);
    expect(await s.db.select().from(attendance).where(eq(attendance.studentId, s.newKidId))).toHaveLength(1);
    // The pre-backup bill + payment are intact (amounts, not just rows).
    const [billAfter] = await s.db.select().from(feeBills).where(eq(feeBills.id, s.billId));
    expect(billAfter.amountPaid).toBe(1000);
    expect(await s.db.select().from(feePayments).where(eq(feePayments.billId, s.billId))).toHaveLength(1);
    // The teacher's PIN hash is untouched.
    const [teacherAfter] = await s.db.select().from(users).where(eq(users.id, s.base.teacher.id));
    expect(teacherAfter.pinHash).toBe(s.teacherPinHash);
  }, 300000);

  it("N3 + H7: replace over the same live data succeeds — the dump becomes the truth, PIN survives", async () => {
    const s = await seedLiveAfterBackup();
    const result = await restoreBackup(s.db, TEST_SCHOOL_ID, s.dumpText, { mode: "replace" });
    expect(result.mode).toBe("replace");
    // Post-backup rows are GONE (the dump is the truth).
    expect(await s.db.select().from(students).where(eq(students.id, s.newKidId))).toHaveLength(0);
    expect(await s.db.select().from(feeBills).where(eq(feeBills.id, s.newBillId))).toHaveLength(0);
    expect(await s.db.select().from(attendance).where(eq(attendance.studentId, s.newKidId))).toHaveLength(0);
    // Slots are exactly the dump's.
    const slots = await s.db.select().from(timetable).where(eq(timetable.classId, s.base.classAId));
    expect(slots).toHaveLength(1);
    expect(slots[0].id).toBe(s.dumpSlotId);
    expect(slots[0].subject).toBe("Math");
    // The stale deletes are counted per table (children first, so no
    // RESTRICT failure from the new admission's bill + attendance).
    expect(result.rowsDeleted.students).toBe(1);
    expect(result.rowsDeleted.fee_bills).toBe(1);
    expect(result.rowsDeleted.attendance).toBe(1);
    expect(result.rowsDeleted.timetable).toBe(2);
    // Audit history and fee counters are never deleted or rewound.
    expect(result.rowsDeleted.audit_log).toBeUndefined();
    expect(result.rowsDeleted.fee_counters).toBeUndefined();
    // The pre-backup bill + payment are intact.
    const [billAfter] = await s.db.select().from(feeBills).where(eq(feeBills.id, s.billId));
    expect(billAfter.amountPaid).toBe(1000);
    expect(await s.db.select().from(feePayments).where(eq(feePayments.billId, s.billId))).toHaveLength(1);
    // The teacher's PIN hash is untouched.
    const [teacherAfter] = await s.db.select().from(users).where(eq(users.id, s.base.teacher.id));
    expect(teacherAfter.pinHash).toBe(s.teacherPinHash);
  }, 300000);

  // ------------------------------------------------------- H7 other keys
  it("H7 merge: re-added attendance + marks rows (same natural key, new id) restore to the dump's rows", async () => {
    const h = await makePGliteDb();
    const db = h.db;
    const base = await seedBase(db);
    const month = await currentMonthForSchool(db, TEST_SCHOOL_ID);
    const day = `${month}-01`;
    const [kid] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Marks Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    const [att] = await db
      .insert(attendance)
      .values({ schoolId: TEST_SCHOOL_ID, studentId: kid.id, classId: base.classAId, date: day, status: "present", markedBy: null })
      .returning({ id: attendance.id });
    const [exam] = await db
      .insert(exams)
      .values({ schoolId: TEST_SCHOOL_ID, name: "Midterm", classId: base.classAId, date: day })
      .returning({ id: exams.id });
    const [subject] = await db
      .insert(examSubjects)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, name: "Math", totalMarks: 100 })
      .returning({ id: examSubjects.id });
    const [mark] = await db
      .insert(marks)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, subjectId: subject.id, studentId: kid.id, obtained: 85 })
      .returning({ id: marks.id });
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    // Both rows deleted + re-added after the backup (new ids, changed values).
    await db.delete(attendance).where(eq(attendance.id, att.id));
    await db
      .insert(attendance)
      .values({ schoolId: TEST_SCHOOL_ID, studentId: kid.id, classId: base.classAId, date: day, status: "absent", markedBy: null });
    await db.delete(marks).where(eq(marks.id, mark.id));
    await db
      .insert(marks)
      .values({ schoolId: TEST_SCHOOL_ID, examId: exam.id, subjectId: subject.id, studentId: kid.id, obtained: 40 });
    const result = await restoreBackup(db, TEST_SCHOOL_ID, dump.content);
    expect(result.mode).toBe("merge");
    expect(result.rowsSwept.attendance).toBe(1);
    expect(result.rowsSwept.marks).toBe(1);
    const [attAfter] = await db.select().from(attendance).where(eq(attendance.studentId, kid.id));
    expect(attAfter.id).toBe(att.id);
    expect(attAfter.status).toBe("present"); // the dump's value wins
    const [markAfter] = await db.select().from(marks).where(eq(marks.studentId, kid.id));
    expect(markAfter.id).toBe(mark.id);
    expect(markAfter.obtained).toBe(85);
  }, 300000);

  it("H7 guard: a conflicting live bill WITH a live payment fails merge cleanly — replace is the answer", async () => {
    const h = await makePGliteDb();
    const db = h.db;
    const base = await seedBase(db);
    const month = await currentMonthForSchool(db, TEST_SCHOOL_ID);
    const [kid] = await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Guard Kid", admissionDate: "2026-01-05" })
      .returning({ id: students.id });
    await createFeeHead(db, TEST_SCHOOL_ID, { name: "Tuition", amount: 3000 });
    await generateBills(db, TEST_SCHOOL_ID, { month }, base.principal);
    const [oldBill] = await db.select().from(feeBills).where(eq(feeBills.studentId, kid.id));
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    // After the backup: the bill is voided and re-generated for the
    // same student+month (new id), then paid — the live bill now owns
    // a live payment, so merge cannot sweep it away.
    await db
      .update(feeBills)
      .set({ voidedAt: new Date(), voidReason: "test void" })
      .where(eq(feeBills.id, oldBill.id));
    await generateBills(db, TEST_SCHOOL_ID, { month }, base.principal);
    const kidBills = await db.select().from(feeBills).where(eq(feeBills.studentId, kid.id));
    expect(kidBills).toHaveLength(2);
    const readdedBill = kidBills.find((b) => b.voidedAt === null)!;
    expect(readdedBill.id).not.toBe(oldBill.id);
    await payBill(db, TEST_SCHOOL_ID, readdedBill.id, { amount: 500, method: "cash" }, base.accountant);
    // Merge must FAIL with a clear error — and lose nothing.
    await expect(restoreBackup(db, TEST_SCHOOL_ID, dump.content)).rejects.toThrow(RestoreError);
    await expect(restoreBackup(db, TEST_SCHOOL_ID, dump.content)).rejects.toThrow(/replace/);
    expect(await db.select().from(feeBills).where(eq(feeBills.id, readdedBill.id))).toHaveLength(1);
    expect(await db.select().from(feePayments).where(eq(feePayments.billId, readdedBill.id))).toHaveLength(1);
    const [oldBillAfter] = await db.select().from(feeBills).where(eq(feeBills.id, oldBill.id));
    expect(oldBillAfter.voidedAt).not.toBeNull(); // still voided — nothing was half-restored
    // Replace handles it: children first, then the dump is the truth.
    const replaced = await restoreBackup(db, TEST_SCHOOL_ID, dump.content, { mode: "replace" });
    expect(replaced.mode).toBe("replace");
    expect(await db.select().from(feeBills).where(eq(feeBills.id, readdedBill.id))).toHaveLength(0);
    expect(await db.select().from(feePayments).where(eq(feePayments.billId, readdedBill.id))).toHaveLength(0);
    const [restoredBill] = await db.select().from(feeBills).where(eq(feeBills.id, oldBill.id));
    expect(restoredBill.voidedAt).toBeNull(); // the dump's un-voided bill is back
  }, 300000);

  // ------------------------------------------------------- C3 route (a)
  it("C3 route: an over-cap Content-Length is rejected before parsing", async () => {
    const res = await restorePost(
      new Request("http://localhost/api/backup/restore", {
        method: "POST",
        headers: { "content-length": String(60 * 1024 * 1024) },
        body: "tiny",
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toBe("بیک اپ فائل بہت بڑی ہے (زیادہ سے زیادہ 50 MB)۔");
  });

  it("C3 route: a >10 MB backup file posts to the restore route handler directly", async () => {
    // Source DB: 700 students x 190 days = 133,000 attendance rows.
    const src = await makePGliteDb();
    const base = await seedBase(src.db);
    await seedYear(src, base.classAId, 700);
    const dump = await buildSchoolDump(src.db, TEST_SCHOOL_ID);
    const bytes = Buffer.byteLength(dump.content, "utf8");
    expect(bytes).toBeGreaterThan(10 * 1024 * 1024);
    expect(bytes).toBeLessThan(50 * 1024 * 1024);

    // Target DB: the route's own getDb() — migrate + seed school 1 on
    // it first, then the handler restores into that same instance.
    // (This dir is NOT cleaned up: getDb() keeps its PGlite client
    // open for the life of the worker, so the dir must stay on disk.)
    const routeDir = mkdtempSync(join(tmpdir(), "school-restore-v11-route-"));
    process.env.PGLITE_DIR = routeDir;
    await migratePGlite();
    const targetDb = getDb();
    await targetDb.insert(schema.schools).values({
      name: "Test School",
      city: "Multan",
      principalName: "Test Principal",
      code: "TestCode1234",
      status: "trial",
    });
    const form = new FormData();
    form.set("schoolId", String(TEST_SCHOOL_ID));
    form.set("file", new File([dump.content], "backup.json", { type: "application/json" }));
    const res = await restorePost(
      new Request("http://localhost/api/backup/restore", { method: "POST", body: form }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.rowsRestored).toMatchObject({ attendance: 133000, students: 700 });
    expect(await countRows(targetDb, attendance)).toBe(133000);
    expect(await countRows(targetDb, students)).toBe(700);
    // NOTE: this proves the ROUTE handler accepts a >10 MB body. The
    // live HTTP check above 10 MB still needs the middleware matcher
    // exclusion (the coordinator's change — the matcher must skip
    // /api/backup/restore, see the route's header comment), because
    // Next cuts the body before the handler runs while the route stays
    // in the matcher.
  }, 600000);
});
