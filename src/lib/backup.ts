import { asc, desc, eq } from "drizzle-orm";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import { createHmac, timingSafeEqual } from "node:crypto";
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
 * - `admin_users` / `admin_sessions` are NEVER dumped.
 * - `fee_counters` IS dumped (v2): after a restore the challan/receipt
 *   series continue exactly where they left off instead of re-seeding
 *   from the max. `audit_log` IS dumped (v2): the history comes back
 *   with the data. Both are school-scoped, so the per-school filter
 *   applies to them exactly like every other table.
 * - Every other school table is dumped filtered by `school_id`.
 *   No other school's rows can appear in a per-school dump.
 *
 * Signing (v3, Claude restore note item 2): every dump carries an
 * HMAC-SHA256 `signature` over the whole payload (canonical JSON —
 * keys sorted, so the file's key order does not matter). The key is
 * derived from SESSION_SECRET with a purpose string, so it is NOT the
 * session secret itself and a leaked dump signature says nothing about
 * sessions. Restore REQUIRES a valid signature on version-3 dumps and
 * rejects edited/unsigned ones; version-1/2 dumps (made before signing
 * existed) are still accepted as legacy — see src/lib/restore.ts for
 * the compat rule and why it is version-gated instead of reject-all.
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

/** Strip credential columns from a row before it enters a dump. */
function sanitize(tableName: string, row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  if (tableName === "users") delete out.pinHash;
  return out;
}

async function dumpTable(db: Db, def: BackupTable, schoolId: number | null): Promise<Record<string, unknown>[]> {
  // Tables without a school_id column: schools (the school row itself)
  // is filtered by id; everything else is filtered by school_id.
  const rows = (await db.select().from(def.table as never)) as unknown as Record<string, unknown>[];
  const filtered =
    schoolId === null
      ? rows
      : rows.filter((r) =>
          def.name === "schools" ? r.id === schoolId : r.schoolId === schoolId,
        );
  return filtered.map((r) => sanitize(def.name, r));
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
): Promise<Record<string, unknown>[]> {
  const rows = (await db.select().from(def.table as never)) as unknown as Record<string, unknown>[];
  return rows.filter((r) => isSchoolRow(r)).map((r) => sanitize(def.name, r));
}

/** Dated filename, e.g. school-backup-2026-12-21.json (UTC date). */
export function backupFilename(scope: "school" | "admin", now = new Date()): string {
  const date = now.toISOString().slice(0, 10);
  return scope === "admin" ? `school-os-admin-inventory-${date}.json` : `school-backup-${date}.json`;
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

/** Domain-separated signing key, derived from SESSION_SECRET (never the secret itself). */
export function getBackupSigningKey(secret?: string): Buffer {
  const sessionSecret = secret ?? process.env.SESSION_SECRET;
  if (!sessionSecret) {
    throw new Error("SESSION_SECRET is not set. Copy .env.example to .env.local and fill it in.");
  }
  return createHmac("sha256", sessionSecret).update("school-os-backup-signing-v1").digest();
}

/** HMAC-SHA256 (hex) of a dump payload — the object WITHOUT its `signature` field. */
export function signBackupPayload(payload: Record<string, unknown>, secret?: string): string {
  return createHmac("sha256", getBackupSigningKey(secret)).update(canonicalJson(payload)).digest("hex");
}

/**
 * Verify a parsed dump's signature. Returns true only when the dump
 * carries a string `signature` that matches the payload (everything
 * except `signature` itself). Timing-safe comparison.
 */
export function verifyBackupSignature(dump: Record<string, unknown>, secret?: string): boolean {
  const signature = dump.signature;
  if (typeof signature !== "string" || signature.length === 0) return false;
  const { signature: _ignored, ...payload } = dump;
  let expected: string;
  try {
    expected = signBackupPayload(payload, secret);
  } catch {
    return false;
  }
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface BackupDump {
  filename: string;
  content: string;
  /** Rows dumped per table. */
  tableCounts: Record<string, number>;
  totalRows: number;
}

/**
 * Per-school dump: ONLY this school's rows. The school's own `schools`
 * row is included (it is their school's identity); no other school's
 * row, and no other school's data, can appear — every table is filtered
 * by `school_id = schoolId`.
 */
export async function buildSchoolDump(db: Db, schoolId: number): Promise<BackupDump> {
  const [schoolRow] = await db.select().from(schools).where(eq(schools.id, schoolId)).limit(1);
  const tables: Record<string, Record<string, unknown>[]> = {};
  const tableCounts: Record<string, number> = {};
  let totalRows = 0;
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
      );
    } else if (def.name === "parent_students") {
      rows = await dumpJoinTable(
        db,
        def,
        (r) =>
          !!dumpedIds.get("users")?.has(r.parentId as number) &&
          !!dumpedIds.get("students")?.has(r.studentId as number),
      );
    } else {
      rows = await dumpTable(db, def, schoolId);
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
    tables,
  };
  const content = JSON.stringify({ ...payload, signature: signBackupPayload(payload) }, null, 2);
  return { filename: backupFilename("school"), content, tableCounts, totalRows };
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
  const content = JSON.stringify(
    {
      app: "school-os-saas",
      version: 1,
      scope: "admin-inventory",
      exportedAt: new Date().toISOString(),
      schools: inventory,
    },
    null,
    2,
  );
  return {
    filename: backupFilename("admin"),
    content,
    tableCounts: { schools: inventory.length },
    totalRows: inventory.length,
  };
}

/** Per-dataset CSV export (students, fees, attendance, payroll). */
export function datasetCsv(dataset: string, rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const esc = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    const s = String(v);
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
