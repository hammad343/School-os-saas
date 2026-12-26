import { beforeAll, describe, expect, it } from "vitest";
import { gunzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { students } from "@/db/schema";
import { seedBase, TEST_SCHOOL_ID, makeTestDb } from "@/lib/__tests__/test-db";
import { buildSchoolDump } from "@/lib/backup";
import { deliverBackup } from "@/lib/backup-delivery";
import { restoreBackup } from "@/lib/restore";

/**
 * restore-c3-gzip-pgmem.test.ts — School OS SaaS v12, C3 close-out
 * (pg-mem half).
 *
 * This file MUST stay separate from tests/restore-c3-gzip.test.ts:
 * makeTestDb() installs its pg-mem DB as the global getDb() singleton
 * (setTestDb, no way to clear it), so any file that calls it can never
 * use the route's getDb() against PGlite afterwards. The PGlite half
 * (big export+restore, route tests) lives in the other file; this one
 * holds the small pg-mem checks: photo exclusion and the gzipped
 * download path.
 */
describe("v12 C3 close-out — photos + gzipped delivery (pg-mem)", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-backup-signing-secret";
    delete process.env.BACKUP_SIGNING_KEY;
    delete process.env.DATABASE_URL;
  });

  // ------------------------------------------------------ photo exclusion
  describe("photos are excluded from dumps (and reported)", () => {
    it("a dump has no photoData, counts the exclusion, and a restore leaves photos empty", async () => {
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      const photo = "data:image/jpeg;base64," + "A".repeat(150000);
      await db.insert(students).values([
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Photo Kid 1", admissionDate: "2026-01-05", photoData: photo },
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Photo Kid 2", admissionDate: "2026-01-05", photoData: photo },
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Photo Kid 3", admissionDate: "2026-01-05", photoData: photo },
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "No Photo Kid", admissionDate: "2026-01-05" },
      ]);
      const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
      // The dump text itself contains no photo data at all.
      expect(dump.content).not.toContain("photoData");
      expect(dump.content).not.toContain("A".repeat(100));
      const parsed = JSON.parse(dump.content) as {
        photosExcluded: { count: number; bytes: number };
        tables: { students: Record<string, unknown>[] };
      };
      expect(parsed.photosExcluded.count).toBe(3);
      expect(parsed.photosExcluded.bytes).toBe(3 * Buffer.byteLength(photo, "utf8"));
      expect(parsed.tables.students).toHaveLength(4);
      for (const s of parsed.tables.students) {
        expect(s).not.toHaveProperty("photoData");
      }
      // A restore of that dump works — and the restored students have
      // no photo (they must be re-uploaded, not silently resurrected).
      const fresh = makeTestDb();
      const r = await restoreBackup(fresh.db, TEST_SCHOOL_ID, dump.content);
      expect(r.rowsRestored.students).toBe(4);
      const restored = await fresh.db.select().from(students).where(eq(students.schoolId, TEST_SCHOOL_ID));
      expect(restored).toHaveLength(4);
      for (const s of restored) {
        expect(s.photoData).toBeNull();
      }
    });
  });

  // ------------------------------------------------------ deliverBackup
  describe("deliverBackup downloads a gzipped file with the warning headers", () => {
    it("no Drive connected → download, .json.gz, body gunzips to the dump, photo header present", async () => {
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      const photo = "data:image/jpeg;base64," + "A".repeat(1000);
      await db.insert(students).values([
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Photo Kid", admissionDate: "2026-01-05", photoData: photo },
      ]);
      const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
      const res = await deliverBackup(
        db,
        { kind: "school", schoolId: TEST_SCHOOL_ID },
        dump,
        { scope: "school", schoolId: TEST_SCHOOL_ID },
      );
      expect(res.headers.get("content-type")).toContain("application/gzip");
      const disposition = res.headers.get("content-disposition") ?? "";
      expect(disposition).toContain("attachment");
      expect(disposition).toContain(".json.gz");
      expect(res.headers.get("x-backup-warning")).toBeNull(); // small dump: no warning
      expect(res.headers.get("x-backup-photos-excluded")).toBe("1");
      expect(Number(res.headers.get("x-backup-size-bytes"))).toBeGreaterThan(0);
      const body = Buffer.from(await res.arrayBuffer());
      expect(body.length).toBeLessThan(Buffer.byteLength(dump.content, "utf8"));
      expect(gunzipSync(body).toString("utf8")).toBe(dump.content);
    });
  });
});
