import { asc, desc, eq } from "drizzle-orm";
import { and, inArray, isNotNull } from "drizzle-orm";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import { createHmac, timingSafeEqual } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Db } from "@/db";
import {
  admissionEnquiries,
  advances,
  attendance,
  attendanceCodes,
  auditLog,
  backupRecords,
  biseEntries,
  branches,
  busStatus,
  classes,
  examSubjects,
  exams,
  expenses,
  feeBills,
  feeCounters,
  feeHeads,
  feePayments,
  homework,
  homeworkSubmissions,
  hostelAllotments,
  hostelBeds,
  hostelRooms,
  inventoryItems,
  inventoryMoves,
  leaveRequests,
  lessonPlans,
  libraryBooks,
  libraryIssues,
  marks,
  notices,
  paperQuestions,
  papers,
  parentStudents,
  payroll,
  questionBank,
  routeStops,
  schools,
  staff,
  staffAttendance,
  students,
  teacherClasses,
  timetable,
  transportRoutes,
  users,
} from "@/db/schema";

/**
 * backup.ts — manual backup dumps (spec §8).
 *
 * A dump is a plain JSON file a Principal can download or send to their
 * Google Drive. It is a DATA backup, not a credential backup:
 * - `sessions` is NEVER dumped (a backup must never revive a login).
 * - `users.pin_hash` is NEVER dumped (the column is omitted). A restored
 *   backup therefore needs PINs re-set (see src/lib/restore.ts — restored
 *   users get an unusable placeholder hash until their PIN is reset).
 * - `students.photo_data` is NEVER dumped (v12, C3 close-out — ID
 *   photos are base64 blobs up to ~200 KB each; a few hundred would
 *   pass the restore cap alone. Photos are re-uploadable after a
 *   restore; the exclusion is counted in `photosExcluded`).
 * - `admin_users` / `admin_sessions` are NEVER dumped.
 * - `fee_counters` IS dumped (v2): after a restore the challan/receipt
 *   series continue exactly where they left off instead of re-seeding
 *   from the max. `audit_log` IS dumped (v2): the history comes back
 *   with the data. Both are school-scoped, so the per-school filter
 *   applies to them exactly like every other table.
 * - Every other school table is dumped filtered by `school_id`.
 *   No other school's rows can appear in a per-school dump.
 *
 * Delivery (v12, C3 close-out): the dump is GZIPPED on delivery
 * (download + Drive) as `<filename>.json.gz` — a 52 MB JSON backup
 * compresses to ~5–8 MB, so every backup the app exports restores
 * under the 50 MB upload cap. The restore route accepts both plain
 * JSON (old backups) and .json.gz. See the caps + warning helpers
 * below (`RESTORE_MAX_UPLOAD_BYTES` etc.).
 *
 * Signing (v3, Claude restore note item 2): every dump carries an
 * HMAC-SHA256 `signature` over the whole payload (canonical JSON —
 * keys sorted, so the file's key order does not matter). The key is
 * derived from `BACKUP_SIGNING_KEY` when set, else `SESSION_SECRET`,
 * with a purpose string, so it is NOT the secret itself and a leaked
 * dump signature says nothing about sessions. Dumps signed under the
 * old SESSION_SECRET-derived key still verify after the separate key
 * is set (see `verifyBackupSignature`). Restore REQUIRES a valid
 * signature on version-3 dumps and rejects edited/unsigned ones;
 * version-1/2 dumps (made before signing existed) are rejected by
 * default and restore only with an explicit admin "allow legacy"
 * switch — see src/lib/restore.ts for the rule.
 *
 * The super-admin backup is DIFFERENT: counts/status only, never school
 * data (spec §8) — it is a system inventory, not a data dump.
 */

interface BackupTable {
  name: string;
  table: AnyPgTable;
}

