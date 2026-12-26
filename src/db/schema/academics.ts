import { boolean, date, index, integer, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { biseStatusEnum, difficultyEnum, questionTypeEnum } from "./enums";
import { schools } from "./schools";
import { classes, students } from "./students";
import { users } from "./users";

export const exams = pgTable(
  "exams",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 200 }).notNull(),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "restrict" }),
    date: date("date", { mode: "string" }),
  },
  (t) => [index("exams_school_idx").on(t.schoolId)],
);

export const examSubjects = pgTable(
  "exam_subjects",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    examId: integer("exam_id")
      .notNull()
      .references(() => exams.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 100 }).notNull(),
    totalMarks: integer("total_marks").notNull(),
  },
  (t) => [index("exam_subjects_exam_idx").on(t.examId)],
);

export const marks = pgTable(
  "marks",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    examId: integer("exam_id")
      .notNull()
      .references(() => exams.id, { onDelete: "cascade" }),
    subjectId: integer("subject_id")
      .notNull()
      .references(() => examSubjects.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
    obtained: integer("obtained").notNull(),
  },
  (t) => [uniqueIndex("marks_exam_subject_student").on(t.examId, t.subjectId, t.studentId)],
);

export const biseEntries = pgTable(
  "bise_entries",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
    examYear: integer("exam_year").notNull(),
    challanNo: varchar("challan_no", { length: 50 }),
    challanPaid: boolean("challan_paid").notNull().default(false),
    status: biseStatusEnum("status").notNull().default("incomplete"),
  },
  (t) => [
    uniqueIndex("bise_student_year").on(t.studentId, t.examYear),
    index("bise_school_idx").on(t.schoolId),
  ],
);

export const timetable = pgTable(
  "timetable",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "restrict" }),
    day: integer("day").notNull(), // 0=Mon .. 5=Sat
    period: integer("period").notNull(),
    subject: varchar("subject", { length: 100 }).notNull(),
    teacherId: integer("teacher_id").references(() => users.id, { onDelete: "set null" }),
    room: varchar("room", { length: 50 }),
  },
  (t) => [
    uniqueIndex("timetable_class_day_period").on(t.classId, t.day, t.period),
    index("timetable_school_idx").on(t.schoolId),
  ],
);

export const homework = pgTable(
  "homework",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "restrict" }),
    subject: varchar("subject", { length: 100 }).notNull(),
    title: varchar("title", { length: 200 }).notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("homework_class_idx").on(t.classId)],
);

export const homeworkSubmissions = pgTable(
  "homework_submissions",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    homeworkId: integer("homework_id")
      .notNull()
      .references(() => homework.id, { onDelete: "cascade" }),
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "restrict" }),
    submitted: boolean("submitted").notNull().default(false),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("homework_submissions_hw_student").on(t.homeworkId, t.studentId)],
);

export const lessonPlans = pgTable(
  "lesson_plans",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "restrict" }),
    subject: varchar("subject", { length: 100 }).notNull(),
    weekStart: date("week_start", { mode: "string" }).notNull(),
    topic: varchar("topic", { length: 200 }).notNull(),
    objectives: text("objectives").notNull().default(""),
  },
  (t) => [index("lesson_plans_class_idx").on(t.classId)],
);

export const questionBank = pgTable(
  "question_bank",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    subject: varchar("subject", { length: 100 }).notNull(),
    chapter: varchar("chapter", { length: 100 }).notNull().default(""),
    // v13: which class this question is for. NULL = applies to every
    // class (the backfill for all pre-v13 questions). The paper
    // generator only picks questions whose classId is NULL or equals
    // the paper's class. ON DELETE SET NULL so deleting a class
    // un-tags its questions instead of deleting them or blocking.
    classId: integer("class_id").references(() => classes.id, {
      onDelete: "set null",
    }),
    type: questionTypeEnum("type").notNull(),
    marks: integer("marks").notNull(),
    difficulty: difficultyEnum("difficulty").notNull().default("medium"),
    questionText: text("question_text").notNull(),
    answerKey: text("answer_key").notNull().default(""),
  },
  (t) => [
    index("question_bank_school_idx").on(t.schoolId),
    index("question_bank_class_idx").on(t.classId),
  ],
);

export const papers = pgTable(
  "papers",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    subject: varchar("subject", { length: 100 }).notNull(),
    classId: integer("class_id")
      .notNull()
      .references(() => classes.id, { onDelete: "restrict" }),
    title: varchar("title", { length: 200 }).notNull(),
    totalMarks: integer("total_marks").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("papers_school_idx").on(t.schoolId)],
);

export const paperQuestions = pgTable(
  "paper_questions",
  {
    id: serial("id").primaryKey(),
    schoolId: integer("school_id")
      .notNull()
      .references(() => schools.id, { onDelete: "cascade" }),
    paperId: integer("paper_id")
      .notNull()
      .references(() => papers.id, { onDelete: "cascade" }),
    questionId: integer("question_id")
      .notNull()
      .references(() => questionBank.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [uniqueIndex("paper_questions_pk").on(t.paperId, t.questionId)],
);
