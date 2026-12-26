-- Migration 0007 — question_bank.class_id (School v13, chapter + class
-- filter for the paper generator).
-- Re-runnable by design: ADD COLUMN errors "already exists" when
-- re-run (skipped by the migrator); the FK add is a DO block with a
-- duplicate_object guard; the index is IF NOT EXISTS.
--
-- What it does: adds the nullable class_id column to question_bank.
-- NULL = the question applies to every class (the backfill for all
-- pre-v13 questions — no data change, no backfill UPDATE needed).
-- The FK is ON DELETE SET NULL: deleting a class un-tags its
-- questions instead of deleting them or blocking the delete.
-- The generator (src/app/api/papers/generate) only picks questions
-- whose classId is NULL or equals the paper's class.
--
-- NOTE: drizzle-kit generate was NOT used for this file — the meta
-- snapshots stopped at 0004 while migrations 0005/0006 were hand-
-- written, so generate replays all of that drift (drops + re-adds of
-- every 0005/0006 FK, plus already-applied ADD COLUMNs) into 0007.
-- This file carries ONLY the v13 change. The 0007 snapshot in
-- drizzle/meta/ (written by that generate run) is kept: it is the
-- first snapshot that matches the real current schema, so the NEXT
-- generate will diff cleanly against it.
-- Coordinator wires this file in as MIGRATION_0007_COUNT = 3
-- (START_0007 = 285); probe: information_schema.columns for
-- question_bank.class_id; end-marker: question_bank_class_idx.
ALTER TABLE "question_bank" ADD COLUMN "class_id" integer;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "question_bank" ADD CONSTRAINT "question_bank_class_id_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."classes"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "question_bank_class_idx" ON "question_bank" USING btree ("class_id");
