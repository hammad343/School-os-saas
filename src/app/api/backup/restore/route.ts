import { getDb } from "@/db";
import { AdminUnauthorizedError, requireAdmin } from "@/lib/admin-auth";
import { logAudit } from "@/lib/audit";
import { authAdmin, err, ok } from "@/lib/route-helpers";
import { restoreBackup, RestoreError } from "@/lib/restore";

/**
 * POST /api/backup/restore — restore a school's backup dump.
 * SUPER-ADMIN ONLY (Claude restore note item 1 — the principal's
 * access was removed in v7: a principal can download their own backup,
 * but only the super-admin restores it). The target school comes from
 * the `schoolId` form field (the admin panel sends it). Accepts a
 * multipart upload with a `file` field (the JSON dump from POST
 * /api/backup) + `schoolId`. The dump must belong to that school, must
 * be HMAC-signed when it is version 3, must not contain rows owned by
 * another school, and must not contain cross-school foreign keys —
 * see src/lib/restore.ts. Restoring over live data never overwrites a
 * school's status/trial/code or an existing user's PIN/role, never
 * rewinds the fee counters, and never overwrites an audit row. A
 * legacy (unsigned v1/v2) dump restores too, and the response says so.
 * Every restore is audit-logged (`backup_restored`).
 */
export async function POST(req: Request) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  let admin: Awaited<ReturnType<typeof requireAdmin>>;
  try {
    admin = await requireAdmin();
  } catch (e) {
    if (e instanceof AdminUnauthorizedError) return err("Admin sign-in required.", 401);
    throw e;
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return err("بیک اپ فائل نہیں ملی۔", 400);
  }
  const schoolIdRaw = form.get("schoolId");
  const schoolId = typeof schoolIdRaw === "string" ? Number(schoolIdRaw) : NaN;
  if (!Number.isInteger(schoolId) || schoolId <= 0) {
    return err("اسکول منتخب کریں۔", 400);
  }
  const file = form.get("file");
  if (!file || typeof file === "string" || typeof file.text !== "function") {
    return err("بیک اپ فائل منتخب کریں۔", 400);
  }
  if (file.size > 5 * 1024 * 1024) {
    return err("بیک اپ فائل بہت بڑی ہے (زیادہ سے زیادہ 5 MB)۔", 400);
  }
  const text = await file.text();
  try {
    const result = await restoreBackup(getDb(), schoolId, text);
    const total = Object.values(result.rowsRestored).reduce((s, n) => s + n, 0);
    await logAudit(getDb(), {
      schoolId,
      actor: { kind: "admin", name: admin.name },
      action: "backup_restored",
      entityType: "school",
      entityId: schoolId,
      detail: `بیک اپ بحال — ${total} قطاریں${result.legacy ? " (پرانا بغیر دستخط والا بیک اپ)" : ""}`,
    });
    return ok({
      ok: true,
      rowsRestored: result.rowsRestored,
      sequencesReset: result.sequencesReset,
      sequencesSkipped: result.sequencesSkipped,
      legacy: result.legacy,
      auditRowsSkipped: result.auditRowsSkipped,
      note: result.legacy
        ? "بحالی مکمل — یہ پرانا بغیر دستخط والا بیک اپ تھا؛ اگلی بار نیا دستخط شدہ بیک اپ بنائیں۔ نئے صارفین کے PIN دوبارہ سیٹ کرنے ہوں گے، ورنہ وہ لاگ ان نہیں کر سکیں گے۔"
        : "بحالی مکمل — نئے صارفین کے PIN دوبارہ سیٹ کرنے ہوں گے، ورنہ وہ لاگ ان نہیں کر سکیں گے۔",
    });
  } catch (e) {
    if (e instanceof RestoreError) return err(e.message, 400);
    throw e;
  }
}
