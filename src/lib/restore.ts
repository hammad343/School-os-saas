import { eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { AnyPgTable } from "drizzle-orm/pg-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import { getTableName } from "drizzle-orm";
import { PgDate, PgTimestamp } from "drizzle-orm/pg-core";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";
import type { Db } from "@/db";
import { BACKUP_TABLES, verifyBackupSignature } from "./backup";
import { auditLog, feeCounters, parentStudents, schools, students, teacherClasses, users } from "@/db/schema";
import { generateSchoolCode } from "./schools";

/**
 * restore.ts — restore a per-school JSON backup dump (P2, hardened v7
 * per Claude's URGENT restore note, 23 Dec 2026).
 *
 * The dump is JSON (`src/lib/backup.ts`, version 3 — HMAC-signed;
 * version 1/2 dumps are accepted as legacy, see the signature rule
 * below). A restore is NOT "run the file by hand": this module is the
 * only supported path. ONLY the super-admin may restore (the route
 * enforces it — this module takes the target schoolId from the admin).
 *
 * What it does, and why each piece exists:
 * - Envelope check: the dump must be a school-os-saas school dump whose
 *   schoolId is the target school. A dump from another school is
 *   REFUSED.
 * - Signature (Claude item 2, M10): version-3 dumps MUST carry a valid
 *   HMAC-SHA256 signature (see backup.ts `signBackupPayload`); an
 *   edited or unsigned v3 file is REFUSED. Version-1/2 dumps were made
 *   before signing existed, so they are accepted ONLY with an explicit
 *   admin "allow legacy" switch (`allowLegacy`) — stripping the
 *   signature and setting version 2 no longer bypasses the check.
 *   The residual risk is honest and now explicit: an admin who ticks
 *   the switch accepts an unverified file, and every such restore is
 *   audit-logged (`backup_restored`, `legacy: true` in the result).
 *   A v1/v2 dump that DOES carry a valid signature verifies normally
 *   and needs no switch. Restore is super-admin-only in any case.
 * - Table whitelist: anything that is not a known backup table is
 *   REFUSED before anything runs. Tables are restored in BACKUP_TABLES
 *   order (parents first), whatever order the file lists them in.
 * - The dump MUST contain the school's own `schools` row (id =
 *   schoolId): a dump without it is truncated or hand-made and is
 *   refused.
 * - Cross-school id check (Claude item 3): BEFORE any write, every
 *   dumped row id is looked up in the live DB — if that id already
 *   belongs to ANOTHER school, the WHOLE dump is rejected. Without
 *   this, an upsert would silently overwrite another school's row with
 *   this school's data (ids are global serials, not per-school).
 *   `audit_log` is exempt: it is insert-only (see below), so an id
 *   collision there can only skip a row, never overwrite one.
 * - Foreign-key check (Claude item 4): every declared FK in every
 *   dumped row must resolve to a row of the SAME school — in the dump
 *   or already in the DB. A dangling reference or a reference into
 *   another school's data rejects the whole dump. FKs are DERIVED from
 *   the Drizzle schema at runtime (`getTableConfig().foreignKeys`),
 *   so a table added later (hostel, branches) is covered without
 *   updating a hand-written map; `fee_bills.carried_into_bill_id` has
 *   no declared reference, so it is listed in MANUAL_FKS. Array
 *   columns (`attendance_codes.used_by_student_ids`) carry no FK
 *   constraint and are not checked — the ids in them are inert outside
 *   their own school's code flow.
 * - Force schoolId (Claude item 3): every row that has a `school_id`
 *   column is written with the TARGET schoolId, whatever the file
 *   says. The pre-validation already rejects mismatches; forcing also
 *   repairs rows whose schoolId is missing from the file.
 * - Conflict rules (Claude items 5–6): the upsert is NOT "the dump is
 *   the truth" for every column —
 *   - `schools`: `status`, `trialEndsAt`, `code` are NEVER overwritten
 *     on an existing row (an edited dump cannot unsuspend a school,
 *     extend a trial, or steal another school's login-link code). A
 *     fresh insert (disaster recovery into an empty DB) still takes
 *     the dump's values.
 *   - `users`: `pinHash` and `role` are NEVER overwritten on an
 *     existing row (a restore over live data can no longer lock every
 *     user out or promote a teacher to principal). A fresh insert
 *     takes the dump's role and the unusable placeholder hash.
 *   - `fee_counters`: upsert by (school, kind), `lastNumber` keeps the
 *     HIGHER of live vs dumped (a stale dump can never rewind the
 *     challan/receipt series and cause duplicate numbers). The dumped
 *     id is ignored — the row is keyed by (school, kind), never by id.
 *   - `audit_log`: INSERT ONLY — an existing audit row is never
 *     overwritten (append-only); a colliding id is skipped and
 *     counted in `auditRowsSkipped`.
 * - Full pre-validation: the whole dump is parsed and checked BEFORE
 *   the first write, so a bad file fails with nothing half-written.
 * - UPSERT, not plain INSERT: the target is a database that already
 *   has the schema — and may already hold rows. `ON CONFLICT (id) DO
 *   UPDATE` (with the exclusions above) makes the dump the truth for
 *   ordinary columns: fresh rows insert, existing rows are updated.
 *   Join tables without an id (parent_students, teacher_classes) use
 *   ON CONFLICT DO NOTHING on their composite key instead.
 * - "Replace" mode (H7, `opts.mode === "replace"`): merge mode can
 *   still fail when a live row was deleted and re-added under a new id
 *   (same unique key, e.g. a timetable slot) — the dump's old id
 *   collides on the unique index. Replace FIRST deletes this school's
 *   rows the dump does not contain (in the same transaction), then
 *   upserts — the dump becomes the truth. Audit rows, fee counters and
 *   the protected columns above are still never destroyed or rewound.
 *   Merge stays the default: replace is an explicit admin choice in
 *   the admin UI, because it deletes live rows the dump never had.
 * - v11 (C3/N3/H7): chunked restores — every id list is sliced into
 *   chunks of 1,000 and inserts run as multi-row batches of 500, so a
 *   70,000-row attendance table restores instead of failing on one
 *   giant bind message; "replace" deletes in reverse BACKUP_TABLES
 *   order (children first, N3); "merge" sweeps live rows that a dumped
 *   row's natural key collides with (H7 re-added rows, see
 *   UNIQUE_KEYS), guarded so a live row still referenced by live data
 *   fails cleanly instead of being cascade-deleted.
 * - "Restore as missing school" (M12, `opts.asMissingSchool`): when
 *   the target school does not exist, the schools row is created with
 *   the backup's id — but with a FRESH login code and `trial` status,
 *   so the placeholder's code/status win over the backup's (the dump's
 *   code could collide with another live school's). Its users get
 *   placeholder PINs, as on any fresh insert.
 * - ONE transaction: all upserts commit together or not at all (on
 *   real Postgres; pg-mem in tests does not roll back, so the
 *   pre-validation above is what protects the test path). Sequence
 *   resets run after the commit (see below).
 * - Sequence reset: every restored table's serial sequence is set to
 *   its max id, so the next student / bill / receipt gets a fresh id
 *   instead of colliding with a restored row. The resets run AFTER the
 *   data transaction commits, one per table, each in its own try/catch:
 *   on real Postgres / PGlite every sequence exists and every reset
 *   succeeds; pg-mem in tests has NO sequences at all (proven: its
 *   pg_class holds no sequence relations and its serial counter never
 *   advances on explicit-id inserts), so the resets are skipped there
 *   and reported as skipped — the data restore itself is unaffected.
 *   A skipped reset is never silent corruption: a future insert that
 *   collides would fail loudly on the primary key, never overwrite.
 * - PINs: the dump carries NO pin_hash (see backup.ts) — a NEWLY
 *   restored user gets an UNUSABLE placeholder hash (one fresh hash
 *   per restore, made from a random secret that is DISCARDED
 *   immediately, so no PIN can ever verify against it). An EXISTING
 *   user's hash is never touched (item 5), so their PIN keeps working.
 *   Sessions and admin credentials are never in a dump, so a restore
 *   can never revive a login or an admin account.
 *
 * Target state: restore into a database that already has the School OS
 * schema (fresh PGlite dir after first-boot migration, or a Postgres DB
 * the migrations were applied to). Restoring over live data overwrites
 * any row whose id the dump also has (except the protected columns
 * above) — for disaster recovery, use a fresh database.
 */

export class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RestoreError";
  }
}

