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
// Completion marker (M13): the `schema_migrations` table records one row
// per applied migration (`0000`–`0004`). Each migration runs in ONE
// transaction, so an interrupted boot can never leave a half-applied
// schema behind: the transaction rolls back and the next boot re-runs
// the whole migration. The version row is written INSIDE the same
// transaction, so "version recorded" and "schema applied" are atomic
// together. Statements still skip "already exists" errors (the
// re-runnable design is unchanged) — inside a transaction a failed
// statement would abort the whole migration, so each statement runs
// under its own SAVEPOINT and a skipped error rolls back to the
// savepoint only. Exception: migration 0002 is a single
// `ALTER TYPE ... ADD VALUE`, which Postgres forbids inside a
// transaction block — it runs outside one (a single statement is atomic
// on its own) and its version row is recorded right after.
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
// LEGACY BACKFILL: a DB migrated by the OLD code has no version rows.
// The old probes still decide whether a migration is needed — but the
// old 0000 probe (`admin_sessions` exists) was the M13 bug itself: that
// table is created EARLY in 0000, so an interrupted first boot that got
// past it was treated as "0000 applied" while `users`/`schools` never
// existed. A probe saying "applied" is therefore only trusted when the
// migration's LAST statement's object also exists (its end-marker); a
// probe pass without the end-marker means an interrupted run, and the
// migration is re-run in a transaction (savepoints skip the parts that
// already applied). Once the end-marker is present the version row is
// backfilled, and later boots trust the version table alone.
//
// INDEX RANGES (do not use tail slices — a new migration appended at
// the end would silently shift them): the inlined array is
// 0000 [0..192) + 0001 [192..204) + 0002 [204..205) + 0003 [205..227)
// + 0004 [227..241) + 0005 [241..263) + 0006 [263..285) + 0007 [285..288).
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

/** Statements in migration 0005 (money/deletes: void/reversal columns, idempotency key, classes.archived, FKs to restrict). */
const MIGRATION_0005_COUNT = 22;

/** Statements in migration 0006 (academic FKs to restrict: student/class history). */
const MIGRATION_0006_COUNT = 22;

/** Statements in migration 0007 (question_bank.class_id, nullable). */
const MIGRATION_0007_COUNT = 3;

/** Start index of each migration inside MIGRATION_STATEMENTS. */
const START_0001 = MIGRATION_0000_COUNT;
const START_0002 = START_0001 + MIGRATION_0001_COUNT;
const START_0003 = START_0002 + MIGRATION_0002_COUNT;
const START_0004 = START_0003 + MIGRATION_0003_COUNT;
const START_0005 = START_0004 + MIGRATION_0004_COUNT;
const START_0006 = START_0005 + MIGRATION_0005_COUNT;
const START_0007 = START_0006 + MIGRATION_0006_COUNT;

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

/**
 * Run statements inside the caller's transaction, one SAVEPOINT per
 * statement: a skipped "already exists" error rolls back to the
 * savepoint only, so the transaction — and the migration — survives it.
 * Any other error aborts the statement and propagates, and the caller
 * rolls the whole migration back.
 */
async function runStatementsTx(
  client: PGlite,
  statements: readonly string[],
): Promise<void> {
  let i = 0;
  for (const statement of statements) {
    const savepoint = `sp_${i++}`;
    await client.query(`SAVEPOINT ${savepoint}`);
    try {
      await client.query(statement);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isAlreadyExistsError(message)) {
        await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
        await client.query(`RELEASE SAVEPOINT ${savepoint}`);
        continue;
      }
      throw err;
    }
    await client.query(`RELEASE SAVEPOINT ${savepoint}`);
  }
}

