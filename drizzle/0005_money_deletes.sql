-- Migration 0005 — money + deletes (School v9, Worker B).
-- Re-runnable by design: ADD COLUMN IF NOT EXISTS / CREATE INDEX IF
-- NOT EXISTS / DO blocks that drop a constraint only when it exists and
-- re-add it only when it is missing (duplicate_object guards). The
-- coordinator wires this file in as MIGRATION_0005_COUNT = 22
-- (START_0005 = 241); probe: information_schema.columns for
-- fee_payments.idempotency_key.
--
-- What it does:
--  * fee_heads.active — a deactivated head is never billed again
--    (H6: a wrong head no longer charges every future run).
--  * fee_bills.voided_at / void_reason — audited bill void (H5/H6).
--  * fee_payments.idempotency_key (unique per school) + reversed_at /
--    reversal_reason — idempotent pay + audited payment reversal (H6).
--  * classes.archived — archive instead of delete (C5). NOTE: the
--    Drizzle column lives in src/db/schema/students.ts — the
--    coordinator must add `archived: boolean("archived")` there; the
--    lib uses raw SQL until then so no other worker's file is touched.
--  * FKs to RESTRICT so a delete can never silently erase money or
--    history: fee_bills.student_id (was cascade, C4),
--    fee_payments.bill_id (was cascade, C4),
--    fee_heads.class_id (was set null — null means ALL classes, C5),
--    advances / payroll / leave_requests .staff_id (were cascade, C4).
--    The service layer refuses these deletes first; RESTRICT is the
--    backstop. Deliberately NOT changed here (other workers' schema
--    files): attendance / marks / homework_submissions .student_id,
--    attendance / exams / homework / lesson_plans / papers / timetable
--    .class_id, hostel_allotments.student_id, staff_attendance.staff_id
--    — those still cascade; see the v9 report.
--  * fee_bills_student_month becomes PARTIAL (voided_at IS NULL) so a
--    voided run can be re-generated for the same month (H5/H6).
ALTER TABLE "fee_heads" ADD COLUMN IF NOT EXISTS "active" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
ALTER TABLE "fee_bills" ADD COLUMN IF NOT EXISTS "voided_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "fee_bills" ADD COLUMN IF NOT EXISTS "void_reason" text;
--> statement-breakpoint
ALTER TABLE "fee_payments" ADD COLUMN IF NOT EXISTS "idempotency_key" varchar(100);
--> statement-breakpoint
ALTER TABLE "fee_payments" ADD COLUMN IF NOT EXISTS "reversed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "fee_payments" ADD COLUMN IF NOT EXISTS "reversal_reason" text;
--> statement-breakpoint
ALTER TABLE "classes" ADD COLUMN IF NOT EXISTS "archived" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fee_payments_school_idempotency_unique" ON "fee_payments" USING btree ("school_id","idempotency_key");
--> statement-breakpoint
DROP INDEX IF EXISTS "fee_bills_student_month";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "fee_bills_student_month" ON "fee_bills" USING btree ("student_id","month") WHERE "voided_at" IS NULL;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fee_bills" DROP CONSTRAINT IF EXISTS "fee_bills_student_id_students_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fee_bills" ADD CONSTRAINT "fee_bills_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fee_payments" DROP CONSTRAINT IF EXISTS "fee_payments_bill_id_fee_bills_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fee_payments" ADD CONSTRAINT "fee_payments_bill_id_fee_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."fee_bills"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fee_heads" DROP CONSTRAINT IF EXISTS "fee_heads_class_id_classes_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fee_heads" ADD CONSTRAINT "fee_heads_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "advances" DROP CONSTRAINT IF EXISTS "advances_staff_id_staff_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "advances" ADD CONSTRAINT "advances_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "payroll" DROP CONSTRAINT IF EXISTS "payroll_staff_id_staff_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "payroll" ADD CONSTRAINT "payroll_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "leave_requests" DROP CONSTRAINT IF EXISTS "leave_requests_staff_id_staff_id_fk";
EXCEPTION
 WHEN undefined_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_staff_id_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
