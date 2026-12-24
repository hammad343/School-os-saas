import { date, index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { attendanceStatusEnum } from "./enums";
import { schools } from "./schools";
import { classes, students } from "./students";
import { staff } from "./staff";
import { users } from "./users";

/**
 * Student attendance — one row per (student, date). Status:
 * present / absent / leave / half. Leave is excluded from the %
 * (see src/lib/math.ts); <75% is flagged in reports.
 */
export const attendance = pgTable(
  "attendance",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "restrict" }),
    date: date("date", { mode: "string" }).notNull(), // YYYY-MM-DD
    status: attendanceStatusEnum("status").notNull(),
    markedBy: integer("marked_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("attendance_student_date").on(t.studentId, t.date),
    index("attendance_class_date_idx").on(t.classId, t.date),
  ],
);

/**
 * Attendance codes — 6 digits, one use per student per day; second
 * attempt returns `alreadyMarked`. schoolId denormalised from the class
 * at insert time so the code lookup is school-scoped directly.
 */
export const attendanceCodes = pgTable(
  "attendance_codes",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    code: varchar("code", { length: 6 }).notNull(), // 6 digits
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedByStudentIds: integer("used_by_student_ids").array().notNull().default([]),
  },
  (t) => [uniqueIndex("attendance_codes_class_date").on(t.classId, t.date)],
);

/** Staff attendance — drives payroll deductions. schoolId denormalised from the staff row. */
export const staffAttendance = pgTable(
  "staff_attendance",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    staffId: integer("staff_id")
      .notNull()
      .references(() => staff.id, { onDelete: "restrict" }),
    date: date("date", { mode: "string" }).notNull(),
    status: attendanceStatusEnum("status").notNull(),
  },
  (t) => [uniqueIndex("staff_attendance_staff_date").on(t.staffId, t.date)],
);
