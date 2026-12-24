#!/usr/bin/env node
/**
 * create-admin.mjs — create a School OS super-admin account (spec §5).
 *
 * The super-admin (Naeem) is the ONLY account that can open /admin, see the
 * school list, and flip school statuses. Admins live in `admin_users`, NOT
 * in `users`, so an admin can never collide with a school PIN login.
 *
 * USAGE (run from the repo root, at deploy time, ONCE):
 *
 *   DATABASE_URL=postgresql://user:pass@host:5432/db \
 *     node scripts/create-admin.mjs --name "Naeem Ullah" --email naeem@example.com --password "StrongPass1"
 *
 *   - If DATABASE_URL is not in the environment, the script also reads
 *     `.env.local` in the repo root (same file the dev server uses).
 *   - --name, --email and exactly one of --password / --pin are REQUIRED.
 *     --password is preferred: a strong password (min 8 chars, a letter
 *     and a number). --pin is the legacy path (4–6 digits).
 *   - The credential is bcrypt-hashed (cost 12) before it is stored. It is
 *     NEVER printed, logged, or written to any file by this script — only
 *     the email and the new id are printed on success.
 *   - The email must be unique: re-running with the same email fails with
 *     a clear error instead of creating a duplicate.
 *   - To change an admin password later, use POST /api/admin/password from
 *     the admin panel (or delete the row and re-run this script). There is
 *     no self-serve admin password reset.
 *
 * SECURITY: run this on the server / deploy machine only, from a shell
 * history you control — the credential travels as a command-line argument,
 * so anyone who can read the shell history can see it. Pick the credential,
 * run the script, then clear that history line.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import pg from "pg";

const { Pool } = pg;

function loadDotEnvLocal() {
  // Minimal .env.local reader (no dotenv dependency): KEY=VALUE lines only.
  try {
    const dir = dirname(fileURLToPath(import.meta.url));
    const text = readFileSync(join(dir, "..", ".env.local"), "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    // No .env.local — DATABASE_URL must come from the environment.
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      throw new Error(`Unexpected argument: ${a}`);
    }
    const key = a.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for --${key}`);
    }
    args[key] = value;
    i++;
  }
  return args;
}

function fail(message) {
  console.error(`create-admin: ${message}`);
  console.error(
    `Usage: node scripts/create-admin.mjs --name "Full Name" --email admin@example.com --password "StrongPass1"`,
  );
  process.exit(1);
}

async function main() {
  loadDotEnvLocal();
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    fail(err.message);
  }
  const { name, email, pin, password } = args;
  if (!name?.trim()) fail("--name is required.");
  if (!email?.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    fail("--email is required and must be a valid email address.");
  }
  const hasPin = pin !== undefined && pin !== "";
  const hasPassword = password !== undefined && password !== "";
  if (hasPin === hasPassword) fail("Provide exactly one of --pin or --password.");
  if (hasPin && !/^\d{4,6}$/.test(pin)) fail("--pin must be 4–6 digits.");
  if (hasPassword && !(password.length >= 8 && /[A-Za-z]/.test(password) && /\d/.test(password))) {
    fail("--password must be at least 8 characters with a letter and a number.");
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    fail("DATABASE_URL is not set (environment or .env.local).");
  }

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const existing = await pool.query(
      "select id from admin_users where lower(email) = lower($1)",
      [email.trim()],
    );
    if (existing.rows.length > 0) {
      fail(`An admin with email ${email.trim().toLowerCase()} already exists (id ${existing.rows[0].id}).`);
    }
    // The credential is hashed here and the raw value is never printed or stored.
    // A password-based account stores an unusable placeholder in pin_hash
    // (login checks password_hash when it is set).
    const crypto = await import("node:crypto");
    const pinHash = hasPassword
      ? await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12)
      : await bcrypt.hash(pin, 12);
    const passwordHash = hasPassword ? await bcrypt.hash(password, 12) : null;
    const { rows } = await pool.query(
      `insert into admin_users (name, email, pin_hash, password_hash) values ($1, $2, $3, $4)
       returning id, email`,
      [name.trim(), email.trim().toLowerCase(), pinHash, passwordHash],
    );
    console.log(`Admin created: id=${rows[0].id} email=${rows[0].email}`);
    console.log("Sign in at /admin/login with this email + " + (hasPassword ? "password." : "PIN."));
  } catch (err) {
    if (err.code === "23505") {
      fail("An admin with this email already exists.");
    }
    fail(err.message ?? "Failed to create admin.");
  } finally {
    await pool.end();
  }
}

main();
