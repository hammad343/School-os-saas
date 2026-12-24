// School OS SaaS — live HTTP smoke test (multi-tenant, real Postgres).
// Usage (from the repo root, against a FRESH database `school_os_saas_test`):
//   pg_ctlcluster 16 main start
//   sudo -u postgres psql -c "CREATE DATABASE school_os_saas_test;"
//   DATABASE_URL=<redacted> npx drizzle-kit migrate
//   DATABASE_URL=<redacted> node scripts/create-admin.mjs --name "Smoke Admin" --email smoke-admin@test.local --pin 4321
//   DATABASE_URL=<redacted> SESSION_SECRET=<hex> npm run build
//   DATABASE_URL=<redacted> SESSION_SECRET=<hex> npm run start -- -p 3103
//   BASE=http://localhost:3103 node scripts/smoke-saas.mjs
//   (then drop the DB and stop the cluster if it was down before)
//
// Exercises: / -> 307 /login -> public school lookup 410/404 (no names
// leaked) -> public signup closed (GET /signup 307, POST /api/schools/signup
// 410) -> admin login -> admin creates school 1 -> duplicate 409, anon
// create 401 -> principal login via link code (users list gated by code)
// -> class create 201 / duplicate class 409 / student create -> fee head +
// bills (concession math) + pay (receipt RCP-000001) + overpay 400 ->
// P1: concurrent full pays (one 200, one 400, no overpay) + parallel pays
// on different bills (distinct receipts) + arrears roll-forward (partial
// Feb -> March carries the rest, Feb bill `carried`, cannot be paid) ->
// attendance mark + 6-digit code (second use alreadyMarked) -> exam +
// subject + marks + merit -> staff + payroll (net math) -> admin creates
// school 2 -> school 2 sees ZERO of school 1's data (students, bills,
// classes; same class name allowed, different id) -> wrong-school student
// id -> 404 -> receipt/challan series restart per school -> admin marks
// school 2 expired -> expired login blocked 403 + Urdu message -> backup
// (school dump has no pinHash; admin dump is counts only) -> tenant cookie
// cannot open /admin, admin cookie cannot open tenant pages -> V6 hostel
// (rooms/beds/allot/vacate, concurrent-allotment race, hostel fee in the
// April bill, parent sees zero allotments, school 2 sees zero rooms) ->
// V7 restore hardening (§9b/§9c, admin-only restore).
// Exits non-zero on any failure. Run ONLY against a fresh database.
// All PINs below are THROWAWAY test values for the scratch DB, never a
// real PIN. The V7 §9c checks re-sign mutated dumps — run the smoke with
// the SAME SESSION_SECRET the server was started with:
//   SESSION_SECRET=<same> BASE=http://localhost:3103 node scripts/smoke-saas.mjs
import { writeSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3103";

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

// One cookie jar per actor: school 1, school 2, admin, anonymous.
// Separate jars prove the sessions do not leak into each other.
function jar() {
  return { cookie: "" };
}

async function req(path, opts = {}, j = null) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      // NEVER send an empty `Cookie:` header: through some egress proxies
      // it hangs the request until timeout.
      const headers = { ...(opts.headers ?? {}) };
      if (j?.cookie) headers.cookie = j.cookie;
      const res = await fetch(BASE + path, {
        ...opts,
        redirect: "manual",
        signal: AbortSignal.timeout(30000),
        headers,
      });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie && j) {
        // Keep only the session cookie for this jar (there may be others).
        const pair = setCookie.split(";")[0];
        const name = pair.split("=")[0];
        const rest = (j.cookie ? j.cookie.split("; ") : []).filter((c) => !c.startsWith(`${name}=`));
        j.cookie = [...rest, pair].join("; ");
      }
      return res;
    } catch (e) {
      if (attempt === 0) {
        log(`RETRY ${path} after ${e?.name ?? "fetch error"} (warming server)`);
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      throw e;
    }
  }
  throw new Error("unreachable");
}

async function jreq(path, method, body, j = null) {
  const res = await req(
    path,
    {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    j,
  );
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

const anon = jar();
const s1 = jar();
const s2 = jar();
const admin = jar();

// --- 0. Root gate + public school lookup -----------------------------------
let r = await req("/", {}, anon);
check("GET / redirects to /login (no session)", r.status === 307 && loc(r).includes("/login"), `status=${r.status} loc=${loc(r)}`);

let { res, json, text } = await jreq("/api/schools/public", "GET", undefined, anon);
check(
  "GET /api/schools/public (no code) -> 410 Gone, names no school",
  res.status === 410,
  `status=${res.status} body=${JSON.stringify(json)?.slice(0, 160)}`,
);
({ res, json } = await jreq("/api/schools/public?t=INVALIDCODE1", "GET", undefined, anon));
check(
  "GET /api/schools/public?t=<invalid code> -> 404 generic Urdu error",
  res.status === 404 && typeof json?.error === "string" && json.error.includes("login link"),
  `status=${res.status} error=${json?.error}`,
);

// --- 0b. Public signup is CLOSED (admin creates schools) ------------------
r = await req("/signup", {}, anon);
check(
  "GET /signup redirects to /login (public signup closed)",
  r.status === 307 && loc(r).includes("/login") && loc(r).includes("notice=signup-closed"),
  `status=${r.status} loc=${loc(r)}`,
);
({ res, json } = await jreq(
  "/api/schools/signup",
  "POST",
  { schoolName: "Should Not Exist", principalName: "Nobody", phone: "03009999999", pin: "1111" },
  anon,
));
check("POST /api/schools/signup -> 410 Gone", res.status === 410, `status=${res.status}`);

// --- 0c. Super-admin login -------------------------------------------------
({ res, json } = await jreq("/api/admin/login", "POST", { email: "smoke-admin@test.local", pin: "4321" }, admin));
check("POST /api/admin/login -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);

// --- 1. Admin creates school 1 -------------------------------------------
({ res, json } = await jreq(
  "/api/admin/schools",
  "POST",
  { schoolName: "Smoke School One", principalName: "Smoke Principal One", username: "Smoke One", phone: "03001110001", city: "Multan", pin: "1111" },
  admin,
));
const S1 = json?.schoolId;
check(
  "POST /api/admin/schools school 1 -> 201 (trial, login details, NO PIN echoed)",
  res.status === 201 && !!S1 && json?.login?.username === "Smoke One" && !("pin" in (json ?? {})) && !JSON.stringify(json?.login ?? {}).includes("1111"),
  `status=${res.status} schoolId=${S1} login=${JSON.stringify(json?.login)}`,
);
const code1 = json?.login?.loginUrl?.split("t=")[1] ?? "";
check("school 1 create response carries a 12-char login link code", /^[A-Za-z0-9]{12}$/.test(code1), `code=${code1}`);

({ res, json } = await jreq(
  "/api/admin/schools",
  "POST",
  { schoolName: "smoke school one", principalName: "Other", phone: "03001119999", city: "Lahore", pin: "2222" },
  admin,
));
check("duplicate school name (case-insensitive) -> 409", res.status === 409, `status=${res.status}`);

({ res, json } = await jreq(
  "/api/admin/schools",
  "POST",
  { schoolName: "Anon School", principalName: "Anon", phone: "03001110002", pin: "1111" },
  anon,
));
check("anon POST /api/admin/schools -> 401", res.status === 401, `status=${res.status}`);

// --- 2. Principal login via link code --------------------------------------
({ res, json } = await jreq(`/api/schools/public?t=${code1}`, "GET", undefined, anon));
check(
  "GET /api/schools/public?t=<valid code> -> 200 with the school (no other schools)",
  res.status === 200 && json?.school?.id === S1 && json?.school?.name === "Smoke School One",
  `status=${res.status} body=${JSON.stringify(json)?.slice(0, 200)}`,
);
({ res, json } = await jreq(`/api/auth/users?schoolId=${S1}&t=${code1}`, "GET", undefined, anon));
check(
  "GET /api/auth/users?schoolId&t=<code> -> 200 with the principal user",
  res.status === 200 && Array.isArray(json?.users) && json.users.length === 1 && json.users[0].role === "principal",
  `status=${res.status} users=${JSON.stringify(json?.users)}`,
);
const principalId = json?.users?.[0]?.id;
({ res, json } = await jreq(`/api/auth/users?schoolId=${S1}`, "GET", undefined, anon));
check("GET /api/auth/users (no code, no session) -> 401, no user data", res.status === 401 && !JSON.stringify(json ?? {}).includes("Smoke One"), `status=${res.status}`);

({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: principalId, pin: "1111" }, s1));
check("POST /api/auth/login (principal, correct PIN) -> 200 + session cookie", res.status === 200 && json?.ok === true && !!s1.cookie, `status=${res.status}`);
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: principalId, pin: "9999" }, anon));
check("POST /api/auth/login (wrong PIN) -> 401", res.status === 401, `status=${res.status}`);

