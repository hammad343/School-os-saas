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
 * rewinds the fee counters, and never overwrites an audit row.
 * Optional form fields (admin UI checkboxes):
 * - `mode=replace` (H7): delete this school's rows the dump does not
 *   contain first, so the dump becomes the truth. Default is merge
 *   (upsert only, live rows the dump never had stay).
 * - `allowLegacy=true` (M10): accept an unsigned v1/v2 dump. Default
 *   is to REJECT unsigned legacy dumps.
 * - `asMissing=true` (M12): the target school does not exist yet —
 *   the schoolId is read from the dump itself and the school is
 *   created with the backup's id, a fresh login code and trial status.
 * Every restore is audit-logged (`backup_restored`).
 *
 * Size limit (C3): 50 MB — a full school year of attendance for 300
 * students measures ~7 MB compact (19,000-row drill dump: 2,351,876
 * bytes, ~124 bytes/row, extrapolated), and student photos are not in
 * the dump; 50 MB leaves ~7x headroom. The 50 MB check here is the
 * route's own cap — but the route alone cannot enforce it: while this
 * route stays inside the middleware matcher, Next cuts request bodies
 * at ~10 MB before this handler ever runs (reproduced 24 Dec 2026: an
 * 8 MB upload reached the parser, 15 MB failed with "backup file not
 * found"). So this route MUST stay excluded from the matcher in
 * src/middleware.ts (the coordinator's change, NOT this file):
 *   matcher: ["/((?!_next/static|_next/image|favicon.ico|api/backup/restore).*)"]
 * Excluding it loses NO protection: this handler enforces super-admin
 * itself (authAdmin + requireAdmin below — 401 without a valid admin
 * session), so middleware's admin-cookie check for this path is
 * redundant. A body over the cap is rejected on Content-Length BEFORE
 * parsing, so a huge upload is never buffered just to be refused.
 * The live HTTP check above 10 MB still needs that exclusion — the
 * direct-handler test (tests/restore-v11.test.ts) proves the route
 * itself accepts a >10 MB file; the coordinator verifies it live once
 * the matcher exclusion lands.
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
  // C3 (a, v11): reject an over-cap body BEFORE parsing it — a huge
  // upload must not be buffered just to be refused. The file cap is
  // 50 MB; 1 MB of headroom covers the multipart framing around it.
  // When the client streams without a Content-Length the file.size
  // check below still applies after parsing.
  const contentLength = req.headers.get("content-length");
  if (contentLength !== null) {
    const total = Number(contentLength);
    if (Number.isFinite(total) && total > 51 * 1024 * 1024) {
      return err("بیک اپ فائل بہت بڑی ہے (زیادہ سے زیادہ 50 MB)۔", 400);
    }
  }
  try {
    form = await req.formData();
  } catch {
    return err("بیک اپ فائل نہیں ملی۔", 400);
  }
  const schoolIdRaw = form.get("schoolId");
  const asMissing = form.get("asMissing") === "true";
  const file = form.get("file");
  if (!file || typeof file === "string" || typeof file.text !== "function") {
    return err("بیک اپ فائل منتخب کریں۔", 400);
  }
  if (file.size > 50 * 1024 * 1024) {
    return err("بیک اپ فائل بہت بڑی ہے (زیادہ سے زیادہ 50 MB)۔", 400);
  }
  const text = await file.text();
  // M12: "Restore as missing school" — no schoolId in the form; the
  // target is the school the dump itself belongs to.
  let schoolId = typeof schoolIdRaw === "string" ? Number(schoolIdRaw) : NaN;
  if (asMissing) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      schoolId = typeof parsed.schoolId === "number" ? parsed.schoolId : NaN;
    } catch {
      schoolId = NaN;
    }
    if (!Number.isInteger(schoolId) || schoolId <= 0) {
      return err("بیک اپ فائل میں اسکول کی شناخت نہیں ملی۔", 400);
    }
  } else if (!Number.isInteger(schoolId) || schoolId <= 0) {
    return err("اسکول منتخب کریں۔", 400);
  }
  try {
    const result = await restoreBackup(getDb(), schoolId, text, {
      mode: form.get("mode") === "replace" ? "replace" : "merge",
      allowLegacy: form.get("allowLegacy") === "true",
      asMissingSchool: asMissing,
    });
    const total = Object.values(result.rowsRestored).reduce((s, n) => s + n, 0);
    const deletedTotal = Object.values(result.rowsDeleted).reduce((s, n) => s + n, 0);
    await logAudit(getDb(), {
      schoolId,
      actor: { kind: "admin", name: admin.name },
      action: "backup_restored",
      entityType: "school",
      entityId: schoolId,
      detail: `بیک اپ بحال — ${total} قطاریں${result.mode === "replace" ? `، ${deletedTotal} پرانی قطاریں ہٹائی گئیں` : ""}${result.legacy ? " (پرانا بغیر دستخط والا بیک اپ — واضح اجازت سے)" : ""}${asMissing ? " (غائب اسکول کے طور پر)" : ""}`,
    });
    return ok({
      ok: true,
      rowsRestored: result.rowsRestored,
      rowsDeleted: result.rowsDeleted,
      mode: result.mode,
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
