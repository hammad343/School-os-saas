// School OS SaaS — live markers-only smoke (no login, no data).
// Usage: BASE=https://<host> node scripts/smoke-live.mjs
// Checks the public surface of the LIVE deploy only: redirects, the
// code-gated public lookup (410/404), signup closed (410), auth-users
// gate (401, no user data), and that the admin school-users route
// rejects anonymous callers. Exits non-zero on any failure.
import { writeSync } from "node:fs";

const BASE = process.env.BASE;
if (!BASE) {
  console.error("BASE is required, e.g. BASE=https://example.hostingersite.com node scripts/smoke-live.mjs");
  process.exit(2);
}

let failures = 0;
let passes = 0;
function log(line) {
  writeSync(1, line + "\n");
}
function check(name, ok, extra = "") {
  log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
  if (ok) passes++;
  else failures++;
}

async function req(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { res, json, text };
}

const loc = (r) => r.headers.get("location") ?? "";

// --- / redirects to /login -------------------------------------------------
let { res, text } = await req("/");
check("GET / -> 307 /login", res.status === 307 && loc(res).includes("/login"), `status=${res.status} loc=${loc(res)}`);

// --- /login renders (Urdu login-link message, no school names) -------------
({ res, text } = await req("/login"));
check(
  "GET /login -> 200, Urdu login-link message, no school names",
  res.status === 200 && text.includes("لاگ ان") && !text.includes("Smoke School"),
  `status=${res.status} bytes=${text.length}`,
);

// --- /admin/login renders --------------------------------------------------
({ res, text } = await req("/admin/login"));
check("GET /admin/login -> 200", res.status === 200 && text.includes("ایڈمن"), `status=${res.status} bytes=${text.length}`);

// --- public school lookup: 410 without code, 404 generic with wrong code --
let { res: r2, json } = await req("/api/schools/public");
check("GET /api/schools/public (no code) -> 410", r2.status === 410, `status=${r2.status}`);
({ res: r2, json } = await req("/api/schools/public?t=INVALIDCODE1"));
check(
  "GET /api/schools/public?t=<wrong> -> 404 generic Urdu error",
  r2.status === 404 && typeof json?.error === "string" && json.error.includes("login link"),
  `status=${r2.status} error=${json?.error}`,
);

// --- signup closed ---------------------------------------------------------
({ res: r2, json } = await req("/api/schools/signup", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ schoolName: "X", principalName: "Y", pin: "1111" }),
}));
check("POST /api/schools/signup -> 410", r2.status === 410, `status=${r2.status}`);

// --- auth-users gate -------------------------------------------------------
({ res: r2, json } = await req("/api/auth/users?schoolId=1"));
check(
  "GET /api/auth/users (no code) -> 401, no user data",
  r2.status === 401 && !JSON.stringify(json ?? {}).includes("principal"),
  `status=${r2.status}`,
);

// --- admin school-users route rejects anonymous callers --------------------
({ res: r2, json } = await req("/api/admin/schools/1/users", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "X", role: "teacher", pin: "1234" }),
}));
check("anon POST /api/admin/schools/1/users -> 401", r2.status === 401, `status=${r2.status}`);

// --- admin login page is not the school login ------------------------------
({ res, text } = await req("/admin/login"));
check("GET /admin/login mentions admin, not a school login link", res.status === 200 && text.includes("ایڈمن"), `status=${res.status}`);

log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
log("LIVE SMOKE OK");