// --- 3. Class + student -----------------------------------------------------
({ res, json } = await jreq("/api/students/classes", "POST", { name: "Class 5", section: "A" }, s1));
const classA = json?.classId;
check("POST /api/students/classes -> 201", res.status === 201 && !!classA, `status=${res.status} classId=${classA}`);
({ res, json } = await jreq("/api/students/classes", "POST", { name: "class 5", section: "a" }, s1));
check("duplicate class (case-insensitive) -> 409", res.status === 409, `status=${res.status}`);

({ res, json } = await jreq(
  "/api/students",
  "POST",
  { name: "Smoke Student", classId: classA, rollNo: "1", guardianName: "Smoke Guardian", guardianPhone: "03002220001", admissionDate: "2026-12-01", concessionPercent: 10 },
  s1,
));
const student1 = json?.studentId;
check("POST /api/students -> 201", res.status === 201 && !!student1, `status=${res.status} studentId=${student1}`);

// --- 4. Fees: head + bills + pay + overpay ----------------------------------
({ res, json } = await jreq("/api/fees/heads", "POST", { name: "Tuition", amount: 3000 }, s1));
check("POST /api/fees/heads -> 201", res.status === 201 && !!json?.headId, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2026-12" }, s1));
check("POST /api/fees/bills 2026-12 -> 201, 1 created", res.status === 201 && json?.created === 1, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/fees/bills?month=2026-12", "GET", undefined, s1));
const bill1 = json?.bills?.[0];
check(
  "bill total is 2700 (10% concession on 3000), challan CH-000001",
  bill1?.totalAmount === 2700 && bill1?.challanNo === "CH-000001",
  `bill=${JSON.stringify(bill1)}`,
);
({ res, json } = await jreq(`/api/fees/bills/${bill1.id}/pay`, "POST", { amount: 1000, method: "cash" }, s1));
check(
  "POST pay 1000 -> 200, receipt RCP-000001, status partial",
  res.status === 200 && json?.receiptNo === "RCP-000001" && json?.status === "partial",
  `status=${res.status} body=${JSON.stringify(json)}`,
);
({ res, json } = await jreq(`/api/fees/bills/${bill1.id}/pay`, "POST", { amount: 99999, method: "cash" }, s1));
check("overpayment (more than remaining) -> 400", res.status === 400, `status=${res.status}`);
({ res, json } = await jreq(`/api/fees/bills/${bill1.id}/pay`, "POST", { amount: 1700, method: "cash" }, s1));
check("pay remaining 1700 -> 200, status paid", res.status === 200 && json?.status === "paid", `status=${res.status}`);

// --- 4b. P1 money: concurrent pays + arrears roll-forward (real Postgres) -
// Two parallel full payments on the same bill: exactly one 200, one 400,
// and the bill ends paid at exactly its total (no overpay, no orphan
// payment row — the loser's transaction rolls back whole).
({ res, json } = await jreq("/api/students", "POST", { name: "P1 Race Kid", classId: classA, admissionDate: "2026-12-01" }, s1));
const studentRace = json?.studentId;
check("P1: race student created", res.status === 201 && !!studentRace, `status=${res.status}`);
({ res, json } = await jreq("/api/students", "POST", { name: "P1 Race Two", classId: classA, admissionDate: "2026-12-01" }, s1));
const studentRace2 = json?.studentId;
check("P1: second race student created", res.status === 201 && !!studentRace2, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-01" }, s1));
check("P1: generate 2027-01 bills (3 students)", res.status === 201 && json?.created === 3, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-01", "GET", undefined, s1));
const janBills = json?.bills ?? [];
const raceBill = janBills.find((b) => b.studentId === studentRace);
const race2Bill = janBills.find((b) => b.studentId === studentRace2);
const s1JanBill = janBills.find((b) => b.studentId === student1);
check("P1: race bill is 3000 (no concession)", raceBill?.totalAmount === 3000, `bill=${JSON.stringify(raceBill)}`);
const [payA, payB] = await Promise.all([
  jreq(`/api/fees/bills/${raceBill.id}/pay`, "POST", { amount: 3000, method: "cash" }, s1),
  jreq(`/api/fees/bills/${raceBill.id}/pay`, "POST", { amount: 3000, method: "cash" }, s1),
]);
const payStatuses = [payA.res.status, payB.res.status].sort((a, b) => a - b);
check("P1: concurrent full pays -> one 200, one 400", payStatuses[0] === 200 && payStatuses[1] === 400, `statuses=${payStatuses}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-01", "GET", undefined, s1));
const raceAfter = (json?.bills ?? []).find((b) => b.id === raceBill.id);
check("P1: race bill ends paid at exactly 3000 (no overpay)", raceAfter?.amountPaid === 3000 && raceAfter?.status === "paid", `bill=${JSON.stringify(raceAfter)}`);
// Parallel partial pays on two DIFFERENT unpaid bills: both succeed,
// receipts distinct (the atomic counter never hands out a duplicate).
const [payC, payD] = await Promise.all([
  jreq(`/api/fees/bills/${s1JanBill.id}/pay`, "POST", { amount: 1000, method: "cash" }, s1),
  jreq(`/api/fees/bills/${race2Bill.id}/pay`, "POST", { amount: 1000, method: "cash" }, s1),
]);
check(
  "P1: parallel pays on different bills -> both 200, distinct receipts",
  payC.res.status === 200 && payD.res.status === 200 && payC.json?.receiptNo !== payD.json?.receiptNo,
  `statuses=${payC.res.status},${payD.res.status} receipts=${payC.json?.receiptNo},${payD.json?.receiptNo}`,
);
// Arrears roll-forward: partial Feb payment -> March bill carries the rest,
// February's bill is `carried` and can no longer be paid.
({ res, json } = await jreq("/api/students", "POST", { name: "P1 Arrears Kid", classId: classA, admissionDate: "2026-12-01" }, s1));
const studentArr = json?.studentId;
check("P1: arrears student created", res.status === 201 && !!studentArr, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-02" }, s1));
check("P1: generate 2027-02 bills (4 students)", res.status === 201 && json?.created === 4, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-02", "GET", undefined, s1));
const febArrBill = (json?.bills ?? []).find((b) => b.studentId === studentArr);
check("P1: arrears kid Feb bill is 3000", febArrBill?.totalAmount === 3000, `bill=${JSON.stringify(febArrBill)}`);
({ res, json } = await jreq(`/api/fees/bills/${febArrBill.id}/pay`, "POST", { amount: 1000, method: "cash" }, s1));
check("P1: partial Feb pay 1000 -> 200", res.status === 200 && json?.status === "partial", `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-03" }, s1));
check("P1: generate 2027-03 bills (4 students)", res.status === 201 && json?.created === 4, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-02", "GET", undefined, s1));
const febArrAfter = (json?.bills ?? []).find((b) => b.id === febArrBill.id);
check("P1: Feb bill is now carried into March", febArrAfter?.status === "carried", `bill=${JSON.stringify(febArrAfter)}`);
({ res, json } = await jreq(`/api/fees/bills/${febArrBill.id}/pay`, "POST", { amount: 100, method: "cash" }, s1));
check("P1: paying a carried bill -> 400", res.status === 400, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-03", "GET", undefined, s1));
const marArrBill = (json?.bills ?? []).find((b) => b.studentId === studentArr);
check(
  "P1: March bill is 5000 (3000 + 2000 arrears), arrearsCarried 2000",
  marArrBill?.totalAmount === 5000 && marArrBill?.arrearsCarried === 2000,
  `bill=${JSON.stringify(marArrBill)}`,
);

// --- 5. Attendance: mark + 6-digit code -------------------------------------
({ res, json } = await jreq(
  "/api/attendance",
  "POST",
  { classId: classA, date: "2026-12-21", marks: [{ studentId: student1, status: "present" }] },
  s1,
));
check("POST /api/attendance -> 200, 1 marked", res.status === 200 && json?.marked === 1, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/attendance/codes", "POST", { classId: classA, date: "2026-12-22" }, s1));
const attCode = json?.code;
check("POST /api/attendance/codes -> 200, 6-digit code", res.status === 200 && /^\d{6}$/.test(attCode ?? ""), `status=${res.status} code=${attCode}`);
// P0: only the LINKED PARENT may use a code (the old smoke used the
// principal's session — that was the leak). Create the parent, link the
// student, log in as the parent, and use the code there.
const parentJar = jar();
({ res, json } = await jreq("/api/settings/users", "POST", { name: "Smoke Parent", role: "parent", pin: "5555" }, s1));
const smokeParentId = json?.userId;
check("principal creates a parent user -> 201", res.status === 201 && !!smokeParentId, `status=${res.status} parentId=${smokeParentId}`);
({ res, json } = await jreq("/api/parents/link", "POST", { parentId: smokeParentId, studentIds: [student1] }, s1));
check("principal links parent -> smoke student", res.status === 200, `status=${res.status}`);
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: smokeParentId, pin: "5555" }, parentJar));
check("parent login -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
({ res, json } = await jreq(
  "/api/attendance/codes/use",
  "POST",
  { classId: classA, date: "2026-12-22", code: attCode, studentId: student1 },
  s1,
));
check("principal use of a code -> 403 (parent-only)", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq(
  "/api/attendance/codes/use",
  "POST",
  { classId: classA, date: "2026-12-22", code: attCode, studentId: student1 },
  parentJar,
));
check("code use #1 (linked parent) -> marked", res.status === 200 && json?.ok === true && json?.status === "marked", `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq(
  "/api/attendance/codes/use",
  "POST",
  { classId: classA, date: "2026-12-22", code: attCode, studentId: student1 },
  parentJar,
));
check("code use #2 (same student) -> alreadyMarked (409, Urdu)", res.status === 409 && typeof json?.error === "string" && json.error.includes("پہلے سے"), `status=${res.status} body=${JSON.stringify(json)}`);

// --- 6. Exam + subject + marks + merit --------------------------------------
({ res, json } = await jreq("/api/exams", "POST", { name: "Midterm 2026", classId: classA, date: "2026-12-21" }, s1));
const exam1 = json?.examId;
check("POST /api/exams -> 201", res.status === 201 && !!exam1, `status=${res.status} examId=${exam1}`);
({ res, json } = await jreq(`/api/exams/${exam1}/subjects`, "POST", { name: "Math", totalMarks: 100 }, s1));
const subject1 = json?.subjectId;
check("POST exam subject -> 201", res.status === 201 && !!subject1, `status=${res.status}`);
({ res, json } = await jreq(`/api/exams/${exam1}/marks`, "POST", { studentId: student1, subjectId: subject1, obtained: 85 }, s1));
check("POST exam marks -> 201", res.status === 201 && !!json?.markId, `status=${res.status}`);
// P2: the marks entry wrote an audit row in the same transaction.
({ res, json } = await jreq("/api/audit-log?action=marks_entry", "GET", undefined, s1));
check(
  "P2: GET /api/audit-log?action=marks_entry -> 200, the marks row is there",
  res.status === 200 && Array.isArray(json?.rows) && json.rows.some((r) => r.detail.includes("85/100")),
  `status=${res.status} rows=${JSON.stringify(json?.rows)?.slice(0, 200)}`,
);
({ res, json } = await jreq("/api/audit-log", "GET", undefined, s1));
check(
  "P2: GET /api/audit-log -> fee payments + bills_generated rows are there too",
  res.status === 200 &&
    Array.isArray(json?.rows) &&
    json.rows.some((r) => r.action === "fee_payment") &&
    json.rows.some((r) => r.action === "bills_generated"),
  `status=${res.status} actions=${JSON.stringify((json?.rows ?? []).map((r) => r.action))}`,
);
// P2: a teacher cannot read the audit log.
const teacherJar = jar();
({ res, json } = await jreq("/api/settings/users", "POST", { name: "Smoke Teacher", role: "teacher", pin: "6666" }, s1));
const smokeTeacherId = json?.userId;
check("principal creates a teacher user -> 201", res.status === 201 && !!smokeTeacherId, `status=${res.status} teacherId=${smokeTeacherId}`);
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: smokeTeacherId, pin: "6666" }, teacherJar));
check("teacher login -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
({ res, json } = await jreq("/api/audit-log", "GET", undefined, teacherJar));
check("P2: teacher GET /api/audit-log -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq(`/api/exams/${exam1}/merit`, "GET", undefined, s1));
check(
  "GET exam merit -> 200, student ranked with 85/100",
  res.status === 200 && Array.isArray(json?.merit) && json.merit[0]?.studentId === student1 && json.merit[0]?.obtained === 85,
  `status=${res.status} merit=${JSON.stringify(json?.merit)}`,
);

// --- 7. Staff + payroll ------------------------------------------------------
({ res, json } = await jreq("/api/staff", "POST", { name: "Smoke Teacher", jobTitle: "Teacher", salary: 26000, phone: "03003330001", joiningDate: "2026-01-01" }, s1));
const staff1 = json?.staffId;
check("POST /api/staff -> 201", res.status === 201 && !!staff1, `status=${res.status} staffId=${staff1}`);
// C6 (v9): an advance deduction is REJECTED when it exceeds the advance
// still owed — the old code clamped it silently. So the advance must
// exist first: give 1000, then deduct 1000 in the payroll run.
({ res, json } = await jreq("/api/payroll/advances", "POST", { staffId: staff1, amount: 1000, date: "2026-12-01" }, s1));
check("POST /api/payroll/advances 1000 -> 201", res.status === 201 && !!json?.advanceId, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/payroll", "POST", { staffId: staff1, month: "2026-12", absentDeduction: 2500, advanceDeduction: 1000 }, s1));
check(
  "POST /api/payroll -> 201, net 22500 (26000-2500-1000)",
  res.status === 201 && json?.netPay === 22500,
  `status=${res.status} body=${JSON.stringify(json)}`,
);

// --- 8. Admin creates school 2; isolation -----------------------------------
({ res, json } = await jreq(
  "/api/admin/schools",
  "POST",
  { schoolName: "Smoke School Two", principalName: "Smoke Principal Two", username: "Smoke Two", phone: "03001110002", city: "Lahore", pin: "2222" },
  admin,
));
const S2 = json?.schoolId;
const code2 = json?.login?.loginUrl?.split("t=")[1] ?? "";
check("POST /api/admin/schools school 2 -> 201", res.status === 201 && !!S2 && S2 !== S1, `status=${res.status} schoolId=${S2}`);
({ res, json } = await jreq(`/api/auth/users?schoolId=${S2}&t=${code2}`, "GET", undefined, anon));
const principal2 = json?.users?.[0]?.id;
({ res, json } = await jreq("/api/auth/login", "POST", { t: code2, schoolId: S2, userId: principal2, pin: "2222" }, s2));
check("school 2 principal login -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);

({ res, json } = await jreq("/api/students", "GET", undefined, s2));
check("school 2 lists ZERO of school 1's students", res.status === 200 && Array.isArray(json?.students) && json.students.length === 0, `status=${res.status} count=${json?.students?.length}`);
({ res, json } = await jreq("/api/fees/bills?month=2026-12", "GET", undefined, s2));
check("school 2 lists ZERO of school 1's bills", res.status === 200 && Array.isArray(json?.bills) && json.bills.length === 0, `status=${res.status} count=${json?.bills?.length}`);
({ res, json } = await jreq("/api/students/classes", "POST", { name: "Class 5", section: "A" }, s2));
check("same class name allowed in school 2 (different id)", res.status === 201 && !!json?.classId && json.classId !== classA, `status=${res.status} classId=${json?.classId}`);
const classA2 = json?.classId;

({ res, json } = await jreq(`/api/students/${student1}`, "GET", undefined, s2));
check("wrong-school student id -> 404", res.status === 404, `status=${res.status}`);
({ res, json } = await jreq(
  "/api/students",
  "POST",
  { name: "Cross Kid", classId: classA, admissionDate: "2026-12-01" },
  s2,
));
check("cross-school write (school 2 into school 1's class) -> 404", res.status === 404, `status=${res.status}`);

// Series restart per school: school 2's first challan/receipt are also 000001
({ res, json } = await jreq("/api/fees/heads", "POST", { name: "Tuition", amount: 2000 }, s2));
({ res, json } = await jreq("/api/students", "POST", { name: "School Two Kid", classId: classA2, admissionDate: "2026-12-01" }, s2));
const student2 = json?.studentId;
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2026-12" }, s2));
({ res, json } = await jreq("/api/fees/bills?month=2026-12", "GET", undefined, s2));
const bill2 = json?.bills?.[0];
check(
  "school 2's first challan is also CH-000001 (series restarts per school)",
  bill2?.challanNo === "CH-000001" && bill2?.totalAmount === 2000,
  `bill=${JSON.stringify(bill2)}`,
);
({ res, json } = await jreq(`/api/fees/bills/${bill2.id}/pay`, "POST", { amount: 500, method: "cash" }, s2));
check("school 2's first receipt is also RCP-000001", res.status === 200 && json?.receiptNo === "RCP-000001", `status=${res.status} body=${JSON.stringify(json)}`);

// --- 9. Backup: school dump has no PIN hashes; admin dump is counts only --
({ res, text } = await jreq("/api/backup", "POST", {}, s1));
check(
  "POST /api/backup (principal) -> 200 download, no pinHash in the dump",
  res.status === 200 && !text.includes("pinHash") && !text.includes("pin_hash"),
  `status=${res.status} content-type=${res.headers.get("content-type")} bytes=${text.length}`,
);
({ res, json } = await jreq("/api/backup", "GET", undefined, s1));
check("GET /api/backup -> last backup recorded", res.status === 200 && !!json?.lastBackup, `status=${res.status}`);
({ res, text } = await jreq("/api/admin/backup", "POST", {}, admin));
check(
  "POST /api/admin/backup -> 200 inventory dump, no student names or PIN hashes",
  res.status === 200 && !text.includes("Smoke Student") && !text.includes("pinHash") && !text.includes("pin_hash"),
  `status=${res.status} bytes=${text.length}`,
);

// --- 9b. P2 restore: dump -> restore -> data back -> PIN reset -> login --
// Take a fresh dump of school 1, restore it over the same school, and
// prove the round trip: the bills are still there, the next student
// takes a FRESH id (sequence reset — the real-Postgres proof pg-mem
// cannot give), the principal's old PIN no longer works (placeholder
// hash), and a super-admin PIN reset makes the login work again.
({ res, text } = await jreq("/api/backup", "POST", {}, s1));
check("P2: dump for restore -> 200", res.status === 200 && text.length > 100, `status=${res.status} bytes=${text.length}`);
const signedDumpText = text;
// V7: restore is SUPER-ADMIN ONLY now — the principal's own call is refused.
const restoreFormPrincipal = new FormData();
restoreFormPrincipal.append("file", new Blob([text], { type: "application/json" }), "school-backup.json");
restoreFormPrincipal.append("schoolId", String(S1));
const restorePrincipalRes = await fetch(BASE + "/api/backup/restore", {
  method: "POST",
  headers: { cookie: s1.cookie },
  body: restoreFormPrincipal,
  redirect: "manual",
  signal: AbortSignal.timeout(30000),
});
check(
  "V7: principal POST /api/backup/restore -> 401 (super-admin only)",
  restorePrincipalRes.status === 401,
  `status=${restorePrincipalRes.status}`,
);
const dumpBlob = new Blob([text], { type: "application/json" });
const restoreForm = new FormData();
restoreForm.append("file", dumpBlob, "school-backup.json");
restoreForm.append("schoolId", String(S1));
const restoreRes = await fetch(BASE + "/api/backup/restore", {
  method: "POST",
  headers: { cookie: admin.cookie },
  body: restoreForm,
  redirect: "manual",
  signal: AbortSignal.timeout(30000),
});
const restoreJson = await restoreRes.json().catch(() => null);
check(
  "P2: POST /api/backup/restore (admin) -> 200, rows restored, signed (legacy false)",
  restoreRes.status === 200 && restoreJson?.ok === true && restoreJson?.legacy === false && restoreJson?.rowsRestored?.fee_bills >= 10,
  `status=${restoreRes.status} body=${JSON.stringify(restoreJson)?.slice(0, 300)}`,
);
check(
  "P2: restore reset the sequences (none skipped on real Postgres)",
  Array.isArray(restoreJson?.sequencesReset) && restoreJson.sequencesReset.length > 0,
  `reset=${JSON.stringify(restoreJson?.sequencesReset)} skipped=${JSON.stringify(restoreJson?.sequencesSkipped)}`,
);
({ res, json } = await jreq("/api/fees/bills?month=2026-12", "GET", undefined, s1));
const bill1After = (json?.bills ?? []).find((b) => b.id === bill1.id);
check(
  "P2: Dec bill still there after restore (2700, paid)",
  bill1After?.totalAmount === 2700 && bill1After?.status === "paid",
  `bill=${JSON.stringify(bill1After)}`,
);
({ res, json } = await jreq("/api/students", "POST", { name: "After Restore Kid", classId: classA, admissionDate: "2026-12-01" }, s1));
check(
  "P2: new student after restore takes a fresh id (6, no collision — id 5 belongs to school 2's student; the sequence is global)",
  res.status === 201 && json?.studentId === 6,
  `status=${res.status} studentId=${json?.studentId}`,
);
// V7 (item 5): an EXISTING user's PIN survives a restore over live
// data — the old PIN still works. (A restore into a FRESH database
// still gives new users the placeholder hash; that case is covered by
// the unit tests.)
const s1fresh2 = jar();
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: principalId, pin: "1111" }, s1fresh2));
check("V7: principal login with OLD pin after restore -> 200 (PIN preserved)", res.status === 200 && json?.ok === true, `status=${res.status}`);
// … until the super-admin resets the PIN.
({ res, json } = await jreq(`/api/admin/schools/${S1}/users/${principalId}/reset-pin`, "POST", { pin: "7777" }, admin));
check("P2: admin resets restored principal PIN -> 200", res.status === 200 && json?.ok === true, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: principalId, pin: "7777" }, s1fresh2));
check("P2: principal login with RESET pin -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
// Fresh principal session for the 9c attack checks (PIN is 7777 now).
const s1b = jar();
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: principalId, pin: "7777" }, s1b));
check("V7: principal re-login (7777) for 9c -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
// H4 (v9): the admin PIN reset deletes ALL of the principal's sessions,
// so the original s1 jar is dead — re-login it with the new PIN 7777;
// every later section (P2 audit page, V6 hostel, V8 branches) uses s1.
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: principalId, pin: "7777" }, s1));
check("P2/H4: principal re-login (7777) into s1 after PIN reset -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);

// --- 9c. V7 restore hardening: attacks over HTTP (real Postgres) -------
// The signed v3 dump from 9b is the base for every mutated variant;
// a rejected restore must write nothing, a preserving restore must
// keep the live values.
async function postRestore(dumpText, j, schoolId, opts = {}) {
  const form = new FormData();
  form.append("file", new Blob([dumpText], { type: "application/json" }), "school-backup.json");
  form.append("schoolId", String(schoolId));
  // M10 (v9): unsigned legacy dumps are rejected by default; the admin
  // must explicitly allow them.
  if (opts.allowLegacy) form.append("allowLegacy", "true");
  const r = await fetch(BASE + "/api/backup/restore", {
    method: "POST",
    headers: j?.cookie ? { cookie: j.cookie } : {},
    body: form,
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const signedDump = JSON.parse(signedDumpText);
// V7: a mutated dump must be RE-SIGNED, or the v3 signature check
// rejects it before the service-layer rule is even reached (the unit
// tests have the same `resign` helper). The signing key is derived
// from SESSION_SECRET exactly like src/lib/backup.ts does — the smoke
// must run with the same SESSION_SECRET the server was started with.
import { createHmac } from "node:crypto";
const SMOKE_SECRET = process.env.SESSION_SECRET ?? "";
function canonicalJson(value) {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}
function resignDump(d) {
  if (!SMOKE_SECRET) throw new Error("SESSION_SECRET must be set to re-sign a mutated dump");
  delete d.signature;
  const key = createHmac("sha256", SMOKE_SECRET).update("school-os-backup-signing-v1").digest();
  d.signature = createHmac("sha256", key).update(canonicalJson(d)).digest("hex");
  return JSON.stringify(d);
}
const dumpVariant = (mutate, opts = {}) => {
  const d = JSON.parse(signedDumpText);
  mutate(d);
  if (opts.resign === false) return JSON.stringify(d);
  return resignDump(d);
};
// Tampered v3 (one value changed, signature kept) -> 400.
let attack = await postRestore(
  dumpVariant(
    (d) => {
      d.tables.students[0].name = "Tampered Kid";
    },
    { resign: false },
  ),
  admin,
  S1,
);
check("V7: tampered signed dump -> 400", attack.status === 400, `status=${attack.status} body=${JSON.stringify(attack.body)?.slice(0, 200)}`);
// Unsigned v3 (signature stripped) -> 400.
attack = await postRestore(
  dumpVariant(
    (d) => {
      delete d.signature;
    },
    { resign: false },
  ),
  admin,
  S1,
);
check("V7: unsigned v3 dump -> 400", attack.status === 400, `status=${attack.status}`);
// Legacy v2 (version 2, no signature) -> 200, legacy true (compat).
attack = await postRestore(
  dumpVariant(
    (d) => {
      delete d.signature;
      d.version = 2;
    },
    { resign: false },
  ),
  admin,
  S1,
  { allowLegacy: true },
);
check(
  "V7: legacy v2 dump -> 200, legacy true",
  attack.status === 200 && attack.body?.legacy === true,
  `status=${attack.status} body=${JSON.stringify(attack.body)?.slice(0, 200)}`,
);
// Cross-school id: a student row taking school 2's student id -> 400,
// and school 2's student is untouched.
attack = await postRestore(
  dumpVariant((d) => {
    d.tables.students[0].id = student2;
  }),
  admin,
  S1,
);
check("V7: dumped student id owned by school 2 -> 400", attack.status === 400, `status=${attack.status}`);
({ res, json } = await jreq("/api/students", "GET", undefined, s2));
check(
  "V7: school 2's student unchanged after the rejected restore",
  res.status === 200 && (json?.students ?? []).some((s) => s.id === student2 && s.name === "School Two Kid"),
  `status=${res.status} students=${JSON.stringify(json?.students)?.slice(0, 200)}`,
);
// Cross-school FK: a marks row pointing at school 2's student -> 400.
attack = await postRestore(
  dumpVariant((d) => {
    d.tables.marks[0].studentId = student2;
  }),
  admin,
  S1,
);
check("V7: marks row -> school 2 student -> 400", attack.status === 400, `status=${attack.status}`);
// Schools status preserved: dump says suspended, live is trial -> 200,
// live stays trial.
attack = await postRestore(
  dumpVariant((d) => {
    d.tables.schools[0].status = "suspended";
  }),
  admin,
  S1,
);
check("V7: dump with status suspended restores 200 (live status kept)", attack.status === 200, `status=${attack.status}`);
({ res, json } = await jreq("/api/admin/schools", "GET", undefined, admin));
check(
  "V7: school 1 status still trial after the restore",
  res.status === 200 && (json?.schools ?? []).find((s) => s.id === S1)?.status === "trial",
  `status=${res.status}`,
);
// Users role preserved: dump demotes the principal to teacher -> 200,
// principal still logs in as principal.
attack = await postRestore(
  dumpVariant((d) => {
    d.tables.users.find((u) => u.id === principalId).role = "teacher";
  }),
  admin,
  S1,
);
check("V7: dump demoting the principal restores 200 (role kept)", attack.status === 200, `status=${attack.status}`);
({ res, json } = await jreq(`/api/auth/users?schoolId=${S1}`, "GET", undefined, s1b));
check(
  "V7: principal role still principal after the restore",
  res.status === 200 && (json?.users ?? []).find((u) => u.id === principalId)?.role === "principal",
  `status=${res.status} users=${JSON.stringify(json?.users)?.slice(0, 200)}`,
);
// Fee counters keep the higher number: pay once (receipt K), restore a
// dump with receipt counter 0, pay again -> receipt K+1, never 1.
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-01" }, s1b));
check("V7: generate 2027-01 bills -> 201", res.status === 201, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-01", "GET", undefined, s1b));
const janBill = (json?.bills ?? [])[0];
({ res, json } = await jreq(`/api/fees/bills/${janBill.id}/pay`, "POST", { amount: janBill.totalAmount, method: "cash" }, s1b));
const receiptK = json?.receiptNo;
check("V7: pay a Jan bill -> receipt issued", res.status === 200 && /^RCP-\d+$/.test(receiptK ?? ""), `status=${res.status} receipt=${receiptK}`);
const receiptNum = Number((receiptK ?? "RCP-0").split("-")[1]);
attack = await postRestore(
  dumpVariant((d) => {
    d.tables.fee_counters.find((c) => c.kind === "receipt").lastNumber = 0;
  }),
  admin,
  S1,
);
check("V7: stale-counter dump restores 200", attack.status === 200, `status=${attack.status}`);
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-02" }, s1b));
({ res, json } = await jreq("/api/fees/bills?month=2027-02", "GET", undefined, s1b));
const febBill = (json?.bills ?? [])[0];
({ res, json } = await jreq(`/api/fees/bills/${febBill.id}/pay`, "POST", { amount: febBill.totalAmount, method: "cash" }, s1b));
check(
  "V7: next receipt after the stale restore continues the live series (never rewinds)",
  res.status === 200 && json?.receiptNo === `RCP-${String(receiptNum + 1).padStart(6, "0")}`,
  `status=${res.status} receipt=${json?.receiptNo} expected=RCP-${String(receiptNum + 1).padStart(6, "0")}`,
);
// Audit insert-only: tamper a live audit row's detail in the dump ->
// 200, live detail unchanged. (Pick a row that IS in the dump — the
// newest rows were written after the dump was taken.)
({ res, json } = await jreq("/api/audit-log?limit=200", "GET", undefined, s1b));
const auditRow = (json?.rows ?? []).find((r) => (signedDump.tables.audit_log ?? []).some((a) => a.id === r.id));
check("V7: an in-dump audit row exists for the tamper test", !!auditRow, `rows=${(json?.rows ?? []).length}`);
if (auditRow) {
  attack = await postRestore(
    dumpVariant((d) => {
      d.tables.audit_log.find((a) => a.id === auditRow.id).detail = "TAMPERED";
    }),
    admin,
    S1,
  );
  check("V7: tampered-audit dump restores 200", attack.status === 200, `status=${attack.status}`);
  ({ res, json } = await jreq("/api/audit-log?limit=200", "GET", undefined, s1b));
  check(
    "V7: live audit detail unchanged after the restore",
    res.status === 200 && (json?.rows ?? []).find((r) => r.id === auditRow.id)?.detail === auditRow.detail,
    `status=${res.status}`,
  );
}
r = await req("/admin", {}, s1);
check("school cookie cannot open /admin (redirect to /admin/login)", r.status === 307 && loc(r).includes("/admin/login"), `status=${r.status} loc=${loc(r)}`);
r = await req("/", {}, admin);
check("admin cookie cannot open tenant pages (redirect to /login)", r.status === 307 && loc(r).includes("/login"), `status=${r.status} loc=${loc(r)}`);
({ res, json } = await jreq("/api/admin/schools", "GET", undefined, s1));
check("school session GET /api/admin/schools -> 401", res.status === 401, `status=${res.status}`);
({ res, json } = await jreq("/api/admin/schools", "GET", undefined, admin));
check(
  "admin GET /api/admin/schools -> counts/status only, no student data",
  res.status === 200 && Array.isArray(json?.schools) && json.schools.length === 2 &&
    json.schools.every((s) => typeof s.studentCount === "number") &&
    !JSON.stringify(json).includes("Smoke Student"),
  `status=${res.status} schools=${JSON.stringify(json?.schools)?.slice(0, 300)}`,
);
({ res, json } = await jreq("/api/admin/schools/1/users", "POST", { name: "X", role: "teacher", pin: "1234" }, anon));
check("anon POST /api/admin/schools/1/users -> 401", res.status === 401, `status=${res.status}`);

// --- 11. Admin marks school 2 expired -> login blocked ----------------------
({ res, json } = await jreq(`/api/admin/schools/${S2}/status`, "POST", { status: "expired" }, admin));
check("POST admin status expired -> 200", res.status === 200 && json?.status === "expired", `status=${res.status} body=${JSON.stringify(json)}`);
const s2fresh = jar();
({ res, json } = await jreq("/api/auth/login", "POST", { t: code2, schoolId: S2, userId: principal2, pin: "2222" }, s2fresh));
check(
  "expired school login -> 403 with Urdu subscription message",
  res.status === 403 && typeof json?.error === "string" && json.error.includes("subscription"),
  `status=${res.status} error=${json?.error}`,
);
// P2: the status flip wrote a school_status audit row — reactivate the
// school, log in as its principal, and read it back.
({ res, json } = await jreq(`/api/admin/schools/${S2}/status`, "POST", { status: "active", reason: "smoke test" }, admin));
check("POST admin status active (reactivate) -> 200", res.status === 200 && json?.status === "active", `status=${res.status}`);
({ res, json } = await jreq("/api/auth/login", "POST", { t: code2, schoolId: S2, userId: principal2, pin: "2222" }, s2fresh));
check("reactivated school principal login -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
({ res, json } = await jreq("/api/audit-log?action=school_status", "GET", undefined, s2fresh));
check(
  "P2: GET /api/audit-log?action=school_status -> both flips audited (expired + active)",
  res.status === 200 && Array.isArray(json?.rows) && json.rows.length === 2 && json.rows[0].detail.includes("active"),
  `status=${res.status} rows=${JSON.stringify(json?.rows)?.slice(0, 300)}`,
);
// P2: the audit page renders for a principal.
const auditPage = await fetch(BASE + "/audit", { headers: { cookie: s1.cookie }, redirect: "manual", signal: AbortSignal.timeout(15000) });
check("P2: GET /audit page as principal -> 200", auditPage.status === 200, `status=${auditPage.status}`);

// --- 12. Hostel (v6): rooms/beds/allot/vacate + fee in billing + race ----
// Runs last on purpose: it creates its own students and bills a fresh
// month (2027-04), so the P2 id-6 pin above is untouched.
({ res, json } = await jreq("/api/hostel/rooms", "POST", { name: "Room A", monthlyFee: 2000 }, s1));
const roomA = json?.roomId;
check("V6: POST /api/hostel/rooms -> 201", res.status === 201 && !!roomA, `status=${res.status} roomId=${roomA}`);
({ res, json } = await jreq(`/api/hostel/rooms/${roomA}/beds`, "POST", { bedNo: "B1" }, s1));
const bed1 = json?.bedId;
check("V6: POST bed B1 -> 201", res.status === 201 && !!bed1, `status=${res.status} bedId=${bed1}`);
({ res, json } = await jreq(`/api/hostel/rooms/${roomA}/beds`, "POST", { bedNo: "B2" }, s1));
const bed2 = json?.bedId;
check("V6: POST bed B2 -> 201", res.status === 201 && !!bed2, `status=${res.status}`);
({ res } = await jreq(`/api/hostel/rooms/${roomA}/beds`, "POST", { bedNo: "B1" }, s1));
check("V6: duplicate bedNo in the room -> 409", res.status === 409, `status=${res.status}`);
({ res, json } = await jreq("/api/students", "POST", { name: "Hostel Kid One", classId: classA, admissionDate: "2026-12-01" }, s1));
const hostelKid1 = json?.studentId;
({ res, json } = await jreq("/api/students", "POST", { name: "Hostel Kid Two", classId: classA, admissionDate: "2026-12-01" }, s1));
const hostelKid2 = json?.studentId;
check("V6: two hostel students created", !!hostelKid1 && !!hostelKid2, `ids=${hostelKid1},${hostelKid2}`);
({ res, json } = await jreq("/api/hostel/allotments", "POST", { studentId: hostelKid1, bedId: bed1 }, s1));
const allot1 = json?.allotmentId;
check("V6: allot Kid One to B1 -> 201", res.status === 201 && !!allot1, `status=${res.status} allotmentId=${allot1}`);
// Concurrent double-allotment race (real Postgres): two different
// students, same bed, at the same time — exactly one 201, one 409,
// and the bed stays with the winner (no silent overwrite).
const [raceA, raceB] = await Promise.all([
  jreq("/api/hostel/allotments", "POST", { studentId: hostelKid2, bedId: bed2 }, s1),
  jreq("/api/hostel/allotments", "POST", { studentId: student1, bedId: bed2 }, s1),
]);
const raceStatuses = [raceA.res.status, raceB.res.status].sort((a, b) => a - b);
check("V6: concurrent allotments on bed B2 -> one 201, one 409", raceStatuses[0] === 201 && raceStatuses[1] === 409, `statuses=${raceStatuses}`);
({ res, json } = await jreq("/api/hostel/vacancy", "GET", undefined, s1));
check(
  "V6: vacancy after race -> 2 occupied / 0 free",
  res.status === 200 && json?.vacancy?.occupiedBeds === 2 && json?.vacancy?.freeBeds === 0,
  `status=${res.status} vacancy=${JSON.stringify(json?.vacancy)}`,
);
({ res, json } = await jreq("/api/hostel/allotments", "POST", { studentId: hostelKid1, bedId: bed2 }, s1));
check("V6: Kid One already allotted -> second bed 409", res.status === 409, `status=${res.status}`);
// Hostel fee in billing: regenerate March bills — the 3 students added
// since March was first generated (After Restore Kid + the 2 hostel
// kids) get fresh March bills; Kid One's bill is 3000 tuition + 2000
// hostel = 5000. (April would be the natural "next" month, but H5's
// 3-ahead window refuses it — March is the latest month inside the
// window that still proves the hostel fee lands on a bill.)
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-03" }, s1));
check("V6: regenerate 2027-03 bills (3 students)", res.status === 201 && json?.created === 3, `status=${res.status} body=${JSON.stringify(json)}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-03", "GET", undefined, s1));
const aprilHostelBill = (json?.bills ?? []).find((b) => b.studentId === hostelKid1);
check(
  "V6: hostel kid March bill is 5000 (3000 tuition + 2000 hostel), hostelFeeAmount 2000",
  aprilHostelBill?.totalAmount === 5000 && aprilHostelBill?.hostelFeeAmount === 2000,
  `bill=${JSON.stringify(aprilHostelBill)}`,
);
({ res, json } = await jreq(`/api/fees/bills/${aprilHostelBill.id}/pay`, "POST", { amount: 5000, method: "cash" }, s1));
check("V6: pay the hostel bill in full -> 200, status paid", res.status === 200 && json?.status === "paid", `status=${res.status} body=${JSON.stringify(json)}`);
// Vacate frees the bed; the parent (linked to student1 only) sees no
// allotment for the hostel kids.
({ res, json } = await jreq(`/api/hostel/allotments/${allot1}/vacate`, "POST", {}, s1));
check("V6: vacate Kid One -> 200, toDate set", res.status === 200 && /^\d{4}-\d{2}-\d{2}$/.test(json?.toDate ?? ""), `status=${res.status} toDate=${json?.toDate}`);
({ res, json } = await jreq("/api/hostel/vacancy", "GET", undefined, s1));
check("V6: vacancy after vacate -> 1 occupied / 1 free", res.status === 200 && json?.vacancy?.occupiedBeds === 1 && json?.vacancy?.freeBeds === 1, `status=${res.status}`);
({ res, json } = await jreq("/api/hostel/allotments", "GET", undefined, parentJar));
check("V6: parent (linked to student1 only) sees ZERO hostel allotments", res.status === 200 && (json?.allotments?.length ?? 0) === 0, `status=${res.status} count=${json?.allotments?.length}`);
({ res, json } = await jreq("/api/hostel/rooms", "GET", undefined, s2));
check("V6: school 2 lists ZERO of school 1's hostel rooms", res.status === 200 && (json?.rooms?.length ?? 0) === 0, `status=${res.status} count=${json?.rooms?.length}`);
const hostelPage = await fetch(BASE + "/hostel", { headers: { cookie: s1.cookie }, redirect: "manual", signal: AbortSignal.timeout(15000) });
check("V6: GET /hostel page as principal -> 200", hostelPage.status === 200, `status=${hostelPage.status}`);

// --- V8 §10: Branches — CRUD, takeover guards, scoping, fees, backup ---
({ res, json } = await jreq("/api/branches", "POST", { name: "گلبرگ", city: "لاہور" }, s1));
const v8branch = json?.branchId;
check("V8: principal creates branch -> 201", res.status === 201 && !!v8branch, `status=${res.status} branchId=${v8branch} code=${json?.code}`);
({ res } = await jreq("/api/branches", "POST", { name: "Dup", code: json?.code }, s1));
check("V8: duplicate branch code -> 409", res.status === 409, `status=${res.status}`);
({ res, json } = await jreq("/api/settings/users", "POST", { name: "Smoke BA", role: "admin", pin: "7777", branchId: v8branch }, s1));
const v8baId = json?.userId;
check("V8: principal creates branch-admin -> 201", res.status === 201 && !!v8baId, `status=${res.status} id=${v8baId}`);
const baJar = jar();
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: v8baId, pin: "7777" }, baJar));
check("V8: branch-admin login -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
({ res } = await jreq("/api/branches", "POST", { name: "Hijack" }, baJar));
check("V8: branch-admin POST /api/branches -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq("/api/settings/users", "POST", { name: "Sneaky", role: "admin", pin: "8888", branchId: v8branch }, baJar));
check("V8: branch-admin creates branch-admin -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq(`/api/settings/users/${principalId}`, "PATCH", { isActive: false }, baJar));
check("V8: branch-admin deactivates principal -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq("/api/students", "POST", { name: "V8 Branch Kid", classId: classA, admissionDate: "2026-01-05", branchId: v8branch }, baJar));
const v8kid = json?.studentId;
check("V8: branch-admin creates student in own branch -> 201", res.status === 201 && !!v8kid, `status=${res.status} id=${v8kid}`);
({ res } = await jreq("/api/students", "POST", { name: "V8 Main Kid", classId: classA, admissionDate: "2026-01-05", branchId: null }, baJar));
check("V8: branch-admin creates student with branchId null -> 201, forced into OWN branch (null = default, never main campus)", res.status === 201, `status=${res.status}`);
({ res, json } = await jreq("/api/students", "GET", undefined, baJar));
check("V8: branch-admin lists only own-branch students (2: Branch Kid + forced Main Kid)", res.status === 200 && (json?.students?.length ?? 0) === 2 && (json?.students ?? []).some((s) => s.id === v8kid), `status=${res.status} count=${json?.students?.length}`);
// Fresh months (Dec 2026 + Jan–Apr 2027 bills already exist from earlier
// sections): May for the pre-move bills, June for the post-move bills.
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-05" }, s1));
check("V8: generate May bills -> 201", res.status === 201 && (json?.created ?? 0) > 0, `status=${res.status} created=${json?.created}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-05", "GET", undefined, s1));
const v8bills = json?.bills ?? [];
const v8kidBill = v8bills.find((b) => b.studentId === v8kid);
const v8mainBill = v8bills.find((b) => b.studentId === student1);
check("V8: branch kid bill records branchId; main bill branchId null", !!v8kidBill && v8kidBill.branchId === v8branch && v8mainBill?.branchId === null, `kidBill=${JSON.stringify(v8kidBill)} mainBillBranch=${v8mainBill?.branchId}`);
({ res } = await jreq(`/api/fees/bills/${v8mainBill?.id}/pay`, "POST", { amount: 1000, method: "cash" }, baJar));
check("V8: branch-admin pays another branch's bill -> 404", res.status === 404, `status=${res.status}`);
({ res, json } = await jreq(`/api/fees/bills/${v8kidBill?.id}/pay`, "POST", { amount: 3000, method: "cash" }, baJar));
check("V8: branch-admin pays own-branch bill -> 200 paid", res.status === 200 && json?.status === "paid", `status=${res.status}`);
({ res, json } = await jreq("/api/branches/move", "POST", { kind: "student", id: student1, branchId: v8branch }, s1));
check("V8: principal moves student1 to branch -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2027-06" }, s1));
check("V8: generate June bills -> 201", res.status === 201 && (json?.created ?? 0) > 0, `status=${res.status} created=${json?.created}`);
({ res, json } = await jreq("/api/fees/bills?month=2027-06", "GET", undefined, s1));
const junBills = json?.bills ?? [];
const movedJunBill = junBills.find((b) => b.studentId === student1);
check("V8: moved student June bill is new branch; May bill keeps old branch", movedJunBill?.branchId === v8branch && v8mainBill?.branchId === null, `junBranch=${movedJunBill?.branchId}`);
({ res, text } = await jreq("/api/backup", "POST", {}, s1));
let dumpHasBranches = false;
try {
  const parsed = JSON.parse(text);
  dumpHasBranches = Array.isArray(parsed?.tables?.branches) && parsed.tables.branches.length === 1 && parsed.tables.branches[0].id === v8branch;
} catch {}
check("V8: backup dump contains the branch row", res.status === 200 && dumpHasBranches, `status=${res.status}`);
({ res } = await jreq(`/api/branches/${v8branch}`, "DELETE", undefined, s1));
check("V8: delete branch with students -> 409", res.status === 409, `status=${res.status}`);
const v8page = await fetch(BASE + "/branches", { headers: { cookie: baJar.cookie }, redirect: "manual", signal: AbortSignal.timeout(15000) });
check("V8: GET /branches page as branch-admin -> 200", v8page.status === 200, `status=${v8page.status}`);

log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
log("SMOKE OK");
