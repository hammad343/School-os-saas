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
  const status = await getDriveConnectionStatus(db, owner);
  if (status.connected) {
    const accessToken = await getValidAccessToken(db, owner, fetchFn);
    if (accessToken) {
      try {
        const driveFileId = await uploadFileToDrive(accessToken, filename, gzipped, fetchFn);
        await recordBackup(db, {
          ...record,
          filename,
          destination: "drive",
          driveFileId,
          sizeBytes: gzipped.length,
        });
        return NextResponse.json({
          ok: true,
          destination: "drive",
          filename,
          driveFileId,
          rows: dump.totalRows,
          sizeBytes: gzipped.length,
          uncompressedBytes,
          warning,
          photosExcluded: dump.photosExcluded,
        });
      } catch {
        // Upload failed — fall through to the local download below.
      }
    }
  }
  await recordBackup(db, { ...record, filename, destination: "download", sizeBytes: gzipped.length });
  const headers: Record<string, string> = {
    "Content-Type": "application/gzip",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "X-Backup-Size-Bytes": String(gzipped.length),
    "X-Backup-Uncompressed-Bytes": String(uncompressedBytes),
  };
  if (warning) headers["X-Backup-Warning"] = warning;
  if (dump.photosExcluded.count > 0) {
    headers["X-Backup-Photos-Excluded"] = String(dump.photosExcluded.count);
  }
  return new NextResponse(gzipped as unknown as BodyInit, { headers });
}
