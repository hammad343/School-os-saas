// School OS SaaS — P0 role-matrix HTTP smoke (live app, per-role sessions).
// Run against a FRESH PGlite dir (the app creates it on first boot):
//   PGLITE_DIR=/tmp/pglite-smoke-p0 PORT=3103 SESSION_SECRET=<temp> npm start
//   BASE=http://localhost:3103 node scripts/smoke-p0-roles.mjs
// All PINs below are THROWAWAY test values for the scratch DB, never a
// real PIN. Exits non-zero on any failure. The real-Postgres variant is
// scripts/smoke-saas.mjs (needs a local Postgres cluster).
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
function jar() {
  return { cookie: "" };
}
async function req(path, opts = {}, j = null) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const headers = { ...(opts.headers ?? {}) };
      if (j?.cookie) headers.cookie = j.cookie;
      const res = await fetch(BASE + path, { ...opts, redirect: "manual", signal: AbortSignal.timeout(30000), headers });
      const setCookie = res.headers.get("set-cookie");
      if (setCookie && j) {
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
  const res = await req(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, j);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { res, json, text };
}

const admin = jar();
const princ = jar();
const teacher = jar();
const accountant = jar();
const parent = jar();

// --- setup: first admin, school, principal ---------------------------------
// M14 (v9): first-admin setup needs the setup token — from env so the
// value never lands in the script.
let { res, json } = await jreq("/api/admin/setup", "POST", { name: "P0 Admin", email: "p0-admin@test.local", pin: "4321", token: process.env.SMOKE_SETUP_TOKEN ?? "smoke-setup-token" }, admin);
check("admin setup (first admin) -> 201", res.status === 201, `status=${res.status}`);
({ res, json } = await jreq("/api/admin/login", "POST", { email: "p0-admin@test.local", password: "4321" }, admin));
check("admin login with password -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
// Legacy PIN path still works for a PIN-created admin: wrong password -> 401 generic.
({ res, json } = await jreq("/api/admin/login", "POST", { email: "p0-admin@test.local", password: "wrongpass1" }, jar()));
check("admin login wrong password -> 401 generic", res.status === 401 && json?.error === "Ghalat email ya password.", `status=${res.status}`);
({ res, json } = await jreq("/api/admin/login", "POST", { email: "nobody@test.local", password: "wrongpass1" }, jar()));
check("admin login unknown email -> 401 SAME generic error", res.status === 401 && json?.error === "Ghalat email ya password.", `status=${res.status}`);

({ res, json } = await jreq("/api/admin/schools", "POST", { schoolName: "P0 School", principalName: "P0 Principal", username: "P0 One", phone: "03001110001", city: "Multan", pin: "1111" }, admin));
const S1 = json?.schoolId;
const code1 = json?.login?.loginUrl?.split("t=")[1] ?? "";
check("admin creates school -> 201 + login code", res.status === 201 && !!S1 && /^[A-Za-z0-9]{12}$/.test(code1), `status=${res.status} schoolId=${S1}`);
({ res, json } = await jreq(`/api/auth/users?schoolId=${S1}&t=${code1}`, "GET", undefined, jar()));
const principalId = json?.users?.find((u) => u.role === "principal")?.id;
check("principal user listed via link code", !!principalId, `principalId=${principalId}`);
({ res, json } = await jreq("/api/auth/login", "POST", { t: code1, schoolId: S1, userId: principalId, pin: "1111" }, princ));
check("principal login -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);

// --- users: teacher, accountant, parent ------------------------------------
async function makeUser(name, role, pin) {
  const { res, json } = await jreq("/api/settings/users", "POST", { name, role, pin }, princ);
  check(`principal creates ${role} user -> 201`, res.status === 201 && !!json?.userId, `status=${res.status} id=${json?.userId}`);
  return json?.userId;
}
const teacherId = await makeUser("P0 Teacher", "teacher", "2222");
const accountantId = await makeUser("P0 Accountant", "accountant", "3333");
const parentId = await makeUser("P0 Parent", "parent", "4444");

async function loginAs(j, userId, pin, label) {
  const { res, json } = await jreq("/api/auth/login", "POST", { schoolId: S1, userId, pin, t: code1 }, j);
  check(`${label} login -> 200`, res.status === 200 && json?.ok === true, `status=${res.status}`);
}
await loginAs(teacher, teacherId, "2222", "teacher");
await loginAs(accountant, accountantId, "3333", "accountant");
await loginAs(parent, parentId, "4444", "parent");

// --- classes + students ------------------------------------------------------
({ res, json } = await jreq("/api/students/classes", "POST", { name: "Class 5", section: "A", teacherId }, princ));
const classA = json?.classId;
check("principal creates Class 5A with teacher -> 201", res.status === 201 && !!classA, `classA=${classA}`);
({ res, json } = await jreq("/api/students/classes", "POST", { name: "Class 6", section: "B" }, princ));
const classB = json?.classId;
check("principal creates Class 6B (no teacher) -> 201", res.status === 201 && !!classB, `classB=${classB}`);

async function makeStudent(name, classId) {
  const { res, json } = await jreq("/api/students", "POST", { name, classId, admissionDate: "2026-01-05" }, princ);
  check(`principal creates student ${name} -> 201`, res.status === 201 && !!json?.studentId, `id=${json?.studentId}`);
  return json?.studentId;
}
const kidA = await makeStudent("Kid A", classA);
const kidB = await makeStudent("Kid B", classB);
({ res, json } = await jreq("/api/parents/link", "POST", { parentId, studentIds: [kidA] }, princ));
check("principal links parent -> Kid A only", res.status === 200, `status=${res.status}`);

// --- money + staff + exam data (principal) -----------------------------------
({ res, json } = await jreq("/api/fees/heads", "POST", { name: "Tuition", amount: 3000 }, princ));
check("fee head Tuition 3000 -> 201", res.status === 201, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills", "POST", { month: "2026-12" }, princ));
check("generate bills Dec 2026 -> 201", res.status === 201, `status=${res.status}`);
({ res, json } = await jreq("/api/fees/bills?month=2026-12", "GET", undefined, princ));
const billA = json?.bills?.find((b) => b.studentId === kidA);
const billB = json?.bills?.find((b) => b.studentId === kidB);
check("two bills generated (Kid A + Kid B)", !!billA && !!billB, `billA=${billA?.id} billB=${billB?.id}`);
({ res, json } = await jreq(`/api/fees/bills/${billA.id}/pay`, "POST", { amount: 3000, method: "cash" }, princ));
check("Kid A bill paid in full", res.status === 200 && json?.status === "paid", `status=${res.status}`);
({ res, json } = await jreq("/api/staff", "POST", { name: "P0 Staff", jobTitle: "Teacher", salary: 26000, phone: "03003330001", joiningDate: "2026-01-01" }, princ));
const staff1 = json?.staffId;
check("staff created -> 201", res.status === 201 && !!staff1, `staffId=${staff1}`);
({ res, json } = await jreq("/api/payroll", "POST", { staffId: staff1, month: "2026-12", absentDeduction: 0, advanceDeduction: 0 }, princ));
check("payroll row created -> 201", res.status === 201, `status=${res.status}`);
({ res, json } = await jreq("/api/expenses", "POST", { category: "bijli", amount: 5000, date: "2026-12-05" }, princ));
check("expense created -> 201", res.status === 201, `status=${res.status} body=${JSON.stringify(json)?.slice(0, 120)}`);
({ res, json } = await jreq("/api/exams", "POST", { name: "Midterm 2026", classId: classA, date: "2026-12-21" }, princ));
const examA = json?.examId;
check("exam in Class 5A -> 201", res.status === 201 && !!examA, `examA=${examA}`);
({ res, json } = await jreq(`/api/exams/${examA}/subjects`, "POST", { name: "Math", totalMarks: 100 }, princ));
const subjectA = json?.subjectId;
check("exam subject Math -> 201", res.status === 201 && !!subjectA, `subjectA=${subjectA}`);
({ res, json } = await jreq(`/api/exams/${examA}/marks`, "POST", { studentId: kidA, subjectId: subjectA, obtained: 85 }, princ));
check("marks for Kid A -> 201", res.status === 201, `status=${res.status}`);
({ res, json } = await jreq("/api/attendance/codes", "POST", { classId: classA, date: "2026-12-23" }, princ));
const attCode = json?.code;
check("attendance code generated (6 digits)", res.status === 200 && /^\d{6}$/.test(attCode ?? ""), `code=${attCode}`);

// --- P0 ROLE CHECKS ----------------------------------------------------------
async function getAs(path, j) {
  const { res, json } = await jreq(path, "GET", undefined, j);
  return { res, json };
}

// Payroll / staff / expenses: teacher + parent + accountant 403; principal 200.
for (const [label, j] of [["teacher", teacher], ["parent", parent], ["accountant", accountant]]) {
  ({ res } = await getAs("/api/payroll", j));
  check(`${label} GET /api/payroll -> 403`, res.status === 403, `status=${res.status}`);
  ({ res } = await getAs("/api/staff", j));
  check(`${label} GET /api/staff -> 403`, res.status === 403, `status=${res.status}`);
}
for (const [label, j] of [["teacher", teacher], ["parent", parent]]) {
  ({ res } = await getAs("/api/expenses", j));
  check(`${label} GET /api/expenses -> 403`, res.status === 403, `status=${res.status}`);
}
({ res, json } = await getAs("/api/payroll", princ));
check("principal GET /api/payroll -> 200 with the row", res.status === 200 && JSON.stringify(json).includes("26000"), `status=${res.status}`);
({ res, json } = await getAs("/api/expenses", accountant));
check("accountant GET /api/expenses -> 200 (allowed)", res.status === 200 && JSON.stringify(json).includes("5000"), `status=${res.status}`);

// Defaulters + fee heads: teacher/parent 403; accountant 200.
for (const [label, j] of [["teacher", teacher], ["parent", parent]]) {
  ({ res } = await getAs("/api/fees/defaulters?month=2026-12", j));
  check(`${label} GET /api/fees/defaulters -> 403`, res.status === 403, `status=${res.status}`);
  ({ res } = await getAs("/api/fees/heads", j));
  check(`${label} GET /api/fees/heads -> 403`, res.status === 403, `status=${res.status}`);
}
({ res, json } = await getAs("/api/fees/defaulters?month=2026-12", accountant));
check("accountant GET /api/fees/defaulters -> 200, only Kid B owes", res.status === 200 && JSON.stringify(json).includes("Kid B") && !JSON.stringify(json).includes("Kid A"), `status=${res.status}`);

// Single bill: parent sees own child only; teacher sees assigned class only.
({ res, json } = await getAs(`/api/fees/bills/${billA.id}`, parent));
check("parent GET own child's bill -> 200", res.status === 200, `status=${res.status}`);
({ res } = await getAs(`/api/fees/bills/${billB.id}`, parent));
check("parent GET other family's bill -> 404", res.status === 404, `status=${res.status}`);
({ res } = await getAs(`/api/fees/bills/${billB.id}`, teacher));
check("teacher GET other-class bill -> 404", res.status === 404, `status=${res.status}`);
({ res, json } = await getAs("/api/fees/bills?month=2026-12", parent));
check("parent bills list -> only Kid A", res.status === 200 && (json?.bills?.length ?? 0) === 1 && json.bills[0].studentId === kidA, `count=${json?.bills?.length}`);
({ res, json } = await getAs("/api/fees/bills?month=2026-12", teacher));
check("teacher bills list -> only Class 5A (Kid A)", res.status === 200 && (json?.bills?.length ?? 0) === 1 && json.bills[0].studentId === kidA, `count=${json?.bills?.length}`);

// Student detail: teacher other class 404, parent other child 404.
({ res } = await getAs(`/api/students/${kidB}`, teacher));
check("teacher GET other-class student -> 404", res.status === 404, `status=${res.status}`);
({ res } = await getAs(`/api/students/${kidB}`, parent));
check("parent GET other family's student -> 404", res.status === 404, `status=${res.status}`);
({ res, json } = await getAs(`/api/students/${kidA}`, parent));
check("parent GET own child -> 200", res.status === 200 && json?.student?.name === "Kid A", `status=${res.status} name=${json?.student?.name}`);

// BISE + export + question bank + papers: parent/accountant 403.
for (const [label, j] of [["parent", parent], ["accountant", accountant]]) {
  ({ res } = await getAs("/api/bise", j));
  check(`${label} GET /api/bise -> 403`, res.status === 403, `status=${res.status}`);
  ({ res } = await getAs("/api/bise/export", j));
  check(`${label} GET /api/bise/export -> 403`, res.status === 403, `status=${res.status}`);
  ({ res } = await getAs("/api/question-bank", j));
  check(`${label} GET /api/question-bank -> 403`, res.status === 403, `status=${res.status}`);
  ({ res } = await getAs("/api/papers", j));
  check(`${label} GET /api/papers -> 403`, res.status === 403, `status=${res.status}`);
}
({ res } = await getAs("/api/bise", teacher));
check("teacher GET /api/bise -> 200 (own classes only)", res.status === 200, `status=${res.status}`);

// Exams: accountant 403 on marks/merit; teacher wrong-class marks 403.
({ res } = await getAs(`/api/exams/${examA}/merit`, accountant));
check("accountant GET exam merit -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await getAs(`/api/exams/${examA}`, teacher));
check("teacher GET own-class exam -> 200, only Kid A marks", res.status === 200 && (json?.marks?.length ?? 0) === 1, `marks=${json?.marks?.length}`);
({ res } = await jreq(`/api/exams/${examA}/marks`, "POST", { studentId: kidB, subjectId: subjectA, obtained: 50 }, teacher));
check("teacher marks a student from ANOTHER class -> 400/403", res.status === 400 || res.status === 403, `status=${res.status}`);

// Reports: scoped per role — teacher/parent see no payroll, accountant no payroll.
({ res, json } = await getAs("/api/reports?month=2026-12", teacher));
check("teacher reports -> 200, payroll null, fees only Class 5A", res.status === 200 && json?.report?.payroll === null && json?.report?.fees?.billed === 3000, `status=${res.status} billed=${json?.report?.fees?.billed}`);
({ res, json } = await getAs("/api/reports?month=2026-12", parent));
check("parent reports -> 200, payroll null, fees only Kid A", res.status === 200 && json?.report?.payroll === null && json?.report?.fees?.billed === 3000, `status=${res.status} billed=${json?.report?.fees?.billed}`);
({ res, json } = await getAs("/api/reports?month=2026-12", accountant));
check("accountant reports -> 200, payroll null, expenses present", res.status === 200 && json?.report?.payroll === null && json?.report?.expenses?.total === 5000, `status=${res.status}`);
({ res, json } = await getAs("/api/reports?month=2026-12", princ));
check("principal reports -> 200, payroll 26000, expenses 5000", res.status === 200 && json?.report?.payroll?.monthTotal === 26000 && json?.report?.expenses?.total === 5000, `status=${res.status}`);

// Attendance code use: teacher/principal 403; parent other child 404; parent own child 200, second use 409.
({ res } = await jreq("/api/attendance/codes/use", "POST", { classId: classA, date: "2026-12-23", code: attCode, studentId: kidA }, teacher));
check("teacher use attendance code -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq("/api/attendance/codes/use", "POST", { classId: classA, date: "2026-12-23", code: attCode, studentId: kidA }, princ));
check("principal use attendance code -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq("/api/attendance/codes/use", "POST", { classId: classA, date: "2026-12-23", code: attCode, studentId: kidB }, parent));
check("parent use code for another family's child -> 404", res.status === 404, `status=${res.status}`);
({ res, json } = await jreq("/api/attendance/codes/use", "POST", { classId: classA, date: "2026-12-23", code: attCode, studentId: kidA }, parent));
check("linked parent uses code for own child -> 200 marked", res.status === 200 && json?.status === "marked", `status=${res.status}`);
({ res } = await jreq("/api/attendance/codes/use", "POST", { classId: classA, date: "2026-12-23", code: attCode, studentId: kidA }, parent));
check("second use of the same code -> 409 alreadyMarked", res.status === 409, `status=${res.status}`);

// Alumni / enquiries / parents admin: teacher/parent/accountant 403.
for (const path of ["/api/alumni", "/api/enquiries"]) {
  for (const [label, j] of [["teacher", teacher], ["parent", parent], ["accountant", accountant]]) {
    ({ res } = await getAs(path, j));
    check(`${label} GET ${path} -> 403`, res.status === 403, `status=${res.status}`);
  }
}

// --- Hostel (v6): role gates + parent scoping over HTTP -------------------
({ res, json } = await jreq("/api/hostel/rooms", "POST", { name: "Room A", monthlyFee: 2000 }, princ));
const roomA = json?.roomId;
check("principal creates hostel room -> 201", res.status === 201 && !!roomA, `status=${res.status} roomId=${roomA}`);
({ res } = await jreq("/api/hostel/rooms", "POST", { name: "Room B", monthlyFee: 1000 }, teacher));
check("teacher POST /api/hostel/rooms -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq("/api/hostel/rooms", "POST", { name: "Room B", monthlyFee: 1000 }, parent));
check("parent POST /api/hostel/rooms -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq(`/api/hostel/rooms/${roomA}/beds`, "POST", { bedNo: "B1" }, princ));
const bed1 = json?.bedId;
check("principal adds bed B1 -> 201", res.status === 201 && !!bed1, `status=${res.status} bedId=${bed1}`);
({ res } = await jreq(`/api/hostel/rooms/${roomA}/beds`, "POST", { bedNo: "B1" }, princ));
check("duplicate bedNo in the same room -> 409", res.status === 409, `status=${res.status}`);
({ res, json } = await jreq(`/api/hostel/rooms/${roomA}/beds`, "POST", { bedNo: "B2" }, princ));
const bed2 = json?.bedId;
check("principal adds bed B2 -> 201", res.status === 201 && !!bed2, `status=${res.status}`);
({ res, json } = await jreq("/api/hostel/allotments", "POST", { studentId: kidA, bedId: bed1 }, princ));
const allotA = json?.allotmentId;
check("principal allots Kid A to bed B1 -> 201", res.status === 201 && !!allotA, `status=${res.status} allotmentId=${allotA}`);
({ res } = await jreq("/api/hostel/allotments", "POST", { studentId: kidA, bedId: bed2 }, princ));
check("same student, second bed -> 409", res.status === 409, `status=${res.status}`);
({ res } = await jreq("/api/hostel/allotments", "POST", { studentId: kidB, bedId: bed1 }, princ));
check("another student, same bed -> 409", res.status === 409, `status=${res.status}`);
({ res } = await jreq("/api/hostel/allotments", "POST", { studentId: kidB, bedId: bed2 }, accountant));
check("accountant POST /api/hostel/allotments -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq("/api/hostel/vacancy", "GET", undefined, princ));
check("principal GET /api/hostel/vacancy -> 1 occupied / 1 free", res.status === 200 && json?.vacancy?.occupiedBeds === 1 && json?.vacancy?.freeBeds === 1, `status=${res.status} vacancy=${JSON.stringify(json?.vacancy)}`);
({ res, json } = await getAs("/api/hostel/allotments", teacher));
check("teacher GET /api/hostel/allotments -> 200 (read-only)", res.status === 200 && (json?.allotments?.length ?? 0) === 1, `status=${res.status} count=${json?.allotments?.length}`);
({ res, json } = await getAs("/api/hostel/allotments", parent));
check("parent GET /api/hostel/allotments -> only Kid A", res.status === 200 && (json?.allotments?.length ?? 0) === 1 && json.allotments[0].studentId === kidA, `status=${res.status} count=${json?.allotments?.length}`);
({ res } = await jreq(`/api/hostel/allotments/${allotA}/vacate`, "POST", {}, teacher));
check("teacher POST vacate -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq(`/api/hostel/allotments/${allotA}/vacate`, "POST", {}, princ));
check("principal vacates -> 200, toDate set", res.status === 200 && /^\d{4}-\d{2}-\d{2}$/.test(json?.toDate ?? ""), `status=${res.status} toDate=${json?.toDate}`);
({ res, json } = await jreq("/api/hostel/vacancy", "GET", undefined, princ));
check("after vacate: 0 occupied / 2 free", res.status === 200 && json?.vacancy?.occupiedBeds === 0 && json?.vacancy?.freeBeds === 2, `status=${res.status}`);
({ res } = await jreq(`/api/hostel/rooms/${roomA}`, "DELETE", undefined, princ));
check("delete room with beds -> 409", res.status === 409, `status=${res.status}`);
const hostelPage = await req("/hostel", {}, parent);
check("GET /hostel page as parent -> 200", hostelPage.status === 200, `status=${hostelPage.status}`);

// --- Branches (v8): CRUD gates, takeover guards, scoping over HTTP ------
({ res, json } = await jreq("/api/branches", "POST", { name: "گلبرگ", city: "لاہور" }, princ));
const branch1 = json?.branchId;
check("principal creates branch -> 201", res.status === 201 && !!branch1, `status=${res.status} branchId=${branch1} code=${json?.code}`);
({ res } = await jreq("/api/branches", "POST", { name: "Nope", code: json?.code }, princ));
check("duplicate branch code -> 409", res.status === 409, `status=${res.status}`);
({ res } = await jreq("/api/branches", "POST", { name: "Nope" }, teacher));
check("teacher POST /api/branches -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq("/api/branches", "POST", { name: "Nope" }, parent));
check("parent POST /api/branches -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq("/api/settings/users", "POST", { name: "P0 Branch Admin", role: "admin", pin: "5555", branchId: branch1 }, princ));
const branchAdminId = json?.userId;
check("principal creates branch-admin user -> 201", res.status === 201 && !!branchAdminId, `status=${res.status} id=${branchAdminId}`);
const branchAdmin = jar();
await loginAs(branchAdmin, branchAdminId, "5555", "branch-admin");
({ res } = await jreq("/api/branches", "POST", { name: "Hijack" }, branchAdmin));
check("branch-admin POST /api/branches -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq("/api/settings/users", "POST", { name: "Sneaky BA", role: "admin", pin: "6666", branchId: branch1 }, branchAdmin));
check("branch-admin creates another branch-admin -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq("/api/settings/users", "POST", { name: "Fake Principal", role: "principal", pin: "6666" }, branchAdmin));
check("branch-admin creates a principal -> 403", res.status === 403, `status=${res.status}`);
({ res } = await jreq(`/api/settings/users/${principalId}`, "PATCH", { isActive: false }, branchAdmin));
check("branch-admin deactivates principal -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq("/api/students", "POST", { name: "Branch Kid", classId: classA, admissionDate: "2026-01-05", branchId: branch1 }, branchAdmin));
const branchKid = json?.studentId;
check("branch-admin creates student in own branch -> 201", res.status === 201 && !!branchKid, `status=${res.status} id=${branchKid}`);
({ res, json } = await jreq("/api/students", "POST", { name: "Main Kid", classId: classA, admissionDate: "2026-01-05", branchId: null }, branchAdmin));
const mainKidForced = json?.studentId;
check("branch-admin creates student with branchId null -> 201, forced into OWN branch (null = default, never main campus)", res.status === 201 && !!mainKidForced, `status=${res.status} id=${mainKidForced}`);
({ res, json } = await getAs("/api/students", branchAdmin));
check("branch-admin GET /api/students -> only own branch (2: Branch Kid + forced Main Kid)", res.status === 200 && (json?.students?.length ?? 0) === 2, `status=${res.status} count=${json?.students?.length}`);
({ res, json } = await getAs(`/api/students?branchId=${branch1}`, princ));
check("principal GET /api/students?branchId -> branch only (2)", res.status === 200 && (json?.students?.length ?? 0) === 2, `status=${res.status} count=${json?.students?.length}`);
({ res, json } = await jreq("/api/branches/move", "POST", { kind: "student", id: kidB, branchId: branch1 }, princ));
check("principal moves Kid B to branch -> 200", res.status === 200 && json?.ok === true, `status=${res.status}`);
({ res } = await jreq("/api/branches/move", "POST", { kind: "student", id: kidB, branchId: null }, branchAdmin));
check("branch-admin moves student out of branch -> 403", res.status === 403, `status=${res.status}`);
({ res, json } = await jreq(`/api/branches/${branch1}`, "GET", undefined, branchAdmin));
check("branch-admin GET own branch -> 200", res.status === 200 && json?.branch?.id === branch1, `status=${res.status}`);
({ res, json } = await jreq(`/api/settings/users/${branchAdminId}`, "PATCH", { isActive: false }, princ));
check("principal deactivates branch-admin -> 200", res.status === 200 && json?.isActive === false, `status=${res.status}`);
({ res, json } = await jreq(`/api/settings/users/${branchAdminId}`, "PATCH", { isActive: true }, princ));
check("principal reactivates branch-admin -> 200", res.status === 200 && json?.isActive === true, `status=${res.status}`);
({ res } = await jreq(`/api/branches/${branch1}`, "DELETE", undefined, princ));
check("delete branch with students -> 409", res.status === 409, `status=${res.status}`);
const branchesPage = await req("/branches", {}, branchAdmin);
check("GET /branches page as branch-admin -> 200", branchesPage.status === 200, `status=${branchesPage.status}`);

log(`\nP0 role smoke: ${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
