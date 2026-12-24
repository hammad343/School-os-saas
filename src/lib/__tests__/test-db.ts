/**
 * test-db.ts — pg-mem test harness for the School OS SaaS.
 *
 * The REAL migration (drizzle/0000_*.sql) runs, minus the `DO $$ ... ADD
 * CONSTRAINT` blocks pg-mem cannot parse (FK enforcement is not needed
 * for these tests — the service layer checks school ownership).
 *
 * Why the pool wrapper: drizzle's node-postgres driver sends a
 * `types: { getTypeParser }` query config and `rowMode: "array"`, both
 * rejected by pg-mem's pg adapter. The wrapper re-implements
 * pool/client `.query` on `mem.public.query` (which returns rows +
 * ordered fields), inlines $1..$n params as literals first (pg-mem also
 * chokes on `default` in a VALUES list next to bound parameters), and
 * rebuilds array-mode rows from the field order — exactly what
 * drizzle's row mapper expects. BEGIN/COMMIT pass through pg-mem, so
 * `db.transaction` works.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { newDb, type IMemoryDb } from "pg-mem";
import { registerPgMemMigrationShims } from "./pg-mem-shims";
import { drizzle } from "drizzle-orm/node-postgres";
import { setTestDb, type Db } from "@/db";
import { classes, schools, users } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export interface TestDb {
  db: Db;
  mem: IMemoryDb;
  pool: { end: () => Promise<void> };
}

/** Default school id for tests. */
export const TEST_SCHOOL_ID = 1;

/** Login-link code for the seeded test school (12 base62 chars). */
export const TEST_SCHOOL_CODE = "TestCode1234";

export function makeTestDb(): TestDb {
  const mem = newDb();
  registerPgMemMigrationShims(mem);
  const migrationDir = join(__dirname, "..", "..", "..", "drizzle");
  const files = readdirSync(migrationDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = readFileSync(join(migrationDir, file), "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const s = stmt.trim();
      if (s && !s.startsWith("DO $$")) mem.public.none(s);
    }
  }
  // Belt-and-braces: seed school 1 when the table is empty, so the
  // harness is independent of any migration seed. Auto-id (no explicit
  // id): pg-mem's serial counter only advances on auto-inserts, so an
  // explicit id 1 here would leave the next auto-insert colliding with it.
  // (Checked in JS, not SQL: pg-mem cannot parse EXISTS subqueries.)
  if (mem.public.many("SELECT id FROM schools").length === 0) {
    mem.public.none(
      `insert into schools (name, city, principal_name, code, status) values ('Test School', 'Multan', 'Test Principal', '${TEST_SCHOOL_CODE}', 'trial')`,
    );
  }
  const pg = mem.adapters.createPg();
  const pool = new pg.Pool();

  // Replace $n placeholders with literals in ONE pass over the ORIGINAL
  // text. A single regex pass never re-scans an inlined literal, and
  // `\$(\d+)` matches multi-digit placeholders ($10/$11) correctly —
  // bcrypt hashes always contain `$2a$12$…`, which a sequential
  // split/join would corrupt.
  const inlineParams = (text: string, params: unknown[]): string =>
    text.replace(/\$(\d+)/g, (_m, n: string) => {
      const p = params[Number(n) - 1];
      if (p === null || p === undefined) return "NULL";
      if (typeof p === "number") return String(p);
      if (typeof p === "boolean") return p ? "true" : "false";
      if (p instanceof Date) return `'${p.toISOString()}'`;
      return `'${String(p).replace(/'/g, "''")}'`;
    });

  const runQuery = async (q: unknown, values: unknown) => {
    const queryObj = q as { text?: string; values?: unknown[]; rowMode?: string } | string;
    const text = typeof queryObj === "string" ? queryObj : (queryObj.text ?? "");
    const params: unknown[] = Array.isArray(values)
      ? values
      : (typeof queryObj === "object" && queryObj.values ? queryObj.values : []);
    const res = mem.public.query(inlineParams(text, params)) as {
      rows: Record<string, unknown>[];
      fields: { name: string }[];
      rowCount?: number;
      command?: string;
    };
    const rows =
      typeof queryObj === "object" && queryObj.rowMode === "array"
        ? res.rows.map((r) => res.fields.map((f) => r[f.name]))
        : res.rows;
    return { rows, rowCount: res.rowCount ?? rows.length, command: res.command ?? "", fields: [] };
  };

  const wrapQuery = (target: { query: (...args: unknown[]) => unknown }) => {
    target.query = (q: unknown, values?: unknown, cb?: unknown) => {
      const p = runQuery(q, values);
      if (typeof cb === "function") {
        (p as Promise<unknown>).then((r) => (cb as (e: null, r: unknown) => void)(null, r)).catch((e) => (cb as (e: unknown) => void)(e));
        return undefined;
      }
      if (typeof values === "function") {
        (p as Promise<unknown>)
          .then((r) => (values as (e: null, r: unknown) => void)(null, r))
          .catch((e) => (values as (e: unknown) => void)(e));
        return undefined;
      }
      return p;
    };
  };

  wrapQuery(pool as unknown as { query: (...args: unknown[]) => unknown });
  const origConnect = pool.connect.bind(pool);
  (pool as unknown as { connect: (...args: unknown[]) => Promise<unknown> }).connect = async (
    ...args: unknown[]
  ) => {
    const client = (await (origConnect as (...a: unknown[]) => Promise<unknown>)(...args)) as {
      query: (...args: unknown[]) => unknown;
    };
    wrapQuery(client);
    return client;
  };

  const db = drizzle(pool as never) as Db;
  // Service functions default to getDb() — point it at the test DB.
  setTestDb(db);
  return { db, mem, pool: pool as unknown as { end: () => Promise<void> } };
}

