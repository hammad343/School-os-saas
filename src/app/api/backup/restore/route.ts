import { getDb } from "@/db";
import { AdminUnauthorizedError, requireAdmin } from "@/lib/admin-auth";
import { logAudit } from "@/lib/audit";
import { decodeBackupFile, RESTORE_MAX_UPLOAD_BYTES } from "@/lib/backup";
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
 * Size limit (C3, v12 close-out, re-sized in v14): 50 MB on the
 * UPLOADED file — plain JSON or `.json.gz` alike. The export format
 * is now gzip (see src/lib/backup.ts): a 52.1 MB JSON backup (440k
 * attendance rows, the exact file Claude's re-review showed the app
 * exporting and then refusing) compresses to ~5–8 MB, so every backup
 * the app exports restores. A plain-JSON upload over 50 MB is still
 * refused — an old plain backup over 50 MB can simply be gzipped by
 * hand and uploaded (contents + signature unchanged). A second guard
 * caps the DECOMPRESSED size at 75 MB (v14 — was 250 MB in v12;
 * re-sized by measurement: a 100.2 MB restore took 105.8 s, too
 * close to the 120 s request cap), enforced DURING unpacking via
 * `maxOutputLength`, so a corrupt or hostile gzip bomb can never
 * make the server parse hundreds of MB of JSON into memory.
 * The 50 MB check here is the route's own cap — but the route alone
 * cannot enforce it: while this route stays inside the middleware
 * matcher, Next cuts request bodies at ~10 MB before this handler
 * ever runs (reproduced 24 Dec 2026: an 8 MB upload reached the
 * parser, 15 MB failed with "backup file not found"). So this route
 * MUST stay excluded from the matcher in src/middleware.ts (the
 * coordinator's change, NOT this file):
 *   matcher: ["/((?!_next/static|_next/image|favicon.ico|api/backup/restore).*)"]
 * Excluding it loses NO protection: this handler enforces super-admin
 * itself (authAdmin + requireAdmin below — 401 without a valid admin
 * session), so middleware's admin-cookie check for this path is
 * redundant. A body over the cap is rejected on Content-Length BEFORE
 * parsing, so a huge upload is never buffered just to be refused.
 * Student photos are NOT in backups (v12 — `photo_data` is stripped
 * at export; a restore leaves photos empty until re-uploaded). The
 * old comment here claimed that while photos were in fact dumped;
 * the code now matches the claim.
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
    if (Number.isFinite(total) && total > (RESTORE_MAX_UPLOAD_BYTES + 1024 * 1024)) {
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
  if (file.size > RESTORE_MAX_UPLOAD_BYTES) {
    // v14 (Claude Part 2 minor): an old plain-JSON backup over 50 MB
    // can simply be gzipped by hand and uploaded — its contents and
    // signature do not change — so say so instead of only pointing at
    // a fresh download (useless when the live data is already gone).
    return err("بیک اپ فائل بہت بڑی ہے (زیادہ سے زیادہ 50 MB) — پرانا سادہ JSON بیک اپ ہو تو اسے ہاتھ سے gzip کر کے اپ لوڈ کریں، یا نیا .json.gz بیک اپ ڈاؤن لوڈ کریں۔", 400);
  }
  // C3 close-out (v12): the export format is gzip — decode here
  // (plain JSON passes through unchanged, so old backups still
  // restore). Corrupt gzip / over the decompressed guard → 400.
  let text: string;
  try {
    text = decodeBackupFile(Buffer.from(await file.arrayBuffer()));
  } catch (e) {
    return err(e instanceof Error ? e.message : "بیک اپ فائل نہیں کھل سکی۔", 400);
  }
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
    // v14 (C3 close-out round 2): the restore response must say the
    // photos were not in the backup when any were excluded — the v12
    // response mentioned PIN resets only, so an admin could restore
    // into an empty DB and discover the missing photos later.
    const photoNote =
      result.photosExcluded.count > 0
        ? ` ${result.photosExcluded.count} طلبہ کی تصویریں اس بیک اپ میں شامل نہیں تھیں — بحالی کے بعد انہیں دوبارہ اپ لوڈ کریں۔`
        : "";
    await logAudit(getDb(), {
      schoolId,
      actor: { kind: "admin", name: admin.name },
      action: "backup_restored",
      entityType: "school",
      entityId: schoolId,
      detail: `بیک اپ بحال — ${total} قطاریں${result.mode === "replace" ? `، ${deletedTotal} پرانی قطاریں ہٹائی گئیں` : ""}${result.legacy ? " (پرانا بغیر دستخط والا بیک اپ — واضح اجازت سے)" : ""}${asMissing ? " (غائب اسکول کے طور پر)" : ""}${result.photosExcluded.count > 0 ? `، ${result.photosExcluded.count} تصویریں شامل نہیں تھیں` : ""}`,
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
      photosExcluded: result.photosExcluded,
      note: result.legacy
        ? "بحالی مکمل — یہ پرانا بغیر دستخط والا بیک اپ تھا؛ اگلی بار نیا دستخط شدہ بیک اپ بنائیں۔ نئے صارفین کے PIN دوبارہ سیٹ کرنے ہوں گے، ورنہ وہ لاگ ان نہیں کر سکیں گے۔" + photoNote
        : "بحالی مکمل — نئے صارفین کے PIN دوبارہ سیٹ کرنے ہوں گے، ورنہ وہ لاگ ان نہیں کر سکیں گے۔" + photoNote,
    });
  } catch (e) {
    if (e instanceof RestoreError) return err(e.message, 400);
    throw e;
  }
}
