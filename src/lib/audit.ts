/**
 * audit.ts — the audit log (P2; table from migration 0001, Madrasa
 * Phase 1 task 4 pattern).
 *
 * Who did what, when. Append-only: the app NEVER updates or deletes
 * these rows. Written in the SAME transaction as the action itself, so
 * an action without its audit row cannot commit (and a failed action
 * leaves no audit row either).
 *
 * Logged: fee payments, bill generation, marks entry, user creation /
 * PIN resets + changes (school + admin). The actor is a school user
 * (CurrentUser) or the super-admin (CurrentAdmin) — the audit row
 * stores a name snapshot either way.
 */
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { auditLog } from "@/db/schema";
import type { CurrentUser } from "./auth";

/** All audited actions. Keep in sync with the audit_log table comment. */
export const AUDIT_ACTIONS = [
  "fee_payment",
  "bills_generated",
  "marks_entry",
  "user_created",
  "pin_reset",
  "pin_changed",
  "school_status",
  "backup_restored",
  "hostel_room_created",
  "hostel_allotted",
  "hostel_vacated",
  "branch_created",
  "branch_updated",
  "branch_deleted",
  "branch_moved",
  "user_active_changed",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Urdu labels for the audit list + filter. */
export const AUDIT_ACTION_UR: Record<AuditAction, string> = {
  fee_payment: "فیس ادائیگی",
  bills_generated: "بل بنائے گئے",
  marks_entry: "نمبر درج",
  user_created: "صارف بنایا گیا",
  pin_reset: "PIN ری سیٹ",
  pin_changed: "PIN تبدیل",
  school_status: "اسکول کی حیثیت",
  backup_restored: "بیک اپ بحال",
  hostel_room_created: "ہاسٹل کمرہ بنایا گیا",
  hostel_allotted: "ہاسٹل الاٹمنٹ",
  hostel_vacated: "ہاسٹل خالی کیا گیا",
  branch_created: "شاخ بنائی گئی",
  branch_updated: "شاخ اپڈیٹ",
  branch_deleted: "شاخ ہٹائی گئی",
  branch_moved: "شاخ تبدیل",
  user_active_changed: "صارف کی حیثیت تبدیل",
};

export type AuditActor =
  | { kind: "user"; user: CurrentUser }
  | { kind: "admin"; name: string };

export interface LogAuditInput {
  schoolId: number | null;
  actor: AuditActor;
  action: AuditAction;
  entityType?: string | null;
  entityId?: number | null;
  /** Human-readable Urdu summary, e.g. "فیس Rs 2,000 — چالان CH-000001 — رسید RCP-000001". */
  detail: string;
  /** The reason the actor gave (kept separately for filtering). */
  reason?: string | null;
}

export type DbTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Insert one audit row. Call inside the action's transaction. */
export async function logAudit(tx: DbTx, input: LogAuditInput): Promise<void> {
  const actor =
    input.actor.kind === "user"
      ? { actorUserId: input.actor.user.id, actorName: input.actor.user.name, actorRole: input.actor.user.role }
      : { actorUserId: null, actorName: input.actor.name, actorRole: "super-admin" };
  await tx.insert(auditLog).values({
    schoolId: input.schoolId,
    actorUserId: actor.actorUserId,
    actorName: actor.actorName,
    actorRole: actor.actorRole,
    action: input.action,
    entityType: input.entityType ?? null,
    entityId: input.entityId ?? null,
    detail: input.detail,
    reason: input.reason ?? null,
  });
}

export interface AuditRow {
  id: number;
  actorName: string;
  actorRole: string;
  action: string;
  actionUr: string;
  entityType: string | null;
  entityId: number | null;
  detail: string;
  reason: string | null;
  createdAt: Date;
}

/** Newest-first audit rows for one school. */
export async function listAuditLog(
  db: Db,
  schoolId: number,
  opts: { action?: string; limit?: number } = {},
): Promise<AuditRow[]> {
  const conditions = [eq(auditLog.schoolId, schoolId)];
  if (opts.action) conditions.push(eq(auditLog.action, opts.action));
  const rows = await db
    .select()
    .from(auditLog)
    .where(and(...conditions))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(opts.limit ?? 200);
  return rows.map((r) => ({
    id: r.id,
    actorName: r.actorName,
    actorRole: r.actorRole,
    action: r.action,
    actionUr: (AUDIT_ACTION_UR as Record<string, string>)[r.action] ?? r.action,
    entityType: r.entityType,
    entityId: r.entityId,
    detail: r.detail,
    reason: r.reason,
    createdAt: r.createdAt,
  }));
}
