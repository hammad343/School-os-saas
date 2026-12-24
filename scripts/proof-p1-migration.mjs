// P1 migration proof (temp dirs only, never the live DB):
// 1. Build a v2-state PGlite dir: apply ONLY migrations 0000+0001,
//    insert one school + one admin user + one fee bill (v2 shape).
// 2. The app's own boot (next start) must then apply ONLY 0002 on top
//    (the `carried` bill_status value), keep the data intact, and a
//    second boot must be a no-op.
// Run: node scripts/proof-p1-migration.mjs make-v2|inspect <dir>
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";

const dir = process.argv[3];
if (!dir) {
  console.error("usage: node scripts/proof-p1-migration.mjs make-v2|inspect <dir>");
  process.exit(2);
}

function splitSql(sql) {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !s.startsWith("DO $$"));
}

if (process.argv[2] === "make-v2") {
  const sql0000 = readFileSync("drizzle/0000_high_sunspot.sql", "utf8");
  const sql0001 = readFileSync("drizzle/0001_p0_p1_p2_hardening.sql", "utf8");
  const client = new PGlite(dir);
  await client.waitReady;
  for (const st of splitSql(sql0000)) await client.query(st);
  for (const st of splitSql(sql0001)) await client.query(st);
  const school = await client.query(
    `INSERT INTO schools (name, code, city, phone, principal_name, status) VALUES ('Proof School', 'PROOF1', 'Multan', '03001234567', 'Proof Principal', 'active') RETURNING id`,
  );
  const schoolId = school.rows[0].id;
  const pinHash = await bcrypt.hash("4321", 12);
  await client.query(
    `INSERT INTO admin_users (name, email, pin_hash) VALUES ('Proof Admin', 'proof-admin@test.local', $1)`,
    [pinHash],
  );
  await client.query(
    `INSERT INTO fee_heads (school_id, name, amount) VALUES ($1, 'Tuition', 3000)`,
    [schoolId],
  );
  await client.query(
    `INSERT INTO fee_bills (school_id, student_id, month, total_amount, status, challan_no) VALUES ($1, 1, '2026-11', 3000, 'unpaid', 'CH-000001')`,
    [schoolId],
  );
  console.log("v2 dir ready:", dir, "schoolId:", schoolId);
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
  await q(`SELECT 'carried'::bill_status AS carried_value`, "0002: carried enum value");
  await q(`SELECT id, name, code, timezone FROM schools`, "schools rows (data intact?)");
  await q(`SELECT id, name, email FROM admin_users`, "admin_users rows");
  await q(`SELECT count(*) AS fee_bills FROM fee_bills`, "fee_bills count");
  await q(`SELECT to_regclass('public.fee_counters') AS fee_counters, to_regclass('public.audit_log') AS audit_log`, "0001 tables still there");
  await client.close();
} else {
  console.error("unknown command");
  process.exit(2);
}