/** All school-scoped tables, in FK-safe restore order (parents first). */
export const BACKUP_TABLES: BackupTable[] = [
  { name: "schools", table: schools },
  // Branches BEFORE users: users.branchId references branches(id).
  { name: "branches", table: branches },
  { name: "users", table: users },
  { name: "classes", table: classes },
  { name: "teacher_classes", table: teacherClasses },
  { name: "students", table: students },
  { name: "parent_students", table: parentStudents },
  { name: "hostel_rooms", table: hostelRooms },
  { name: "hostel_beds", table: hostelBeds },
  { name: "hostel_allotments", table: hostelAllotments },
  { name: "fee_heads", table: feeHeads },
  { name: "fee_bills", table: feeBills },
  { name: "fee_payments", table: feePayments },
  { name: "fee_counters", table: feeCounters },
  { name: "attendance", table: attendance },
  { name: "attendance_codes", table: attendanceCodes },
  { name: "staff", table: staff },
  { name: "staff_attendance", table: staffAttendance },
  { name: "advances", table: advances },
  { name: "payroll", table: payroll },
  { name: "leave_requests", table: leaveRequests },
  { name: "exams", table: exams },
  { name: "exam_subjects", table: examSubjects },
  { name: "marks", table: marks },
  { name: "bise_entries", table: biseEntries },
  { name: "timetable", table: timetable },
  { name: "homework", table: homework },
  { name: "homework_submissions", table: homeworkSubmissions },
  { name: "lesson_plans", table: lessonPlans },
  { name: "question_bank", table: questionBank },
  { name: "papers", table: papers },
  { name: "paper_questions", table: paperQuestions },
  { name: "transport_routes", table: transportRoutes },
  { name: "route_stops", table: routeStops },
  { name: "bus_status", table: busStatus },
  { name: "library_books", table: libraryBooks },
  { name: "library_issues", table: libraryIssues },
  { name: "notices", table: notices },
  { name: "admission_enquiries", table: admissionEnquiries },
  { name: "inventory_items", table: inventoryItems },
  { name: "inventory_moves", table: inventoryMoves },
  { name: "expenses", table: expenses },
  { name: "audit_log", table: auditLog },
];

/** Strip credential columns from a row before it enters a dump.
 *
 * C3 close-out (v12): student ID photos (`photo_data`, base64, up to
 * ~200 KB each) are ALSO excluded. A few hundred photos would pass
 * the restore cap on their own and make backup size unpredictable —
 * and they are not core records (fees, attendance, marks, payroll are
 * unaffected by a missing photo). Photos are re-uploadable after a
 * restore; an unrestorable backup is not recoverable at all. The
 * count + bytes excluded are reported in the dump payload
 * (`photosExcluded`) and in the download/delivery response, so the
 * exclusion is never silent. (Claude's v11 re-review found the old
 * route comment claiming photos were NOT in the dump while they were
 * — only pinHash was stripped. The code now matches the claim.)
 */
export interface PhotoExclusionStats {
  count: number;
  bytes: number;
}

function sanitize(
  tableName: string,
  row: Record<string, unknown>,
  photoStats?: PhotoExclusionStats,
): Record<string, unknown> {
  const out = { ...row };
  if (tableName === "users") delete out.pinHash;
  if (tableName === "students") {
    // Always drop the key (even when null): a dump never mentions
    // photoData at all, so no reader has to guess what a null means.
    if (typeof out.photoData === "string" && out.photoData.length > 0 && photoStats) {
      photoStats.count += 1;
      photoStats.bytes += Buffer.byteLength(out.photoData, "utf8");
    }
    delete out.photoData;
  }
  return out;
}

async function dumpTable(
  db: Db,
  def: BackupTable,
  schoolId: number | null,
  photoStats?: PhotoExclusionStats,
): Promise<Record<string, unknown>[]> {
  // Tables without a school_id column: schools (the school row itself)
  // is filtered by id; everything else is filtered by school_id.
  const rows = (await db.select().from(def.table as never)) as unknown as Record<string, unknown>[];
  const filtered =
    schoolId === null
      ? rows
      : rows.filter((r) =>
          def.name === "schools" ? r.id === schoolId : r.schoolId === schoolId,
        );
  return filtered.map((r) => sanitize(def.name, r, photoStats));
}

/**
 * Join tables carry no school_id of their own (teacher_classes,
 * parent_students) — a join row belongs to the school when BOTH ends
 * do. The P2a dump filtered them by `r.schoolId`, which is always
 * undefined on these rows, so every dump silently DROPPED all parent
 * links and teacher-class assignments (found while verifying Claude's
 * item 4 — the restore round-trip test never seeded a join row, so the
 * 0 == 0 counts matched). The caller passes the membership test built
 * from the tables dumped before this one.
 */
