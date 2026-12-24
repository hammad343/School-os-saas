// P0 migration proof (temp dirs only, never the live DB):
// 1. Build a v1-state PGlite dir: apply ONLY migration 0000, insert one
//    school + one admin user (PIN-only, the v1 way).
// 2. The app's own boot (next start) must then apply ONLY 0001 on top,
//    keep the school + admin intact, and work with the legacy PIN.
// Run: node scripts/proof-p0-migration.mjs make-v1|inspect <dir>
import { readFileSync, existsSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";

const dir = process.argv[3];
if (!dir) {
  console.error("usage: node scripts/proof-p0-migration.mjs make-v1|inspect <dir>");
  process.exit(2);
}

function splitSql(sql) {
  return sql
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !s.startsWith("DO $$"));
}

if (process.argv[2] === "make-v1") {
  const sql0000 = readFileSync("drizzle/0000_high_sunspot.sql", "utf8");
  const client = new PGlite(dir);
  await client.waitReady;
  for (const st of splitSql(sql0000)) await client.query(st);
  // One school (v1 shape — no timezone column yet, default applies later).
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
  console.log("v1 dir ready:", dir, "schoolId:", schoolId);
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
  await q(`SELECT to_regclass('public.fee_counters') AS fee_counters, to_regclass('public.audit_log') AS audit_log`, "0001 tables");
  await q(`SELECT column_name FROM information_schema.columns WHERE table_name='admin_users' AND column_name IN ('password_hash','failed_attempts','locked_until') ORDER BY 1`, "admin_users new cols");
  await q(`SELECT column_name FROM information_schema.columns WHERE table_name='schools' AND column_name='timezone'`, "schools.timezone col");
  await q(`SELECT column_name FROM information_schema.columns WHERE table_name='fee_bills' AND column_name='carried_into_bill_id'`, "fee_bills new col");
  await q(`SELECT id, name, code, timezone FROM schools`, "schools rows (data intact?)");
  await q(`SELECT id, name, email, failed_attempts, locked_until, password_hash IS NULL AS pw_null FROM admin_users`, "admin_users rows");
  await q(`SELECT count(*) AS fee_heads FROM fee_heads`, "fee_heads count");
  await client.close();
} else {
  console.error("unknown command");
  process.exit(2);
}
