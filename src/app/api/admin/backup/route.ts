import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authAdmin, err, ok } from "@/lib/route-helpers";
import { buildAdminDump, getLastBackup } from "@/lib/backup";
import { getDriveConnectionStatus, isDriveConfigured } from "@/lib/drive";
import { isDriveEncryptionConfigured } from "@/lib/drive-crypto";
import { deliverBackup } from "@/lib/backup-delivery";
import { requireAdmin } from "@/lib/admin-auth";

/**
 * GET /api/admin/backup — last admin backup info.
 * POST /api/admin/backup — super-admin inventory backup (spec §8):
 * counts/status ONLY — never school data. Delivered to the admin's
 * Drive when connected, otherwise downloaded.
 */
export async function GET() {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const admin = await requireAdmin();
  const db = getDb();
  const last = await getLastBackup(db, "admin", admin.id);
  const drive = await getDriveConnectionStatus(db, { kind: "admin", adminUserId: admin.id });
  return ok({
    configured: isDriveConfigured(),
    encryptionConfigured: isDriveEncryptionConfigured(),
    connected: drive.connected,
    driveEmail: drive.driveEmail,
    lastBackup: last,
  });
}

export async function POST() {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const admin = await requireAdmin();
  const db = getDb();
  const dump = await buildAdminDump(db);
  return deliverBackup(db, { kind: "admin", adminUserId: admin.id }, dump, {
    scope: "admin",
    adminUserId: admin.id,
  });
}
