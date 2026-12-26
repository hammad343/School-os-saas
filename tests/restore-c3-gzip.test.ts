import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, sql } from "drizzle-orm";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import { getDb, type Db } from "@/db";
import { migratePGlite } from "@/db/migrate-pglite";
import * as schema from "@/db/schema";
import { attendance, students } from "@/db/schema";
import { seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import {
  backupRestoreWarning,
  buildSchoolDump,
  decodeBackupFile,
  gzipBackup,
  RESTORE_MAX_UPLOAD_BYTES,
} from "@/lib/backup";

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
 * restore-c3-gzip.test.ts — School OS SaaS v12, C3 close-out.
 *
 * Claude's v11 re-review found C3 only PARTLY fixed: backups up to
 * 29.6 MB restored fine, but a 52.1 MB backup (~440k attendance
 * rows) exported OK and then FAILED restore on the 50 MB cap — the
 * app could produce a backup it refused to restore. v12 fixes it by
 * changing the export format to gzip (a 52 MB JSON backup compresses
 * to ~5–8 MB) and excluding student ID photos from dumps. This file
 * proves both on REAL PGlite (not pg-mem):
 *
 * - the big test exports ~475,000 attendance rows (2,500 students x
 *   190 days — plain JSON well over the 50 MB cap), gzips it under
 *   the cap, and restores the .gz file through the ROUTE handler into
 *   a fresh DB with every row intact;
 * - the same plain JSON is still refused by the route (400);
 * - old plain-JSON backups still restore (backward compat);
 * - the decode + warning helpers behave at their boundaries.
 *
 * The photo-exclusion + gzipped-delivery checks are pg-mem and live
 * in tests/restore-c3-gzip-pgmem.test.ts — they MUST stay in a
 * separate file: makeTestDb() installs its pg-mem DB as the global
 * getDb() singleton (setTestDb, no way to clear it), so a file that
 * calls it can never use the route's getDb() against PGlite after.
 * The three route tests in this file share ONE target DB through the
 * getDb() singleton (the big test sets it up first; the later tests
 * merge into it) — keep the big test first.
 *
 * Memory: heapUsed is logged after the big export and after the big
 * restore, so the run itself is the memory evidence (Claude's test
 * server peaked ~1.1 GB during a large restore — this run should stay
 * far below that on the chunked inserts + the decompressed guard;
 * v14 re-sized that guard to 75 MB by RSS measurement — see the v14
 * APPLIED.md).
 */
describe("v12 C3 close-out — gzip export + restore (real PGlite)", () => {
  const dirs: string[] = [];
  const clients: PGlite[] = [];
  /**
   * Test DBs live under the project (NOT os.tmpdir()): /tmp on this
   * VM is a 512 MB tmpfs, and a 475k-row source DB + a 475k-row
   * restore target + WAL need ~400 MB — the run died with "No space
   * left on device" in /tmp. This dir is test scratch: delete it
   * after a run; it is excluded from deploys (see APPLIED.md) and
   * must never be zipped or pushed.
   */
  const TEST_TMP_ROOT = join(process.cwd(), ".tmp-pglite-c3");

  beforeAll(() => {
    process.env.SESSION_SECRET = "test-backup-signing-secret";
    delete process.env.BACKUP_SIGNING_KEY;
    delete process.env.DATABASE_URL;
    mkdirSync(TEST_TMP_ROOT, { recursive: true });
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
    const dir = mkdtempSync(join(TEST_TMP_ROOT, "school-restore-c3-"));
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

  function heapMb(): string {
    return (process.memoryUsage().heapUsed / 1048576).toFixed(1);
  }

  // ------------------------------------------------------- decode helper
  describe("decodeBackupFile", () => {
    it("plain JSON passes through unchanged", () => {
      const text = '{"app":"school-os-saas","version":3}';
      expect(decodeBackupFile(Buffer.from(text, "utf8"))).toBe(text);
    });

    it("a gzipped file decompresses to the original text", () => {
      // Long enough for gzip to actually shrink it (a 36-byte string
      // gzips LARGER than the input — header + footer dominate).
      const text = JSON.stringify({ app: "school-os-saas", version: 3, rows: Array.from({ length: 200 }, (_, i) => ({ id: i, name: "Student", status: "present" })) });
      const gz = gzipBackup(text);
      expect(gz.length).toBeLessThan(text.length);
      expect(decodeBackupFile(gz)).toBe(text);
    });

    it("corrupt gzip throws a readable error", () => {
      const bad = Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.from("not-gzip-at-all")]);
      expect(() => decodeBackupFile(bad)).toThrow(/خراب/);
    });

    it("the decompressed-size guard fires (small injected limit)", () => {
      const text = "x".repeat(1000);
      const gz = gzipBackup(text);
      expect(() => decodeBackupFile(gz, 100)).toThrow(/بہت بڑا/);
      // And the same file is fine under the real guard.
      expect(decodeBackupFile(gz)).toBe(text);
    });
  });

  // ------------------------------------------------------ warning helper
  describe("backupRestoreWarning", () => {
    it("null for a small backup", () => {
      expect(backupRestoreWarning(1024, 4096)).toBeNull();
    });

    it("near-limit when the gzipped file passes 40 MB", () => {
      // v14: the raw JSON must stay under the 60 MB very-large warn
      // threshold for this to be near-limit rather than very-large.
      expect(backupRestoreWarning(41 * 1024 * 1024, 50 * 1024 * 1024)).toBe("size-near-limit");
    });

    it("very-large wins when the raw JSON passes 60 MB", () => {
      expect(backupRestoreWarning(45 * 1024 * 1024, 61 * 1024 * 1024)).toBe("size-very-large");
      expect(backupRestoreWarning(1024, 61 * 1024 * 1024)).toBe("size-very-large");
    });

    it("exactly at the thresholds is not a warning", () => {
      expect(backupRestoreWarning(40 * 1024 * 1024, 60 * 1024 * 1024)).toBeNull();
    });
  });

  // ------------------------------------------------------- the big test
  // The big test's dump, shared with the over-cap refusal test below
  // (rebuilding 475k rows a second time would double the suite cost
  // for no new information — the refusal check only needs the file).
  let bigDumpText = "";

  it("C3 close-out: a ~475k-row backup exports over the 50 MB cap as JSON, gzips under it, and restores through the ROUTE", async () => {
    // Source: 2,500 students x 190 days = 475,000 attendance rows.
    const src = await makePGliteDb();
    const base = await seedBase(src.db);
    await seedYear(src, base.classAId, 2500);
    const dump = await buildSchoolDump(src.db, TEST_SCHOOL_ID);
    bigDumpText = dump.content;
    const jsonBytes = Buffer.byteLength(dump.content, "utf8");
    const gzipped = gzipBackup(dump.content);
    console.log(`C3 big test: JSON ${(jsonBytes / 1048576).toFixed(1)} MB → gzip ${(gzipped.length / 1048576).toFixed(2)} MB, heap after export ${heapMb()} MB`);
    // The old format would have been refused by the route's own cap.
    expect(jsonBytes).toBeGreaterThan(RESTORE_MAX_UPLOAD_BYTES);
    // The new format is far under it.
    expect(gzipped.length).toBeLessThan(RESTORE_MAX_UPLOAD_BYTES);
    expect(gzipped.length).toBeLessThan(jsonBytes / 4);

    // Target DB: the route's own getDb() — migrate + seed school 1 on
    // it first, then the handler restores into that same instance.
    // (This dir is NOT cleaned up: getDb() keeps its PGlite client
    // open for the life of the worker, so the dir must stay on disk.)
    const routeDir = mkdtempSync(join(TEST_TMP_ROOT, "school-restore-c3-route-"));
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
    form.set("file", new File([gzipped as unknown as BlobPart], "school-backup-2026-12-26.json.gz", { type: "application/gzip" }));
    const res = await restorePost(
      new Request("http://localhost/api/backup/restore", { method: "POST", body: form }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.rowsRestored).toMatchObject({ attendance: 475000, students: 2500 });
    expect(await countRows(targetDb, attendance)).toBe(475000);
    expect(await countRows(targetDb, students)).toBe(2500);
    console.log(`C3 big test: restore done, heap after restore ${heapMb()} MB`);
  }, 600000);

  it("C3 route: the same plain JSON over 50 MB is still refused (400)", async () => {
    // Uses the big test's dump (same file, same size — the route must
    // refuse it; gzip is the fix). The big test runs first in this
    // file, so the dump is built by the time this test runs.
    expect(bigDumpText.length).toBeGreaterThan(0);
    const jsonBytes = Buffer.byteLength(bigDumpText, "utf8");
    expect(jsonBytes).toBeGreaterThan(RESTORE_MAX_UPLOAD_BYTES);
    const form = new FormData();
    form.set("schoolId", String(TEST_SCHOOL_ID));
    form.set("file", new File([bigDumpText], "school-backup-2026-12-26.json", { type: "application/json" }));
    const res = await restorePost(
      new Request("http://localhost/api/backup/restore", { method: "POST", body: form }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.error).toContain("50 MB");
  }, 600000);

  it("C3 route: a small plain-JSON backup still restores (backward compat)", async () => {
    // Runs after the big test on the SAME route target (getDb() is a
    // singleton — see the file header). The small dump's seedBase rows
    // already exist there from the big restore, so the dump carries
    // one distinctive student with an explicit high id that cannot
    // collide with the big test's ids: that row must restore, and it
    // must be findable in the target afterwards.
    const src = await makePGliteDb();
    const base = await seedBase(src.db);
    await src.db.insert(students).values({
      id: 900000,
      schoolId: TEST_SCHOOL_ID,
      classId: base.classAId,
      name: "Compat Kid",
      admissionDate: "2026-01-05",
    });
    const dump = await buildSchoolDump(src.db, TEST_SCHOOL_ID);
    expect(Buffer.byteLength(dump.content, "utf8")).toBeLessThan(RESTORE_MAX_UPLOAD_BYTES);
    const form = new FormData();
    form.set("schoolId", String(TEST_SCHOOL_ID));
    form.set("file", new File([dump.content], "school-backup-2026-12-26.json", { type: "application/json" }));
    const res = await restorePost(
      new Request("http://localhost/api/backup/restore", { method: "POST", body: form }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect((body.rowsRestored as Record<string, number>).students).toBeGreaterThan(0);
    const targetDb = getDb();
    const found = await targetDb.select().from(students).where(eq(students.id, 900000));
    expect(found).toHaveLength(1);
    expect(found[0].name).toBe("Compat Kid");
  }, 300000);
});
