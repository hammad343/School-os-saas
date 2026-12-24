import { sql } from "drizzle-orm";
import { index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { adminUsers, schools } from "./schools";

/**
 * Drive connections — Google Drive OAuth tokens for backups (spec §8).
 *
 * One row per owner: a school's Principal connects THEIR OWN Google
 * account for that school's backups; the super-admin connects THEIRS for
 * full-system backups. The two never mix.
 *
 * Tokens are stored ENCRYPTED at rest (AES-256-GCM, see
 * src/lib/drive-crypto.ts, key from DRIVE_TOKEN_ENCRYPTION_KEY). The DB
 * never holds a plaintext token, and no API ever returns one. Scope is
 * `drive.file` (least privilege — the app only sees files IT creates).
 *
 * NOTE: no Google Cloud OAuth client exists yet (spec §8/§11) — the
 * client id/secret come from env (`GOOGLE_CLIENT_ID` /
 * `GOOGLE_CLIENT_SECRET`). When absent, the app degrades gracefully:
 * the backup button always downloads the file locally.
 */
export const driveConnections = pgTable(
  "drive_connections",
  {
    id: serial("id").primaryKey(),
    /** "school" (Principal's own account) or "admin" (super-admin's account). */
    ownerType: varchar("owner_type", { length: 10 }).notNull(),
    /** Set when ownerType = "school". */
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "cascade" }),
    /** Set when ownerType = "admin". */
    adminUserId: integer("admin_user_id").references(() => adminUsers.id, { onDelete: "cascade" }),
    /** Always "google" today — a provider column so a second destination could be added later. */
    provider: varchar("provider", { length: 20 }).notNull().default("google"),
    /** AES-256-GCM ciphertext (v1:iv:tag:data, base64) — NEVER a plaintext token. */
    encryptedAccessToken: text("encrypted_access_token").notNull(),
    /** Same format; NULL when Google did not issue one (should not happen with offline access). */
    encryptedRefreshToken: text("encrypted_refresh_token"),
    /** When the access token expires; a refresh is attempted past this point. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    /** OAuth scope granted (drive.file). */
    scope: text("scope"),
    /** The Google account email, for display only ("Connected as …"). */
    driveEmail: varchar("drive_email", { length: 200 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("drive_connections_school_unique").on(t.ownerType, t.schoolId).where(sql`${t.schoolId} is not null`),
    uniqueIndex("drive_connections_admin_unique").on(t.ownerType, t.adminUserId).where(sql`${t.adminUserId} is not null`),
    index("drive_connections_owner_idx").on(t.ownerType, t.schoolId, t.adminUserId),
  ],
);

/**
 * Backup records — one row per manual backup, so the UI can show the
 * last-backup date and whether it went to Drive or was downloaded.
 * This is a LOG, not the backup itself: no school data lives here, only
 * the filename, destination and Drive file id.
 */
export const backupRecords = pgTable(
  "backup_records",
  {
    id: serial("id").primaryKey(),
    /** "school" (one school's dump) or "admin" (full-system dump). */
    scope: varchar("scope", { length: 10 }).notNull(),
    /** Set when scope = "school". */
    schoolId: integer("school_id").references(() => schools.id, { onDelete: "cascade" }),
    /** Set when scope = "admin". */
    adminUserId: integer("admin_user_id").references(() => adminUsers.id, { onDelete: "cascade" }),
    filename: varchar("filename", { length: 200 }).notNull(),
    /** "drive" or "download" (local file fallback). */
    destination: varchar("destination", { length: 10 }).notNull(),
    /** Google Drive file id, when destination = "drive". */
    driveFileId: varchar("drive_file_id", { length: 200 }),
    /** Dump size in bytes. */
    sizeBytes: integer("size_bytes").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("backup_records_scope_idx").on(t.scope, t.schoolId, t.adminUserId, t.createdAt)],
);
