import { index, integer, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { schools } from "./schools";

/**
 * audit_log — the audit log (P2, migration 0001; Madrasa Phase 1 task 4
 * pattern). Who did what, when. Append-only: the app NEVER updates or
 * deletes these rows. Written in the SAME transaction as the action
 * itself, so an action without its audit row cannot commit (and a failed
 * action leaves no audit row either).
 *
 * Logged: fee payments, bill generation, marks changes, user creation /
 * PIN resets (school + admin), school status changes. schoolId is NULL
 * only for admin actions that are not about one school (none yet —
 * kept nullable for symmetry with the admin inventory).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "cascade" }),
    actorUserId: integer("actor_user_id"),
    actorName: varchar("actor_name", { length: 200 }).notNull(),
    actorRole: varchar("actor_role", { length: 30 }).notNull(),
    action: varchar("action", { length: 50 }).notNull(),
    entityType: varchar("entity_type", { length: 50 }),
    entityId: integer("entity_id"),
    detail: text("detail").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_school_idx").on(t.schoolId), index("audit_log_created_idx").on(t.createdAt)],
);
