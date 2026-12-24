/**
 * pg-mem-shims.ts — native Postgres functions pg-mem does not implement,
 * registered as JS equivalents so the REAL migration SQL can run in tests.
 *
 * These are TEST-ONLY shims. The migration SQL itself is untouched and
 * runs as-is on real Postgres and PGlite, where the functions are core.
 *
 * Shims so far: none needed yet — the 0000 migration uses only core
 * DDL pg-mem understands. Keep the registrar (a no-op today) so a future
 * migration that needs one has a home.
 */
import type { IMemoryDb } from "pg-mem";

export function registerPgMemMigrationShims(_mem: IMemoryDb): void {
  // No shims needed for migration 0000.
}