async function dumpJoinTable(
  db: Db,
  def: BackupTable,
  isSchoolRow: (row: Record<string, unknown>) => boolean,
  photoStats?: PhotoExclusionStats,
): Promise<Record<string, unknown>[]> {
  const rows = (await db.select().from(def.table as never)) as unknown as Record<string, unknown>[];
  return rows.filter((r) => isSchoolRow(r)).map((r) => sanitize(def.name, r, photoStats));
}

/** Dated filename, e.g. school-backup-2026-12-21.json (UTC date). */
export function backupFilename(scope: "school" | "admin", now = new Date()): string {
  const date = now.toISOString().slice(0, 10);
  return scope === "admin" ? `school-os-admin-inventory-${date}.json` : `school-backup-${date}.json`;
}

/**
 * C3 close-out (v12) — gzip export + restore caps.
 *
 * The v11 bug, found by Claude's re-review: the app exported a 52.1 MB
 * plain-JSON backup (440k attendance rows) that its own restore route
 * refused on the 50 MB cap. The export format is now gzip: the SAME
 * 52 MB of JSON compresses to ~5–8 MB (attendance JSON is highly
 * repetitive), so every backup the app can export is far under the
 * cap, downloads are ~7x smaller on school internet, and Drive
 * multipart uploads (5 MB limit) work for far larger schools.
 *
 * v14 (C3 round 2) — the decompressed guard was re-sized by
 * MEASUREMENT, not by Claude's extrapolation. The probe (real PGlite,
 * this VM; see v14 APPLIED.md) restored 51.0 / 75.6 / 100.2 MB of
 * JSON: peak RSS 972 / 1175 / 1069 MB, restore 93.7 / 80.7 / 105.8 s.
 * Memory alone would allow 100 MB — Claude's "67 MB → 1.8 GB, OOM
 * around 100–150 MB" did NOT reproduce here (100.2 MB peaked at
 * 1069 MB RSS). But TIME is the binding constraint: 105.8 s at
 * 100.2 MB is only 14 s under the live 120 s request cap, and the
 * live host may be slower. So the guard is 75 MB: worst observed
 * live peak ≈ 1175 MB + ~250 MB Next.js overhead ≈ 1.43 GB (under
 * the ~1.5 GB budget on the shared 3 GB plan), restore 80.7 s (a
 * comfortable margin under 120 s). A 50 MB .json.gz file is ~350 MB
 * of JSON — far past this guard, so such a file is refused at
 * restore (and export now warns "cannot be restored" instead of
 * blessing it — see deliverBackup).
 *
 * Caps (all on the UPLOADED file unless stated):
 * - `RESTORE_MAX_UPLOAD_BYTES` (50 MB): the restore route refuses a
 *   larger uploaded file — plain JSON or .json.gz alike.
 * - `RESTORE_MAX_DECOMPRESSED_BYTES` (75 MB, v14 — was 250 MB in
 *   v12): a second guard on the DECOMPRESSED size, so a hostile or
 *   corrupt gzip bomb can never make the server parse hundreds of MB
 *   of JSON into memory. Enforced DURING unpacking via
 *   `maxOutputLength` (see decodeBackupFile), not after it.
 * - Warnings fire at 80% of each cap, at download time.
 */
export const RESTORE_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const RESTORE_MAX_DECOMPRESSED_BYTES = 75 * 1024 * 1024;
export const BACKUP_WARN_UPLOAD_BYTES = 40 * 1024 * 1024;
export const BACKUP_WARN_DECOMPRESSED_BYTES = 60 * 1024 * 1024;

/** Gzip magic bytes (RFC 1952). */
export function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

/** Gzip a dump's JSON text for delivery (download + Drive). */
export function gzipBackup(content: string): Buffer {
  return gzipSync(Buffer.from(content, "utf8"));
}

