// V8 migration proof (temp dirs only, never the live DB):
// 1. Build a v7-state PGlite dir: apply ONLY migrations 0000+0001+
//    0002+0003, insert one school + one admin user + one student +
//    one fee bill (v7 shape: NO branches table, NO branch_id cols).
// 2. The app's own boot (next start, PGLITE_DIR=<dir>) must then apply
//    ONLY 0004 on top (branches table + branch_id on 5 tables), keep
//    the data intact, and a second boot must be a no-op.
// 3. A FRESH dir boot must apply 0000..0004 in one go.
// Run: node scripts/proof-v8-migration.mjs make-v7|inspect <dir>
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";

const dir = process.argv[3];
if (!dir) {
  console.error("usage: node scripts/proof-v8-migration.mjs make-v7|inspect <dir>");
  process.exit(2);
}

function splitSql(sql) {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !s.startsWith("DO $$"));
}

if (process.argv[2] === "make-v7") {
  const client = new PGlite(dir);
  await client.waitReady;
  for (const f of [
    "drizzle/0000_high_sunspot.sql",
    "drizzle/0001_p0_p1_p2_hardening.sql",
    "drizzle/0002_bill_status_carried.sql",
    "drizzle/0003_hostel.sql",
  ]) {
    for (const st of splitSql(readFileSync(f, "utf8"))) await client.query(st);
  }
  const school = await client.query(
    `INSERT INTO schools (name, code, city, phone, principal_name, status) VALUES ('Proof School', 'PROOF1', 'Multan', '03001234567', 'Proof Principal', 'active') RETURNING id`,
  );
  const schoolId = school.rows[0].id;
  const pinHash = await bcrypt.hash("4321", 12);
  await client.query(
    `INSERT INTO admin_users (name, email, pin_hash) VALUES ('Proof Admin', 'proof-admin@test.local', $1)`,
    [pinHash],
  );
  const cls = await client.query(
    `INSERT INTO classes (school_id, name, section) VALUES ($1, 'Class 5', 'A') RETURNING id`,
    [schoolId],
  );
  const student = await client.query(
    `INSERT INTO students (school_id, class_id, name, admission_date, status) VALUES ($1, $2, 'Proof Student', '2026-01-05', 'active') RETURNING id`,
    [schoolId, cls.rows[0].id],
  );
  await client.query(
    `INSERT INTO fee_bills (school_id, student_id, month, total_amount, status, challan_no) VALUES ($1, $2, '2026-11', 3000, 'unpaid', 'CH-000001')`,
    [schoolId, student.rows[0].id],
  );
  console.log("v7 dir ready:", dir, "schoolId:", schoolId);
  await client.close();
} else if (process.argv[2] === "inspect") {
  const client = new PGlite(dir);
  await client.waitReady;
  const q = async (sql, label) => {
    try {
      const r = await client.query(sql);
      console.log(label, "=>", JSON.stringify(r.rows));
    } catch (e) {
      console.log(label, "=> ERROR:", e.message.slice(0, 120));
    }
  };
  await q(`SELECT to_regclass('public.branches') AS branches`, "0004: branches table");
  await q(
    `SELECT table_name, column_name FROM information_schema.columns WHERE column_name='branch_id' ORDER BY table_name`,
    "0004: branch_id columns",
  );
  await q(`SELECT indexname FROM pg_indexes WHERE tablename='branches'`, "0004: branches indexes");
  await q(`SELECT id, name, code, timezone FROM schools`, "schools rows (data intact?)");
  await q(`SELECT id, name, email FROM admin_users`, "admin_users rows");
  await q(`SELECT id, name, class_id FROM students`, "students rows (data intact?)");
  await q(`SELECT count(*) AS fee_bills FROM fee_bills`, "fee_bills count");
  await q(`SELECT 'carried'::bill_status AS carried_value`, "0002 still applied");
  await q(`SELECT to_regclass('public.hostel_rooms') AS rooms`, "0003 still applied");
  await client.close();
} else {
  console.error("unknown command");
  process.exit(2);
}
