// School OS — PROD DEPLOY (Hostinger shared hosting, no external Postgres).
// Database driver: real Postgres when DATABASE_URL is a postgres:// URL,
// otherwise PGlite (Postgres compiled to WASM, data in PGLITE_DIR).
// The schema is untouched — PGlite speaks real Postgres SQL, including
// enums and serial columns. Importing this file never connects.
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzleLite } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import * as schema from "./schema";
import { pgliteDir } from "./migrate-pglite";

export type Db = NodePgDatabase<typeof schema>;

let pool: Pool | null = null;
let lite: PGlite | null = null;
let dbInstance: Db | null = null;
/** True once setTestDb has installed an in-memory test DB (pg-mem). */
let testDbActive = false;

/** Is a test DB (pg-mem) active? The lazy PGlite migration must never run then. */
export function isTestDbActive(): boolean {
  return testDbActive;
}

export function usePostgres(): boolean {
  const url = process.env.DATABASE_URL ?? "";
  return url.startsWith("postgres://") || url.startsWith("postgresql://");
}

// PGlite does not create parent directories — make sure the data dir exists.
function ensurePGliteDir(): void {
  const { mkdirSync } = require("node:fs") as typeof import("node:fs");
  mkdirSync(pgliteDir(), { recursive: true });
}

/**
 * Lazily-created Drizzle client. In tests, pass a pg-mem pool
 * through `setTestDb` instead (see tests/schema.test.ts).
 */
export function getDb(): Db {
  if (dbInstance) return dbInstance;
  if (usePostgres()) {
    const url = process.env.DATABASE_URL as string;
    if (!pool) pool = new Pool({ connectionString: url });
    dbInstance = drizzlePg(pool, { schema });
    return dbInstance;
  }
  if (!lite) {
    ensurePGliteDir();
    lite = new PGlite(pgliteDir());
  }
  // The PGlite drizzle object exposes the same query-builder API as the
  // node-postgres one, so call sites keep the NodePgDatabase type; the cast
  // below is type-level only and changes nothing at runtime.
  dbInstance = drizzleLite(lite, { schema }) as unknown as Db;
  return dbInstance;
}

/** Test-only override: use an in-memory pg-mem pool instead of real Postgres. */
export function setTestDb(testDb: Db): void {
  dbInstance = testDb;
  testDbActive = true;
}

export { schema };
