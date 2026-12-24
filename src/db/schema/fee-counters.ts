import { index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { schools } from "./schools";

/**
 * fee_counters — per-school atomic series counters (P1, migration 0001).
 * One row per (school, kind): kind "challan" → CH-000001…, "receipt" →
 * RCP-000001…. Numbers are allocated INSIDE the caller's transaction
 * (insert-if-absent, then SELECT … FOR UPDATE and bump) so two
 * concurrent payments can never share a number — the old code loaded
 * all rows and took the max, which races. A counter row is seeded lazily
 * from the existing max on first use, so live bills already issued are
 * never re-numbered.
 */
export const feeCounters = pgTable(
  "fee_counters",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 20 }).notNull(), // "challan" | "receipt"
    lastNumber: integer("last_number").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("fee_counters_school_kind_unique").on(t.schoolId, t.kind)],
);