/**
 * Decode an uploaded backup file: plain JSON passes through, a .json.gz
 * file is gunzipped first. Throws a plain Error (Urdu message — the
 * restore route turns it into a 400) when the file is corrupt gzip or
 * decompresses past the guard. `maxDecompressedBytes` is a parameter
 * only so tests can exercise the guard without building a 75 MB file.
 *
 * v14 (P0, Claude's WITH-CODE re-review): the output cap is enforced
 * DURING unpacking, not after it. The v12 code called gunzipSync with
 * no limit and checked the size afterwards — a 1.94 MB upload
 * unpacking to 2,000 MB killed Claude's test process before the check
 * ever ran. `maxOutputLength` makes the library stop the moment the
 * output passes the limit (+1 so a file exactly at the limit still
 * passes, and the length check below then decides it). The limit error
 * is a RangeError with code ERR_BUFFER_TOO_LARGE (verified in node);
 * any other zlib error (e.g. Z_DATA_ERROR) is a corrupt file.
 */
export function decodeBackupFile(buf: Buffer, maxDecompressedBytes = RESTORE_MAX_DECOMPRESSED_BYTES): string {
  if (!isGzipBuffer(buf)) return buf.toString("utf8");
  let out: Buffer;
  try {
    out = gunzipSync(buf, { maxOutputLength: maxDecompressedBytes + 1 });
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error("بیک اپ کھولنے پر بہت بڑا ہے (زیادہ سے زیادہ 75 MB) — بحالی ممکن نہیں۔");
    }
    throw new Error("بیک اپ فائل خراب ہے (gzip نہیں کھل سکی) — نیا بیک اپ ڈاؤن لوڈ کریں۔");
  }
  if (out.length > maxDecompressedBytes) {
    throw new Error("بیک اپ کھولنے پر بہت بڑا ہے (زیادہ سے زیادہ 75 MB) — بحالی ممکن نہیں۔");
  }
  return out.toString("utf8");
}

export type BackupRestoreWarning = "size-near-limit" | "size-very-large" | "cannot-restore" | null;

/**
 * Download-time warning code for a backup, from its gzipped + raw
 * sizes. "cannot-restore" (v14) fires when the file is past a restore
 * cap — gzipped past 50 MB or raw JSON past the decompressed guard —
 * and wins over both softer warnings: the file WILL be delivered (it
 * is the only copy of the data) but must NOT be recorded as a good
 * backup (see deliverBackup). "size-very-large" (raw JSON past 80% of
 * the decompressed guard) is next, then "size-near-limit" (gzipped
 * past 40 MB). Null means comfortably restorable.
 */
export function backupRestoreWarning(gzippedBytes: number, uncompressedBytes: number): BackupRestoreWarning {
  if (gzippedBytes > RESTORE_MAX_UPLOAD_BYTES || uncompressedBytes > RESTORE_MAX_DECOMPRESSED_BYTES) {
    return "cannot-restore";
  }
  if (uncompressedBytes > BACKUP_WARN_DECOMPRESSED_BYTES) return "size-very-large";
  if (gzippedBytes > BACKUP_WARN_UPLOAD_BYTES) return "size-near-limit";
  return null;
}

/**
 * Canonical JSON: the same value always serialises to the same string,
 * whatever key order the file was saved in. The HMAC is computed over
 * this, never over the raw file text — a dump re-saved by a JSON
 * formatter (different key order, different whitespace) still verifies
 * as long as no VALUE changed.
 */
