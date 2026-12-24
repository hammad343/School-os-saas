import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, err, ok } from "@/lib/route-helpers";
import { buildSchoolDump, getLastBackup } from "@/lib/backup";
import { getDriveConnectionStatus, isDriveConfigured } from "@/lib/drive";
import { isDriveEncryptionConfigured } from "@/lib/drive-crypto";
import { deliverBackup } from "@/lib/backup-delivery";
import { isSchoolWide } from "@/lib/scope";

/**
 * GET /api/backup — last-backup info for this school.
 * POST /api/backup — manual per-school backup (Principal / admin only).
 * Builds the JSON dump for ONLY this school, uploads it to the
 * Principal's own Drive when connected, otherwise downloads the SAME
 * file locally (download fallback works with NO OAuth set up).
 */
export async function GET() {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  // H2: the dump covers the WHOLE school (all branches, salaries,
  // B-Form numbers) — a branch-admin must not download it, nor even
  // see last-backup info for it. Principal / school-wide admin only.
  if (!isSchoolWide(r.user)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const db = getDb();
  const last = await getLastBackup(db, "school", r.user.schoolId);
  const drive = await getDriveConnectionStatus(db, { kind: "school", schoolId: r.user.schoolId });
  return ok({
    configured: isDriveConfigured(),
    encryptionConfigured: isDriveEncryptionConfigured(),
    connected: drive.connected,
    driveEmail: drive.driveEmail,
    lastBackup: last,
  });
}

export async function POST() {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  // H2: same school-wide gate as the GET — see above.
  if (!isSchoolWide(r.user)) return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  const db = getDb();
  const dump = await buildSchoolDump(db, r.user.schoolId);
  return deliverBackup(db, { kind: "school", schoolId: r.user.schoolId }, dump, {
    scope: "school",
    schoolId: r.user.schoolId,
  });
}
