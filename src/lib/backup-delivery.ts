import { NextResponse } from "next/server";
import type { Db } from "@/db";
import { recordBackup, type BackupDump } from "./backup";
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
 */
export async function deliverBackup(
  db: Db,
  owner: DriveOwner,
  dump: BackupDump,
  record: { scope: "school" | "admin"; schoolId?: number | null; adminUserId?: number | null },
  fetchFn: typeof fetch = fetch,
): Promise<NextResponse> {
  const sizeBytes = Buffer.byteLength(dump.content, "utf8");
  const status = await getDriveConnectionStatus(db, owner);
  if (status.connected) {
    const accessToken = await getValidAccessToken(db, owner, fetchFn);
    if (accessToken) {
      try {
        const driveFileId = await uploadFileToDrive(accessToken, dump.filename, dump.content, fetchFn);
        await recordBackup(db, {
          ...record,
          filename: dump.filename,
          destination: "drive",
          driveFileId,
          sizeBytes,
        });
        return NextResponse.json({
          ok: true,
          destination: "drive",
          filename: dump.filename,
          driveFileId,
          rows: dump.totalRows,
        });
      } catch {
        // Upload failed — fall through to the local download below.
      }
    }
  }
  await recordBackup(db, { ...record, filename: dump.filename, destination: "download", sizeBytes });
  return new NextResponse(dump.content, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${dump.filename}"`,
    },
  });
}
