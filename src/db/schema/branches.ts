import { index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { schools } from "./schools";

/**
 * Branches (spec §15, v8 — owner ordered 23 Dec 2026).
 *
 * One school, many campuses. A branch is a campus of the SAME school:
 * - `code` is a short server-generated code, unique per school
 *   (crypto.randomInt — never Math.random). It is an identifier for
 *   display/links, NOT a login secret.
 * - `branchId` on users / students / classes / staff / fee_bills is
 *   NULLABLE: NULL = the school's main/default campus. Existing rows
 *   stay valid — the migration only ADDS nullable columns.
 * - A user with `branchId` set (role `admin` + branchId = a
 *   branch-admin) sees ONLY their branch's rows, enforced server-side
 *   in the query (see src/lib/scope.ts). The principal has branchId
 *   NULL and sees ALL branches.
 * - Deleting a branch is blocked while students/staff/classes point
 *   at it (service layer); the FK itself is SET NULL so a deleted
 *   branch never orphans a row into an error.
 */
export const branches = pgTable(
  "branches",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 150 }).notNull(),
    /** Short unique-per-school code, e.g. "A3K9Q2" (6 base62 chars). */
    code: varchar("code", { length: 20 }).notNull(),
    address: text("address"),
    city: varchar("city", { length: 100 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("branches_school_idx").on(t.schoolId),
    uniqueIndex("branches_school_code_unique").on(t.schoolId, sql`lower(${t.code})`),
  ],
);
