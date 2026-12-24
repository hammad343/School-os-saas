import { boolean, date, index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { studentStatusEnum } from "./enums";
import { branches } from "./branches";
import { schools } from "./schools";
import { users } from "./users";

/** Classes — attendance is taken per class; each class has an assigned teacher. Created on the students page only (CONTRACT rule 10). */
export const classes = pgTable(
  "classes",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 100 }).notNull(), // e.g. "Class 5"
    section: varchar("section", { length: 50 }).notNull().default(""),
    teacherId: integer("teacher_id").references(() => users.id, { onDelete: "set null" }),
    /** Branch scope (spec §15): NULL = main/default campus. */
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    /** Class archive (spec §17, v9): archived classes take no new students/fees. */
    archived: boolean("archived").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("classes_school_name_section_unique").on(t.schoolId, sql`lower(${t.name})`, sql`lower(${t.section})`),
    index("classes_school_idx").on(t.schoolId),
  ],
);

/**
 * Students — B-Form / DOB / address are sensitive: the teacher role must
 * NOT see them (masked in the service layer, spec §2).
 */
export const students = pgTable(
  "students",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
    /** Branch scope (spec §15): NULL = main/default campus. A student's
     * branch decides their future bills' branch (recorded on the bill
     * at generation time — history is never rewritten). */
    branchId: integer("branch_id").references(() => branches.id, { onDelete: "set null" }),
    name: varchar("name", { length: 200 }).notNull(),
    rollNo: varchar("roll_no", { length: 30 }).notNull().default(""),
    guardianName: varchar("guardian_name", { length: 200 }).notNull().default(""),
    guardianPhone: varchar("guardian_phone", { length: 30 }).notNull().default(""),
    /** B-Form — sensitive, teacher-masked. */
    bForm: varchar("b_form", { length: 30 }),
    dob: date("dob", { mode: "string" }),
    address: text("address"),
    admissionDate: date("admission_date", { mode: "string" }).notNull(),
    status: studentStatusEnum("status").notNull().default("active"),
    alumniYear: integer("alumni_year"),
    alumniContact: varchar("alumni_contact", { length: 100 }),
    nextInstitution: varchar("next_institution", { length: 200 }),
    // Fee concession auto-applied to new bills (percent first, then fixed).
    concessionPercent: integer("concession_percent").notNull().default(0),
    concessionFixed: integer("concession_fixed").notNull().default(0),
    scholarshipNote: text("scholarship_note"),
    // ID-card photo, base64 data URL (capped at ~200 KB by the upload form).
    photoData: text("photo_data"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("students_school_idx").on(t.schoolId),
    index("students_class_idx").on(t.classId),
  ],
);

/** Teacher → assigned classes (join-only: never queried without a school-scoped row). */
export const teacherClasses = pgTable(
  "teacher_classes",
  {
    teacherId: integer("teacher_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("teacher_classes_pk").on(t.teacherId, t.classId)],
);

/** Parent → linked children (join-only: never queried without a school-scoped row). */
export const parentStudents = pgTable(
  "parent_students",
  {
    parentId: integer("parent_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("parent_students_pk").on(t.parentId, t.studentId)],
);