/** Every table a dump can contain, in FK-safe restore order. */
export const RESTORE_TABLES: string[] = BACKUP_TABLES.map((t) => t.name);

/** Largest id list in one query (C3, v11): a single bind message
 * holding tens of thousands of ids fails on real Postgres/PGlite
 * (`bind message has 4465 parameter formats but 0 parameters`), so
 * every id list is sliced into chunks of at most this many. */
const RESTORE_ID_CHUNK = 1000;

/** Largest multi-row insert batch (C3, v11): one INSERT holds at most
 * this many rows, so a 70,000-row table restores as ~140 statements
 * instead of one statement with hundreds of thousands of parameters
 * (or 70,000 round trips). */
const RESTORE_INSERT_CHUNK = 500;

/** Split an array into chunks of at most `size`. */
function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push([...items.slice(i, i + size)]);
  return out;
}

/**
 * Natural unique keys (H7, v11): the unique indexes a row can be
 * deleted and re-added under — the re-added row comes back with a NEW
 * id and the SAME natural key, so the dump's old id collides on the
 * unique index and a plain id-upsert fails. Derived from the schema's
 * uniqueIndex definitions (src/db/schema/*) — a table added later
 * with a re-addable row needs its key added here.
 *
 * - `columns`: Drizzle (camelCase) keys forming the unique key.
 * - `onlyWhen`: the index is PARTIAL — it only applies when the row's
 *   discriminator matches (fee_bills: only un-voided bills collide on
 *   (student, month); hostel_allotments: only active ones collide on
 *   student/bed).
 * - `lower`: the index is on lower(col) — compare case-insensitively.
 * Tables NOT listed here have no re-addable natural key (or are
 * handled elsewhere: `schools` is one protected row, `fee_counters`
 * is keyed by (school, kind), `audit_log` is insert-only, and the
 * join tables already use ON CONFLICT DO NOTHING on their composite
 * key). A null in any key column means "no key" — Postgres treats
 * NULLs as distinct in a unique index, so two nulls never collide.
 */
interface UniqueKeyDef {
  columns: string[];
  onlyWhen?: { columnKey: string; value: unknown }[];
  lower?: string[];
}

const UNIQUE_KEYS: Record<string, UniqueKeyDef[]> = {
  timetable: [{ columns: ["classId", "day", "period"] }],
  attendance: [{ columns: ["studentId", "date"] }],
  attendance_codes: [{ columns: ["classId", "date"] }],
  staff_attendance: [{ columns: ["staffId", "date"] }],
  marks: [{ columns: ["examId", "subjectId", "studentId"] }],
  homework_submissions: [{ columns: ["homeworkId", "studentId"] }],
  paper_questions: [{ columns: ["paperId", "questionId"] }],
  bise_entries: [{ columns: ["studentId", "examYear"] }],
  fee_bills: [
    { columns: ["studentId", "month"], onlyWhen: [{ columnKey: "voidedAt", value: null }] },
    { columns: ["challanNo"] },
  ],
  fee_payments: [{ columns: ["receiptNo"] }, { columns: ["idempotencyKey"] }],
  payroll: [{ columns: ["staffId", "month"] }],
  hostel_beds: [{ columns: ["roomId", "bedNo"] }],
  hostel_allotments: [
    { columns: ["studentId"], onlyWhen: [{ columnKey: "status", value: "active" }] },
    { columns: ["bedId"], onlyWhen: [{ columnKey: "status", value: "active" }] },
  ],
  classes: [{ columns: ["name", "section"], lower: ["name", "section"] }],
  branches: [{ columns: ["code"], lower: ["code"] }],
  bus_status: [{ columns: ["routeId"] }],
};

