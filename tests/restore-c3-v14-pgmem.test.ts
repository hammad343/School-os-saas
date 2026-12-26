import { beforeAll, describe, expect, it } from "vitest";
import { createGzip, gunzipSync, gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { students, driveConnections } from "@/db/schema";
import { seedBase, TEST_SCHOOL_ID, makeTestDb } from "@/lib/__tests__/test-db";
import {
  backupRestoreWarning,
  buildSchoolDump,
  decodeBackupFile,
  getLastBackup,
  RESTORE_MAX_DECOMPRESSED_BYTES,
  RESTORE_MAX_UPLOAD_BYTES,
} from "@/lib/backup";
import { deliverBackup } from "@/lib/backup-delivery";
import { encryptToken } from "@/lib/drive-crypto";

/**
 * restore-c3-v14-pgmem.test.ts — School OS SaaS v14, C3 close-out round 2
 * (pg-mem half).
 *
 * This file MUST stay separate from tests/restore-c3-v14.test.ts:
 * makeTestDb() installs its pg-mem DB as the global getDb() singleton
 * (setTestDb, no way to clear it), so any file that calls it can never
 * use the route's getDb() against PGlite afterwards. The PGlite half
 * (photo note through the route, real-guard bomb through the route)
 * lives in the other file; this one holds the small pg-mem checks:
 *
 * - decodeBackupFile enforces the decompressed guard DURING unpacking
 *   (maxOutputLength — the v12 code checked after unpacking, so a
 *   1.94 MB upload unpacking to 2,000 MB killed Claude's test process);
 * - backupRestoreWarning's new "cannot-restore" result;
 * - deliverBackup never records an unrestorable file as a good backup;
 * - a Drive failure falls back to download AND says so (header), and a
 *   token error can no longer kill the whole backup.
 */
describe("v14 C3 round 2 — guard, warnings, delivery (pg-mem)", () => {
  beforeAll(() => {
    process.env.SESSION_SECRET = "test-secret-for-v14-only";
    process.env.DRIVE_TOKEN_ENCRYPTION_KEY = "ab".repeat(32);
    delete process.env.BACKUP_SIGNING_KEY;
    delete process.env.DATABASE_URL;
  });

  // ------------------------------------------------------- decode guard
  describe("decodeBackupFile enforces the guard during unpacking", () => {
    it("a file past a small injected limit throws the too-large error (not corrupt)", () => {
      const text = "x".repeat(1000);
      const bomb = gzipSync(Buffer.from(text, "utf8"));
      expect(() => decodeBackupFile(bomb, 100)).toThrow(/بہت بڑا/);
      // And the same file is fine under a big enough limit.
      expect(decodeBackupFile(bomb, 2000)).toBe(text);
    });

    it("corrupt gzip still throws the corrupt error, not the too-large one", () => {
      const bad = Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.from("not-gzip-at-all")]);
      expect(() => decodeBackupFile(bad)).toThrow(/خراب/);
      expect(() => decodeBackupFile(bad)).not.toThrow(/بہت بڑا/);
    });

    it("a 1 GB bomb against a 1 KB limit is rejected fast — the guard engages during unpack, not after", async () => {
      // Streaming-gzip 1 GB of "x" (level 1: highly compressible, so
      // the .gz itself is ~1 MB and building it stays light). The old
      // code would unpack the whole 1 GB before checking the limit
      // (seconds + a 1 GB allocation on this box); maxOutputLength
      // makes gunzipSync throw after ~1 KB of output instead.
      const gz = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        const gzip = createGzip({ level: 1 });
        gzip.on("data", (c: Buffer) => chunks.push(c));
        gzip.on("error", reject);
        gzip.on("end", () => resolve(Buffer.concat(chunks)));
        const oneMb = Buffer.alloc(1024 * 1024, "x");
        for (let i = 0; i < 1024; i++) gzip.write(oneMb);
        gzip.end();
      });
      const t0 = Date.now();
      expect(() => decodeBackupFile(gz, 1024)).toThrow(/بہت بڑا/);
      const ms = Date.now() - t0;
      console.log(`v14 bomb test: 1 GB bomb vs 1 KB limit rejected in ${ms} ms`);
      expect(ms).toBeLessThan(3000);
    });
  });

  // ------------------------------------------------------ warning helper
  describe("backupRestoreWarning gains cannot-restore", () => {
    it("cannot-restore when the gzipped file passes 50 MB", () => {
      expect(backupRestoreWarning(51 * 1024 * 1024, 1024)).toBe("cannot-restore");
    });

    it("cannot-restore when the raw JSON passes the decompressed guard", () => {
      expect(backupRestoreWarning(1024, RESTORE_MAX_DECOMPRESSED_BYTES + 1)).toBe("cannot-restore");
    });

    it("cannot-restore wins over the softer warnings", () => {
      expect(
        backupRestoreWarning(RESTORE_MAX_UPLOAD_BYTES + 1, RESTORE_MAX_DECOMPRESSED_BYTES + 1),
      ).toBe("cannot-restore");
    });

    it("exactly at the caps is not cannot-restore (very-large still fires past 80%)", () => {
      expect(
        backupRestoreWarning(RESTORE_MAX_UPLOAD_BYTES, RESTORE_MAX_DECOMPRESSED_BYTES),
      ).toBe("size-very-large");
    });
  });

  // ------------------------------------------------------ deliverBackup
  describe("deliverBackup never blesses an unrestorable file", () => {
    it("a dump past the decompressed guard is delivered but NOT recorded as a good backup", async () => {
      const t = makeTestDb();
      const db = t.db;
      await seedBase(db);
      // Synthetic dump content past the guard (repetitive so the .gz
      // stays tiny — the raw size is what decides restorability).
      const dump = {
        filename: "school-backup-2026-12-26.json",
        content: "x".repeat(RESTORE_MAX_DECOMPRESSED_BYTES + 1024 * 1024),
        tableCounts: {},
        totalRows: 0,
        photosExcluded: { count: 0, bytes: 0 },
      };
      const res = await deliverBackup(
        db,
        { kind: "school", schoolId: TEST_SCHOOL_ID },
        dump,
        { scope: "school", schoolId: TEST_SCHOOL_ID },
      );
      expect(res.headers.get("x-backup-warning")).toBe("cannot-restore");
      // The file IS delivered (it is the only copy of the data).
      expect(res.headers.get("content-type")).toContain("application/gzip");
      // But it is NOT recorded: no last backup, so the stale warning
      // keeps treating the school as having no good backup.
      expect(await getLastBackup(db, "school", TEST_SCHOOL_ID)).toBeNull();
    });

    it("a small dump is still recorded (control)", async () => {
      const t = makeTestDb();
      const db = t.db;
      const base = await seedBase(db);
      await db.insert(students).values([
        { schoolId: TEST_SCHOOL_ID, classId: base.classAId, name: "Control Kid", admissionDate: "2026-01-05" },
      ]);
      const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
      const res = await deliverBackup(
        db,
        { kind: "school", schoolId: TEST_SCHOOL_ID },
        dump,
        { scope: "school", schoolId: TEST_SCHOOL_ID },
      );
      expect(res.headers.get("x-backup-warning")).toBeNull();
      const last = await getLastBackup(db, "school", TEST_SCHOOL_ID);
      expect(last).not.toBeNull();
      expect(last?.filename).toContain(".json.gz");
    });
  });

  // ------------------------------------------------------ Drive fallback
  describe("a Drive failure falls back to download AND says so", () => {
    async function connectDrive(db: ReturnType<typeof makeTestDb>["db"], opts: { expired?: boolean; corruptToken?: boolean } = {}) {
      const accessToken = opts.corruptToken ? "garbage-not-an-envelope" : encryptToken("fake-access-token");
      await db.insert(driveConnections).values({
        ownerType: "school",
        schoolId: TEST_SCHOOL_ID,
        adminUserId: null,
        encryptedAccessToken: accessToken,
        encryptedRefreshToken: encryptToken("fake-refresh-token"),
        expiresAt: opts.expired ? new Date(Date.now() - 60000) : new Date(Date.now() + 3600000),
        scope: "https://www.googleapis.com/auth/drive.file",
        driveEmail: "principal@test.local",
      });
    }

    it("upload throws → download with X-Backup-Drive-Failed, and the backup IS recorded (the download is good)", async () => {
      const t = makeTestDb();
      const db = t.db;
      await seedBase(db);
      await connectDrive(db);
      const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
      const throwingFetch = (async () => {
        throw new Error("Google is down");
      }) as unknown as typeof fetch;
      const res = await deliverBackup(
        db,
        { kind: "school", schoolId: TEST_SCHOOL_ID },
        dump,
        { scope: "school", schoolId: TEST_SCHOOL_ID },
        throwingFetch,
      );
      expect(res.headers.get("content-type")).toContain("application/gzip");
      expect(res.headers.get("x-backup-drive-failed")).toBe("1");
      // The download itself is a good backup, so it IS recorded.
      expect(await getLastBackup(db, "school", TEST_SCHOOL_ID)).not.toBeNull();
    });

    it("a corrupt stored token (decrypt throws) still falls back to download instead of killing the backup", async () => {
      const t = makeTestDb();
      const db = t.db;
      await seedBase(db);
      await connectDrive(db, { corruptToken: true });
      const dump = await buildSchoolDump(db, TEST_SCHOOL_ID);
      const res = await deliverBackup(
        db,
        { kind: "school", schoolId: TEST_SCHOOL_ID },
        dump,
        { scope: "school", schoolId: TEST_SCHOOL_ID },
      );
      expect(res.headers.get("content-type")).toContain("application/gzip");
      expect(res.headers.get("x-backup-drive-failed")).toBe("1");
      expect(await getLastBackup(db, "school", TEST_SCHOOL_ID)).not.toBeNull();
    });
  });
});