export function canonicalJson(value: unknown): string {
  // Dates travel as ISO strings in the JSON file (JSON.stringify turns
  // a Date into its ISO string) — but the payload is signed BEFORE
  // stringifying, while a Date is still a Date object. A Date serialised
  // as `{}` (it has no enumerable keys) would never match its ISO
  // string after a round-trip, so EVERY signed dump failed verification
  // (found 23 Dec 2026: all 11 restore tests failed on the signature).
  // Normalise Dates to their ISO string on both sides of the round-trip.
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * Domain-separated signing key for backups (M11). Prefer the dedicated
 * `BACKUP_SIGNING_KEY`; fall back to `SESSION_SECRET` when it is unset,
 * so dumps signed before the separate key existed keep verifying.
 * The derived key is NEVER the raw secret itself.
 */
export function getBackupSigningKey(secret?: string): Buffer {
  const raw = secret ?? process.env.BACKUP_SIGNING_KEY ?? process.env.SESSION_SECRET;
  if (!raw) {
    throw new Error(
      "BACKUP_SIGNING_KEY (or SESSION_SECRET) is not set. Copy .env.example to .env.local and fill it in.",
    );
  }
  return createHmac("sha256", raw).update("school-os-backup-signing-v1").digest();
}

/** HMAC-SHA256 (hex) of a dump payload — the object WITHOUT its `signature` field. */
export function signBackupPayload(payload: Record<string, unknown>, secret?: string): string {
  return createHmac("sha256", getBackupSigningKey(secret)).update(canonicalJson(payload)).digest("hex");
}

/**
 * Verify a parsed dump's signature. Returns true only when the dump
 * carries a string `signature` that matches the payload (everything
 * except `signature` itself). Timing-safe comparison.
 *
 * Key rotation (M11): when BACKUP_SIGNING_KEY is set, dumps signed
 * with it verify first; a dump signed under the OLD key (SESSION_SECRET
 * — the only key before the separate one existed) is still accepted,
 * so setting the new key never orphans an existing signed backup.
 * An explicit `secret` overrides both (tests).
 */
export function verifyBackupSignature(dump: Record<string, unknown>, secret?: string): boolean {
  const signature = dump.signature;
  if (typeof signature !== "string" || signature.length === 0) return false;
  const { signature: _ignored, ...payload } = dump;
  const candidates: Buffer[] = [];
  try {
    candidates.push(getBackupSigningKey(secret));
  } catch {
    return false;
  }
  if (!secret && process.env.BACKUP_SIGNING_KEY && process.env.SESSION_SECRET) {
    candidates.push(
      createHmac("sha256", process.env.SESSION_SECRET).update("school-os-backup-signing-v1").digest(),
    );
  }
  const a = Buffer.from(signature);
  for (const key of candidates) {
    const expected = createHmac("sha256", key).update(canonicalJson(payload)).digest("hex");
    const b = Buffer.from(expected);
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}

export interface BackupDump {
  filename: string;
  content: string;
  /** Rows dumped per table. */
  tableCounts: Record<string, number>;
  totalRows: number;
  /** Student photos excluded from the dump (v12 — see sanitize). */
  photosExcluded: PhotoExclusionStats;
}

/**
 * H8 cleanup: a timetable slot whose teacherId is NOT a teacher of
 * this school (another school's user, a non-teacher, or a deleted
 * user) makes the school's own signed backup unrestorable — restore
 * rejects it on the cross-school FK check. Null the bad reference
 * (the same thing the schema's `ON DELETE SET NULL` would do) and
 * return how many rows were repaired.
 *
 * N7 (v11): this is a DELIBERATE maintenance action now — it MUTATES
 * live data, so it must NEVER run as a side effect of a backup
 * download (a download that clears live rows destroys what it was
 * meant to preserve). It is no longer called by buildSchoolDump; the
 * principal runs it explicitly (a route/button for it is still to be
 * wired — see the v11 report). buildSchoolDump instead sanitises the
 * DUMP COPY only (bad teacherIds are nulled in the dumped rows, live
 * rows untouched), so a dump stays restorable even before the
 * maintenance action has been run.
 */
export async function cleanupInvalidTimetableTeacherIds(db: Db, schoolId: number): Promise<number> {
  const teachers = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.schoolId, schoolId), eq(users.role, "teacher")));
  const teacherIds = new Set(teachers.map((t) => t.id));
  const slots = await db
    .select({ id: timetable.id, teacherId: timetable.teacherId })
    .from(timetable)
    .where(and(eq(timetable.schoolId, schoolId), isNotNull(timetable.teacherId)));
  const bad = slots.filter((s) => s.teacherId === null || !teacherIds.has(s.teacherId)).map((s) => s.id);
  if (bad.length === 0) return 0;
  await db.update(timetable).set({ teacherId: null }).where(inArray(timetable.id, bad));
  return bad.length;
}

