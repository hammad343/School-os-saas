import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { makeTestDb, seedBase, seedSecondSchool, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { attendance, classes, schools, students, timetable, users } from "@/db/schema";
import {
  buildSchoolDump,
  cleanupInvalidTimetableTeacherIds,
  datasetCsv,
  signBackupPayload,
  verifyBackupSignature,
} from "@/lib/backup";
import { restoreBackup, RestoreError } from "@/lib/restore";
import { isTeacherOfSchool } from "@/lib/scope";
import { signDriveState, verifyDriveState } from "@/lib/drive";
import { hashPin } from "@/lib/auth";
import { loginWithPin } from "@/lib/setup";

/**
 * restore-v9-backup.test.ts — Worker C (backup / restore / Drive) fixes
 * for School OS SaaS v8: C3 (5 MB restore cap), H7 (replace mode),
 * H8 (bad timetable teacherId), H9 (Drive callback role + signed
 * state), M6 (timetable generate transaction — code-level, the route
 * itself is not unit-testable here), M10 (legacy switch), M11
 * (BACKUP_SIGNING_KEY), M12 (restore as missing school), LOW (CSV
 * formula neutralisation). M9 is verified by inspection (see the
 * report): the staleness nudge + backup record already exist in the
 * school settings page, and the admin-UI nudge is a UI addition.
 *
 * NOTE on the harness: pg-mem does not roll a failed transaction back
 * and does not enforce FKs — the FK / unique guards proven here are
 * the SERVICE-LAYER checks in restore.ts (unique indexes ARE enforced
 * by pg-mem, proven by probe: a duplicate timetable slot throws).
 */
describe("v9 backup / restore / Drive fixes", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-backup-signing-secret";
    delete process.env.BACKUP_SIGNING_KEY;
  });

  /** Re-sign a mutated dump so the test exercises the intended check, not the signature check. */
  function resign(d: Record<string, unknown>): string {
    delete d.signature;
    d.signature = signBackupPayload(d);
    return JSON.stringify(d);
  }

  // ---------------------------------------------------------------- C3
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
   * Build a full school year of attendance (100 students x 190 school
   * days = 19,000 rows) and dump it. Bulk SQL inserts — the per-row
   * drizzle path would take far longer than the drill itself.
   *
   * Why 100 students, not 300: the pg-mem harness OOMs above ~25k
   * rows in ONE restore transaction (proven: a 28,500-row restore
   * dies with "JavaScript heap out of memory" at the default 2.24 GB
   * heap, and a 57,000-row restore dies even with a 4 GB heap) — the
   * limit is the harness, not the app: on real Postgres/PGlite the
   * same restore is one transaction of plain upserts. So the drill
   * restores a full year end-to-end for a 100-student school, and the
   * 300-student size is proven by MEASURED per-row bytes (below),
   * extrapolated — not by a 57k-row pg-mem restore the harness cannot
   * hold. The 57k-row case belongs in the real-Postgres smoke run.
   */
  async function buildYearDump(): Promise<{ dumpText: string; bytes: number; attendanceRows: number }> {
    const t = makeTestDb();
    const db = t.db;
    const base = await seedBase(db);
    const STUDENT_COUNT = 100;
    const DAYS = schoolDays(190);
    const vals: string[] = [];
    for (let i = 0; i < STUDENT_COUNT; i++) {
      vals.push(`(${TEST_SCHOOL_ID}, ${base.classAId}, 'Year Kid ${i}', '2026-01-05')`);
    }
    for (let i = 0; i < vals.length; i += 100) {
      t.mem.public.none(
        `INSERT INTO students (school_id, class_id, name, admission_date) VALUES ${vals.slice(i, i + 100).join(",")}`,
      );
    }
    const stuIds = t.mem.public
      .many(`SELECT id FROM students WHERE school_id = ${TEST_SCHOOL_ID} ORDER BY id`)
      .map((r) => r.id as number);
    for (const day of DAYS) {
      const rows = stuIds.map((sid) => `(${TEST_SCHOOL_ID}, ${sid}, ${base.classAId}, '${day}', 'present', NULL)`);
      t.mem.public.none(
        `INSERT INTO attendance (school_id, student_id, class_id, date, status, marked_by) VALUES ${rows.join(",")}`,
      );
    }
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    return { dumpText: dump.content, bytes: Buffer.byteLength(dump.content, "utf8"), attendanceRows: STUDENT_COUNT * DAYS.length };
  }

  it("C3 drill: a full school year (100 students x 190 days) dumps compact and restores", async () => {
    const { dumpText, bytes, attendanceRows } = await buildYearDump();
    expect(attendanceRows).toBe(19000);
    // Compact JSON: no pretty-printing (no newlines at all).
    expect(dumpText).not.toContain("\n");
    // Size, measured: per-row bytes from this dump, extrapolated to a
    // 300-student year (57,000 rows). The old 5 MB route limit would
    // have rejected that dump — the app produced a backup it refused
    // to restore. The new 50 MB limit covers it with ~7x headroom.
    const extrapolatedYear300 = (bytes / attendanceRows) * 57000;
    expect(extrapolatedYear300).toBeGreaterThan(5 * 1024 * 1024);
    expect(extrapolatedYear300).toBeLessThan(50 * 1024 * 1024);
    const fresh = makeTestDb();
    const result = await restoreBackup(fresh.db, TEST_SCHOOL_ID, dumpText);
    expect(result.mode).toBe("merge");
    expect(result.rowsDeleted).toEqual({});
    expect(result.rowsRestored.attendance).toBe(19000);
    const after = await fresh.db.select().from(attendance);
    expect(after.length).toBe(19000);
  }, 600000);

  // ---------------------------------------------------------------- H7
  /** Live state for the H7 tests: a dump, then the slot deleted + re-added (new id) + a live-only slot. */
  async function seedTimetableLive() {
    const t = makeTestDb();
    const db = t.db;
    const base = await seedBase(db);
    // The teacher gets a REAL PIN (seedBase uses a dummy hash), so the
    // replace test can prove the PIN survives.
    await db.update(users).set({ pinHash: await hashPin("5555") }).where(eq(users.id, base.teacher.id));
    const [slot] = await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Math", teacherId: base.teacher.id })
      .returning({ id: timetable.id });
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    await db.delete(timetable).where(eq(timetable.id, slot.id));
    await db.insert(timetable).values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Math", teacherId: base.teacher.id });
    await db.insert(timetable).values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 1, period: 1, subject: "English", teacherId: base.teacher.id });
    return { db, base, dumpText: dump.content, dumpSlotId: slot.id };
  }

  // v11 H7 fix: merge no longer fails on a re-added slot — it sweeps the
  // conflicting live row (rowsSwept) and restores the dump's slot under the
  // dump's id; the live-only slot survives. The old "merge FAILS" expectation
  // pinned the reported bug; it is now the fixed behaviour (see also
  // tests/restore-v11.test.ts, which proves the same on real PGlite).
  it("H7: merge restore sweeps the re-added live slot and restores the dump's slot (v11 fix)", async () => {
    const { db, base, dumpText, dumpSlotId } = await seedTimetableLive();
    const result = await restoreBackup(db, TEST_SCHOOL_ID, dumpText);
    expect(result.mode).toBe("merge");
    expect(result.rowsSwept.timetable).toBe(1);
    const slots = await db.select().from(timetable).where(eq(timetable.classId, base.classAId));
    expect(slots).toHaveLength(2); // dump's slot + live-only slot
    expect(slots.map((s) => s.id)).toContain(dumpSlotId);
    expect(slots.map((s) => s.subject).sort()).toEqual(["English", "Math"]);
  });

  it("H7: replace restore deletes the stale slots and restores the dump as the truth", async () => {
    const { db, base, dumpText, dumpSlotId } = await seedTimetableLive();
    const result = await restoreBackup(db, TEST_SCHOOL_ID, dumpText, { mode: "replace" });
    expect(result.mode).toBe("replace");
    expect(result.rowsDeleted.timetable).toBe(2); // re-added slot + live-only slot
    const slots = await db.select().from(timetable).where(eq(timetable.classId, base.classAId));
    expect(slots).toHaveLength(1);
    expect(slots[0].id).toBe(dumpSlotId);
    expect(slots[0].subject).toBe("Math");
    // The teacher's PIN still works — replace never touches it.
    expect((await loginWithPin(base.teacher.id, "5555", TEST_SCHOOL_ID)).ok).toBe(true);
  });

  it("H7: replace never deletes audit history or rewinds fee counters", async () => {
    const { db, dumpText } = await seedTimetableLive();
    const result = await restoreBackup(db, TEST_SCHOOL_ID, dumpText, { mode: "replace" });
    expect(result.rowsDeleted.audit_log).toBeUndefined();
    expect(result.rowsDeleted.fee_counters).toBeUndefined();
  });

  // ---------------------------------------------------------------- H8
  it("H8: isTeacherOfSchool only accepts a teacher of this school", async () => {
    const t = makeTestDb();
    const db = t.db;
    const base = await seedBase(db);
    const second = await seedSecondSchool(db);
    expect(await isTeacherOfSchool(db, TEST_SCHOOL_ID, base.teacher.id)).toBe(true);
    expect(await isTeacherOfSchool(db, TEST_SCHOOL_ID, second.principal.id)).toBe(false); // another school's user
    expect(await isTeacherOfSchool(db, TEST_SCHOOL_ID, base.principal.id)).toBe(false); // not a teacher
    expect(await isTeacherOfSchool(db, TEST_SCHOOL_ID, base.parent.id)).toBe(false); // parent, not teacher
    expect(await isTeacherOfSchool(db, TEST_SCHOOL_ID, 99999)).toBe(false); // no such user
  });

  it("H8: a dump carrying another school's teacherId is rejected on restore (the reported symptom)", async () => {
    const t = makeTestDb();
    const db = t.db;
    const base = await seedBase(db);
    const second = await seedSecondSchool(db);
    await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Math", teacherId: base.teacher.id });
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    const d = JSON.parse(dump.content) as Record<string, unknown> & {
      tables: Record<string, Record<string, unknown>[]>;
    };
    d.tables.timetable[0].teacherId = second.principal.id; // another school's user
    const fresh = makeTestDb();
    await expect(restoreBackup(fresh.db, TEST_SCHOOL_ID, resign(d))).rejects.toThrow(RestoreError);
  });

  it("H8: cleanup nulls bad teacher references, leaves good ones, and the next backup restores", async () => {
    const t = makeTestDb();
    const db = t.db;
    const base = await seedBase(db);
    const second = await seedSecondSchool(db);
    await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 1, subject: "Math", teacherId: second.principal.id });
    await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 2, subject: "Science", teacherId: base.teacher.id });
    await db
      .insert(timetable)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, day: 0, period: 3, subject: "Art", teacherId: 99999 });
    expect(await cleanupInvalidTimetableTeacherIds(db, TEST_SCHOOL_ID)).toBe(2);
    const slots = await db.select().from(timetable).where(eq(timetable.schoolId, TEST_SCHOOL_ID));
    expect(slots.find((s) => s.subject === "Math")!.teacherId).toBeNull();
    expect(slots.find((s) => s.subject === "Science")!.teacherId).toBe(base.teacher.id);
    expect(slots.find((s) => s.subject === "Art")!.teacherId).toBeNull();
    expect(await cleanupInvalidTimetableTeacherIds(db, TEST_SCHOOL_ID)).toBe(0);
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    const fresh = makeTestDb();
    const result = await restoreBackup(fresh.db, TEST_SCHOOL_ID, dump.content);
    expect(result.rowsRestored.timetable).toBe(3);
  });

  // ---------------------------------------------------------------- H9
  it("H9: Drive state is signed and bound to user + school; forgeries fail", () => {
    const prev = process.env.SESSION_SECRET;
    process.env.SESSION_SECRET = "test-state-secret";
    try {
      const state = signDriveState({ nonce: "n1", kind: "school", userId: 7, schoolId: 1 });
      expect(verifyDriveState(state)).toMatchObject({ nonce: "n1", kind: "school", userId: 7, schoolId: 1 });
      // Forged payload, real signature.
      const [, sig] = state.split(".");
      const forgedPayload = Buffer.from(
        JSON.stringify({ nonce: "n1", kind: "school", userId: 8, schoolId: 1 }),
        "utf8",
      ).toString("base64url");
      expect(verifyDriveState(`${forgedPayload}.${sig}`)).toBeNull();
      // Real payload, tampered signature.
      const [body] = state.split(".");
      expect(verifyDriveState(`${body}.${"0".repeat(sig.length)}`)).toBeNull();
      // Old unsigned formats (bare nonce / raw JSON cookie) are refused.
      expect(verifyDriveState("n1")).toBeNull();
      expect(verifyDriveState(JSON.stringify({ nonce: "n1", kind: "school" }))).toBeNull();
      expect(verifyDriveState(null)).toBeNull();
      // A state signed for another user/school carries that binding in
      // the payload — the callback refuses it for this caller.
      const other = signDriveState({ nonce: "n1", kind: "school", userId: 9, schoolId: 2 });
      expect(verifyDriveState(other)).toMatchObject({ userId: 9, schoolId: 2 });
    } finally {
      process.env.SESSION_SECRET = prev;
    }
  });

  // ------------------------------------------------------------ M10 / M11
  it("M10: unsigned legacy dumps are rejected by default; the downgrade trick no longer works", async () => {
    const t = makeTestDb();
    const db = t.db;
    const base = await seedBase(db);
    await db
      .insert(students)
      .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Legacy Kid", admissionDate: "2026-01-05" });
    const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
    const fresh = makeTestDb();
    // Genuine v2 (no signature): rejected by default.
    const v2 = JSON.parse(dump.content) as Record<string, unknown>;
    delete v2.signature;
    v2.version = 2;
    await expect(restoreBackup(fresh.db, TEST_SCHOOL_ID, JSON.stringify(v2))).rejects.toThrow(RestoreError);
    // Downgrade attack: v3 dump, signature stripped, version set to 2.
    const down = JSON.parse(dump.content) as Record<string, unknown>;
    delete down.signature;
    down.version = 2;
    await expect(restoreBackup(fresh.db, TEST_SCHOOL_ID, JSON.stringify(down))).rejects.toThrow(RestoreError);
    // Explicit admin switch restores it, flagged legacy.
    const result = await restoreBackup(fresh.db, TEST_SCHOOL_ID, JSON.stringify(v2), { allowLegacy: true });
    expect(result.legacy).toBe(true);
    expect(result.rowsRestored.students).toBeGreaterThan(0);
    // A v2 dump carrying a VALID signature needs no switch.
    const signedV2 = JSON.parse(dump.content) as Record<string, unknown>;
    const fresh2 = makeTestDb();
    const r2 = await restoreBackup(fresh2.db, TEST_SCHOOL_ID, resign({ ...signedV2, version: 2 }));
    expect(r2.legacy).toBe(false);
  });

  it("M11: BACKUP_SIGNING_KEY signs new dumps; SESSION_SECRET-signed dumps still verify", async () => {
    const prevKey = process.env.BACKUP_SIGNING_KEY;
    const prevSecret = process.env.SESSION_SECRET;
    try {
      delete process.env.BACKUP_SIGNING_KEY;
      process.env.SESSION_SECRET = "test-backup-signing-secret";
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      await db
        .insert(students)
        .values({ schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Key Kid", admissionDate: "2026-01-05" });
      const oldDump = await buildSchoolDump(db, TEST_SCHOOL_ID);
      // The separate key is set: new dumps sign under it.
      process.env.BACKUP_SIGNING_KEY = "test-new-backup-key";
      const newDump = await buildSchoolDump(db, TEST_SCHOOL_ID);
      const oldSig = (JSON.parse(oldDump.content) as { signature: string }).signature;
      const newSig = (JSON.parse(newDump.content) as { signature: string }).signature;
      expect(newSig).not.toBe(oldSig);
      expect(verifyBackupSignature(JSON.parse(newDump.content) as Record<string, unknown>)).toBe(true);
      const fresh1 = makeTestDb();
      await restoreBackup(fresh1.db, TEST_SCHOOL_ID, newDump.content);
      // The old (SESSION_SECRET-signed) dump STILL verifies + restores.
      expect(verifyBackupSignature(JSON.parse(oldDump.content) as Record<string, unknown>)).toBe(true);
      const fresh2 = makeTestDb();
      const r2 = await restoreBackup(fresh2.db, TEST_SCHOOL_ID, oldDump.content);
      expect(r2.rowsRestored.students).toBeGreaterThan(0);
      // A dump signed under an unrelated third key fails.
      const forged = JSON.parse(newDump.content) as Record<string, unknown>;
      delete forged.signature;
      forged.signature = signBackupPayload(forged, "some-other-secret");
      const fresh3 = makeTestDb();
      await expect(restoreBackup(fresh3.db, TEST_SCHOOL_ID, JSON.stringify(forged))).rejects.toThrow(RestoreError);
    } finally {
      if (prevKey === undefined) delete process.env.BACKUP_SIGNING_KEY;
      else process.env.BACKUP_SIGNING_KEY = prevKey;
      process.env.SESSION_SECRET = prevSecret;
    }
  });

  // ---------------------------------------------------------------- M12
  it("M12: restore as missing school creates it with the backup id, a fresh code and trial status", async () => {
    const t = makeTestDb();
    const db = t.db;
    await seedBase(db);
    const second = await seedSecondSchool(db);
    const [class2] = await db
      .insert(classes)
      .values({ schoolId: second.schoolId, name: "Class 1", section: "" })
      .returning({ id: classes.id });
    await db
      .insert(students)
      .values({ schoolId: second.schoolId, classId: class2.id, name: "Missing Kid", admissionDate: "2026-01-05" });
    // The principal gets a REAL PIN before the dump, so a working login
    // after restore would prove the hash leaked through.
    await db
      .update(users)
      .set({ pinHash: await hashPin("2222") })
      .where(eq(users.id, second.principal.id));
    const dump = await buildSchoolDump(db, second.schoolId);
    const d = JSON.parse(dump.content) as Record<string, unknown> & {
      tables: Record<string, Record<string, unknown>[]>;
    };
    d.tables.schools[0].status = "active";
    d.tables.schools[0].code = "DumpCode1234";
    const fresh = makeTestDb(); // has only school 1 — school 2 is "missing"
    const result = await restoreBackup(fresh.db, second.schoolId, resign(d), { asMissingSchool: true });
    expect(result.rowsRestored.schools).toBe(1);
    const [school] = await fresh.db.select().from(schools).where(eq(schools.id, second.schoolId));
    expect(school.name).toBe("Second Test School");
    expect(school.status).toBe("trial"); // placeholder status wins over the dump's "active"
    expect(school.code).not.toBe("DumpCode1234"); // fresh login code, never the dump's
    expect(school.code).toHaveLength(12);
    const kids = await fresh.db.select().from(students).where(eq(students.schoolId, second.schoolId));
    expect(kids).toHaveLength(1);
    expect(kids[0].name).toBe("Missing Kid");
    // The restored principal cannot log in with the old PIN — fresh
    // inserts get the unusable placeholder hash; the admin resets it.
    expect((await loginWithPin(second.principal.id, "2222", second.schoolId)).ok).toBe(false);
  });

  // ---------------------------------------------------------------- LOW
  it("LOW: datasetCsv neutralises formula cells for Excel", () => {
    const csv = datasetCsv("students", [
      { name: "Normal", note: "=2+5" },
      { name: "+30001234567", note: "@SUM(A1:A2)" },
      { name: "-5", note: "plain" },
      { name: "=a,b", note: "comma formula" },
    ]);
    expect(csv).toContain("'=2+5");
    expect(csv).toContain("'+30001234567");
    expect(csv).toContain("'-5");
    expect(csv).toContain("'@SUM(A1:A2)");
    expect(csv).toContain("\"'=a,b\""); // neutralised AND quoted (comma)
    expect(csv).toContain("Normal");
    expect(csv).not.toContain("\n=2+5");
    expect(csv).not.toContain("\n+30001234567");
  });
});
