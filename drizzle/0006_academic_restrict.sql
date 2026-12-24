-- Migration 0006 — academic FKs to RESTRICT (School v9, coordinator merge).
-- Re-runnable by design: DO blocks that drop a constraint only when it
-- exists and re-add it only when it is missing (duplicate_object /
-- undefined_object guards). The coordinator wires this file in as
-- MIGRATION_0006_COUNT = 22 (START_0006 = 263); probe: pg_constraint
-- confdeltype = 'r' on marks_student_id_students_id_fk.
--
-- What it does: completes C4/C5. Worker B's 0005 flipped the money FKs
-- (fee bills/payments, fee heads, staff advances/payroll/leave) and
-- deliberately left these academic FKs cascading. A student with
-- attendance/marks but no fee bill could still be deleted and lose that
-- history silently; a class with timetable/homework/lesson plans/papers
-- could likewise lose rows the C5 service checks did not cover. These
-- 11 FKs become RESTRICT so the database is the backstop; the service
-- layer (deleteStudent / deleteClass / staff delete) refuses first with
-- a clean 409/400 and tells the caller to archive instead.
--  * marks.student_id, bise_entries.student_id,
--    homework_submissions.student_id, attendance.student_id
--    (was cascade, C4 — academic history of a student).
--  * exams.class_id, timetable.class_id, homework.class_id,
--    lesson_plans.class_id, papers.class_id, attendance.class_id
--    (was cascade, C5 — academic history of a class).
--  * staff_attendance.staff_id (was cascade, C4 — payroll-relevant
--    staff history; the staff delete refuses when attendance exists).
--
-- Deliberately NOT changed:
--  * hostel_allotments.student_id — the M5 flow vacates the allotment
--    inside the student-delete transaction and then deletes the student;
--    RESTRICT would block that flow (the vacated row must remain as
--    history until the student is gone). The bed is freed by the vacate;
--    the allotment row goes with the student.
--  * attendance_codes.class_id — transient daily codes, regenerable.
--  * school_id FKs (whole-school delete) and exam/paper internal FKs
--    (exam -> subjects/marks, paper -> questions) — deleting an exam or
--    a paper is meant to remove its own children.
DO $$ BEGIN
 ALTER TABLE "exams" DROP CONSTRAINT IF EXISTS "exams_class_id_classes_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "exams" ADD CONSTRAINT "exams_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "marks" DROP CONSTRAINT IF EXISTS "marks_student_id_students_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "marks" ADD CONSTRAINT "marks_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "bise_entries" DROP CONSTRAINT IF EXISTS "bise_entries_student_id_students_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "bise_entries" ADD CONSTRAINT "bise_entries_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "timetable" DROP CONSTRAINT IF EXISTS "timetable_class_id_classes_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "timetable" ADD CONSTRAINT "timetable_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "homework" DROP CONSTRAINT IF EXISTS "homework_class_id_classes_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "homework" ADD CONSTRAINT "homework_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "homework_submissions" DROP CONSTRAINT IF EXISTS "homework_submissions_student_id_students_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "homework_submissions" ADD CONSTRAINT "homework_submissions_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "lesson_plans" DROP CONSTRAINT IF EXISTS "lesson_plans_class_id_classes_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "lesson_plans" ADD CONSTRAINT "lesson_plans_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "papers" DROP CONSTRAINT IF EXISTS "papers_class_id_classes_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "papers" ADD CONSTRAINT "papers_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "attendance" DROP CONSTRAINT IF EXISTS "attendance_student_id_students_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "attendance" ADD CONSTRAINT "attendance_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "attendance" DROP CONSTRAINT IF EXISTS "attendance_class_id_classes_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "attendance" ADD CONSTRAINT "attendance_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "staff_attendance" DROP CONSTRAINT IF EXISTS "staff_attendance_staff_id_staff_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "staff_attendance" ADD CONSTRAINT "staff_attendance_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