/** One value's contribution to a natural key, or null when the value
 * carries no key (NULL never collides in a unique index). Dates travel
 * as ISO strings in the dump and as Date objects from Drizzle — both
 * normalise to the YYYY-MM-DD date part. */
function sweepKeyPart(value: unknown, lowerIt: boolean): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = typeof value === "string" ? value : String(value);
  return lowerIt ? s.toLowerCase() : s;
}

/** One discriminator value, normalised for comparison (null stays
 * null; a Date becomes its full ISO string). */
function sweepDiscValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** A row's natural key for one def, or null when the def does not
 * apply to the row (partial-index discriminator mismatch, or a null
 * in a key column). */
function sweepKey(row: Record<string, unknown>, def: UniqueKeyDef): string | null {
  for (const w of def.onlyWhen ?? []) {
    if (sweepDiscValue(row[w.columnKey]) !== sweepDiscValue(w.value)) return null;
  }
  const parts: string[] = [];
  for (const col of def.columns) {
    const part = sweepKeyPart(row[col], (def.lower ?? []).includes(col));
    if (part === null) return null;
    parts.push(part);
  }
  return parts.join("\u0001");
}

/**
 * Reverse FKs (H7 guard, v11): table name -> every backup-table FK
 * pointing AT it, derived from the Drizzle schema like
 * tableForeignKeys (plus MANUAL_FKS). The merge sweep must never
 * delete a live row that live rows still reference: some of those
 * references CASCADE (students under a class) and would silently
 * destroy live data; others are RESTRICT and would fail the whole
 * restore. Either way the merge cannot reconcile that row — it fails
 * with a clear error and the admin uses replace instead (which
 * deletes children first).
 */
function reverseForeignKeys(): Map<string, { childTable: string; columnKey: string }[]> {
  const out = new Map<string, { childTable: string; columnKey: string }[]>();
  for (const def of BACKUP_TABLES) {
    for (const fk of [...tableForeignKeys(def.table), ...(MANUAL_FKS[def.name] ?? [])]) {
      const list = out.get(fk.targetTableName) ?? [];
      list.push({ childTable: def.name, columnKey: fk.columnKey });
      out.set(fk.targetTableName, list);
    }
  }
  return out;
}

/**
 * Unusable placeholder PIN hash for restored users. One fresh hash per
 * restore, made from a random secret that is DISCARDED immediately —
 * nobody knows the preimage, so no PIN can ever verify against it, and
 * the hash is still a well-formed bcrypt string so a login attempt
 * fails cleanly (401) instead of erroring on a malformed hash.
 */
export async function placeholderPinHash(): Promise<string> {
  return bcrypt.hash(randomBytes(32).toString("hex"), 10);
}

export interface RestoreResult {
  /** Rows restored per table (as written in the dump). */
  rowsRestored: Record<string, number>;
  /** Tables whose serial sequence was reset to their max id. */
  sequencesReset: string[];
  /** Tables whose sequence reset was skipped (no sequence exists — pg-mem). */
  sequencesSkipped: string[];
  /** True when the dump was accepted via the explicit legacy switch (unsigned v1/v2). */
  legacy: boolean;
  /** Audit rows skipped because their id already exists (insert-only). */
  auditRowsSkipped: number;
  /** The mode this restore ran in ("merge" is the default). */
  mode: "merge" | "replace";
  /** Rows deleted as stale by a "replace" restore, per table (empty in merge mode). */
  rowsDeleted: Record<string, number>;
  /** Live rows a "merge" restore removed because a dumped row carries
   * the same natural key under its own id (H7 re-added rows), per
   * table (empty in replace mode). */
  rowsSwept: Record<string, number>;
  /**
   * Student photos excluded from the dump (v12 — photos are never in
   * dumps, so a restore into an empty DB loses them; the count comes
   * from the SIGNED payload, so it cannot be edited away from the
   * file; legacy dumps without the field report {count: 0, bytes: 0}).
   * v14: surfaced so the restore route can warn the admin that the
   * photos need re-uploading after the restore.
   */
  photosExcluded: { count: number; bytes: number };
}

/** Format one dumped value for insert. Timestamp/date columns travel
 * as ISO strings in the JSON dump and Drizzle wants real Date objects.
 * Everything else (including arrays — Drizzle's PgArray mapper formats
 * them) passes through unchanged. */
function toInsertValue(column: unknown, value: unknown): unknown {
  if (typeof value === "string" && (column instanceof PgTimestamp || column instanceof PgDate)) {
    return new Date(value);
  }
  return value;
}

interface ValidatedTable {
  name: string;
  table: AnyPgTable;
  rows: Record<string, unknown>[];
}

/** Columns that are NEVER overwritten on an existing row (Claude item 5). */
const CONFLICT_EXCLUDE: Record<string, string[]> = {
  schools: ["status", "trialEndsAt", "code"],
  users: ["pinHash", "role"],
};

interface FkRef {
  /** Drizzle (camelCase) key of the FK column in this table. */
  columnKey: string;
  /** Dump table name (snake_case) of the referenced table. */
  targetTableName: string;
}

/**
 * FK-like columns with NO declared `.references()` in the schema.
 * `fee_bills.carried_into_bill_id` points at the NEWER bill that
 * absorbed this bill's remainder (same school, same table).
 */
const MANUAL_FKS: Record<string, FkRef[]> = {
  fee_bills: [{ columnKey: "carriedIntoBillId", targetTableName: "fee_bills" }],
};

/**
 * All FKs of one backup table, DERIVED from the Drizzle schema at
 * runtime — `getTableConfig(table).foreignKeys`, each entry's
 * `reference()` thunk gives the local + foreign columns. A table added
 * later is covered automatically; nothing here is a hand-written map
 * that can go stale.
 */
