import { NextResponse } from "next/server";
import type { Db } from "@/db";
import {
  backupRestoreWarning,
  gzipBackup,
  recordBackup,
  type BackupDump,
  type BackupRestoreWarning,
} from "./backup";
import {
  getDriveConnectionStatus,
  getValidAccessToken,
  uploadFileToDrive,
  type DriveOwner,
} from "./drive";

/**
 * backup-delivery.ts — Drive upload with download fallback (Workstream B).
 *
 * One flow for both owners (school Principal / super-admin):
 * 1. If a Drive connection exists, try to upload the dump to that owner's
 *    Drive (refreshing the token first when needed).
 * 2. Anything else — no connection, no/expired refresh token, upload
 *    failure — falls back to downloading the SAME file locally (same
 *    dated filename, same content). A backup never fails outright because
 *    Drive is down; the user always gets their file.
 * 3. Every backup is recorded (Drive or download) so the UI can show the
 *    last-backup date.
 *
 * C3 close-out (v12): the delivered file is GZIPPED
 * (`<filename>.json.gz`) for both destinations — a 52 MB JSON backup
 * compresses to ~5–8 MB, so every backup the app exports restores
 * under the 50 MB upload cap, and Drive multipart uploads (5 MB
 * limit) work for far larger schools. The recorded size is the
 * GZIPPED size (the file the user actually holds). The download
 * response carries the restorable-limit warning as headers
 * (`X-Backup-Warning`, plus the sizes and the excluded-photo count),
 * and the Drive JSON response carries the same fields — the UI shows
 * the warning at download time, so the user is never surprised by a
 * backup that will not restore.
 *
 * v14 (C3 round 2): a file past a restore cap ("cannot-restore") is
 * still delivered but NOT recorded as a good backup, and a Drive
 * failure is no longer silent (`X-Backup-Drive-Failed` header) — see
 * deliverBackup below.
 */
export async function deliverBackup(
  db: Db,
  owner: DriveOwner,
  dump: BackupDump,
  record: { scope: "school" | "admin"; schoolId?: number | null; adminUserId?: number | null },
  fetchFn: typeof fetch = fetch,
): Promise<NextResponse> {
  const uncompressedBytes = Buffer.byteLength(dump.content, "utf8");
  const gzipped = gzipBackup(dump.content);
  const filename = `${dump.filename}.gz`;
  const warning: BackupRestoreWarning = backupRestoreWarning(gzipped.length, uncompressedBytes);
  // v14 (C3 close-out round 2): a file past a restore cap is still
  // DELIVERED — it is the only copy of the data — but it is NOT a good
  // backup: it is not recorded, so the last-backup date + 7-day stale
  // warning keep pointing at the last GOOD backup.
  const cannotRestore = warning === "cannot-restore";
  // v14: set when the owner WAS Drive-connected but the backup did not
  // reach Drive (token unusable or upload failed) and fell back to a
  // download — the UI must say so instead of letting the principal
  // believe the copy is on Drive. False when Drive was never
  // connected (download is the normal path then).
  let driveFailed = false;
  const status = await getDriveConnectionStatus(db, owner);
  if (status.connected) {
    try {
      // v14: the token call sits INSIDE the try now. It can throw
      // (e.g. a corrupt stored token failing decryption) — the old
      // code let that kill the whole backup with neither a Drive copy
      // nor a download. Now any token/upload error falls through to
      // the local download below.
      const accessToken = await getValidAccessToken(db, owner, fetchFn);
      if (accessToken) {
        const driveFileId = await uploadFileToDrive(accessToken, filename, gzipped, fetchFn);
        if (!cannotRestore) {
          await recordBackup(db, {
            ...record,
            filename,
            destination: "drive",
            driveFileId,
            sizeBytes: gzipped.length,
          });
        }
        return NextResponse.json({
          ok: true,
          destination: "drive",
          filename,
          driveFileId,
          rows: dump.totalRows,
          sizeBytes: gzipped.length,
          uncompressedBytes,
          warning,
          cannotRestore,
          photosExcluded: dump.photosExcluded,
        });
      }
      // Connected but no usable token (expired, no refresh token, or
      // the refresh failed) — the download below is the fallback.
      driveFailed = true;
    } catch {
      // Upload or token error — fall through to the local download.
      driveFailed = true;
    }
  }
  if (!cannotRestore) {
    await recordBackup(db, { ...record, filename, destination: "download", sizeBytes: gzipped.length });
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/gzip",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "X-Backup-Size-Bytes": String(gzipped.length),
    "X-Backup-Uncompressed-Bytes": String(uncompressedBytes),
  };
  if (warning) headers["X-Backup-Warning"] = warning;
  if (driveFailed) headers["X-Backup-Drive-Failed"] = "1";
  if (dump.photosExcluded.count > 0) {
    headers["X-Backup-Photos-Excluded"] = String(dump.photosExcluded.count);
  }
  return new NextResponse(gzipped as unknown as BodyInit, { headers });
}
