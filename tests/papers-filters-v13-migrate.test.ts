import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { migratePGlite, pgliteDir } from "@/db/migrate-pglite";
import { MIGRATION_STATEMENTS } from "@/db/migration-sql";

/**
 * papers-filters-v13-migrate.test.ts — School OS SaaS v13, migration
 * 0007 (question_bank.class_id) on REAL PGlite.
 *
 * Lives in a SEPARATE file from papers-filters-v13.test.ts on purpose:
 * makeTestDb() installs its pg-mem DB as the global getDb() singleton,
 * so a file that calls it can never use the PGlite migrator cleanly
 * afterwards. This file never touches makeTestDb.
 *
 * - fresh boot applies all 8 migrations (0000–0007) and records all 8
 *   versions; a second boot is a no-op;
 * - a v12-state DB (0000–0006 applied raw, one question row, no
 *   class_id column) upgrades on boot: 0000–0006 version rows are
 *   backfilled (legacy probe + end-marker), 0007 applies, the row
 *   survives with class_id NULL, the FK + index exist, and a second
 *   boot changes nothing.
 */
async function appliedVersions(client: PGlite): Promise<string[]> {
  const res = await client.query<{ version: string }>(
    "SELECT version FROM schema_migrations ORDER BY version",
  );
  return res.rows.map((r) => r.version);
}

async function columnExists(client: PGlite, table: string, column: string): Promise<boolean> {
  const res = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2",
    [table, column],
  );
  return ((res.rows[0] as { n: number } | undefined)?.n ?? 0) > 0;
}

async function constraintExists(client: PGlite, name: string): Promise<boolean> {
  const res = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_constraint WHERE conname = $1",
    [name],
  );
  return ((res.rows[0] as { n: number } | undefined)?.n ?? 0) > 0;
}

/** Apply raw migration statements (no version rows) — simulates a boot. */
async function applyRaw(client: PGlite, from: number, to: number): Promise<void> {
  for (const stmt of MIGRATION_STATEMENTS.slice(from, to)) {
    try {
      await client.query(stmt);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/already exists/i.test(message)) continue;
      throw err;
    }
  }
}

describe("v13 migration 0007 — question_bank.class_id (real PGlite)", () => {
  let dirs: string[] = [];
  let oldPgliteDir: string | undefined;
  let oldDatabaseUrl: string | undefined;

  beforeEach(() => {
    oldPgliteDir = process.env.PGLITE_DIR;
    oldDatabaseUrl = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
  });

  afterEach(async () => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    dirs = [];
    if (oldPgliteDir === undefined) delete process.env.PGLITE_DIR;
    else process.env.PGLITE_DIR = oldPgliteDir;
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
  });

  function freshDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "school-migrate-v13-"));
    dirs.push(dir);
    process.env.PGLITE_DIR = dir;
    expect(pgliteDir()).toBe(dir);
    return dir;
  }

  async function openDir(dir: string): Promise<PGlite> {
    const client = new PGlite(dir);
    await client.waitReady;
    return client;
  }

  it("fresh boot applies all 8 migrations and records all 8 versions; second boot is a no-op", async () => {
    const dir = freshDir();
    await migratePGlite();
    const client = await openDir(dir);
    try {
      expect(await columnExists(client, "question_bank", "class_id")).toBe(true);
      expect(await constraintExists(client, "question_bank_class_id_classes_id_fk")).toBe(true);
      expect(await appliedVersions(client)).toEqual([
        "0000",
        "0001",
        "0002",
        "0003",
        "0004",
        "0005",
        "0006",
        "0007",
      ]);
    } finally {
      await client.close();
    }
    await migratePGlite();
    const again = await openDir(dir);
    try {
      expect(await appliedVersions(again)).toEqual([
        "0000",
        "0001",
        "0002",
        "0003",
        "0004",
        "0005",
        "0006",
        "0007",
      ]);
    } finally {
      await again.close();
    }
  });

  it("a v12-state DB upgrades on boot: the old question survives with class_id NULL", async () => {
    const dir = freshDir();
    // Build v12 state: migrations 0000–0006 raw (statements 0..285),
    // no version rows — the way a live DB looks before this deploy.
    const boot = await openDir(dir);
    try {
      await applyRaw(boot, 0, 285);
      // A school + a pre-v13 question (no class_id column yet).
      await boot.query(
        `INSERT INTO schools (name, city, principal_name, code, status) VALUES ('Test School', 'Multan', 'Principal', 'TestCode1234', 'trial')`,
      );
      await boot.query(
        `INSERT INTO question_bank (school_id, subject, chapter, type, marks, difficulty, question_text, answer_key) VALUES (1, 'Maths', 'Ch6', 'mcq', 5, 'medium', 'Old Q', '')`,
      );
    } finally {
      await boot.close();
    }
    // First boot with the v13 code: 0000–0006 version rows backfill
    // (legacy probe + end-marker), 0007 applies.
    await migratePGlite();
    const client = await openDir(dir);
    try {
      expect(await appliedVersions(client)).toEqual([
        "0000",
        "0001",
        "0002",
        "0003",
        "0004",
        "0005",
        "0006",
        "0007",
      ]);
      const rows = await client.query<{ question_text: string; class_id: number | null }>(
        "SELECT question_text, class_id FROM question_bank",
      );
      expect(rows.rows).toEqual([{ question_text: "Old Q", class_id: null }]);
      expect(await constraintExists(client, "question_bank_class_id_classes_id_fk")).toBe(true);
      // The FK is SET NULL: deleting a class un-tags instead of failing.
      await client.query(`INSERT INTO classes (school_id, name, section) VALUES (1, 'Class 5', 'A')`);
      await client.query(`UPDATE question_bank SET class_id = 1 WHERE question_text = 'Old Q'`);
      await client.query(`DELETE FROM classes WHERE id = 1`);
      const after = await client.query<{ class_id: number | null }>(
        "SELECT class_id FROM question_bank WHERE question_text = 'Old Q'",
      );
      expect(after.rows[0]?.class_id).toBeNull();
    } finally {
      await client.close();
    }
    // Second boot: no-op, row still there.
    await migratePGlite();
    const again = await openDir(dir);
    try {
      expect(await appliedVersions(again)).toEqual([
        "0000",
        "0001",
        "0002",
        "0003",
        "0004",
        "0005",
        "0006",
        "0007",
      ]);
      const rows = await again.query<{ n: number }>("SELECT count(*)::int AS n FROM question_bank");
      expect((rows.rows[0] as { n: number }).n).toBe(1);
    } finally {
      await again.close();
    }
  });
});
