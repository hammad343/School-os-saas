import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { migratePGlite, pgliteDir } from "@/db/migrate-pglite";
import { MIGRATION_STATEMENTS } from "@/db/migration-sql";

/**
 * migrate-pglite-v9.test.ts — M13: an interrupted first boot must
 * complete on the next boot. Uses a REAL PGlite database in a temp
 * dir (the pg-mem harness cannot run the PGlite migrator).
 */

async function regclass(client: PGlite, name: string): Promise<string | null> {
  const res = await client.query<{ t: string | null }>(
    "SELECT to_regclass($1) AS t",
    [`public.${name}`],
  );
  return (res.rows[0] as { t: string | null } | undefined)?.t ?? null;
}

async function appliedVersions(client: PGlite): Promise<string[]> {
  const res = await client.query<{ version: string }>(
    "SELECT version FROM schema_migrations ORDER BY version",
  );
  return res.rows.map((r) => r.version);
}

async function openDir(dir: string): Promise<PGlite> {
  const client = new PGlite(dir);
  await client.waitReady;
  return client;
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

describe("M13: migration version table + one transaction per migration", () => {
  let dirs: string[] = [];
  let oldPgliteDir: string | undefined;
  let oldDatabaseUrl: string | undefined;

  beforeEach(() => {
    oldPgliteDir = process.env.PGLITE_DIR;
    oldDatabaseUrl = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
  });

  afterEach(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
    dirs = [];
    if (oldPgliteDir === undefined) delete process.env.PGLITE_DIR;
    else process.env.PGLITE_DIR = oldPgliteDir;
    if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = oldDatabaseUrl;
  });

  function freshDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "school-migrate-v9-"));
    dirs.push(dir);
    process.env.PGLITE_DIR = dir;
    expect(pgliteDir()).toBe(dir);
    return dir;
  }

  it("fresh boot applies everything and records all 8 versions; a second boot is a no-op", async () => {
    const dir = freshDir();
    await migratePGlite();
    const client = await openDir(dir);
    try {
      expect(await regclass(client, "users")).not.toBeNull();
      expect(await regclass(client, "schools")).not.toBeNull();
      expect(await regclass(client, "admin_sessions")).not.toBeNull();
      expect(await regclass(client, "fee_counters")).not.toBeNull();
      expect(await regclass(client, "branches")).not.toBeNull();
      expect(await appliedVersions(client)).toEqual(["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007"]);
    } finally {
      await client.close();
    }
    // Second boot: nothing to do, versions unchanged.
    await migratePGlite();
    const again = await openDir(dir);
    try {
      expect(await appliedVersions(again)).toEqual(["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007"]);
      expect(await regclass(again, "users")).not.toBeNull();
    } finally {
      await again.close();
    }
  });

  it("interrupted first boot (admin_sessions exists, users/schools do not) completes on next boot", async () => {
    const dir = freshDir();
    // Simulate the kill: statements [0..37) create admin_sessions (35)
    // but stop before schools (37) and users (39) — the exact state the
    // old probe-based code treated as "0000 applied" forever.
    const partial = await openDir(dir);
    try {
      await applyRaw(partial, 0, 37);
      expect(await regclass(partial, "admin_sessions")).not.toBeNull();
      expect(await regclass(partial, "schools")).toBeNull();
      expect(await regclass(partial, "users")).toBeNull();
    } finally {
      await partial.close();
    }
    await migratePGlite();
    const client = await openDir(dir);
    try {
      expect(await regclass(client, "users")).not.toBeNull();
      expect(await regclass(client, "schools")).not.toBeNull();
      expect(await regclass(client, "admin_sessions")).not.toBeNull();
      expect(await regclass(client, "branches")).not.toBeNull();
      expect(await appliedVersions(client)).toEqual(["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007"]);
    } finally {
      await client.close();
    }
  });

  it("interrupted upgrade (v1 state: 0000 only) applies 0001–0007", async () => {
    const dir = freshDir();
    const v1 = await openDir(dir);
    try {
      await applyRaw(v1, 0, 192);
      expect(await regclass(v1, "users")).not.toBeNull();
      expect(await regclass(v1, "fee_counters")).toBeNull();
    } finally {
      await v1.close();
    }
    await migratePGlite();
    const client = await openDir(dir);
    try {
      expect(await regclass(client, "fee_counters")).not.toBeNull();
      expect(await regclass(client, "audit_log")).not.toBeNull();
      expect(await regclass(client, "hostel_rooms")).not.toBeNull();
      expect(await regclass(client, "branches")).not.toBeNull();
      expect(await appliedVersions(client)).toEqual(["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007"]);
    } finally {
      await client.close();
    }
  });

  it("a DB fully migrated by the old code backfills version rows without re-running", async () => {
    const dir = freshDir();
    const legacy = await openDir(dir);
    try {
      await applyRaw(legacy, 0, MIGRATION_STATEMENTS.length);
      expect(await regclass(legacy, "users")).not.toBeNull();
      expect(await regclass(legacy, "branches")).not.toBeNull();
    } finally {
      await legacy.close();
    }
    await migratePGlite();
    const client = await openDir(dir);
    try {
      expect(await appliedVersions(client)).toEqual(["0000", "0001", "0002", "0003", "0004", "0005", "0006", "0007"]);
      expect(await regclass(client, "users")).not.toBeNull();
    } finally {
      await client.close();
    }
  });
});
