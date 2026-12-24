ALTER TABLE "admin_users" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "failed_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_users" ADD COLUMN "locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schools" ADD COLUMN "timezone" varchar(64) DEFAULT 'Asia/Karachi' NOT NULL;--> statement-breakpoint
ALTER TABLE "fee_bills" ADD COLUMN "carried_into_bill_id" integer;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fee_counters" (
	"id" serial PRIMARY KEY NOT NULL,
	"school_id" integer NOT NULL,
	"kind" varchar(20) NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fee_counters_school_kind_unique" UNIQUE("school_id","kind")
);
--> statement-breakpoint
ALTER TABLE "fee_counters" ADD CONSTRAINT "fee_counters_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"school_id" integer,
	"actor_user_id" integer,
	"actor_name" varchar(200) NOT NULL,
	"actor_role" varchar(30) NOT NULL,
	"action" varchar(50) NOT NULL,
	"entity_type" varchar(50),
	"entity_id" integer,
	"detail" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_school_idx" ON "audit_log" USING btree ("school_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_log_created_idx" ON "audit_log" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_school_id_schools_id_fk" FOREIGN KEY ("school_id") REFERENCES "public"."schools"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fee_bills" ADD CONSTRAINT "fee_bills_carried_into_bill_id_fee_bills_id_fk" FOREIGN KEY ("carried_into_bill_id") REFERENCES "public"."fee_bills"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
