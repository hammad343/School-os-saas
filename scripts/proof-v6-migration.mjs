// V6 migration proof (temp dirs only, never the live DB):
// 1. Build a v5-state PGlite dir: apply ONLY migrations 0000+0001+0002,
//    insert one school + one admin user + one fee bill (v5 shape, no
//    hostel tables, no hostel_fee_amount column).
// 2. The app's own boot (next start, PGLITE_DIR=<dir>) must then apply
//    ONLY 0003 on top (hostel tables + hostel_fee_amount), keep the
//    data intact, and a second boot must be a no-op.
// 3. A FRESH dir boot must apply 0000+0001+0002+0003 in one go.
// Run: node scripts/proof-v6-migration.mjs make-v5|inspect <dir>
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";

const dir = process.argv[3];
if (!dir) {
  console.error("usage: node scripts/proof-v6-migration.mjs make-v5|inspect <dir>");
  process.exit(2);
}

function splitSql(sql) {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !s.startsWith("DO $$"));
}

if (process.argv[2] === "make-v5") {
  const client = new PGlite(dir);
  await client.waitReady;
  for (const f of ["drizzle/0000_high_sunspot.sql", "drizzle/0001_p0_p1_p2_hardening.sql", "drizzle/0002_bill_status_carried.sql"]) {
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
  await client.query(
    `INSERT INTO fee_heads (school_id, name, amount) VALUES ($1, 'Tuition', 3000)`,
    [schoolId],
  );
  await client.query(
    `INSERT INTO fee_bills (school_id, student_id, month, total_amount, status, challan_no) VALUES ($1, 1, '2026-11', 3000, 'unpaid', 'CH-000001')`,
    [schoolId],
  );
  console.log("v5 dir ready:", dir, "schoolId:", schoolId);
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
  await q(`SELECT to_regclass('public.hostel_rooms') AS rooms, to_regclass('public.hostel_beds') AS beds, to_regclass('public.hostel_allotments') AS allotments`, "0003: hostel tables");
  await q(`SELECT column_name FROM information_schema.columns WHERE table_name='fee_bills' AND column_name='hostel_fee_amount'`, "0003: hostel_fee_amount column");
  await q(`SELECT indexname FROM pg_indexes WHERE tablename='hostel_allotments' AND indexname LIKE '%active_unique%'`, "0003: partial unique indexes");
  await q(`SELECT id, name, code, timezone FROM schools`, "schools rows (data intact?)");
  await q(`SELECT id, name, email FROM admin_users`, "admin_users rows");
  await q(`SELECT count(*) AS fee_bills FROM fee_bills`, "fee_bills count");
  await q(`SELECT 'carried'::bill_status AS carried_value`, "0002 still applied");
  await client.close();
} else {
  console.error("unknown command");
  process.exit(2);
}
