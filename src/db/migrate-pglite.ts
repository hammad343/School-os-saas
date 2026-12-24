// SAAS DEPLOY — first-boot PGlite migration.
//
// The migration SQL is INLINED (./migration-sql, generated from
// drizzle/0000 + 0001 — regenerate with
// `node scripts/generate-migration-sql.mjs`) instead of read from disk:
// the drizzle migrator needs node:fs, which Next 15's Edge compile
// cannot bundle. Next 15 also compiles instrumentation.ts for the Edge
// runtime, so there is NO instrumentation.ts in this deploy — the
// migration is lazy instead (see ensureMigrated below), awaited by
// getCurrentUser / getCurrentAdmin / loginWithPin / the signup +
// public-schools routes — every DB-touching entry point.
//
// Completion marker: `admin_sessions` (created by migration 0000). If it
// exists, 0000 applied. A partially-applied migration re-runs and skips
// statements that already exist (CREATE TYPE / CREATE TABLE IF NOT
// EXISTS / DO blocks with duplicate_object guards).
//
// UPGRADE PATH (v1 -> v2): a live DB upgraded from v1 already has 0000
// applied but NOT 0001 (admin_users.failed_attempts / password_hash /
// locked_until, schools.timezone, fee_bills.carried_into_bill_id,
// fee_counters, audit_log — the last 12 statements). Probe
// `fee_counters`; if missing, apply ONLY the 0001 statements. They are
// re-runnable by design (ADD COLUMN / CREATE TABLE IF NOT EXISTS /
// CREATE INDEX IF NOT EXISTS / ADD CONSTRAINT — each errors
// "already exists" when re-run, which runStatements skips).
//
// UPGRADE PATH (v2 -> v3): migration 0002 adds the `carried` value to
// the bill_status enum (1 statement). Probe by casting 'carried' to the
// enum — the cast throws while the value is missing. A re-run errors
// "already exists" and is skipped by runStatements.
//
// UPGRADE PATH (v5 -> v6): migration 0003 adds the hostel tables
// (hostel_rooms / hostel_beds / hostel_allotments, 2 enums), the
// fee_bills.hostel_fee_amount column and the hostel indexes (22
// statements. They are re-runnable by design (CREATE TABLE IF NOT
// EXISTS / CREATE INDEX IF NOT EXISTS / DO blocks with
// duplicate_object guards / ADD COLUMN — each errors "already exists"
// when re-run, which runStatements skips).
//
// UPGRADE PATH (v7 -> v8): migration 0004 adds the branches table
// (branches, unique (schoolId, lower(code))) and the nullable
// branch_id column on users / students / classes / staff / fee_bills
// (14 statements, same re-runnable design). Probe `branches`; if
// missing, apply ONLY the 0004 block.
//
// INDEX RANGES (do not use tail slices — a new migration appended at
// the end would silently shift them): the inlined array is
// 0000 [0..192) + 0001 [192..204) + 0002 [204..205) + 0003 [205..227)
// + 0004 [227..241).
// The constants below are the per-migration counts; ranges are derived
// from them so a future migration only needs its own count added.
import { PGlite } from "@electric-sql/pglite";
import { MIGRATION_STATEMENTS } from "./migration-sql";
import { isTestDbActive } from "./index";

/** Statements in migration 0000. */
const MIGRATION_0000_COUNT = 192;

/** Statements in migration 0001. */
const MIGRATION_0001_COUNT = 12;

/** Statements in migration 0002. */
const MIGRATION_0002_COUNT = 1;

/** Statements in migration 0003 (hostel tables + fee_bills.hostel_fee_amount). */
const MIGRATION_0003_COUNT = 22;

/** Statements in migration 0004 (branches table + branch_id columns). */
const MIGRATION_0004_COUNT = 14;

/** Start index of each migration inside MIGRATION_STATEMENTS. */
const START_0001 = MIGRATION_0000_COUNT;
const START_0002 = START_0001 + MIGRATION_0001_COUNT;
const START_0003 = START_0002 + MIGRATION_0002_COUNT;
const START_0004 = START_0003 + MIGRATION_0003_COUNT;

/** True when the `carried` bill-status value (migration 0002) exists. */
async function hasCarriedStatus(client: PGlite): Promise<boolean> {
  try {
    await client.query(`SELECT 'carried'::"bill_status"`);
    return true;
  } catch {
    return false;
  }
}

export function pgliteDir(): string {
  // Single level under the account home: the parent always exists, and
  // PGlite creates the leaf directory itself (it only fails when parents
  // are missing, e.g. /home/u329163618/data/... would need a mkdir).
  return process.env.PGLITE_DIR ?? "/home/u329163618/pglite-school-saas-fresh";
}

function isAlreadyExistsError(message: string): boolean {
  return /already exists/i.test(message);
}

async function runStatements(
  client: PGlite,
  statements: readonly string[],
): Promise<void> {
  for (const statement of statements) {
    try {
      await client.query(statement);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isAlreadyExistsError(message)) continue;
      throw err;
    }
  }
}

export async function migratePGlite(): Promise<void> {
  if (process.env.DATABASE_URL?.startsWith("postgres")) return;
  const client = new PGlite(pgliteDir());
  try {
    await client.waitReady;
    const check = await client.query(
      "SELECT to_regclass('public.admin_sessions') AS t",
    );
    if ((check.rows[0] as { t: string | null } | undefined)?.t) {
      // Migration 0000 applied — check whether 0001 is also applied.
      const check0001 = await client.query(
        "SELECT to_regclass('public.fee_counters') AS t",
      );
      if (!(check0001.rows[0] as { t: string | null } | undefined)?.t) {
        // v1 state: apply 0001 + 0002 + 0003 (in order).
        await runStatements(client, MIGRATION_STATEMENTS.slice(START_0001));
        return;
      }
      // 0000 + 0001 applied — check whether 0002 is also applied.
      if (!(await hasCarriedStatus(client))) {
        await runStatements(client, MIGRATION_STATEMENTS.slice(START_0002, START_0003));
      }
      // 0000 + 0001 + 0002 applied — check whether 0003 is also applied.
      const check0003 = await client.query(
        "SELECT to_regclass('public.hostel_rooms') AS t",
      );
      if (!(check0003.rows[0] as { t: string | null } | undefined)?.t) {
        // v6 state: apply 0003 + 0004 (in order).
        await runStatements(client, MIGRATION_STATEMENTS.slice(START_0003));
        return;
      }
      // 0000 + 0001 + 0002 + 0003 applied — check whether 0004 is also applied.
      const check0004 = await client.query(
        "SELECT to_regclass('public.branches') AS t",
      );
      if ((check0004.rows[0] as { t: string | null } | undefined)?.t) {
        return; // 0000 + 0001 + 0002 + 0003 + 0004 applied — nothing to do.
      }
      await runStatements(client, MIGRATION_STATEMENTS.slice(START_0004));
      return;
    }
    await runStatements(client, MIGRATION_STATEMENTS);
  } finally {
    await client.close();
  }
}

// Lazy first-boot migration: the first server-side caller runs the
// migration once; later callers reuse the same (resolved) promise. A
// failed run clears the cache so the next request retries instead of
// failing forever.
let migrating: Promise<void> | null = null;

export function ensureMigrated(): Promise<void> {
  // Under a pg-mem test DB there is no PGlite data dir and no migration
  // to run — the test harness owns the schema. Never touch the disk here.
  if (isTestDbActive()) return Promise.resolve();
  if (!migrating) {
    migrating = migratePGlite().catch((err: unknown) => {
      migrating = null;
      throw err;
    });
  }
  return migrating;
}