/**
 * Per-school dump: ONLY this school's rows. The school's own `schools`
 * row is included (it is their school's identity); no other school's
 * row, and no other school's data, can appear — every table is filtered
 * by `school_id = schoolId`.
 *
 * Compact JSON (C3): no pretty-printing — a full year of attendance
 * is ~30% smaller, which keeps large dumps well under the restore
 * upload limit. The signature is over canonical JSON, so the compact
 * form verifies exactly like the old pretty form.
 */
export async function buildSchoolDump(db: Db, schoolId: number): Promise<BackupDump> {
  // N7 (v11): a backup download is READ-ONLY — it must never mutate
  // live data. The old code ran cleanupInvalidTimetableTeacherIds
  // here, clearing live timetable teachers on every download.
  // Instead, bad teacherIds are nulled in the DUMP COPY only (below),
  // so the dump stays restorable while the live rows are untouched.
  // The live cleanup is a separate deliberate action:
  // cleanupInvalidTimetableTeacherIds, run explicitly by the principal.
  const teachers = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.schoolId, schoolId), eq(users.role, "teacher")));
  const teacherIds = new Set(teachers.map((t) => t.id));
  const [schoolRow] = await db.select().from(schools).where(eq(schools.id, schoolId)).limit(1);
  const tables: Record<string, Record<string, unknown>[]> = {};
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;
  // C3 close-out (v12): student photos are excluded from dumps (see
  // sanitize) — count them here so the exclusion is reported, never
  // silent.
  const photosExcluded: PhotoExclusionStats = { count: 0, bytes: 0 };
  // Ids already dumped for this school, by table — the join-table
  // membership test (dumpJoinTable) reads these.
  const dumpedIds = new Map<string, Set<number>>();
  for (const def of BACKUP_TABLES) {
    let rows: Record<string, unknown>[];
    if (def.name === "teacher_classes") {
      rows = await dumpJoinTable(
        db,
        def,
        (r) =>
          !!dumpedIds.get("users")?.has(r.teacherId as number) &&
          !!dumpedIds.get("classes")?.has(r.classId as number),
        photosExcluded,
      );
    } else if (def.name === "parent_students") {
      rows = await dumpJoinTable(
        db,
        def,
        (r) =>
          !!dumpedIds.get("users")?.has(r.parentId as number) &&
          !!dumpedIds.get("students")?.has(r.studentId as number),
        photosExcluded,
      );
    } else {
      rows = await dumpTable(db, def, schoolId, photosExcluded);
    }
    // N7 (v11): dump-only sanitisation — a timetable slot whose
    // teacher is not a teacher of this school would make the dump
    // unrestorable (restore rejects cross-school teacherIds). Null it
    // in the DUMPED COPY only; the live row is untouched.
    if (def.name === "timetable") {
      rows = rows.map((r) =>
        r.teacherId === null || teacherIds.has(r.teacherId as number)
          ? r
          : { ...r, teacherId: null },
      );
    }
    tables[def.name] = rows;
    tableCounts[def.name] = rows.length;
    totalRows += rows.length;
    dumpedIds.set(
      def.name,
      new Set(rows.map((r) => r.id).filter((id): id is number => typeof id === "number")),
    );
  }
  const payload: Record<string, unknown> = {
    app: "school-os-saas",
    version: 3,
    scope: "school",
    schoolId,
    schoolName: schoolRow?.name ?? null,
    exportedAt: new Date().toISOString(),
    // C3 close-out (v12): how many student photos were left out of
    // this dump (and their bytes) — the exclusion is in the signed
    // payload, so it cannot be edited away from the file.
    photosExcluded: { count: photosExcluded.count, bytes: photosExcluded.bytes },
    tables,
  };
  const content = JSON.stringify({ ...payload, signature: signBackupPayload(payload) });
  return { filename: backupFilename("school"), content, tableCounts, totalRows, photosExcluded };
}

/**
 * Super-admin inventory (spec §8): counts/status ONLY — never school
 * data. One row per school: name, city, status, trial end, user count,
 * student count, created date. It is a system inventory, not a data dump.
 */
