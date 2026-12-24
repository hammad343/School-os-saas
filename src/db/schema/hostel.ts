import { date, index, integer, pgTable, serial, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { bedStatusEnum, allotmentStatusEnum } from "./enums";
import { schools } from "./schools";
import { students } from "./students";

/**
 * Hostel (spec §14, v6 — owner ordered 23 Dec 2026).
 *
 * - `hostel_rooms`: one room per school, monthly fee in integer PKR.
 *   Capacity is DERIVED (count of beds in the room), never a free
 *   number — a room with 4 beds holds 4 students, no more.
 * - `hostel_beds`: one bed belongs to one room; `bedNo` is unique
 *   within its room. `status` is a denormalised mirror of whether an
 *   active allotment points at the bed (updated in the same
 *   transaction as the allotment — see src/lib/hostel.ts).
 * - `hostel_allotments`: a student lives on a bed from `fromDate`
 *   until `toDate` (set on vacate, NULL while active). ONE student →
 *   ONE active bed and ONE bed → ONE active student, enforced TWICE:
 *   the partial unique indexes below (the backstop — a concurrent
 *   double-allotment fails on the index, never silently overwrites)
 *   AND the transaction check in `allotStudent` (bed row locked
 *   FOR UPDATE, active allotment re-checked inside the transaction).
 *
 * No warden role: warden duties are done by principal/admin users
 * (existing roles only — spec §14).
 */
export const hostelRooms = pgTable(
  "hostel_rooms",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 150 }).notNull(),
    monthlyFee: integer("monthly_fee").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("hostel_rooms_school_idx").on(t.schoolId)],
);

export const hostelBeds = pgTable(
  "hostel_beds",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    roomId: integer("room_id")
      .notNull()
      .references(() => hostelRooms.id, { onDelete: "cascade" }),
    bedNo: varchar("bed_no", { length: 50 }).notNull(),
    status: bedStatusEnum("status").notNull().default("free"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hostel_beds_school_idx").on(t.schoolId),
    index("hostel_beds_room_idx").on(t.roomId),
    uniqueIndex("hostel_beds_room_bed_unique").on(t.roomId, t.bedNo),
  ],
);

export const hostelAllotments = pgTable(
  "hostel_allotments",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    bedId: integer("bed_id")
      .notNull()
      .references(() => hostelBeds.id, { onDelete: "cascade" }),
    roomId: integer("room_id")
      .notNull()
      .references(() => hostelRooms.id, { onDelete: "cascade" }),
    fromDate: date("from_date", { mode: "string" }).notNull(),
    toDate: date("to_date", { mode: "string" }),
    status: allotmentStatusEnum("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("hostel_allotments_school_idx").on(t.schoolId),
    index("hostel_allotments_student_idx").on(t.studentId),
    index("hostel_allotments_bed_idx").on(t.bedId),
    // Double-allotment backstop: at most ONE active allotment per
    // student and at most ONE active allotment per bed. Vacated rows
    // (status != 'active') never collide.
    uniqueIndex("hostel_allotments_student_active_unique")
      .on(t.studentId)
      .where(sql`${t.status} = 'active'`),
    uniqueIndex("hostel_allotments_bed_active_unique")
      .on(t.bedId)
      .where(sql`${t.status} = 'active'`),
  ],
);