/** The version table itself: idempotent, created outside any migration. */
async function ensureVersionTable(client: PGlite): Promise<void> {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY NOT NULL,
      applied_at timestamp with time zone DEFAULT now() NOT NULL
    )`,
  );
}

async function readAppliedVersions(client: PGlite): Promise<Set<string>> {
  const res = await client.query<{ version: string }>(
    "SELECT version FROM schema_migrations",
  );
  return new Set(res.rows.map((r) => r.version));
}

/** Record one migration as applied (outside a migration transaction). */
async function recordVersion(client: PGlite, version: string): Promise<void> {
  await client.query(
    "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
    [version],
  );
}

async function tableExists(client: PGlite, table: string): Promise<boolean> {
  const res = await client.query<{ t: string | null }>(
    "SELECT to_regclass($1) AS t",
    [`public.${table}`],
  );
  return !!(res.rows[0] as { t: string | null } | undefined)?.t;
}

async function constraintExists(client: PGlite, name: string): Promise<boolean> {
  const res = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_constraint WHERE conname = $1",
    [name],
  );
  return ((res.rows[0] as { n: number } | undefined)?.n ?? 0) > 0;
}

async function columnExists(client: PGlite, table: string, column: string): Promise<boolean> {
  const res = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2",
    [table, column],
  );
  return ((res.rows[0] as { n: number } | undefined)?.n ?? 0) > 0;
}

/** True when the named FK exists AND is RESTRICT (confdeltype 'r'). A
 * constraint with the same name but CASCADE/SET NULL does not count. */
async function constraintIsRestrict(client: PGlite, name: string): Promise<boolean> {
  const res = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM pg_constraint WHERE conname = $1 AND confdeltype = 'r'",
    [name],
  );
  return ((res.rows[0] as { n: number } | undefined)?.n ?? 0) > 0;
}

/**
 * End-marker for a migration: the object its LAST statement creates.
 * Statements run in order, so the last object existing means every
 * earlier statement was attempted and either applied or skipped as
 * already-existing — the migration is complete. Used ONLY to backfill
 * the version row for a DB migrated by the old code (no version rows):
 * a probe pass without the end-marker means an interrupted run, and
 * the migration is re-run instead of trusted.
 */
async function isMigrationComplete(client: PGlite, version: string): Promise<boolean> {
  switch (version) {
    case "0000":
      // Last 0000 statement: CREATE INDEX notices_school_idx.
      return tableExists(client, "notices_school_idx");
    case "0001":
      // Last 0001 statement: fee_bills carried_into_bill_id FK.
      return constraintExists(client, "fee_bills_carried_into_bill_id_fee_bills_id_fk");
    case "0002":
      return hasCarriedStatus(client);
    case "0003":
      // Last 0003 statement: CREATE INDEX hostel_rooms_school_idx.
      return tableExists(client, "hostel_rooms_school_idx");
    case "0004":
      // Last 0004 statement: staff branch_id FK.
      return constraintExists(client, "staff_branch_id_branches_id_fk");
    case "0005":
      // Last 0005 statement: leave_requests staff_id FK (to restrict).
      return constraintExists(client, "leave_requests_staff_id_staff_id_fk");
    case "0006":
      // Last 0006 statement: staff_attendance staff_id FK (to restrict).
      return constraintIsRestrict(client, "staff_attendance_staff_id_staff_id_fk");
    case "0007":
      // Last 0007 statement: CREATE INDEX question_bank_class_idx.
      return tableExists(client, "question_bank_class_idx");
    default:
      return false;
  }
}

/**
 * Apply one migration in ONE transaction (version row included), so an
 * interrupted boot rolls the whole migration back and the next boot
 * re-runs it cleanly. `transactional: false` is for migration 0002
 * only: `ALTER TYPE ... ADD VALUE` cannot run inside a transaction
 * block — its single statement is atomic on its own, and the version
 * row is recorded right after (a kill in between is covered by the
 * hasCarriedStatus probe on the next boot).
 */
async function applyMigration(
  client: PGlite,
  version: string,
  statements: readonly string[],
  opts: { transactional?: boolean } = {},
): Promise<void> {
  if (opts.transactional === false) {
    await runStatements(client, statements);
    await recordVersion(client, version);
    return;
  }
  await client.query("BEGIN");
  try {
    await runStatementsTx(client, statements);
    await client.query(
      "INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING",
      [version],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  }
}

/** Legacy probe: does this migration's old marker object exist? */
async function legacyProbe(client: PGlite, version: string): Promise<boolean> {
  switch (version) {
    case "0000":
      return tableExists(client, "admin_sessions");
    case "0001":
      return tableExists(client, "fee_counters");
    case "0002":
      return hasCarriedStatus(client);
    case "0003":
      return tableExists(client, "hostel_rooms");
    case "0004":
      return tableExists(client, "branches");
    case "0005":
      return columnExists(client, "fee_payments", "idempotency_key");
    case "0006":
      return constraintIsRestrict(client, "marks_student_id_students_id_fk");
    case "0007":
      return columnExists(client, "question_bank", "class_id");
    default:
      return false;
  }
}

const MIGRATION_RANGES: Record<string, readonly string[]> = {
  "0000": MIGRATION_STATEMENTS.slice(0, START_0001),
  "0001": MIGRATION_STATEMENTS.slice(START_0001, START_0002),
  "0002": MIGRATION_STATEMENTS.slice(START_0002, START_0003),
  "0003": MIGRATION_STATEMENTS.slice(START_0003, START_0004),
  "0004": MIGRATION_STATEMENTS.slice(START_0004, START_0005),
  "0005": MIGRATION_STATEMENTS.slice(START_0005, START_0006),
  "0006": MIGRATION_STATEMENTS.slice(START_0006, START_0007),
  "0007": MIGRATION_STATEMENTS.slice(START_0007),
};

/**
 * Bring one migration up to date: skip when its version row exists;
 * backfill the version row when a legacy DB's probe AND end-marker both
 * say it applied; otherwise (re-)run it in one transaction.
 */
async function ensureMigration(client: PGlite, version: string, applied: Set<string>): Promise<void> {
  if (applied.has(version)) return;
  if ((await legacyProbe(client, version)) && (await isMigrationComplete(client, version))) {
    await recordVersion(client, version);
    applied.add(version);
    return;
  }
  await applyMigration(client, version, MIGRATION_RANGES[version] as readonly string[], {
    transactional: version !== "0002",
  });
  applied.add(version);
}

export async function migratePGlite(): Promise<void> {
  if (process.env.DATABASE_URL?.startsWith("postgres")) return;
  const client = new PGlite(pgliteDir());
  try {
    await client.waitReady;
    await ensureVersionTable(client);
    const applied = await readAppliedVersions(client);
    // In order — each later migration assumes the earlier ones.
    await ensureMigration(client, "0000", applied);
    await ensureMigration(client, "0001", applied);
    await ensureMigration(client, "0002", applied);
    await ensureMigration(client, "0003", applied);
    await ensureMigration(client, "0004", applied);
    await ensureMigration(client, "0005", applied);
    await ensureMigration(client, "0006", applied);
    await ensureMigration(client, "0007", applied);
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