export async function buildAdminDump(db: Db): Promise<BackupDump> {
  const allSchools = await db.select().from(schools).orderBy(asc(schools.id));
  const inventory: Record<string, unknown>[] = [];
  for (const s of allSchools) {
    const userCount = (await db.select({ id: users.id }).from(users).where(eq(users.schoolId, s.id))).length;
    const studentCount = (await db.select({ id: students.id }).from(students).where(eq(students.schoolId, s.id))).length;
    inventory.push({
      id: s.id,
      name: s.name,
      city: s.city,
      phone: s.phone,
      status: s.status,
      trialEndsAt: s.trialEndsAt?.toISOString() ?? null,
      principalName: s.principalName,
      users: userCount,
      students: studentCount,
      createdAt: s.createdAt.toISOString(),
    });
  }
  const content = JSON.stringify({
    app: "school-os-saas",
    version: 1,
    scope: "admin-inventory",
    exportedAt: new Date().toISOString(),
    schools: inventory,
  });
  return {
    filename: backupFilename("admin"),
    content,
    tableCounts: { schools: inventory.length },
    totalRows: inventory.length,
    // The admin inventory has no student rows, so no photos to exclude.
    photosExcluded: { count: 0, bytes: 0 },
  };
}

/** Per-dataset CSV export (students, fees, attendance, payroll). */
export function datasetCsv(dataset: string, rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    let s = String(v);
    // LOW (CSV injection): a cell starting with =, +, - or @ is a
    // formula when the CSV is opened in Excel — neutralise it by
    // prefixing a single quote, so it stays plain text.
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))];
  void dataset;
  return lines.join("\n") + "\n";
}

export interface BackupRecordInput {
  scope: "school" | "admin";
  schoolId?: number | null;
  adminUserId?: number | null;
  filename: string;
  destination: "drive" | "download";
  driveFileId?: string | null;
  sizeBytes: number;
}

/** Log a manual backup so the UI can show the last-backup date. */
export async function recordBackup(db: Db, input: BackupRecordInput): Promise<void> {
  await db.insert(backupRecords).values({
    scope: input.scope,
    schoolId: input.schoolId ?? null,
    adminUserId: input.adminUserId ?? null,
    filename: input.filename,
    destination: input.destination,
    driveFileId: input.driveFileId ?? null,
    sizeBytes: input.sizeBytes,
  });
}

export interface LastBackup {
  filename: string;
  destination: "drive" | "download";
  driveFileId: string | null;
  sizeBytes: number;
  createdAt: string;
}

/** The most recent backup for a school (or for the admin), if any. */
export async function getLastBackup(
  db: Db,
  scope: "school" | "admin",
  ownerId: number,
): Promise<LastBackup | null> {
  const where =
    scope === "school"
      ? eq(backupRecords.schoolId, ownerId)
      : eq(backupRecords.adminUserId, ownerId);
  const [last] = await db
    .select()
    .from(backupRecords)
    .where(where)
    .orderBy(desc(backupRecords.createdAt))
    .limit(1);
  if (!last) return null;
  return {
    filename: last.filename,
    destination: last.destination as "drive" | "download",
    driveFileId: last.driveFileId,
    sizeBytes: last.sizeBytes,
    createdAt: last.createdAt.toISOString(),
  };
}

/**
 * M9 (v11): there is NO cron on this hosting, so a true automatic
 * backup is IMPOSSIBLE here — do not fake it. The honest maximum is
 * a staleness nudge driven by the recorded last-backup timestamp
 * (recordBackup, called on every download/Drive delivery): warn when
 * the last backup is older than 7 days, or when none exists yet.
 * A future date / unparseable value counts as fresh (clock skew must
 * never nag the principal into a backup they just made).
 */
export const BACKUP_STALE_AFTER_DAYS = 7;

/** Whole days since the last backup; null when none exists yet. */
export function backupAgeDays(lastBackupIso: string | null, now = new Date()): number | null {
  if (!lastBackupIso) return null;
  const ms = now.getTime() - new Date(lastBackupIso).getTime();
  if (Number.isNaN(ms) || ms < 0) return 0;
  return Math.floor(ms / 86400000);
}

/** True when there is no backup yet, or the last one is older than 7 days. */
export function isBackupStale(lastBackupIso: string | null, now = new Date()): boolean {
  if (!lastBackupIso) return true;
  const age = backupAgeDays(lastBackupIso, now);
  return age !== null && age > BACKUP_STALE_AFTER_DAYS;
}
