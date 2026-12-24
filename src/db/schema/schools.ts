import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { schoolStatusEnum } from "./enums";

/**
 * Schools — one row per school (SaaS, spec §1). `schools` IS the tenants
 * table: every other table carries `school_id` referencing this table
 * (ON DELETE CASCADE). No branches — schools have no branch/campus
 * concept; branchId is dropped everywhere.
 *
 * Uniqueness (admin-create duplicate rule, spec §1/§3): no two schools
 * may share a name (case-insensitive) or a phone. The phone index is
 * partial — NULL phones never collide.
 *
 * This file also holds `admin_users` (spec §5): the super-admin table
 * lives here, deliberately NOT in `users`, so an admin login can never
 * collide with a school PIN login.
 */
export const schools = pgTable(
  "schools",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 200 }).notNull(),
    city: varchar("city", { length: 100 }),
    phone: varchar("phone", { length: 30 }),
    email: varchar("email", { length: 200 }),
    principalName: varchar("principal_name", { length: 200 }).notNull(),
    /**
     * Per-school login-link code (spec §4). 12 random alphanumeric chars,
     * unique per school, generated server-side only
     * (`generateSchoolCode` in src/lib/schools.ts). The login URL is
     * /login?t=<code>; the code is NOT a password — the PIN is still
     * required.
     */
    code: varchar("code", { length: 12 }).notNull(),
    status: schoolStatusEnum("status").notNull().default("trial"),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    /**
     * IANA timezone for this school's dates (P2, migration 0001).
     * Default Asia/Karachi. Tenant-scoped "today" / report month come
     * from this, never from the server's local time.
     */
    timezone: varchar("timezone", { length: 64 }).notNull().default("Asia/Karachi"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("schools_name_lower_unique").on(sql`lower(${t.name})`),
    uniqueIndex("schools_phone_unique").on(t.phone).where(sql`${t.phone} is not null`),
    uniqueIndex("schools_code_unique").on(t.code),
    index("schools_status_idx").on(t.status),
  ],
);

/**
 * Admin users — the super-admin (Naeem) only. Separate table + separate
 * login page (`/admin/login`, cookie `school_admin_session`) + separate
 * guard (`requireAdmin()`), never `requireUser()`. The admin NEVER sees
 * inside a school's students, fees, payroll, marks, or attendance —
 * counts and status only (spec §5). PINs are 4–6 digits, stored ONLY as
 * a bcrypt hash, same as school users.
 */
export const adminUsers = pgTable(
  "admin_users",
  {
    id: serial("id").primaryKey(),
    name: varchar("name", { length: 200 }).notNull(),
    email: varchar("email", { length: 200 }).notNull(),
    /** bcrypt hash of the 4–6 digit PIN. Never store or log a raw PIN. */
    pinHash: text("pin_hash").notNull(),
    /**
     * Strong-password migration (P0, migration 0001 — Madrasa v7
     * pattern). When set, the PASSWORD replaces the PIN: the PIN stops
     * working. Until then the legacy PIN keeps working. bcrypt hash,
     * never the raw password.
     */
    passwordHash: text("password_hash"),
    /** Failed admin-login attempts since the last success (lockout). */
    failedAttempts: integer("failed_attempts").notNull().default(0),
    /** Locked until this time after 5 failed attempts (15 minutes). */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("admin_users_email_unique").on(t.email)],
);

/**
 * Admin sessions — server-side, mirroring `sessions` (same `<id>.<secret>`
 * cookie + SHA-256 hash pattern) but pointing at `admin_users`, NOT
 * `users`, so an admin session can never be mistaken for a school session
 * and vice versa. Cookie name: `school_admin_session` (spec §5).
 */
export const adminSessions = pgTable("admin_sessions", {
  id: serial("id").primaryKey(),
  adminUserId: integer("admin_user_id")
    .notNull()
    .references(() => adminUsers.id, { onDelete: "cascade" }),
  /** SHA-256(SESSION_SECRET + ":" + secret); the raw secret is never stored. */
  tokenHash: text("token_hash").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