export function tableForeignKeys(table: AnyPgTable): FkRef[] {
  const columns = getTableColumns(table);
  const byDbName = new Map<string, string>();
  for (const [key, col] of Object.entries(columns)) {
    byDbName.set((col as { name: string }).name, key);
  }
  const cfg = getTableConfig(table) as unknown as {
    foreignKeys?: { reference: () => { columns: { name: string }[]; foreignTable: AnyPgTable } }[];
  };
  const out: FkRef[] = [];
  for (const fk of cfg.foreignKeys ?? []) {
    let ref: { columns: { name: string }[]; foreignTable: AnyPgTable } | null = null;
    try {
      ref = fk.reference();
    } catch {
      continue;
    }
    if (!ref || !ref.columns?.length) continue;
    const key = byDbName.get(ref.columns[0].name);
    if (!key) continue;
    out.push({ columnKey: key, targetTableName: getTableName(ref.foreignTable) });
  }
  return out;
}

/**
 * Restore a dump into `db` for `schoolId`. The dump must belong to
 * that school. All upserts run in ONE transaction — any failure rolls
 * everything back; sequence resets follow after the commit. Throws
 * RestoreError on a bad envelope, a missing/bad signature on a v3
 * dump, an unknown table, a row from another school, a row id already
 * owned by another school, a dangling or cross-school foreign key, or
 * any SQL error during the restore.
 */
