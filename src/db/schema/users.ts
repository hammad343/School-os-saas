import { boolean, index, integer, pgTable, serial, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { roleEnum } from "./enums";
import { branches } from "./branches";
import { schools } from "./schools";

/**
 * Users — PIN logins. PINs are 4–6 digits, stored ONLY as a bcrypt hash.
 * Lockout: 5 wrong PINs → 15-minute lock (`lockedUntil`). The Principal
 * user is created at admin school creation; other users are created by
 * the Principal/Admin from inside the app or by the super-admin (§20).
 */
export const users = pgTable(
  "users",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 200 }).notNull(),
    role: roleEnum("role").notNull(),
    /**
     * Branch scope (spec §15): NULL = school-wide (the principal and
     * school-wide admins see ALL branches). A user with a branchId set
     * sees ONLY that branch's rows — role `admin` + branchId is a
     * branch-admin. SET NULL on branch delete: the user falls back to
     * school-wide rather than breaking (deleting a branch with users
     * is blocked in the service layer anyway).
     */
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    /** bcrypt hash of the 4–6 digit PIN. Never store or log a raw PIN. */
    pinHash: text("pin_hash").notNull(),
    phone: varchar("phone", { length: 30 }),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("users_school_idx").on(t.schoolId)],
);

/**
 * Sessions — server-side sessions. The cookie holds `<id>.<secret>`; the
 * server looks the id up here and checks expiry + the SHA-256 hash.
 * 30-day expiry, httpOnly cookie. Logging out deletes the row.
 * school_id is stored on the session AND the user — getCurrentUser()
 * verifies they match (spec §2).
 */
export const sessions = pgTable("sessions", {
  id: serial("id").primaryKey(),
  schoolId: integer("school_id")
    .notNull()
    .references(() => schools.id, { onDelete: "cascade" }),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** SHA-256(SESSION_SECRET + ":" + secret) where the cookie holds `<id>.<secret>`. The raw secret is never stored. */
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