export interface SeedBase {
  schoolId: number;
  principal: CurrentUser;
  admin: CurrentUser;
  teacher: CurrentUser;
  accountant: CurrentUser;
  parent: CurrentUser;
  classAId: number;
  classBId: number;
}

/**
 * One school (id 1, seeded by the harness), one user per role, two
 * classes: "Class 5" assigned to the teacher and "Class 6" assigned to
 * nobody (the teacher must NOT see its students). Returns the
 * CurrentUser objects the services take.
 */
export async function seedBase(db: Db): Promise<SeedBase> {
  const schoolId = TEST_SCHOOL_ID;
  const mkUser = async (name: string, role: CurrentUser["role"]): Promise<CurrentUser> => {
    const [u] = await db
      .insert(users)
      .values({ schoolId, name, role, pinHash: "test-hash" })
      .returning({ id: users.id });
    return { id: u.id, schoolId, name, role, branchId: null };
  };
  const principal = await mkUser("Principal Test", "principal");
  const admin = await mkUser("Admin Test", "admin");
  const teacher = await mkUser("Teacher Test", "teacher");
  const accountant = await mkUser("Accountant Test", "accountant");
  const parent = await mkUser("Parent Test", "parent");
  const [classA] = await db
    .insert(classes)
    .values({ schoolId, name: "Class 5", section: "A", teacherId: teacher.id })
    .returning({ id: classes.id });
  const [classB] = await db
    .insert(classes)
    .values({ schoolId, name: "Class 6", section: "" })
    .returning({ id: classes.id });
  // Teacher assignment join (the classes.teacherId column is the
  // homeroom teacher; the join is the scoping source of truth).
  const { teacherClasses } = await import("@/db/schema");
  await db.insert(teacherClasses).values({ teacherId: teacher.id, classId: classA.id });
  return { schoolId, principal, admin, teacher, accountant, parent, classAId: classA.id, classBId: classB.id };
}

/** Create a second school (for isolation tests) — returns its id + principal user. */
export async function seedSecondSchool(db: Db): Promise<{ schoolId: number; principal: CurrentUser }> {
  const [school] = await db
    .insert(schools)
    .values({ name: "Second Test School", city: "Lahore", principalName: "Second Principal", code: "SecondCode99", status: "trial" })
    .returning({ id: schools.id });
  const [u] = await db
    .insert(users)
    .values({ schoolId: school.id, name: "Second Principal", role: "principal", pinHash: "test-hash" })
    .returning({ id: users.id });
  return { schoolId: school.id, principal: { id: u.id, schoolId: school.id, name: "Second Principal", role: "principal", branchId: null } };
}
