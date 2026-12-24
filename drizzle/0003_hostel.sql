CREATE TYPE "public"."allotment_status" AS ENUM('active', 'vacated');--> statement-breakpoint
CREATE TYPE "public"."bed_status" AS ENUM('free', 'occupied');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hostel_allotments" (
	"id" serial PRIMARY KEY NOT NULL,
	"school_id" integer NOT NULL,
	"student_id" integer NOT NULL,
	"bed_id" integer NOT NULL,
	"room_id" integer NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date,
	"status" "allotment_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hostel_beds" (
	"id" serial PRIMARY KEY NOT NULL,
	"school_id" integer NOT NULL,
	"room_id" integer NOT NULL,
	"bed_no" varchar(50) NOT NULL,
	"status" "bed_status" DEFAULT 'free' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "hostel_rooms" (
	"id" serial PRIMARY KEY NOT NULL,
	"school_id" integer NOT NULL,
	"name" varchar(150) NOT NULL,
	"monthly_fee" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fee_bills" ADD COLUMN "hostel_fee_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hostel_allotments" ADD CONSTRAINT "hostel_allotments_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hostel_allotments" ADD CONSTRAINT "hostel_allotments_student_id_students_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."students"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hostel_allotments" ADD CONSTRAINT "hostel_allotments_bed_id_hostel_beds_id_fk" FOREIGN KEY ("bed_id") REFERENCES "public"."hostel_beds"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hostel_allotments" ADD CONSTRAINT "hostel_allotments_room_id_hostel_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."hostel_rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hostel_beds" ADD CONSTRAINT "hostel_beds_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hostel_beds" ADD CONSTRAINT "hostel_beds_room_id_hostel_rooms_id_fk" FOREIGN KEY ("room_id") REFERENCES "public"."hostel_rooms"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "hostel_rooms" ADD CONSTRAINT "hostel_rooms_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hostel_allotments_school_idx" ON "hostel_allotments" USING btree ("school_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hostel_allotments_student_idx" ON "hostel_allotments" USING btree ("student_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hostel_allotments_bed_idx" ON "hostel_allotments" USING btree ("bed_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "hostel_allotments_student_active_unique" ON "hostel_allotments" USING btree ("student_id") WHERE "hostel_allotments"."status" = 'active';--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "hostel_allotments_bed_active_unique" ON "hostel_allotments" USING btree ("bed_id") WHERE "hostel_allotments"."status" = 'active';--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hostel_beds_school_idx" ON "hostel_beds" USING btree ("school_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hostel_beds_room_idx" ON "hostel_beds" USING btree ("room_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "hostel_beds_room_bed_unique" ON "hostel_beds" USING btree ("room_id","bed_no");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hostel_rooms_school_idx" ON "hostel_rooms" USING btree ("school_id");