export async function restoreBackup(
  db: Db,
  schoolId: number,
  dumpText: string,
  opts?: {
    signingSecret?: string;
    /**
     * "merge" (default): upsert the dump over live data — rows the dump
     * does not mention stay untouched. "replace": FIRST delete this
     * school's rows that the dump does not contain, then upsert — the
     * dump becomes the truth for the school (H7). Replace never deletes
     * audit rows (insert-only history), never rewinds fee counters
     * (higher wins), and never overwrites a live user's PIN/role or a
     * live school's status/trial/code.
     */
    mode?: "merge" | "replace";
    /**
     * M10: unsigned v1/v2 dumps are REJECTED by default. Set this only
     * when the admin explicitly allows a legacy dump (old disaster-
     * recovery copy). A v1/v2 dump carrying a VALID signature does not
     * need the switch — it is verified like any signed dump.
     */
    allowLegacy?: boolean;
    /**
     * M12: restore a school that does not exist yet ("Restore as
     * missing school"). The schools row is created with the backup's
     * id, but with a FRESH login code and `trial` status — the
     * placeholder's code/status win over the backup's (the dump's code
     * could collide with another live school's). Users get placeholder
     * PINs (as on any fresh insert); the admin resets them after.
     * When the school already exists this is a no-op (normal merge).
     */
    asMissingSchool?: boolean;
  },
): Promise<RestoreResult> {
  const mode = opts?.mode ?? "merge";
  let parsed: unknown;
  try {
    parsed = JSON.parse(dumpText);
  } catch {
    throw new RestoreError("بیک اپ فائل درست JSON نہیں ہے۔");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RestoreError("بیک اپ فائل خالی یا غلط ہے۔");
  }
  const dump = parsed as Record<string, unknown>;
  if (dump.app !== "school-os-saas") {
    throw new RestoreError("یہ فائل School OS کا بیک اپ نہیں ہے۔");
  }
  if (dump.scope !== "school") {
    throw new RestoreError("یہ فائل کسی اسکول کا بیک اپ نہیں ہے۔");
  }
  if (dump.schoolId !== schoolId) {
    throw new RestoreError("یہ بیک اپ کسی اور اسکول کا ہے — صرف اپنی اسکول کا بیک اپ بحال کریں۔");
  }

  // v14: how many student photos the dump left out (signed payload, so
  // it cannot be edited away; legacy dumps carry no such field).
  const photosExcludedRaw = dump.photosExcluded as { count?: unknown; bytes?: unknown } | undefined;
  const photosExcluded = {
    count: typeof photosExcludedRaw?.count === "number" ? photosExcludedRaw.count : 0,
    bytes: typeof photosExcludedRaw?.bytes === "number" ? photosExcludedRaw.bytes : 0,
  };

  // Signature (Claude item 2, M10): version 3+ requires a valid HMAC;
  // a v1/v2 dump with a VALID signature is accepted as signed; an
  // UNSIGNED v1/v2 dump is accepted ONLY with the explicit admin
  // allow-legacy switch — stripping the signature and setting version 2
  // no longer silently bypasses the signature check. A dump with no
  // version at all is not from this app.
  const version = typeof dump.version === "number" ? dump.version : null;
  if (version === null) {
    throw new RestoreError("اس بیک اپ فائل کی قسم پہچانی نہیں گئی — نیا بیک اپ ڈاؤن لوڈ کریں۔");
  }
  const hasSignature = typeof dump.signature === "string" && dump.signature.length > 0;
  const hasValidSignature = hasSignature && verifyBackupSignature(dump, opts?.signingSecret);
  if (version >= 3 && !hasValidSignature) {
    throw new RestoreError(
      "اس بیک اپ فائل پر دستخط نہیں ہیں یا فائل بدلی گئی ہے — نیا بیک اپ ڈاؤن لوڈ کریں اور دوبارہ کوشش کریں۔",
    );
  }
  if (hasSignature && version < 3 && !hasValidSignature) {
    throw new RestoreError("اس بیک اپ فائل پر دستخط درست نہیں ہیں — فائل بدلی گئی ہے۔");
  }
  const legacy = version < 3 && !hasValidSignature;
  if (legacy && !opts?.allowLegacy) {
    throw new RestoreError(
      "یہ پرانا بغیر دستخط والا بیک اپ ہے — پہلے نیا دستخط شدہ بیک اپ ڈاؤن لوڈ کریں، یا ایڈمن پینل میں ’پرانا بیک اپ قبول کریں‘ کا انتخاب کر کے دوبارہ کوشش کریں۔",
    );
  }

  const tables = dump.tables;
  if (!tables || typeof tables !== "object" || Array.isArray(tables)) {
    throw new RestoreError("بیک اپ فائل میں ڈیٹا نہیں ہے۔");
  }

  // Full pre-validation BEFORE the first write (see the module comment).
  const validated: ValidatedTable[] = [];
  for (const [name, rows] of Object.entries(tables as Record<string, unknown>)) {
    const def = BACKUP_TABLES.find((t) => t.name === name);
    if (!def) throw new RestoreError(`بیک اپ میں نامعلوم جدول ہے: ${name}`);
    if (!Array.isArray(rows)) throw new RestoreError(`جدول ${name} کی قطاریں درست نہیں ہیں۔`);
    for (const row of rows) {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new RestoreError(`جدول ${name} میں غلط قطار ہے۔`);
      }
      const r = row as Record<string, unknown>;
      if (name === "schools") {
        if (r.id !== schoolId) throw new RestoreError("بیک اپ میں کسی اور اسکول کی قطار ہے۔");
      } else if ("schoolId" in r && r.schoolId !== schoolId) {
        throw new RestoreError(`جدول ${name} میں کسی اور اسکول کی قطار ہے۔`);
      }
    }
    validated.push({ name, table: def.table, rows: rows as Record<string, unknown>[] });
  }
  if (validated.length === 0) {
    throw new RestoreError("بیک اپ فائل خالی ہے — بحال کرنے کے لیے کچھ نہیں۔");
  }
  // The dump must carry the school's own row: a dump without it is
  // truncated or hand-made, and the school would not exist to own the
  // restored rows.
  const schoolsEntry = validated.find((v) => v.name === "schools");
  if (!schoolsEntry || schoolsEntry.rows.length !== 1) {
    throw new RestoreError("بیک اپ میں اسکول کی قطار نہیں ہے — فائل مکمل نہیں ہے۔");
  }
  // fee_counters rows must be well-formed (kind + a non-negative number).
  const countersEntry = validated.find((v) => v.name === "fee_counters");
  if (countersEntry) {
    for (const r of countersEntry.rows) {
      if ((r.kind !== "challan" && r.kind !== "receipt") || typeof r.lastNumber !== "number" || r.lastNumber < 0) {
        throw new RestoreError("بیک اپ میں فیس کاؤنٹر کی قطار غلط ہے۔");
      }
    }
  }
  // Restore in BACKUP_TABLES order (parents first), whatever order the
  // file lists the tables in — an edited file must not break FK order.
  const order = new Map(BACKUP_TABLES.map((t, i) => [t.name, i]));
  validated.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));

  // In-dump index: table name -> id -> row (for the FK check below).
  const dumpIndex = new Map<string, Map<number, Record<string, unknown>>>();
  for (const v of validated) {
    const byId = new Map<number, Record<string, unknown>>();
    for (const r of v.rows) {
      if (typeof r.id === "number") byId.set(r.id, r);
    }
    dumpIndex.set(v.name, byId);
  }
  const tableByName = new Map(BACKUP_TABLES.map((t) => [t.name, t.table]));

  // Cross-school id check (Claude item 3): a dumped row id that
  // already exists in the DB owned by ANOTHER school rejects the whole
  // dump. audit_log is exempt (insert-only — a collision can only skip
  // a row, never overwrite one).
  for (const v of validated) {
    if (v.name === "schools" || v.name === "audit_log") continue;
    const columns = getTableColumns(v.table);
    if (!("id" in columns) || !("schoolId" in columns)) continue;
    const ids = [...new Set(v.rows.map((r) => r.id).filter((id): id is number => typeof id === "number"))];
    if (ids.length === 0) continue;
    // C3 (v11): never one IN (...) over every id — a 70,000-row table
    // fails on real Postgres/PGlite (`bind message has 4465 parameter
    // formats but 0 parameters`). Check in chunks of 1,000.
    for (const idsChunk of chunk(ids, RESTORE_ID_CHUNK)) {
      const existing = (await db
        .select({ id: columns.id, schoolId: columns.schoolId })
        .from(v.table as never)
        .where(inArray(columns.id, idsChunk))) as unknown as { id: number; schoolId: number }[];
      for (const row of existing) {
        if (row.schoolId !== schoolId) {
          throw new RestoreError(`بیک اپ میں ID ${row.id} پہلے سے کسی اور اسکول کی ہے — پورا بیک اپ مسترد کر دیا گیا۔`);
        }
      }
    }
  }

  // Foreign-key check (Claude item 4): every FK in every dumped row
  // must resolve to a row of THIS school — in the dump or in the DB.
  // A dangling reference or a reference into another school's data
  // rejects the whole dump.
  for (const v of validated) {
    const fks = [...tableForeignKeys(v.table), ...(MANUAL_FKS[v.name] ?? [])];
    for (const fk of fks) {
      if (fk.columnKey === "schoolId") continue; // covered by the per-row school check
      const targetTable = tableByName.get(fk.targetTableName);
      if (!targetTable) continue; // target is not a backup table — cannot be checked
      const targetCols = getTableColumns(targetTable);
      const targetHasSchool = "schoolId" in targetCols;
      const wanted = new Map<number, { table: string; column: string }>();
      for (const r of v.rows) {
        const refId = r[fk.columnKey];
        if (typeof refId !== "number") continue; // nullable FK, unset
        wanted.set(refId, { table: v.name, column: fk.columnKey });
      }
      if (wanted.size === 0) continue;
      const inDump = dumpIndex.get(fk.targetTableName) ?? new Map();
      const missing: number[] = [];
      for (const refId of wanted.keys()) {
        const dumped = inDump.get(refId);
        if (dumped) {
          if (fk.targetTableName === "schools") {
            if (refId !== schoolId) {
              throw new RestoreError(`جدول ${v.name} میں کسی اور اسکول کا حوالہ ہے۔`);
            }
          } else if (targetHasSchool && "schoolId" in dumped && dumped.schoolId !== schoolId) {
            throw new RestoreError(`جدول ${v.name} میں کسی اور اسکول کا حوالہ ہے۔`);
          }
        } else {
          missing.push(refId);
        }
      }
      if (missing.length > 0) {
        if (fk.targetTableName === "schools") {
          throw new RestoreError(`جدول ${v.name} میں ناموجود اسکول کا حوالہ ہے۔`);
        }
        // C3 (v11): the missing-ids list is chunked like every other id list.
        const foundById = new Map<number, { id: number; schoolId?: number }>();
        for (const missingChunk of chunk(missing, RESTORE_ID_CHUNK)) {
          const found = (await db
            .select({ id: targetCols.id, ...(targetHasSchool ? { schoolId: targetCols.schoolId } : {}) })
            .from(targetTable as never)
            .where(inArray(targetCols.id, missingChunk))) as unknown as { id: number; schoolId?: number }[];
          for (const f of found) foundById.set(f.id, f);
        }
        for (const refId of missing) {
          const row = foundById.get(refId);
          if (!row) {
            throw new RestoreError(`جدول ${v.name} میں ٹوٹی ہوئی کڑی ہے — حوالہ شدہ قطار نہیں ملی۔`);
          }
          if (targetHasSchool && row.schoolId !== schoolId) {
            throw new RestoreError(`جدول ${v.name} میں کسی اور اسکول کا حوالہ ہے۔`);
          }
        }
      }
    }
  }

  // audit_log insert-only: count the dumped audit ids that already
  // exist, so the result can report how many were skipped.
  let auditRowsSkipped = 0;
  const auditEntry = validated.find((v) => v.name === "audit_log");
  if (auditEntry) {
    const auditIds = [...new Set(auditEntry.rows.map((r) => r.id).filter((id): id is number => typeof id === "number"))];
    if (auditIds.length > 0) {
      const auditCols = getTableColumns(auditLog);
      // C3 (v11): chunked like every other id list.
      for (const idsChunk of chunk(auditIds, RESTORE_ID_CHUNK)) {
        const existing = (await db
          .select({ id: auditCols.id })
          .from(auditLog)
          .where(inArray(auditCols.id, idsChunk))) as unknown as { id: number }[];
        auditRowsSkipped += existing.length;
      }
    }
  }

  // M12: "Restore as missing school" — when the target school does not
  // exist yet, the restore creates it with the backup's id, but the
  // placeholder keeps a FRESH login code and `trial` status over the
  // backup's values (the dump's code could already belong to another
  // live school). The code is minted here, before the transaction, so
  // a collision is impossible by the time the row is inserted.
  let missingSchoolCode: string | null = null;
  if (opts?.asMissingSchool) {
    const [liveSchool] = await db
      .select({ id: schools.id })
      .from(schools)
      .where(eq(schools.id, schoolId))
      .limit(1);
    if (!liveSchool) {
      for (let attempt = 0; attempt < 5 && !missingSchoolCode; attempt++) {
        const code = generateSchoolCode();
        const clash = await db.select({ id: schools.id }).from(schools).where(eq(schools.code, code)).limit(1);
        if (clash.length === 0) missingSchoolCode = code;
      }
      if (!missingSchoolCode) {
        throw new RestoreError("نئے اسکول کے لیے لاگ ان کوڈ نہیں بن سکا — دوبارہ کوشش کریں۔");
      }
    }
  }

  const placeholder = await placeholderPinHash();
  const rowsRestored: Record<string, number> = {};
  for (const v of validated) rowsRestored[v.name] = v.rows.length;
  const rowsDeleted: Record<string, number> = {};
  const rowsSwept: Record<string, number> = {};

  await db.transaction(async (tx) => {
    // H7 "replace" mode: delete this school's rows the dump does NOT
    // contain, so the dump becomes the truth — a timetable slot that
    // was deleted and re-added (new id, same class/day/period) no
    // longer collides with the live row on the unique key. Exempt:
    // `schools` (protected columns), `fee_counters` (higher wins),
    // `audit_log` (insert-only history — a restore never destroys it).
    // Only tables PRESENT in the dump are touched — a partial dump
    // never wipes a table it says nothing about. Genuine dumps contain
    // every table (buildSchoolDump always emits all of them), and every
    // FK target of a dump row is inside the dump, so the delete cannot
    // strand a dump row's reference; a hand-made dump that does strand
    // one fails the whole transaction and nothing is half-written.
    if (mode === "replace") {
      const dumpIds = new Map<string, Set<number>>();
      for (const v of validated) {
        dumpIds.set(
          v.name,
          new Set(v.rows.map((r) => r.id).filter((id): id is number => typeof id === "number")),
        );
      }
      const liveUserIds = (
        await tx.select({ id: users.id }).from(users).where(eq(users.schoolId, schoolId))
      ).map((r) => r.id);
      const liveStudentIds = (
        await tx.select({ id: students.id }).from(students).where(eq(students.schoolId, schoolId))
      ).map((r) => r.id);
      // N3 (v11): delete CHILDREN first — reverse BACKUP_TABLES order.
      // The old code deleted in restore (parents-first) order, so one
      // new admission with a bill or attendance made the delete hit
      // the v9 RESTRICT rules and the whole restore failed.
      // C3 (v11): never one NOT IN (...) over every dumped id — the
      // live ids are selected, the stale ones are diffed in JS, and
      // the stale ids are deleted in chunks of 1,000.
      for (const v of [...validated].reverse()) {
        if (v.name === "schools" || v.name === "fee_counters" || v.name === "audit_log") continue;
        const columns = getTableColumns(v.table);
        if ("schoolId" in columns && "id" in columns) {
          const liveIds = (
            (await tx
              .select({ id: columns.id })
              .from(v.table as never)
              .where(eq(columns.schoolId as never, schoolId))) as unknown as { id: number }[]
          ).map((r) => r.id);
          const keep = dumpIds.get(v.name) ?? new Set<number>();
          const stale = liveIds.filter((id) => !keep.has(id));
          let deleted = 0;
          for (const idsChunk of chunk(stale, RESTORE_ID_CHUNK)) {
            const gone = (await tx
              .delete(v.table)
              .where(inArray(columns.id as never, idsChunk))
              .returning({ id: columns.id as never })) as unknown as { id: number }[];
            deleted += gone.length;
          }
          rowsDeleted[v.name] = deleted;
        } else if (v.name === "teacher_classes" && liveUserIds.length > 0) {
          // Join tables carry no school_id: a row belongs to the school
          // when its teacher does.
          let deleted = 0;
          for (const idsChunk of chunk(liveUserIds, RESTORE_ID_CHUNK)) {
            const gone = await tx
              .delete(teacherClasses)
              .where(inArray(teacherClasses.teacherId, idsChunk))
              .returning({ teacherId: teacherClasses.teacherId });
            deleted += gone.length;
          }
          rowsDeleted[v.name] = deleted;
        } else if (v.name === "parent_students") {
          // A parent link belongs to the school when EITHER end does.
          // Deleted in two chunked passes (parents, then students) —
          // the first pass already removed the rows it covers, so no
          // row is ever counted twice.
          let deleted = 0;
          for (const idsChunk of chunk(liveUserIds, RESTORE_ID_CHUNK)) {
            const gone = await tx
              .delete(parentStudents)
              .where(inArray(parentStudents.parentId, idsChunk))
              .returning({ parentId: parentStudents.parentId });
            deleted += gone.length;
          }
          for (const idsChunk of chunk(liveStudentIds, RESTORE_ID_CHUNK)) {
            const gone = await tx
              .delete(parentStudents)
              .where(inArray(parentStudents.studentId, idsChunk))
              .returning({ parentId: parentStudents.parentId });
            deleted += gone.length;
          }
          rowsDeleted[v.name] = deleted;
        }
      }
    }
    // H7 (v11) "merge" sweep: a live row deleted and re-added after
    // the backup (new id, same natural key) collides with the dump's
    // row on the unique index, so a plain id-upsert fails. Before
    // inserting, merge deletes the live row carrying a dumped row's
    // natural key — the dump's row is the truth for that key.
    // Children first (reverse BACKUP_TABLES order, like the replace
    // delete), and NEVER when live rows still reference it (see
    // reverseForeignKeys): then the merge cannot reconcile the row
    // and fails with a clear error — the admin uses replace instead,
    // which deletes children first. Replace mode needs no sweep: its
    // stale-row delete already removes every live row the dump does
    // not contain.
    if (mode === "merge") {
      const reverseFks = reverseForeignKeys();
      for (const v of [...validated].reverse()) {
        const defs = UNIQUE_KEYS[v.name];
        if (!defs || v.rows.length === 0) continue;
        const columns = getTableColumns(v.table);
        if (!("id" in columns) || !("schoolId" in columns)) continue;
        // Fetch the live rows' ids + natural-key columns (+
        // partial-index discriminators) in ONE select per table —
        // the per-row check below is pure JS over that snapshot.
        const fetchKeys = new Set<string>();
        for (const d of defs) {
          for (const c of d.columns) fetchKeys.add(c);
          for (const w of d.onlyWhen ?? []) fetchKeys.add(w.columnKey);
        }
        const sel: Record<string, unknown> = { id: columns.id };
        for (const k of fetchKeys) {
          if (k in columns) sel[k] = columns[k];
        }
        const liveRows = (await tx
          .select(sel as never)
          .from(v.table as never)
          .where(eq(columns.schoolId as never, schoolId))) as unknown as Record<string, unknown>[];
        for (const d of defs) {
          const liveByKey = new Map<string, number>();
          for (const row of liveRows) {
            const key = sweepKey(row, d);
            if (key === null) continue;
            const id = row.id;
            if (typeof id === "number") liveByKey.set(key, id);
          }
          const toDelete = new Set<number>();
          for (const raw of v.rows) {
            const key = sweepKey(raw as Record<string, unknown>, d);
            if (key === null) continue;
            const liveId = liveByKey.get(key);
            if (liveId !== undefined && liveId !== raw.id) toDelete.add(liveId);
          }
          if (toDelete.size === 0) continue;
          // Guard: never delete a live row that live rows still
          // reference (cascade would destroy them, restrict would
          // fail the restore) — fail cleanly and point at replace.
          const ids = [...toDelete];
          for (const ref of reverseFks.get(v.name) ?? []) {
            const childDef = BACKUP_TABLES.find((t) => t.name === ref.childTable);
            if (!childDef) continue;
            const childCols = getTableColumns(childDef.table);
            const childCol = childCols[ref.columnKey];
            if (!childCol) continue;
            for (const idsChunk of chunk(ids, RESTORE_ID_CHUNK)) {
              const found = (await tx
                .select({ v: childCol })
                .from(childDef.table as never)
                .where(inArray(childCol as never, idsChunk))
                .limit(1)) as unknown[];
              if (found.length > 0) {
                throw new RestoreError(
                  "بیک اپ کی یہ قطار زندہ ڈیٹا سے ٹکراتی ہے — ’مکمل تبدیلی (replace)‘ منتخب کریں تاکہ بیک اپ بحال ہو۔",
                );
              }
            }
          }
          for (const idsChunk of chunk(ids, RESTORE_ID_CHUNK)) {
            await tx.delete(v.table).where(inArray(columns.id as never, idsChunk));
          }
          rowsSwept[v.name] = (rowsSwept[v.name] ?? 0) + toDelete.size;
        }
      }
    }
    for (const v of validated) {
      const columns = getTableColumns(v.table);
      // fee_counters (Claude item 6): keyed by (school, kind), never by
      // id — the dumped id is ignored, and lastNumber keeps the HIGHER
      // of live vs dumped so a stale dump can never rewind the series.
      if (v.name === "fee_counters") {
        for (const raw of v.rows) {
          await tx
            .insert(feeCounters)
            .values({
              schoolId,
              kind: raw.kind as string,
              lastNumber: raw.lastNumber as number,
            })
            .onConflictDoUpdate({
              target: [feeCounters.schoolId, feeCounters.kind],
              set: {
                lastNumber: sql`GREATEST("fee_counters"."last_number", excluded."last_number")`,
                updatedAt: new Date(),
              },
            });
        }
        continue;
      }
      // fee_bills carries a SELF-reference (carried_into_bill_id points
      // at the NEWER bill that absorbed this bill's remainder). Insert
      // newest-first so the referenced bill always exists already —
      // otherwise the FK fails on a database that enforces it (real
      // Postgres / PGlite; pg-mem in tests has no FKs, so this is the
      // guard that keeps the restore working on the live DB too).
      // Batching keeps that order: chunks run newest-first, and rows
      // inside one VALUES list insert in list order.
      const rows =
        v.name === "fee_bills"
          ? [...v.rows].sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0))
          : v.rows;
      // Build every row's values ONCE (same mapping as before), then
      // insert in multi-row batches (C3, v11): one INSERT per 500 rows
      // instead of one per row — a 70,000-row table restores as ~140
      // statements, each far under Postgres's 65,535-parameter limit.
      // A genuine dump is homogeneous per table (buildSchoolDump emits
      // every column for every row), so one set-clause per batch covers
      // the whole batch; a hand-made dump with ragged rows still
      // inserts (missing columns take their default, as before).
      const valuesList: Record<string, unknown>[] = [];
      for (const raw of rows) {
        const values: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(raw)) {
          if (!(key in columns)) continue; // unknown column: never trust the file
          values[key] = toInsertValue(columns[key], val);
        }
        // Force the target school on every row that carries one
        // (Claude item 3) — whatever the file says.
        if ("schoolId" in columns) values.schoolId = schoolId;
        // M12: a missing school is created with the placeholder's fresh
        // login code and `trial` status over the backup's values.
        if (v.name === "schools" && missingSchoolCode) {
          values.code = missingSchoolCode;
          values.status = "trial";
          values.trialEndsAt = null;
        }
        if (v.name === "users") values.pinHash = placeholder; // never revive a login
        valuesList.push(values);
      }
      if (valuesList.length === 0) continue;
      if (v.name === "audit_log") {
        // Insert ONLY (Claude item 6): an existing audit row is never
        // overwritten — a colliding id is skipped silently.
        for (const batch of chunk(valuesList, RESTORE_INSERT_CHUNK)) {
          await tx
            .insert(v.table)
            .values(batch as never)
            .onConflictDoNothing({ target: (columns as Record<string, unknown>).id as never });
        }
        continue;
      }
      const withId = valuesList.filter((x) => typeof x.id === "number");
      const withoutId = valuesList.filter((x) => typeof x.id !== "number");
      if (withId.length > 0 && "id" in columns) {
        // setClause keys are the Drizzle (camelCase) keys — Drizzle
        // maps them to DB columns itself — but the raw `excluded.*`
        // references must use the DB (snake_case) column names.
        // Protected columns (Claude item 5) are never overwritten on
        // an existing row: they are simply left out of the set.
        const excluded = CONFLICT_EXCLUDE[v.name] ?? [];
        for (const batch of chunk(withId, RESTORE_INSERT_CHUNK)) {
          // The set covers the UNION of keys present in this batch.
          const present = new Set<string>();
          for (const vals of batch) for (const k of Object.keys(vals)) present.add(k);
          const setClause: Record<string, unknown> = {};
          for (const [key, col] of Object.entries(columns)) {
            if (key === "id" || excluded.includes(key) || !present.has(key)) continue;
            setClause[key] = sql.raw(`excluded."${(col as { name: string }).name}"`);
          }
          // The table is dynamic (from the whitelist), so Drizzle's
          // typed insert/onConflict helpers need `as never` — the SQL
          // they emit is the same as a static call.
          if (Object.keys(setClause).length === 0) {
            await tx
              .insert(v.table)
              .values(batch as never)
              .onConflictDoNothing({ target: (columns as Record<string, unknown>).id as never });
          } else {
            await tx
              .insert(v.table)
              .values(batch as never)
              .onConflictDoUpdate({
                target: (columns as Record<string, unknown>).id as never,
                set: setClause as never,
              });
          }
        }
      }
      if (withoutId.length > 0) {
        // Join tables without an id (parent_students, teacher_classes):
        // the whole row IS the key — skip duplicates silently.
        const targets = Object.values(columns) as never[];
        for (const batch of chunk(withoutId, RESTORE_INSERT_CHUNK)) {
          await tx
            .insert(v.table)
            .values(batch as never)
            .onConflictDoNothing({ target: targets });
        }
      }
    }
  });

  // Sequence resets AFTER the data transaction commits (see the
  // module comment): one attempt per table, failures skipped, never
  // fatal — the data is already safely committed either way.
  const sequencesReset: string[] = [];
  const sequencesSkipped: string[] = [];
  for (const v of validated) {
    const columns = getTableColumns(v.table);
    if (!("id" in columns)) continue;
    // Sequences start at 1, so an empty table resets to 1 (its first
    // auto-insert then takes id 2 — a one-id gap, never a collision).
    try {
      await db.execute(
        sql.raw(
          `SELECT setval('${v.name}_id_seq', COALESCE((SELECT MAX("id") FROM "${v.name}"), 1), true)`,
        ),
      );
      sequencesReset.push(v.name);
    } catch {
      sequencesSkipped.push(v.name);
    }
  }
  return { rowsRestored, sequencesReset, sequencesSkipped, legacy, auditRowsSkipped, mode, rowsDeleted, rowsSwept, photosExcluded };
}
