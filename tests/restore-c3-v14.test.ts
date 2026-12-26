import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import { getDb, type Db } from "@/db";
import { migratePGlite } from "@/db/migrate-pglite";
import * as schema from "@/db/schema";
import { students } from "@/db/schema";
import { seedBase, TEST_SCHOOL_ID } from "@/lib/__tests__/test-db";
import { buildSchoolDump, RESTORE_MAX_DECOMPRESSED_BYTES } from "@/lib/backup";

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
 * restore-c3-v14.test.ts — School OS SaaS v14, C3 close-out round 2
 * (real PGlite half).
 *
 * The guard/warning/delivery checks are pg-mem and live in
 * tests/restore-c3-v14-pgmem.test.ts — they MUST stay in a separate
 * file: makeTestDb() installs its pg-mem DB as the global getDb()
 * singleton (setTestDb, no way to clear it), so a file that calls it
 * can never use the route's getDb() against PGlite after. This file
 * holds the two route-level proofs:
 *
 * - the restore response carries the photo note when the dump excluded
 *   photos (and no photo note when it excluded none);
 * - a gzip bomb past the REAL decompressed guard is refused by the
 *   route (400) — the file itself is ~100 KB on the wire, so only
 *   the decompressed guard can refuse it.
 *
 * The two tests share ONE route target DB through the getDb()
 * singleton (the photo test sets it up first; the bomb test never
 * reaches the restore, so order does not matter for it).
 */
describe("v14 C3 round 2 — photo note + real-guard bomb through the route (real PGlite)", () => {
  const TEST_TMP_ROOT = join(process.cwd(), ".tmp-pglite-c3");
  const dirs: string[] = [];
  const clients: PGlite[] = [];

  beforeAll(() => {
    process.env.SESSION_SECRET = "test-secret-for-v14-only";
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

  async function makePGliteDb(): Promise<PGliteHandle> {
    const dir = mkdtempSync(join(TEST_TMP_ROOT, "school-restore-v14-"));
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

  /** The route's target DB (getDb singleton) — migrated + school 1 seeded. Created once. */
  let routeTargetReady = false;
  async function ensureRouteTarget(): Promise<Db> {
    if (routeTargetReady) return getDb();
    const routeDir = mkdtempSync(join(TEST_TMP_ROOT, "school-restore-v14-route-"));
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
    routeTargetReady = true;
    return targetDb;
  }

  async function restoreViaRoute(file: File): Promise<{ status: number; body: Record<string, unknown> }> {
    const form = new FormData();
    form.set("schoolId", String(TEST_SCHOOL_ID));
    form.set("file", file);
    const res = await restorePost(
      new Request("http://localhost/api/backup/restore", { method: "POST", body: form }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("restore response carries the photo note when the dump excluded photos", async () => {
    const src = await makePGliteDb();
    const base = await seedBase(src.db);
    const photo = "data:image/jpeg;base64," + "A".repeat(5000);
    await src.db.insert(students).values([
      { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Photo Kid 1", admissionDate: "2026-01-05", photoData: photo },
      { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Photo Kid 2", admissionDate: "2026-01-05", photoData: photo },
    ]);
    const dump = await buildSchoolDump(src.db, TEST_SCHOOL_ID);
    expect(dump.photosExcluded.count).toBe(2);
    const targetDb = await ensureRouteTarget();
    const { status, body } = await restoreViaRoute(
      new File([dump.content], "school-backup-2026-12-26.json", { type: "application/json" }),
    );
    expect(status).toBe(200);
    expect(body.photosExcluded).toMatchObject({ count: 2 });
    expect(body.note as string).toContain("تصویریں");
    expect(body.note as string).toContain("دوبارہ اپ لوڈ");
    expect(await countRows(targetDb, students)).toBeGreaterThanOrEqual(2);
    // The restored students have no photo (they must be re-uploaded).
    const restored = await targetDb.select().from(students).where(sql`${students.name} LIKE 'Photo Kid%'`);
    expect(restored).toHaveLength(2);
    for (const s of restored) expect(s.photoData).toBeNull();
  }, 300000);

  it("no photo note when the dump excluded no photos", async () => {
    const src = await makePGliteDb();
    const base = await seedBase(src.db);
    await src.db.insert(students).values([
      { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "No Photo Kid", admissionDate: "2026-01-05" },
    ]);
    const dump = await buildSchoolDump(src.db, TEST_SCHOOL_ID);
    expect(dump.photosExcluded.count).toBe(0);
    await ensureRouteTarget();
    const { status, body } = await restoreViaRoute(
      new File([dump.content], "school-backup-2026-12-26.json", { type: "application/json" }),
    );
    expect(status).toBe(200);
    expect(body.photosExcluded).toMatchObject({ count: 0 });
    expect(body.note as string).not.toContain("تصویریں");
  }, 300000);

  it("a gzip bomb past the REAL decompressed guard is refused by the route (400)", async () => {
    // ~limit+1 MB of "x" gzips to ~100 KB on the wire — the 50 MB
    // upload cap cannot refuse it, so only the decompressed guard
    // can. With the v12 code (no maxOutputLength) this would unpack
    // the whole bomb before checking; with v14 it throws during
    // unpack.
    await ensureRouteTarget();
    const plain = "x".repeat(RESTORE_MAX_DECOMPRESSED_BYTES + 1024 * 1024);
    const gz = gzipSync(Buffer.from(plain, "utf8"));
    expect(gz.length).toBeLessThan(1024 * 1024);
    const { status, body } = await restoreViaRoute(
      new File([gz as unknown as BlobPart], "school-backup-2026-12-26.json.gz", { type: "application/gzip" }),
    );
    expect(status).toBe(400);
    expect(body.error as string).toContain("بہت بڑا");
  }, 300000);
});
