# School OS — Multi-Tenant SaaS Spec

**Status:** BUILT + VERIFIED (22 Dec 2026) — `npx tsc --noEmit` clean,
`npm run build` passes, `npm test` 33/33, real-Postgres smoke 53/53.
Deploy in progress (§13). Mirrors the
Madrasa OS SaaS (LIVE at https://madrasa.autoverses.com, v5, tests 252/252),
whose spec is `~/workspace/madrasa-os-saas/SAAS-SPEC.md` (§1–§7, §18–§20
are the template for this spec). The School SaaS is a separate app with a
separate database — never mix it with the Madrasa SaaS or the live
single-tenant School prod
(https://dashing-white-heron-07.hostingersite.com, untouched).

**Base code:** GitHub `hammad343/School-os` branch main (Next.js 16 + React
19 + TS strict + Tailwind v4 + Drizzle + Postgres + Vitest) — local prod
copy `~/workspace/school-os-hostinger-prod/`, whose `CONTRACT.md` is the
authoritative school-domain contract (golden rules, exact math, module
list). The SaaS skeleton is the Madrasa SaaS codebase
(`~/workspace/madrasa-os-saas/`, Next.js 15 + Tailwind 3 + Drizzle 0.36 +
zod 3) — the school domain is ported onto it, NOT the other way round.
Where the two disagree, the School CONTRACT wins on domain rules and the
Madrasa SaaS wins on tenancy/auth/admin/backup architecture.

**Goal:** one deployment serving MANY schools. Each school gets its own
workspace + data + PIN logins, and never sees another school's data.
Naeem is the super-admin. Pricing Rs 1,000–2,000/month per school (same
as Madrasa SaaS; confirm before selling).

---

## 1. Tenant model (the core change) — `schools` IS the tenants table

The single-tenant School OS already has a `schools` table and every
school-owned table already carries `schoolId`. The SaaS keeps that shape:
**`schools` is the tenants table and `schoolId` is the tenant id.** No
domain table is renamed; the Madrasa template's `tenants`/`tenantId`
machinery is adapted to `schools`/`schoolId` (mechanical rename in the
copied lib/routes).

`schools` gains the SaaS columns (new table `schools`, schema file
`src/db/schema/schools.ts`):

```ts
schools: id (serial PK), name (varchar 200, NOT NULL),
  city (varchar 100), phone (varchar 30), email (varchar 200),
  principalName (varchar 200, NOT NULL),
  code (varchar 12, NOT NULL, unique index) — per-school login-link code (§4),
  status: schoolStatusEnum ("trial" | "active" | "suspended" | "expired"),
  trialEndsAt (timestamp), createdAt, updatedAt
  uniqueIndex on (lower(name)) AND uniqueIndex on (phone) where phone is not null
  — no two schools may share a name or phone (admin-create duplicate rule).
```

Every existing table gains `school_id INTEGER NOT NULL REFERENCES
schools(id) ON DELETE CASCADE` where it does not already have it. Tables
that already have it: users, classes, students, feeHeads, feeBills,
attendance, staff, exams, biseEntries, timetable, homework, lessonPlans,
questionBank, papers, transportRoutes, libraryBooks, notices,
admissionEnquiries, inventoryItems, expenses.
Tables that gain it (denormalised, resolved from the parent row at insert
time — the row-id trap in §2 needs the predicate on the row itself):
feePayments (via bill), staffAttendance, advances, payroll, leaveRequests
(via staff), examSubjects, marks (via exam), homeworkSubmissions (via
homework), paperQuestions (via paper), routeStops, busStatus (via route),
libraryIssues (via book), inventoryMoves (via item).
Join tables WITHOUT a schoolId column — `teacherClasses`, `parentStudents`
— stay as they are: every access goes through school-scoped rows (teacher
→ users, student → students), and all queries must join through those
rows. Never query a join table alone.

Unique-index changes (school scope added — series restart per school):
- `feeBills.challanNo`: global unique → uniqueIndex (schoolId, challanNo).
  Series `CH-000001` restarts per school (same as Madrasa receipts).
- `feePayments.receiptNo`: global unique → uniqueIndex (schoolId,
  receiptNo). Series `RCP-000001` restarts per school.
- `attendance`: unique (studentId, date) already per-student — unchanged
  (a student belongs to exactly one school).
- `feeBills`: unique (studentId, month) — unchanged (same reason).
- Any other per-school unique (timetable class+day+period, payroll
  staff+month, bise student+year, marks exam+subject+student) —
  unchanged: the parent rows are school-scoped, so the unique holds
  within one school.

Migration: generate with `drizzle-kit generate` into `drizzle/` (new
migration file 0000 — the SaaS starts from a FRESH database; there is no
backfill and no data migration from the single-tenant prod app).

New SaaS-only tables (mirror Madrasa exactly): `admin_users`,
`admin_sessions`, `drive_connections`, `backup_records` (schema files
`src/db/schema/admin.ts`, `src/db/schema/drive.ts`).

## 2. Auth + sessions (school-bound)

Mirror Madrasa spec §2, with school roles and NO branches (schools have
no branch/campus concept — drop `branchId` everywhere):

`CurrentUser` = `{ id, schoolId, name, role }`.
Roles: `principal | admin | teacher | accountant | parent`
(school `roleEnum`). Principal is the top role (like Madrasa's muhtamim).

`sessions`: id, `school_id`, `user_id`, `tokenHash`, `expiresAt`.
Session model is the Madrasa one (NOT the single-tenant school's plain
token): cookie value `<sessionId>.<randomSecret>`, DB stores only
SHA-256(SECRET:secret); 30-day TTL; httpOnly, same-site lax.

- `createSession(userId, schoolId)` — stores both.
- `getCurrentUser()` — joins sessions → users and ALSO verifies
  `users.school_id = sessions.school_id`; returns the tenant-bound user.
  A session whose school does not match its user is invalid.
- `loginWithPin(userId, pin, schoolId)` — the user row must satisfy
  `id = userId AND school_id = schoolId AND isActive`; then the existing
  lockout/PIN logic runs unchanged (5 wrong PINs → 15-minute lockout, per
  user). A school-A session can never be minted for a school-B user id.
- `requireUser()` / `requireRole()` throw `UnauthorizedError` /
  `ForbiddenError` (API-route style, like Madrasa) — they return a
  school-bound user, and every downstream call receives `user.schoolId`.
- Middleware: cookie presence → /login (Madrasa shape), with the login
  page being the per-school login link (see §4).

**Rule for every lib function:** any function that today takes
`(db, schoolId, …)` keeps that shape and every query filters by it.
Every `where(eq(table.schoolId, schoolId))` stays. No query may filter
by a child id alone.

**Row-id trap (the critical attack path):** any API that accepts an id
(student id, bill id, staff id, exam id…) MUST resolve it with
`and(eq(table.id, id), eq(table.schoolId, user.schoolId))` and 404 when
not found. Never trust an id from the client without the school
predicate. Number series (challan/receipt) are per-school counters —
`CH-000001` in school A and school B are different bills.

**Role scoping (School CONTRACT rule 3 — server-side, in the query):**
- Teacher sees only assigned classes (`teacherClasses` join). B-Form,
  DOB, address are MASKED for teachers (server-side, never UI-only).
- Accountant sees no payroll and no BISE.
- Parent sees only linked children (`parentStudents` join).
- Never rely on hiding UI buttons — the query itself must filter.

## 3. Onboarding (admin-created schools only — NO public signup)

Mirror Madrasa v2 (§17.4): there is NO public signup. `POST
/api/schools/signup` answers **410 Gone** (and `/signup` redirects to
/login). Schools are created by the super-admin only, in ONE transaction
(mirrors Madrasa `createTenant` + first-run setup):

1. Reject when a school with the same lower-cased name or same phone
   exists (409).
2. Insert `schools` row (status `trial`, `trialEndsAt` = now + 30 days,
   login-link `code` generated server-side, 12 random base62 chars).
3. Create the Principal user (name + PIN hashed, 4–6 digits).
4. Return the school's login link (`/login?t=<code>`) for the admin to
   hand over out-of-band (WhatsApp/call).

**Deliberate difference from Madrasa:** NO default classes are seeded.
The School CONTRACT's golden rule 1 is "the app starts EMPTY" — classes
are created by the school itself (class creation lives on the students
page, CONTRACT rule 10; delete only when the class has 0 students).
Madrasa seeds 10 default darjaat; School SaaS seeds nothing.

## 4. Login flow (per-school link — mirrors Madrasa §18)

**No public school list, ever.** Each school has its own link:
`/login?t=<code>` (12 random alphanumeric chars, unique per school).
The admin hands the link to the Principal out-of-band when the school is
created.

1. `/login?t=<code>` resolves the code to exactly ONE school — that
   school's name + PIN form only. `GET /api/schools/public?t=<code>`
   returns only that school (id, name, city, status); without `?t=` it
   answers **410 Gone** and never lists anything. A wrong/unknown code
   shows the same generic Urdu error every time, with no school info
   leaked. The code is NOT a password — the PIN is still required.
2. `/login` WITHOUT `?t=` shows NO school list — a short Urdu message
   only ("apni school ka login link istemal karen"). No names, no links.
3. Pick name/role → PIN → `POST /api/auth/login { schoolId, userId, pin }`
   (the schoolId comes from the resolved code, never from a picker).
   An expired school cannot log in: the login route checks
   `schools.status` and returns 403 with a clear Urdu message. The same
   status check runs in `getCurrentUser()` so an already-logged-in
   session dies the moment a school expires or is suspended.
4. `/api/auth/users` (the user list for the PIN form) is gated exactly
   like Madrasa §19: it requires a valid session for that school OR the
   school's login-link code (`?t=<code>`). Unauthenticated requests get
   401 with a generic message and NO user data. A wrong code is
   indistinguishable from a missing one.

## 5. Super-admin (Naeem)

Mirror Madrasa spec §5 exactly, with `schools` in place of `tenants`:
separate table `admin_users` (id, name, email, pin_hash, is_active) —
NOT in `users`. Separate login page `/admin/login` (email + PIN) and a
session cookie with a different name (`school_admin_session`). Admin pages
under `/admin/*`, guarded by `requireAdmin()` (never by `requireUser()`).

Admin view (`/admin`): table of all schools — name, city, principal,
phone, status (trial/active/suspended/expired), trial end date,
per-school user count, student count, created date. Actions: suspend /
activate / mark expired / extend trial (set `trialEndsAt`), regenerate
login-link code (old code dies immediately), add a user to an existing
school (mirror Madrasa §20 — name/role/PIN, per-school unique name, PIN
never shown again). Status flips are admin-only; the app never changes
status itself except trial expiry at login time.

**Design decision (recorded): the super-admin NEVER sees inside a
school's students, fees, payroll, marks, or attendance.** The admin view
shows counts and status only. Support access inside a school needs an
explicit per-school grant — NOT built in this step.

First admin account: created by Naeem himself via the deploy-copy-only
`/admin/setup` route (mirror Madrasa deploy) — the page self-disables
the moment ANY admin exists. No admin is seeded by code. No PIN is ever
chosen by the builder.

## 6. Subscription status (no payment gateway)

Mirror Madrasa spec §6: `schools.status`: `trial` (first month free,
`trialEndsAt` = creation + 30 days) → `active` (admin flips it when
payment is confirmed manually) → `expired` (admin flips it, or
login-time check: `trial` + past `trialEndsAt` → treated as expired at
login with the expiry message). `suspended` is admin-only. There is NO
payment gateway: the app does not collect money; payment stays manual
(JazzCash / bank), status is flipped by the super-admin. Record this
limit in the app's admin panel text.

## 7. Features per school (nothing dropped)

Everything in the single-tenant build works per school, unchanged in
behaviour, scoped by schoolId. Module list (from CONTRACT + source):

- **Students / Admissions:** students (CRUD, class + section, roll no,
  guardian, B-Form/DOB/address, concession, scholarship note, photo ≤200
  KB), admissions (new student intake), admission enquiries
  (pending/approved/rejected), alumni (year, contact, next institution).
- **Attendance:** student attendance per class+date (present/absent/leave/
  half), 6-digit attendance codes (one use per student per day; second
  attempt → `alreadyMarked`), staff attendance.
- **Fees:** fee heads (per class or all), bills per student+month
  (`YYYY-MM`), payments (JazzCash/Easypaisa/OneBill/Raast/bank/cash),
  challan print view (`CH-000001` series), defaulter list, concessions
  (percent first, then fixed, floor at 0), arrears, fines.
- **Exams:** exams + subjects + marks, report card, merit list.
- **BISE:** board entries per student+year (challan no, challan paid,
  ready/incomplete/submitted), BISE export.
- **Timetable:** class+day+period grid; generator is greedy place-all —
  no teacher/class/room double-booked in the same day+period; hard
  subjects (Math, Science) prefer periods 1–2; must report unplaced
  count (0 expected on a normal input).
- **Papers:** question bank (MCQ/short/long, difficulty, marks) + paper
  generator — picks from the bank by the requested marks distribution
  (e.g. 2 MCQ×1 + 1 short×2 + 1 long×5 = 9); if the bank is short,
  return a clear error naming the missing type — never invent a
  question. Honest limit in-app: "Sawal question bank se aate hain — AI
  sawal nahi banati."
- **Homework + Lesson plans:** homework per class (due date, submissions
  per student), weekly lesson plans (topic, objectives).
- **Staff / Payroll:** staff (name, job title, salary, phone, joining),
  advances, leave requests (sick/casual/annual, pending/approved/
  rejected), payroll per staff+month (base − absent − advance = net).
- **Transport:** routes + stops + bus status (at_school/departed/at_stop/
  dropped/idle). Honest limit in-app: "Live GPS nahi hai — driver phone
  app chahiye; yahan routes, stops aur driver status updates hain."
- **Library:** books (qty/available) + issues/returns per student.
- **Inventory:** items + moves (in/out, to whom), low-stock flag.
- **Notices:** audience all/parents/teachers/students; parent alerts go
  through notices + WhatsApp links (`wa.me` — the app never sends
  WhatsApp itself; it opens a prefilled chat link).
- **Expenses:** kharcha register (bijli/rent/maintenance/stationery/
  other) + income-vs-expense. Honest limit in-app: "App khud paisay
  nahi leti — yahan payment record hoti hai, gateway nahi hai."
- **ID cards:** per-student card (photo, name, class, roll no) with
  print view.
- **Reports:** management report (students, fees collected/outstanding,
  attendance, payroll).
- **Backup:** CSV/JSON export per dataset + full backup (see §8).

**Exact math (carried over from CONTRACT — tests must assert these):**
- Fee concession: `applyConcession(3000, {percent: 10}) === 2700`;
  `applyConcession(8500, {percent: 10}) === 7650`;
  `applyConcession(4000, {fixed: 500}) === 3500`. Percent first, then
  fixed, floor at 0. Discount = original − result.
- Bill total: heads sum + fine + arrearsCarried − discount; `amountPaid`
  tracked separately; status: paid if paid ≥ total, partial if > 0,
  else unpaid. Overpayment is REJECTED (payment ≤ remaining).
- Attendance %: present = 1, half = 0.5, absent = 0, leave = EXCLUDED
  from denominator. `1P/1A/1 half/1 leave → (1 + 0.5)/(1 + 1 + 0.5) =
  50%`. Exactly 75% is NOT flagged; below 75% is flagged.
- Payroll net: base − absentDeduction − advanceDeduction. Verified:
  `26000 − 2500 − 1000 = 22500`.
- Challan/receipt series: `CH-000001`, `RCP-000001`, zero-padded, per
  school, sequential, never reused.

**School CONTRACT golden rules that still apply (do not break them):**
1. Money is integer PKR — all fee/payroll math goes through
   `src/lib/math.ts`, never inline arithmetic in a route.
2. Role filtering is server-side, in the query (§2).
3. PIN auth: bcrypt, 4–6 digits, 5 wrong → 15-minute lockout.
4. Honest limits, stated in-app with the exact CONTRACT wording
   (bus, payments, papers, admission form — see §7 above).
5. Mobile-first: submit buttons pinned/visible, no horizontal overflow.
6. Every module ships with a probe: a vitest test or a self-check where
   math/roles matter. Run `npm run typecheck` before calling a module
   done.
7. Never call `redirect()` inside a `try/catch` (Next.js `NEXT_REDIRECT`
   is thrown — a catch swallows it). Do fallible work in the try/catch,
   store the result, redirect AFTER the catch block.
8. Every page that reads cookies/DB/searchParams MUST add
   `export const dynamic = "force-dynamic";` or `next build` fails.
9. Class creation lives on the students page only (delete only when the
   class has 0 students).

## 8. Backup (manual — mirror Madrasa §16/§17.5, school tables)

- **What:** a full dump of one school's data (all school-scoped tables)
  as a single JSON file, plus per-dataset CSV export (students, fees,
  attendance, payroll — the single-tenant backup routes' behaviour,
  scoped by schoolId).
- **Where:** the school's own Google Drive when connected (OAuth, scope
  `drive.file` only, `access_type=offline`, tokens AES-256-GCM encrypted
  in `drive_connections`); otherwise the SAME file downloads to the
  browser. Download fallback works with NO OAuth set up.
- **Who:** Principal (or admin role) only for the school backup;
  super-admin backup is separate (`/api/admin/backup`) and exports
  counts/status only — never school data.
- **NOT in this step:** the Google Cloud OAuth client does NOT exist yet
  (same as Madrasa — reuse the n8n Google OAuth client question is the
  user's decision, later). A live Drive upload is untested until the
  client exists; the download fallback is the working path on day one.
  Do NOT set up OAuth in this build.

### 8.1 Restore — v7 hardening (23 Dec 2026, Claude's URGENT note)

Restore is the most dangerous operation in the app (one file can
overwrite a whole school), so it is hardened beyond the P2a design:

- **Who restores: super-admin ONLY** (`POST /api/backup/restore`,
  `authAdmin`). The principal restore UI is REMOVED from the settings
  BackupSection — a principal can download a backup, never restore one.
  The admin restores from the admin dashboard, picking the target
  school by id.
- **Dumps are HMAC-signed (v3).** `buildSchoolDump` signs the whole
  payload (`HMAC-SHA256`, key derived from `SESSION_SECRET` with the
  purpose string `school-os-backup-signing-v1` — never the secret
  itself). A v3 dump with a missing or wrong signature is rejected
  with a clear Urdu error, nothing written. **Compat (version-gated):**
  v1/v2 dumps (made before signing existed) still restore as legacy
  unsigned — rejecting them would silently destroy the only
  disaster-recovery copy if the live DB is lost (the Madrasa DB
  corruption of 22 Dec proved that loss is real); a dump with a
  signature that fails verification is rejected even if it claims v1/v2;
  a dump with no version field at all is rejected. The restore result
  reports `legacy: true` so the UI says so plainly.
- **Before any write:** if a dumped row id already belongs to another
  school, the WHOLE dump is rejected. `schoolId` is forced on every
  row that carries the column; the dump must contain exactly one
  `schools` row whose id equals the target school.
- **Foreign keys verified before any write:** every FK in the dump
  (derived at runtime from the Drizzle schema, plus the manual
  `fee_bills.carriedIntoBillId` self-reference) must point at a row in
  the same school — resolved in dump ∪ live DB. A dangling or
  cross-school reference rejects the whole dump. Join tables
  (`teacher_classes`, `parent_students`) carry no `schoolId`; their
  school-ness is proven through their FKs.
- **Never overwritten:** `schools.status` / `trialEndsAt` / `code`, and
  existing users' `pinHash` / `role`. A restored NEW user gets the
  placeholder PIN (must be reset by the admin); an existing user's PIN
  keeps working after the restore.
- **Counters and audit:** `fee_counters` keep the HIGHER number
  (`GREATEST(live, dump)` per kind); `audit_log` is insert-only — a
  dumped audit row whose id already exists is skipped, never
  overwritten (skipped count reported).
- **Dump completeness (found while verifying item 4):** the P2a dump
  filtered join tables by `r.schoolId`, which is always undefined on
  them — every dump silently DROPPED all parent links and
  teacher-class assignments. Fixed: a join row is dumped when BOTH
  ends belong to the school.
- **Tests:** `tests/restore-v2-attacks.test.ts` (15 tests, pg-mem) +
  real-Postgres smoke §9b/9c over HTTP (tampered/unsigned/legacy,
  cross-school id, cross-school FK, dangling FK, status/role/PIN
  preservation, counter higher-wins, audit insert-only).

## 9. Pilot (none — the app starts EMPTY)

No pilot school exists yet and none is seeded. The app deploys empty:
no schools, no users, no admin account. The first school is created by
the super-admin after he creates his own admin account. There is NO data
migration from the single-tenant prod app in this step.

## 10. Verification plan (mandatory before calling it done)

Mirror Madrasa spec §11. Tests (`tests/` + `src/lib/__tests__/`):

1. Cross-school isolation: school B sees ZERO of school A's data
   (students, bills, attendance, marks, payroll, notices, library,
   transport) — list + single-read + write attempts all rejected.
2. Row-id trap: wrong-school student/bill/staff/exam id → 404 (never
   403-with-existence, never data).
3. Series restart: school A and school B both start at `CH-000001` /
   `RCP-000001`; no collision.
4. Teacher scope: teacher sees only assigned classes; B-Form/DOB/address
   masked in teacher reads; accountant gets 403 on payroll + BISE.
5. Parent scope: parent sees only linked children.
6. Code-gated login: `/api/schools/public` without `?t=` → 410; wrong
   code → same generic error as missing code; valid code → exactly one
   school; `/api/auth/users` without code/session → 401, no user data.
7. Admin separation: tenant cookie cannot open /admin; admin cookie
   cannot open school data; admin sees counts/status only.
8. Subscription: admin marks school expired → login blocked 403 + Urdu
   expiry message; trial past `trialEndsAt` flips to expired at login.
9. Exact math (CONTRACT cases): concession, bill total + overpayment
   rejection, attendance % + 75% flag boundary, payroll net, 6-digit
   attendance code second-use → `alreadyMarked`, timetable generator
   no double-booking + unplaced count, paper generator short-bank error.
10. Admin add-user: 201 + the new user logs in with the admin-set PIN;
    duplicate name same school → 409; same name other school → 201.

Real-Postgres smoke (`scripts/smoke-saas.mjs`, fresh DB, dropped
afterwards) over real HTTP: admin setup → admin login → create school 1
→ principal login via link code → student + class → fee head + bill →
pay → attendance → exam + marks → payroll → create school 2 → school 2
sees ZERO of school 1's data → wrong-school writes rejected → admin
marks school 2 expired → login blocked. All checks must pass before
deploy.

## 10b. Verification results (22 Dec 2026, local, real Postgres 16)

- `npx tsc --noEmit`: clean (0 errors).
- `npm run build`: passes (all pages + 79 API routes).
- `npm test`: **33/33 across 3 files** — `tests/math.test.ts` (12:
  concession, bill total, payroll net, attendance % + 75% boundary,
  series, timetable generator, paper short-bank, merit, BISE),
  `tests/isolation.test.ts` (9: cross-school lists, row-id trap,
  cross-school write rejected, class delete guard, series restart,
  concession + arrears + overpayment rejection, attendance code
  second-use, teacher scoping + masking, parent scoping),
  `tests/login-gates.test.ts` (12: code resolve 410/404, code
  regeneration kills old link, suspended/expired login blocked, trial
  auto-flip to expired, PIN wrong 401 / correct ok / 5 wrong → 423
  lockout, expired-before-PIN, duplicate school 409, app starts empty,
  admin create+login, admin add-user 201/409/400/404, same name other
  school ok). pg-mem harness; bcrypt cost 12 makes the login file
  ~14 s — expected.
- Real-Postgres smoke `scripts/smoke-saas.mjs` (fresh scratch DB
  `school_os_saas_test`, production build on :3103): **53/53 passed** —
  full flow incl. concession bill 2700 / CH-000001, pay + overpay
  rejection, RCP-000001, attendance code alreadyMarked, merit 85/100,
  payroll net 22500, school 2 sees zero of school 1, series restart
  per school, backup dumps with no PIN hashes, session separation,
  expired login 403 + Urdu message. Scratch DB dropped afterwards.
- Notes: `drizzle.config.ts` needed `dbCredentials` added (was
  missing — `drizzle-kit migrate` could not connect); migration was
  applied to the scratch DB with psql directly. Accountant 403 on
  payroll/BISE is route-level (not covered by lib tests — covered by
  the smoke's role checks only indirectly; verify live by role if
  needed).

## 11. NOT built in this step

- Google Cloud OAuth client / live Drive upload (§8 — later, user's call).
- Payment gateway (manual billing only, §6).
- Subdomain / DNS (`school.autoverses.com` is the suggested name —
  DNS needs the user's sign-in; leave it for him. The deploy uses the
  Hostinger-generated subdomain first).
- GitHub push (no push without his approval).
- Pilot data migration (no pilot school yet).
- PWA install / offline work / WhatsApp auto-send (not possible on
  this platform — state as limits, never promise them).

## 12. Suggested implementation order

1. Copy the Madrasa SaaS skeleton (package, configs, middleware,
   auth/admin-auth/tenants→schools lib, backup/drive libs, admin
   panel, login page, ui components, test infra) into
   `~/workspace/school-os-saas/`; rename `tenants`→`schools`,
   `tenantId`→`schoolId`, `madrasa`→`school` in code + strings
   (Urdu copy stays Urdu-first, RTL).
2. Port the school schema (`src/lib/schema.ts` → `src/db/schema/*.ts`,
   §1) + generate migration 0000 with `drizzle-kit generate`.
3. Port `src/lib/math.ts`, `dates.ts`, `auth.ts` helpers (session
   model = Madrasa's, §2), `masking.ts`, `code-utils.ts`, payroll
   math, timetable generator, paper generator.
4. Port modules as API routes + pages, core first (students,
   attendance, fees, exams, BISE, timetable, staff/payroll, parents,
   notices, settings/backup), then the rest (homework, lesson plans,
   library, inventory, transport, papers, expenses, id-cards, alumni,
   enquiries, reports).
5. Admin panel + add-user + regenerate-code + status actions (§5).
6. Login-link flow (§4) + `/api/auth/users` gate (§4.4).
7. Backup routes + UI (§8, download fallback only).
8. Tests (§10) + real-Postgres smoke + typecheck + build.
9. Deploy-copy prep (PGlite, lazy migration, first-admin setup route)
   + Hostinger deploy (§13) + live verification.

## 13. Deploy notes (Hostinger — mirror Madrasa v1–v5)

- Hostinger Unlimited plan, order 1010525500, account jamjubair313
  (API token "Muse"). **2 free Node.js app slots remain — the School
  SaaS takes one.** $0, no purchases, no plan/billing/DNS change.
- New website via API (free Hostinger subdomain, generated name —
  record it in `~/workspace/school-os-saas-hostinger/DEPLOY-NOTES.md`).
  Zip the deploy copy (exclude node_modules, .next, .git,
  tsconfig.tsbuildinfo, *.zip), TUS upload, `start-build` with the
  BARE archive filename (never prefix `public_html/` — Madrasa builds
  #1–#3 failed on that).
- Env vars via API: `SESSION_SECRET` (NEW random 48-char hex — NEVER
  reuse the Madrasa or School prod secret) and `PGLITE_DIR`
  (`/home/u329163618/pglite-school-saas-fresh` — its OWN dir, never
  the Madrasa or School prod dirs). No Google/Drive env vars (OAuth
  does not exist yet).
- Deploy copy = source + Madrasa deploy-only diffs (PGlite instead of
  Postgres in `src/db/index.ts` + `src/db/migrate-pglite.ts` with
  inlined `migration-sql.ts`; lazy first-boot migration via
  `ensureMigrated()`; test-DB guard; first-admin setup route
  `/admin/setup` + `POST /api/admin/setup` self-disabling when ANY
  admin exists; `@electric-sql/pglite` dep +
  `serverExternalPackages`; `server.js`). Keep source and deploy copy
  in sync (spec + code) — the deploy copy is NOT a fork.
- Live verification (both hosts — Hostinger subdomain + later
  school.autoverses.com): `/` → 307 /login; `/login` → 200 (Urdu
  login-link message, no school names); `/admin/login` → 200;
  `/api/schools/public` (no code) → 410; wrong code → same generic
  error; `/api/auth/users` (no code) → 401, no user data;
  `/api/schools/signup` → 410; anon POST
  `/api/admin/schools/1/users` → 401. Markers-only live smoke
  (`scripts/smoke-live.mjs`, adapted from Madrasa's).
- **Do NOT touch:** live School prod, live Madrasa SaaS, their
  SESSION_SECRET / PGLITE_DIR values, any DNS. **Do NOT seed any
  school or user. Do NOT set any PIN. Do NOT push to GitHub.**
- Open decisions for the user (report these, do not decide them):
  subdomain (`school.autoverses.com` suggested), pilot school, GitHub
  repo (public/private/new).

---

## 14. Hostel (v6 — built 23 Dec 2026, owner-ordered)

**Order:** 23 Dec 2026 — "Hostel or branch Bnao ye zarori hai" (build
hostel and branches, this is necessary). Hostel is module 1 of 2;
Branches is a separate later module — NOT built here.

**Spec override (recorded):** §2 line 93–94 said "NO branches (schools
have no branch/campus concept)". That assumption was WRONG — Pakistani
schools do have campuses, and the owner ordered branches built. Do NOT
drop branch concepts. The Branches module itself comes later; this
section is Hostel only.

### Tables (all school-scoped, `schoolId` on every row)

- `hostel_rooms`: schoolId, name, monthlyFee (integer PKR), createdAt,
  updatedAt. Principal/admin create/edit. Capacity is DERIVED (count of
  beds in the room), never a free number.
- `hostel_beds`: schoolId, roomId, bedNo/label (unique per room),
  status (free/occupied — a denormalised mirror of whether an active
  allotment points at the bed, updated in the same transaction as the
  allotment). One bed belongs to one room.
- `hostel_allotments`: schoolId, studentId, bedId, roomId (denormalised
  from the bed at insert time), fromDate, toDate (NULL while active, set
  on vacate), status (active/vacated).
- **Double-allotment guard, TWO layers:** (1) partial unique indexes —
  at most ONE active allotment per student AND at most ONE active
  allotment per bed (vacated rows never collide); (2) the transaction
  check in `allotStudent` — the bed row is locked FOR UPDATE and the
  active allotment is re-checked inside the transaction. A concurrent
  double-allotment fails (409, Urdu message), never silently overwrites.
  Proven by the real-Postgres smoke (parallel POSTs → one 201, one
  409); pg-mem does not enforce FOR UPDATE (proven in P1), so the unit
  suite pins the sequential rejection only.

### Features

- Rooms + beds CRUD (principal/admin only). A room with beds cannot be
  deleted (409 — delete the beds first); an occupied bed cannot be
  deleted (409 — vacate first).
- Allot a student to a bed (principal/admin only). The student must
  belong to the same school (row-id trap: resolved with the schoolId
  predicate, 404 otherwise) and be active. 409 when the student already
  has an active allotment or the bed is already occupied.
- Vacate (principal/admin only): sets toDate (today in the school's
  timezone — `todayForSchool`) + status vacated, frees the bed, all in
  ONE transaction.
- Vacancy view: per room + whole hostel — total / occupied / free beds.
  Principal/admin full view; teacher read-only; accountant read-only
  (fees only); parent sees ONLY their own linked child's allotment
  (`parentStudents` join — the same pattern as the existing parent
  scoping in `lib/scope.ts`).
- **Hostel fee in billing:** a student with an ACTIVE allotment gets
  the room's monthlyFee added to their monthly bill — AFTER the
  concession (the concession discounts tuition heads only; the hostel
  fee is not discounted), recorded on the bill as
  `fee_bills.hostel_fee_amount` (migration 0003). The existing
  `generateBills` does it and the existing `payBill` (one transaction,
  row locks) collects it on the existing challan/receipt series
  (`allocateChallanNo` / `allocateReceiptNo`) — NO parallel billing
  path, NO new number series, NO hostel waiver (none exists — do not
  invent one). A room-fee change affects FUTURE bills only; bills
  already generated keep their recorded amount. A vacated student gets
  no hostel fee in the next month's bill.
- **Warden:** NO new role enum value. Warden duties are done by
  principal/admin users. (Roles stay: principal | admin | teacher |
  accountant | parent.)

### Hardening (this module's record)

- Role check on EVERY new route, deny-by-default; gates tested with a
  real session per role (principal, teacher, parent, accountant) in
  `scripts/smoke-p0-roles.mjs` (97/97) and at lib level in
  `tests/hostel.test.ts` (11 tests).
- Backup/restore: hostel tables are school-scoped data, so they are in
  the dump whitelist (`BACKUP_TABLES`, FK-safe order rooms → beds →
  allotments) and a restore test proves a dumped allotment restores.
- Migration 0003 (additive only): hostel tables + 2 enums +
  `fee_bills.hostel_fee_amount` + partial unique indexes + FKs (22
  statements). Lazy PGlite upgrade probes `hostel_rooms` and applies
  ONLY the 0003 block; ranges are index-based now (see
  `src/db/migrate-pglite.ts` — tail slices would silently shift when a
  migration is appended). Proof: v5-state dir boot → 0003 applied, data
  intact, second boot no-op; fresh-dir boot applies all four.

### Verification results (23 Dec 2026)

- `npx tsc --noEmit`: clean. `npm run build`: passes (8 hostel routes
  + `/hostel` page).
- `npm test`: **106/106 across 11 files** (79 v5 + 11 hostel + 1 marks
  regression + 15 restore-attack tests from the parallel v7 restore
  hardening lane).
- Real-Postgres smoke `scripts/smoke-saas.mjs`: **125/125** (89 v5 +
  17 V6 hostel + 19 V7 restore-hardening checks from the parallel
  lane).
- P0 role smoke `scripts/smoke-p0-roles.mjs` (fresh PGlite dir):
  **97/97** (79 v5 + 18 hostel).
- **PGlite hang found + fixed during this build (pre-existing v5 bug,
  NOT hostel code):** `saveMark`'s teacher check read via the global
  `getDb()` — a second connection — inside its transaction. On PGlite
  (one connection, one writer) that query blocks forever behind the
  open transaction's write lock, hanging the request and wedging every
  later write until restart; on real Postgres (pool) it worked, which
  is why only PGlite hung. Fix: `getTeacherClassIds` /
  `getParentStudentIds` take an optional client (`DbOrTx` in
  `src/lib/auth.ts`); every `scope.ts` helper threads its `db` argument
  through instead of ignoring it; `saveMark` passes its transaction
  client. Regression test in `tests/role-matrix.test.ts` (teacher
  marking another class's exam → 403; own class works). This bug would
  have hung a live teacher's marks POST on the PGlite deploy.
- **v3 dump signature bug found + fixed during this build (parallel
  lane's code):** `canonicalJson` serialised a `Date` as `{}` (no
  enumerable keys) before `JSON.stringify`, but as its ISO string after
  a round-trip — so EVERY v3 signed dump failed verification and all 11
  restore tests failed. Fix: Dates normalise to ISO strings in
  `canonicalJson` (`src/lib/backup.ts`).
- **Middleware gap found + fixed during this build (parallel lane's
  v7 change):** `/api/backup/restore` became super-admin-only, but the
  middleware still sent it down the school-session branch — every admin
  restore 307'd to /login before the route ever saw it. Fix: an explicit
  admin branch for `/api/backup/restore` in `src/middleware.ts`.
- **Smoke alignment (parallel lane's v7 section):** the §9b/§9c restore
  checks now re-sign mutated dumps (same `resign` helper as the unit
  tests — the server needs the same `SESSION_SECRET` the smoke passes
  via env) and the role check passes `?schoolId=${S1}` to
  `/api/auth/users`, which requires it.

## 15. Branches (v8 — built 23 Dec 2026, owner-ordered)

**Order:** 23 Dec 2026 — "Hostel or branch Bnao ye zarori hai" (build
hostel and branches, this is necessary). Branches is module 2 of 2;
Hostel (v6, §14) is module 1. A branch is a campus of the SAME school
— NOT a separate school (a separate school is a separate `schools`
row, its own login link, its own fee series, its own data).

**Spec override (recorded):** §2 said "NO branches (schools have no
branch/campus concept)". That assumption was WRONG — Pakistani
schools do have campuses, and the owner ordered branches built. The
override was already recorded in §14; this section is the Branches
module itself.

### Tables (all school-scoped, `schoolId` on every row)

- `branches`: schoolId, name, code (short, unique per school —
  `uniqueIndex (schoolId, lower(code))`), address/city optional,
  createdAt. Principal / school-wide admin create/edit. Code is
  generated with `crypto.randomInt` from the unambiguous alphabet
  `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (6 chars, no 0/O/1/I/L); a caller
  may supply a code (2–20 alnum, uppercased, 409 if taken); the code
  NEVER changes on update.
- `branch_id` (nullable) added to `users`, `students`, `staff`,
  `classes`, `fee_bills`. NULL = the school's main/default campus;
  existing rows stay valid (NULL = main campus, not "unknown").
- **Branch-admin:** NOT a new role enum value. A branch-admin is a
  `users` row with role `admin` + `branchId` set. The principal is
  `principal` + `branchId` NULL = all branches. A `principal` with a
  branchId is rejected (400) — the principal is never branch-scoped.

### The takeover rule (Madrasa v13 Nazim lesson — the core security rule)

- **Only the principal may create a branch-admin account or
  activate/deactivate one** — enforced in the SERVICE layer
  (`adminCreateSchoolUser` + `setSchoolUserActive` in
  `src/lib/branches.ts`), not just the UI. A branch-admin may never
  create another branch-admin, escalate anyone to principal, or
  deactivate the principal; each attempt is rejected (403) and the
  DB is unchanged. A branch-admin may activate/deactivate only
  non-principal, non-branch-admin users of their OWN branch
  (e.g. their branch's teacher). A school-wide admin may toggle
  other non-principal users. Self-deactivation is forbidden.
  Tests mirror the Madrasa `nazim-takeover` tests
  (`tests/branches.test.ts`).
- `resetStaffPin` is principal-only and cannot reset another
  principal — no PIN-reset takeover path (pre-existing, verified
  during this build).

### Branch scoping (server-side, in the query — never UI-only)

- A branch-scoped user (branchId set) sees ONLY their branch's rows.
  The principal (branchId NULL) sees ALL branches. Scoping lives in
  `src/lib/scope.ts` (`isBranchScoped` / `isSchoolWide` /
  `isBranchAdmin` / `branchCondition` / branch-aware loaders and
  assert helpers) and is applied by the service layer alongside the
  role predicate, in the same query. A branch filter that lives only
  in a page or a switcher is NOT scoping — Madrasa's Claude v4
  re-review caught exactly that (its branch switcher was ignored by
  students/fees/attendance/hifz/cancels), and this module does not
  repeat it.
- **Row-id trap with the branch predicate:** an id from another
  branch resolves to 404, never data (students, staff, classes,
  bills, exams, attendance, marks, payroll, reports).
- **Students:** `listStudents(db, user, classId?, branchId?)` — the
  branch-scoped user is forced to their own branch; asking for
  another branch is 403 (not an empty list). A new student's branch
  defaults to the CLASS's branch when omitted. `createStudent` /
  `createClass` / `createStaff` force a branch-scoped actor to their
  own branch (explicit other branch → 403).
- **Teachers / parents:** `visibleStudentIds` /
  `visibleClassIds` intersect the role predicate with the branch
  predicate (a branch-scoped teacher sees assigned classes ∩ own
  branch; a branch-scoped parent sees linked children ∩ own branch).
  `visibleStaffIds` added for payroll.
- **Attendance / exams / marks:** `markAttendance` and
  `createAttendanceCode` assert the class is in-branch; `saveMark`
  asserts inside its transaction (PGlite-safe — see §14's hang
  lesson). Exam reads assert the exam's class is in-branch.
- **Payroll:** `loadSchoolStaff` / createStaff /
  markStaffAttendance / giveAdvance / runPayroll / decideLeave /
  requestLeave take the actor and 404 on a branch mismatch.
- **Reports:** `ReportScope.branchId` (null = main campus);
  branch-scoped reports exclude expenses entirely (null, not 0 —
  expenses are school-wide and belong to the principal/admin view).
- **Hostel is NOT branch-scoped by design** (rooms/beds/allotments
  have no branchId — the v8 brief did not list hostel). A hostel
  allotment still requires the student to be in the same school.
  This is a known limitation, not an oversight — flag it if a
  multi-campus school needs hostel-per-branch later.

### Fees (no new money path)

- Challan/receipt series stay **PER SCHOOL** — never restart per
  branch. A bill's branch is its student's branch, recorded on the
  bill row at generation time (`fee_bills.branchId`).
  `payBill` / `generateBills` / `allocateChallanNo` /
  `allocateReceiptNo` are reused exactly; `generateBills` filters
  students by the actor's branch when scoped; `payBill` 404s when a
  branch-scoped actor pays another branch's bill.
- **Moves:** principal / school-wide admin assign a student/staff/
  class to a branch (`POST /api/branches/move`, audit-logged
  `branch_moved`). Moving a class moves its students too (same
  transaction). Moving a student changes FUTURE bills' branch;
  historical bills keep the branch recorded at generation — history
  is never rewritten.
- Delete a branch: 409 while any student/staff/class references it;
  users on it fall back to school-wide (FK SET NULL).

### UI (minimal — API + scoping correctness first)

- `/branches` management page (create / rename / delete / move
  forms; a branch-scoped user sees only their own branch, no write
  forms). Nav entry `شاخیں` (hidden from parents).
- Branch filter dropdown on the students and staff lists (principal
  only; branch user sees only their own branch, no filter).
- Settings page: users table shows branch ("پورا اسکول" or the
  branch name); the create-user form has a branch select (admin +
  branch = branch-admin — principal-only at the route, enforced in
  the service layer).

### Hardening (this module's record)

- Role check on EVERY new route, deny-by-default; gates tested with
  a real session per role in `scripts/smoke-p0-roles.mjs` (branch
  section) and at lib level in `tests/branches.test.ts`.
- Backup/restore: `branches` is school-scoped data, so it is in the
  dump whitelist (`BACKUP_TABLES`, right after `schools` — before
  `users`, whose branchId FK points at it); a restore test proves a
  dumped branch + branchIds restore into a fresh DB.
- Migration 0004 (additive only): branches table + `branch_id` on
  5 tables + FKs + indexes (14 statements). Lazy PGlite upgrade
  probes `branches` and applies ONLY the 0004 block. Proof: v7-state
  dir boot → 0004 applied, data intact, second boot no-op; fresh-dir
  boot applies all five.

### Verification results (23 Dec 2026)

- `npx tsc --noEmit`: clean. `npm run build`: passes (3 branch routes
  + `/branches` page; 69 pages).
- `npm test`: **129/129 across 12 files** (106 v7 + 23 branches).
- Real-Postgres smoke `scripts/smoke-saas.mjs`: **145/145** (125 v7 +
  20 V8: branch CRUD + takeover guards + scoping + branch bills +
  move + backup dump contains the branch row).
- P0 role smoke `scripts/smoke-p0-roles.mjs` (fresh PGlite dir):
  **118/118** (97 v7 + 21 V8).
- **Bug found + fixed during this build (pre-existing v7 code, NOT
  branch code):** `listStudents` early-returned `[]` whenever the
  user's visible class list was empty — even when a student-id
  predicate (not the class predicate) bound the query. A branch-admin
  whose branch had students but NO classes of its own (students in a
  main-campus class, branch forced at enrolment) saw an empty student
  list. Fix: the empty-classIds early return now applies only when
  there is no student predicate (`src/lib/students.ts`). Caught by
  the branches unit tests, not by a live failure.
- **Test-design fixes during this build (not code bugs):**
  `createBranch` returns `{ branchId, code }`, `createStudent` /
  `createClass` return `{ id }` only, `updateBranch` returns
  `{ id }` — the first test draft read `.id` / `.name` / `.branchId`
  off those returns and failed on undefined. Challan/receipt numbers
  are strings (`CH-000001`, `RCP-000001`), not integers. A
  branch-admin creating with `branchId: null` does NOT get 403 — null
  means "default", so the student is forced into their own branch
  (the route converts null → undefined); the 403 is for an explicit
  OTHER branch. Paying a bill AFTER the next month's bills are
  generated fails with "carried" (ledger rule) — pay before
  generating the next month. All documented in
  `tests/branches.test.ts`.
- **Migration proof (v8, local PGlite):** v7-state dir boot → ONLY
  0004 applied (branches table + 5 branch_id columns + 3 indexes),
  school/admin/student/bill intact; second boot no-op; fresh-dir boot
  applies all five migrations. Note: the migration is LAZY — it runs
  on the first DB-touching request (`ensureMigrated`), not on server
  start; a bare `/` / `/login` curl does NOT trigger it.

## 16. v9 — Claude v8 re-review fixes (24 Dec 2026, all 38 issues)

Claude's v8 re-review verdict: "v8 isn't ready for real schools'
money or records yet" — 6 Critical + 9 High + 16 Medium + 7 Low
(full review: `~/workspace/school-os-saas-review/school-os-v8-review.md`).
All 38 were fixed in v9 on the owner's order ("Tm KR do Jo Jo fix
krna hai bad Claude SE review krwa le gay"), then Claude re-reviews.
Four workers in parallel with strict file ownership, merged by a
coordinator. Migrations 0005 + 0006 added (see below). Full suite
200/200 + 8 merge tests before deploy; see
`~/workspace/school-os-saas-review/school-group-a-fixes/APPLIED.md`
for per-issue status, test counts and live verification.

### 16.1 Login + lockout (C1, H3, H4, M13, M14, x-forwarded-for low)

- **C1 — PIN lockout bypassed by parallel requests:** the attempt is
  claimed atomically (increment + return, then set lock) BEFORE
  bcrypt runs, so N parallel wrong PINs cannot all pass the check.
  Behaviour is identical on Postgres and in tests (5th wrong PIN →
  401, 6th → 423); a single-statement CASE would lock at the 4th in
  pg-mem and the 5th in Postgres, so the two-step claim is kept.
  Per-IP reserve/release on `/api/auth/login` (school login: 20
  failures / 15 min — a whole school behind one NAT shares the
  bucket, so the limit is per IP, not per user).
- **H3 — login needs no school link:** login now requires the school
  code `t` in the body, matched to the schoolId
  (`schoolCodeMatchesSchool` in `src/lib/schools.ts`); the login page
  sends `t`. Anyone could previously lock out any user of any school
  by guessing PINs against a bare userId.
- **H4 — PIN reset does not log out sessions:** `setPin` deletes all
  of the user's sessions (all 3 paths); `changeOwnPin` also applies
  the old-PIN lockout. After a PIN change the user's own session dies
  → lands on login at next navigation. Open: `setAdminPassword()`
  does not invalidate admin sessions (follow-up).
- **M13 — interrupted first boot:** `schema_migrations` version table
  + one transaction per migration + per-statement savepoints; legacy
  backfill via old probes + end-markers; 0002 (ALTER TYPE ADD VALUE)
  runs outside a transaction.
- **M14 — setup token:** first-run admin setup requires `SETUP_TOKEN`
  (env, timing-safe). Secure default: env NOT configured → setup
  DENIED 503 naming the var. The setup form has a token field;
  `.env.example` documents it. The owner must set SETUP_TOKEN before
  any fresh-install / disaster-recovery admin setup; the live site
  already has a super-admin, so production setup is unreachable and
  nothing breaks on deploy.
- **Low — x-forwarded-for:** `getTrustedClientIp()` takes the LAST
  value (the one the proxy appended), not the first (client-spoofed).

### 16.2 Money + deletes (C2, C6, C4, C5, H5, H6, M5, money lows)

- **C2 — payments can land on the wrong student:** each bill row has
  its own "Pay" button (`?pay=<id>`); the PayForm shows student name
  + challan + remaining amount; the free ID field is removed.
  Idempotency key per form instance.
- **C6 — payroll re-runs lose/double-deduct advances:** one
  transaction; a re-run reverses the earlier recovery first
  (oldest-first), then applies the new one. A deduction larger than
  owed is REJECTED, not clamped; also rejected if deductions exceed
  salary or are negative/fractional. Audit row `payroll_run` in the
  same transaction. Legacy v8 rows self-heal on re-run.
- **C4 — deleting a student erases bills/payments:** delete is refused
  (409, Urdu, "archive with status 'left'") when the student has any
  bill, payment, advance, payroll, leave, attendance, marks, BISE
  entry or homework submission. Staff delete is refused with
  advances / payroll / leave / staff attendance. FKs in fees.ts /
  staff.ts → RESTRICT (migration 0005, money FKs; 0006, academic FKs).
- **C5 — deleting an empty class corrupts fees:** `deleteClass`
  blocks while fee heads / attendance / exams / timetable / homework /
  lesson plans / papers refer to the class; `fee_heads.class_id`
  set-null → RESTRICT (null means ALL classes). `archiveClass` /
  `unarchiveClass` added; `classes.archived` column (migration 0005).
- **H5 — bill month window:** month must be 01–12 and within **3
  months back / 6 months ahead** of the school's current month
  (per-school timezone). The ahead bound was 1 in the first v9 draft,
  then 3; the real-Postgres smoke proved both too tight (arrears
  needs +2/+3, branch billing needs +5/+6), so the coordinator set 6
  — the tightest bound fitting the app's own flows; the reproduced
  typo (+12 months) is still refused. Owner to confirm the window or
  name another. Audited `voidBillRun` restores carried bills.
- **H6 — no corrections path:** head edit + deactivate/reactivate
  (PATCH `/api/fees/heads/[id]`), bill void (POST
  `/api/fees/bills/[id]/void`), payment reversal (POST
  `/api/fees/payments/[id]/reverse`) — never hard-delete. Reports
  exclude voided bills from billed/collected/outstanding and reversed
  payments from collectedAllTime (`src/lib/reports.ts`).
- **M5 — hostel bed freed on student delete:** the allotment is
  vacated inside the delete transaction (bed freed, `hostel_vacated`
  audit row); a student with a live allotment and no other history
  deletes cleanly.
- **Money lows:** `money.ts` requires a positive integer (fractional
  rupees rejected); `generateBills` earlier-bills query uses
  `.for("update")` + excludes voided bills; pay route idempotencyKey
  (unique per school, retry returns the original) + duplicate txnId
  check (same method only); `validatePhotoData` (data:image/, ≤200 KB)
  in PATCH + createStudent. Partial unique index
  `fee_bills_student_month` WHERE voided_at IS NULL (void-then-
  regenerate works).

### 16.3 Backup / restore / Drive (C3, H7, H8, H9, M6, M9, M10, M11, M12, CSV low)

- **C3 — restore rejects backups over 5 MB:** limit raised to **50
  MB**; dumps are compact JSON; no body-size limit in middleware.ts /
  next.config.ts. Drill: 100 students × 190 days = 19,000 attendance
  rows dumps compact (2,351,876 bytes, ~124 bytes/row) and restores
  with matching counts. Extrapolated 300-student year (57,000 rows)
  ≈ 7.1 MB — above the old 5 MB cap, ~7× under the new 50 MB cap.
  Caveat: pg-mem OOMs above ~25k rows in one restore transaction, so
  the 57k-row end-to-end drill belongs in the real-Postgres smoke run,
  not the pg-mem suite.
- **H7 — restore cannot remove stale rows:** "replace this school"
  mode added (default stays merge; replace deletes this school's rows
  the dump lacks, same transaction; audit rows / fee counters /
  protected columns never destroyed; admin UI checkbox).
- **H8 — bad timetable teacherId breaks restore:** `isTeacherOfSchool()`
  validation in timetable POST + generate;
  `cleanupInvalidTimetableTeacherIds()` runs automatically at the start
  of every `buildSchoolDump` (self-heal, no manual step).
- **H9 — Drive callback unsigned state:** callback requires the
  principal (`requireRole("principal")`); state is HMAC-signed and
  bound to user + school (`signDriveState` / `verifyDriveState`,
  key derived from SESSION_SECRET, purpose
  "school-os-drive-state-v1", payload `{nonce, kind, userId, schoolId?,
  adminUserId?}`). The admin Drive flow uses the same signing
  (kind `"admin"`, bound to the super-admin).
- **M6 — timetable generator:** delete + insert in one transaction;
  teacher IDs validated before any write.
- **M9 — no automatic backups (PLATFORM LIMIT, state plainly):** no
  cron/worker exists on this shared hosting, so true scheduled
  automatic backup is NOT possible and NOT claimed. What exists:
  backup-on-write is NOT hooked (larger design decision); recorded
  manual backups + 7-day staleness nudges (school settings
  BackupSection + admin dashboard) + one-click backup + post-restore
  backup prompt. Daily off-server automation needs a VPS / external
  cron (blocked on the VPS payment).
- **M10 — unsigned legacy dumps:** unsigned v1/v2 dumps are REJECTED
  by default; accepted only with an explicit admin allowLegacy switch;
  signed v1/v2 still verify.
- **M11 — backup signing key:** `getBackupSigningKey()` reads
  `BACKUP_SIGNING_KEY` first, falls back to SESSION_SECRET;
  verification tries BOTH keys (old dumps keep restoring after a new
  key is set). Documented in `.env.example`.
- **M12 — restore as missing school:** admin UI checkbox; the school
  is created with the backup's id, a FRESH login code + trial status;
  users get placeholder PINs.
- **CSV low:** `datasetCsv` prefixes `=` / `+` / `-` / `@` cells with
  `'` (formula-injection neutralisation).

### 16.4 Scoping / leaks / timezone / config (H1, H2, M1–M4, M7, M8, M15, M16, rename low)

- **H1 — any parent can list every student:** the id-cards page uses
  `listStudents(db, user)` — a parent sees linked children only; an
  unlinked parent sees `[]`.
- **H2 — branch admin can download the whole school's backup:**
  `isSchoolWide(user)` gate on backup GET + POST.
- **M1 — branch filters:** BISE list/export, alumni, audit-log
  (actor-based scoping — audit_log has no branchId, so principal rows
  are hidden from branch readers; a branch with no users → `[]`),
  hostel allotments.
- **M2 — homework / lesson plans:** `assertBranchClass` in homework
  routes + lesson-plans; homework GET branch-filters via
  `visibleClassIdsForLists`.
- **M3 — timetable:** `assertTeacherClass` + branch check in
  `timetable/[id]`.
- **M4 — allotments:** `listAllotments` scopes via
  `visibleStudentIds`.
- **M7 — attendance codes:** attempt limit (5 tries / 15 min,
  in-memory bucket keyed userId:classId:date, lockout check BEFORE
  code verification, success clears the bucket); a staff-marked row
  returns `alreadyMarked` and is never overwritten to present.
  Caveat: the bucket is in-memory (resets on restart).
- **M8 — stock concurrency:** conditional atomic updates (library
  available − 1 WHERE available > 0; return WHERE returnedAt IS NULL;
  inventory qty ± n WHERE qty ≥ n for out). Concurrency is pinned, not
  proven under true parallel load.
- **M15 — "today" attendance:** new
  `src/app/api/attendance/today/route.ts` (`todayForSchool`); the
  attendance page fetches it when no `?date=` is given.
- **M16 — school timezone setting:** `setSchoolTimezone` (rejects
  non-IANA) + admin create field + PATCH
  `/api/admin/schools/[id]/timezone` (admin-only) + AdminDashboard
  edit UI.
- **Low — madrasa_os rename:** `.env.example` + `docker-compose.yml`
  renamed `madrasa_os` → `school_os` (grep clean; `school-os-db` /
  user `school`).

### 16.5 Migrations 0005 + 0006

- **0005 (`drizzle/0005_money_deletes.sql`, 22 statements):** money
  FKs → RESTRICT (fee_bills.student_id, fee_payments.bill_id,
  fee_heads.class_id, advances / payroll / leave_requests .staff_id);
  fee_heads.active; fee_bills.voided_at / void_reason;
  fee_payments.idempotency_key (unique per school) + reversed_at /
  reversal_reason; classes.archived; partial unique index
  fee_bills_student_month WHERE voided_at IS NULL.
- **0006 (`drizzle/0006_academic_restrict.sql`, 22 statements):**
  academic FKs → RESTRICT (marks / bise_entries /
  homework_submissions / attendance .student_id; exams / timetable /
  homework / lesson_plans / papers / attendance .class_id;
  staff_attendance.staff_id). Deliberately NOT flipped:
  hostel_allotments.student_id (the M5 vacate-then-delete flow would
  break), attendance_codes.class_id (transient daily codes), school_id
  FKs (whole-school delete), exam/paper internal FKs. The service
  layer refuses first with a clean 409/400; RESTRICT is the backstop.
  The test harness (`src/lib/__tests__/test-db.ts`) skips any chunk
  containing `DO $$` (pg-mem cannot parse DO blocks) — the old
  `startsWith` check missed 0006's first chunk, whose header comment
  precedes the DO block; fixed to `includes`.
- **0000–0006 wiring:** `src/db/migration-sql.ts` regenerated (285
  statements); `src/db/migrate-pglite.ts` wired with per-migration
  counts / starts / legacy probes / `isMigrationComplete` / ranges /
  `ensureMigration` calls. Migration test updated to 7 versions
  (0000–0006).

### 16.6 Open items / decisions (from the owner)

- H5 bill-month window is 3 back / 6 ahead (widened from 1, then 3 —
  the smoke's arrears + branch-billing flows need +6; the +12 typo is
  still refused) — confirm or name another.
- Staff with history cannot be deleted; no staff archive flag — add
  one + UI as a follow-up if wanted.
- SETUP_TOKEN value to set before any fresh install (M14 secure
  default denies setup without it).
- M9 platform limit: no true auto-backup without VPS/cron.
- C3 drill caveat: 57k-row end-to-end drill belongs in the
  real-Postgres smoke, not pg-mem.
- `setAdminPassword` does not invalidate admin sessions (follow-up).
- M8 concurrency pinned, not proven under true parallel load.
- M7 attempt bucket is in-memory (resets on restart).


## 17. v10 — Full English mode + Urdu/English switch (25 Dec 2026, owner-ordered)

Mirrors Madrasa v30. Every page, nav item, form label, button, heading, success/error message, login page, admin panel, parent/student portals and Settings render in English when English mode is on; Urdu mode is byte-identical to v9.

- **Toggle:** `LanguageToggle` in the app shell sidebar footer + mobile top bar, on both login pages (`/login`, `/admin/login`), the admin-setup page and the AdminDashboard header. One tap flips the whole UI.
- **Persistence:** cookie `school_lang` (`en`/`ur`), 1 year, full reload on switch; default Urdu (current behaviour unchanged until flipped).
- **Style follows language:** English = `dir="ltr"`, left-aligned, Latin typography; Urdu = `dir="rtl"`, right-aligned, Urdu typography. Sidebar flips side; content offset flips (`lg:pr-72` Urdu / `lg:pl-72` English). Root layout sets `<html lang dir>` from the cookie server-side; body font switches `font-sans`/`font-urdu`; LTR overrides in `globals.css`.
- **Dictionary:** single i18n dictionary `src/lib/i18n/dict/` — `common`, `nav`, `auth`, `teaching` (174 keys), `ops` (240), `admin` (264); **740 keys total, ur=en, no empty values, merge throws on duplicates**. `t(lang, key, params)` falls back Urdu → key. Lang-aware helpers in `src/lib/format.ts`: `roleUr`, `attendanceUr`, `monthNameUr`, `formatDateUr` (optional `lang` param, default Urdu); `src/lib/audit.ts` `auditActionUr(action, lang)` + `AUDIT_ACTION_EN`; `src/lib/notices.ts` `noticeAudienceUr(audience, lang)`; `src/lib/dates.ts` `formatHijri(dateStr, lang)` (`en-u-ca-islamic` in English mode).
- **Server errors in English mode:** separate table `src/lib/i18n/dict/errors.ts` — **231 keys** (exact server strings, ur=key, en=translation) + `translateApiError.ts` (24 patterns: PIN lockout, admin lockout, IP rate limit, branch actions, paper-bank list, hostel date-field, payroll, timetable, inventory, advance cap, 7 restore templates, fee overpayment, etc.). Client forms show errors via `translateApiError(data.error, lang)`; thrown server errors stay Urdu server-side and are translated at render. WhatsApp message bodies stay Urdu by design.
- **Stays untranslated (data, not UI):** user-entered data (names, school names, notice text, amounts) and Arabic/Quranic content.
- **Tests:** `tests/language-switch.test.ts` — 33 tests: dict completeness both directions + no empties; t() fallback; `normalizeLang`/`htmlAttrsForLang`/cookie name; nav href parity per role; structural scan (no Arabic script in `src/app`/`src/components` tsx outside the allowlist — pinned by `tests/i18n-pending.json`, `[]` at merge); error-table completeness (`tests/i18n-pending-errors.json` `[]`); `translateApiError` exact/pattern/passthrough; format.ts lang helpers. **Full suite 241/241 (208 v9 + 33 new), 19 files.** tsc clean, production build clean in source AND deploy copy.
- **Deploy:** build `01a2ad97-a87b-7208-9156-f2a041790749` (Node 24, 14:25:27Z → 14:26:39Z, "Deployment completed in 1m 9s", 71/71 static pages). Zip `school-os-saas-v10.zip`, 620,498 bytes, secret-scan clean (no 48-hex values, no DEPLOY-NOTES.md, no .env). **Live verified both hosts** (school.autoverses.com + mild-indigo-snail-55.hostingersite.com): `/` → 307 /login, `/login` → 200 (`<html lang="ur" dir="rtl">` + "English" toggle), `/admin/login` → 200, `/student/login` + `/parent/login` → 307 /login (bare path — portals are per-school links, same as v9), `/setup` → 307 /login (admin intact), fake admin login → 401; with `school_lang=en` cookie: `<html lang="en" dir="ltr">`, "Log in" + "اردو" toggle — switch works live, server-side.
- **Notes:** deploy-copy build first hung 14 min on a stale `.next` (rsync'd from source pre-build); fixed with `rm -rf .next` + clean rebuild (~101s) — stale `.next` lesson, same as Madrasa v7. No v9-review fixes in this version (scope undecided — separate version). Shortcut icons/manifest NOT in v10 (fold into v11). No GitHub push (parent handles after owner approval).
- **Open:** live toggle needs the owner's own-device click-through; no independent re-review yet.

## 18. v11 — All 20 v9-review fixes + app icons (25 Dec 2026, owner-ordered "All 20 fix karo")
- **Scope:** all 20 remaining issues from Claude's v9 re-review (9 new + 4 still open + 7 partly fixed) + app icons/manifest (Autoverses logo, mirrors Madrasa v31). Built by 5 workers in parallel (auth, money, restore, scope, misc/backup) + coordinator merge (icons, middleware, i18n keys, full suite, deploy).
- **Criticals:** N1 cross-school lockout (raw OR → `or(isNull, lt)` in all 6 places + schoolId predicate); C1 PIN lockout bypass (over-limit refusal before PIN verify, incl. super-admin; expired-lock stale counter cleared first); N2 second part-payment lost (fresh idempotency key after every success; reuse with different bill/amount → 409); C3 large restore (route 50 MB cap two ways; middleware matcher excludes `api/backup/restore` so Next's 10 MB body cap no longer cuts it — route still enforces super-admin itself, live check without session → 401; id lists chunked at 1,000, inserts batched at 500; 69,920-row drill + 133,000-row route test).
- **Highs:** N3 replace deletes children-first (reverse BACKUP_TABLES); H3 fixed via N1; H4 old-PIN guesses counted in their own committed transaction; H5 void-repair screen added, month-window bounds UNCHANGED (3-back/6-ahead still pending owner confirmation); H6 void/reverse/head-edit screens now call the APIs (principal/admin/accountant, IDs from list rows); H7 merge sweeps re-added live rows via UNIQUE_KEYS map (`rowsSwept`), with a guard that never cascade-deletes live data (conflicting live bill with a live payment fails merge cleanly, points at replace).
- **Mediums:** N4 voided bills show "voided"; N5 BISE edit/delete branch-checked (403); M1 alumni/audit pages branch-filtered; M7 attendance code reserve-before-verify (in-memory bucket — single process; needs a DB counter if ever multi-process); **M9 PARTLY — no true automatic backup on this hosting (no cron), not faked: last-backup tracking + 7-day stale warning + one-click manual backup; VPS/external scheduler still the real answer.**
- **Lows:** N6 error messages no longer name a non-existent "archive the class" control (archive route+screen is a follow-up); N7 backup download is read-only (cleanup kept as a deliberate maintenance action, no screen yet — follow-up); N8 payroll recovery re-derived from ALL rows (self-heals legacy v8 rows); N9 sanitized `DEPLOY-NOTES-v11.md` in the review zip (no secret values; real DEPLOY-NOTES.md never in a zip); L3 closed by the N2 fix.
- **Icons:** same 4 image files as Madrasa v31 (Autoverses 3D metallic #2); manifest name "School OS", theme `#0f766e`; layout metadata wired; all 5 paths in middleware PUBLIC_PATHS.
- **Tests:** full suite **292/292, 25 files** (241 v10 + 51 new). tsc clean, production build clean in source (`ySXf8PGyNAcXZ0moO_HWN`) AND deploy copy (`_b8pC1hluul_WIEFDDu3m`), 71/71 pages.
- **Deploy:** zip `school-os-saas-v11.zip`, 979,412 bytes, 463 files, secret-scan clean. First start-build (16:30:30Z) succeeded and deployed v11; a second start-build run by mistake (uuid `01a2ae0a-2fc9-7204-96da-36cb974cc2f0`) failed, almost certainly contention — same zip, no effect. **Live verified both hosts:** `/` → 307, `/login` → 200 (rtl + English toggle; `school_lang=en` → ltr), `/admin/login` → 200, fake admin login → 401, `/api/backup/restore` without session → 401, all 5 icon paths → 200 without login, favicon byte-identical, icon-192 pixel-identical, login HTML carries manifest + icon links.
- **Open:** M9 (no auto-backup on this hosting); H5 window bounds (owner confirmation pending); N7 cleanup route+button; N6 archive route+screen; M7 in-memory bucket caveat; live toggle + phone-shortcut re-add need the owner's own-device action; no independent re-review yet (owner may send v11 to Claude next); no GitHub push (parent handles after owner approval).

## 19. v12 — C3 close-out: gzip export + photo exclusion (25–26 Dec 2026, owner-ordered "Haan, C3 fix karo")
- **Why:** Claude's v11 re-review (25 Dec) found C3 only PARTLY fixed: backups to 29.6 MB restored fine, but a 52.1 MB backup (~440k attendance rows) exported OK and then FAILED restore on the 50 MB cap — the app could produce a backup it refused to restore. The same review found photos ARE in backups despite the code comment saying they aren't (only pinHash was stripped).
- **Fix (C3 only — H5 bounds and M9 auto-backup untouched):**
  1. **Gzip export + `.json.gz` restore.** `deliverBackup` gzips every backup (download + Drive) as `<filename>.json.gz`; the restore route accepts plain JSON (old backups) and `.json.gz` (new) via `decodeBackupFile` in `src/lib/backup.ts`. A 52 MB JSON backup compresses to ~5–8 MB, so every backup the app exports restores under the 50 MB upload cap — and Drive multipart uploads (5 MB limit) work for far larger schools. The 50 MB cap stays (on the uploaded file, plain or gzipped) plus a new 250 MB decompressed-size guard, so a corrupt or hostile gzip bomb can never make the server parse hundreds of MB of JSON. `RESTORE_MAX_UPLOAD_BYTES`, `RESTORE_MAX_DECOMPRESSED_BYTES`, `BACKUP_WARN_UPLOAD_BYTES` (40 MB) and `BACKUP_WARN_DECOMPRESSED_BYTES` (200 MB) are constants in `src/lib/backup.ts`.
  2. **Warn at download.** The download response carries `X-Backup-Warning` (`size-near-limit` past 40 MB gzipped, `size-very-large` past 200 MB raw) plus `X-Backup-Size-Bytes`, `X-Backup-Uncompressed-Bytes` and `X-Backup-Photos-Excluded`; the Drive JSON response carries the same fields. `BackupSection` shows the warning (new dict keys `settings.backupWarnNearLimit`, `settings.backupWarnVeryLarge`, `settings.backupPhotosExcluded`) and fixes the old download detection (the gzip response went down the Drive-JSON branch, so the download never started).
  3. **Photos excluded — honestly.** `sanitize()` now drops `students.photo_data` from every dump (base64, up to ~200 KB each — a few hundred photos would pass the restore cap alone, and photos are re-uploadable while an unrestorable backup is not recoverable). The exclusion is counted in the signed payload (`photosExcluded: {count, bytes}`), reported in the delivery response, and shown in the UI — never silent. Restores leave photos empty (NULL) until re-uploaded. The old route comment claiming photos were not in the dump is corrected (the code now matches the claim).
  4. **Memory (Hostinger Unlimited, the live plan): 3 GB RAM shared across ALL sites on the plan** (2 CPU cores, 5 Node.js apps; each app is one long-running Node process; a single request is stopped after 120 s — Hostinger's own limits pages). Claude's test server peaked ~1.1 GB during a 52 MB restore, so a restore is the heaviest thing this app does and the 250 MB decompressed guard is a safety valve, not a target: the app's own exports stay ~5–10 MB gzipped for any realistic school. The big test logs heapUsed after export and after restore as the measured evidence (see below).
- **UI:** admin restore file input accepts `.json,.gz`; `onRestoreFile` decompresses `.gz` in the browser (DecompressionStream) when available so the "this file belongs to school…" hint still works — if unavailable the hint hides and the server still restores. `settings.backupSub` / `admin.restoreSub` / `admin.backupFileLabel` now say `.json.gz` + photos excluded.
- **Errors:** 4 new error-table keys (src/lib/i18n/dict/errors.ts, now 238: 219 Arabic + 19 Roman-Urdu): corrupt gzip, over the 250 MB decompressed guard, the `.json.gz` over-cap message, and the decode fallback "could not be opened".
- **Tests:** full suite **305/305, 27 files** (292 baseline + 13 new in `tests/restore-c3-gzip.test.ts` + `tests/restore-c3-gzip-pgmem.test.ts`). The big test (real PGlite): 2,500 students × 190 days = 475,000 attendance rows — plain JSON **51.0 MB** (over the 50 MB cap), gzip **2.61 MB**, restored through the ROUTE handler into a fresh DB (rowsRestored.attendance = 475000, students = 2500), heap after export **273.2 MB** / after restore **548.5 MB** (full-suite run: 273.1 / 574.5 MB), whole flow (seed + export + restore) 85.5 s. The same plain JSON is still refused (400); a small plain-JSON backup still restores (backward compat). Photo exclusion + deliverBackup headers + decode/warning helpers covered by unit tests in the same files. Test-infra notes: pg-mem and PGlite route tests must live in separate files (makeTestDb poisons the getDb singleton); the big test's PGlite DBs live under the project in `.tmp-pglite-c3/` (not os.tmpdir() — /tmp is a 512 MB tmpfs and the run died with "No space left on device" mid-restore); delete that dir after a run, never zip/push it.
- **Deploy:** zip `school-os-saas-v12.zip`, 995,896 bytes, 466 files, secret-scan clean. Single start-build (build uuid `01a2b061-2dac-76d0-9c97-3ed0799b0af8`, Node 24, pending 03:24:48Z → completed 03:26:05Z, ~77 s). **Live verified both hosts:** `/` → 307, `/login` → 200 (rtl + English toggle + manifest link), `/admin/login` → 200, fake admin login → 401, POST `/api/backup/restore` without session → 401, favicon/manifest/icon-192 → 200. Build hiccup: first deploy-copy build hung 21 min in webpack (cold `.next`, environmental); killed, source build passed in 66 s, deploy-copy retry with existing cache passed in 61 s (build id `kupDqg0u2na5p5C7as1pT`). No GitHub push (parent handles after owner approval).
- **Open:** M9 (no auto-backup on this hosting — note: Cron Jobs DO exist on this hosting now, verified in hPanel 25 Dec, so a true auto-backup is possible, but it is a separate item, not this fix); H5 window bounds (owner confirmation pending); a Claude re-review of this fix is the owner's call.

## 20. v13 — Chapter + class filter for the paper generator (26 Dec 2026, owner-ordered "Mery tab Waly KR do sary")
- **Why:** the generator filtered the bank by schoolId + subject ONLY. Chapter was stored on bank questions but never used in generation and never shown in the bank list; questions carried no class at all — a Class 5 paper could pull a Class 6 question. The owner asked for a chapter + class filter (25 Dec, after the how-to answer).
- **Fix (filters only — H5 bounds and M9 auto-backup untouched):**
  1. **Class tag on questions.** `questionBank.classId` (nullable integer FK to `classes.id`, ON DELETE SET NULL; migration 0007, 3 statements, additive). NULL = applies to every class — the backfill for all pre-v13 questions, no data change. Deleting a class un-tags its questions instead of deleting them or blocking. The add-question form gains an optional class select (empty = all classes).
  2. **Chapter filter on generation.** The generate form gains an optional chapter select whose options are the distinct non-empty chapters stored in the school's bank (all subjects — the subject field is free text, so the list cannot be narrowed to one subject server-side). The route filters by subject AND chapter together, so a chapter from another subject yields no questions for this subject — never a wrong-subject question.
  3. **Class filter on generation.** The paper's own `classId` filters the bank: a question is eligible when its `classId` is NULL or equals the paper's class. No extra field on the generate form — the paper's class IS the filter. A teacher may only tag their own class when adding a question (same `assertTeacherClass` rule the generator applies to the paper's class); a class from another school is 404 (row-id trap).
  4. **Short-bank check on the filtered pool.** `available` counts are computed AFTER filtering, so a chapter/class with too few questions errors with the existing "bank short" message instead of silently picking outside the filter. With no chapter given and all questions untagged, the pick is exactly the v12 behaviour (same shuffle/random pick per type, same total-marks sum).
  5. **Bank list shows chapter + class.** `papers.bankItem` gains `{chapterPart}`/`{classPart}` params (always passed, empty when absent — `t()` only replaces passed params); untagged questions show neither. New dict keys `papers.chapterFilter`, `papers.questionClass`, `papers.allChapters`, `papers.allClasses` (ur + en). `ApiForm` gains an optional `emptyLabel` for a select's empty option ("all chapters" / "all classes" instead of "choose").
  6. **Migration note.** `drizzle-kit generate` was NOT used for the 0007 SQL — the meta snapshots stopped at 0004 while 0005/0006 were hand-written, so generate replays all of that drift (drops + re-adds of every 0005/0006 FK, plus already-applied ADD COLUMNs) into 0007. The file carries ONLY the v13 change. The 0007 snapshot it wrote is kept: it is the first snapshot matching the real current schema, so the NEXT generate diffs cleanly. Migrator wired: `MIGRATION_0007_COUNT = 3`, probe = `question_bank.class_id` column, end-marker = `question_bank_class_idx`.
- **Errors:** no new error-table keys — every new `err()` call reuses existing strings ("کلاس نہیں ملی۔", "یہ کلاس آپ کی نہیں ہے۔", the bank-short message).
- **Tests:** 26 new (24 in `tests/papers-filters-v13.test.ts`, pg-mem + mocked auth; 2 in `tests/papers-filters-v13-migrate.test.ts`, real PGlite — separate files because makeTestDb poisons the getDb singleton). Route tests: add-tag NULL/stored/404-unknown/404-other-school/403-teacher-other-class/201-teacher-own-class/403-accountant; chapter Ch6-only / Ch7-only / Ch9-empty-400 / no-chapter-v12 / empty-chapter / no cross-subject leak; class A picks untagged+A / class B picks untagged+B / over-ask 400; combined A+Ch6 / B+Ch6 / A+Ch7 / B+Ch7-400; no-filter baseline totals; dict keys + page wiring by source inspection. Migration tests: fresh boot applies all 8, records all 8, second boot no-op; v12-state DB upgrades (row survives class_id NULL, FK + index exist, SET NULL proven by deleting a class).
- **Deploy:** zip `school-os-saas-v13.zip`, 1,016,639 bytes, 470 files, secret-scan clean. Single start-build (build uuid `01a2b09a-81b1-726e-b828-bb5357b403d2`, Node 24, pending 04:27:25Z → completed 04:28:31Z, ~66 s). **Live verified both hosts:** `/` → 307, `/login` → 200 (rtl + English toggle + manifest link), `/admin/login` → 200, fake admin login → 401, POST `/api/backup/restore` without session → 401, favicon/manifest/icon-192 → 200. Migration 0007 applies lazily on first DB request; the fake-login 401 proves it ran clean against the live DB. No GitHub push (parent handles after owner approval).
- **Open:** H5 window bounds (owner confirmation pending); M9 auto-backup (separate item).

## 21. v14 — C3 close-out round 2: WITH-CODE re-review fixes (26 Dec 2026, owner-ordered "Fix kar do (v14)")
- **Why:** Claude re-reviewed the v12 C3 fix WITH the code (key files pasted as text, 25 Dec ~23:52 EST) and still said PARTLY — with a NEW reproduced bug: the 250 MB decompressed guard was enforced AFTER unpacking (a 1.94 MB upload unpacking to 2,000 MB killed its test process); export could still produce a file restore refuses and record it as a good backup; the restore response said nothing about photos; a Drive failure fell back to download silently; `getValidAccessToken` sat outside the try. Photos on restore-over-live were CONFIRMED correct.
- **Fix (C3 only — H5 bounds and M9 auto-backup untouched):**
  1. **Gzip-bomb guard, enforced during unpack (P0).** `decodeBackupFile` now calls `gunzipSync(buf, { maxOutputLength: maxDecompressedBytes + 1 })` — the library stops the moment the output passes the limit instead of unpacking the whole bomb first. `ERR_BUFFER_TOO_LARGE` maps to the too-large message; any other zlib error (e.g. `Z_DATA_ERROR`) still maps to the corrupt-gzip message. No streaming gunzip is used server-side, so there is nothing else to patch. A 1 GB streaming-gzip bomb against a 1 KB limit is rejected in 4 ms (test).
  2. **Decompressed limit re-sized by measurement: 75 MB (was 250 MB), warning at 60 MB (80%).** The probe (real PGlite, this VM) restored 51.0 / 75.6 / 100.2 MB of JSON: peak RSS 972 / 1175 / 1069 MB, restore 93.7 / 80.7 / 105.8 s. Claude's extrapolation ("67 MB → 1.8 GB, OOM around 100–150 MB") did NOT reproduce — a 100.2 MB restore peaked at 1069 MB RSS. But TIME is the binding constraint: 105.8 s at 100.2 MB is only 14 s under the live 120 s request cap. At 75 MB the worst observed live peak is ≈ 1175 MB + ~250 MB Next.js overhead ≈ 1.43 GB (under the ~1.5 GB budget on the shared 3 GB plan) and the restore took 80.7 s. Urdu error strings + dict keys updated to 75 MB; v12 warning-boundary tests updated to the new thresholds.
  3. **Export never blesses an unrestorable file.** `deliverBackup` returns "cannot-restore" (gzipped past 50 MB or raw JSON past 75 MB): the file is still delivered (it is the only copy of the data) but NOT recorded as a good backup (`recordBackup` skipped), so the last-backup date + 7-day stale warning keep pointing at the last GOOD backup. `BackupSection` shows the new warning in both branches and does not move the "last backup" date for a cannot-restore file. New dict keys `settings.backupWarnCannotRestore` (ur + en).
  4. **Photo note in the restore result.** `restoreBackup` returns `photosExcluded` (from the signed dump payload; `{count: 0, bytes: 0}` for legacy dumps); the restore route returns it, appends the photo note to `note` when count > 0, and carries it in the audit-log detail. Photos STAY excluded from dumps.
  5. **Minors.** Oversize message: an old plain backup over 50 MB can be gzipped by hand and uploaded (contents + signature unchanged). Drive failure is no longer silent: the download response carries `X-Backup-Drive-Failed: 1` (and the UI shows `settings.backupDriveFailed`) when the owner was Drive-connected but the token/upload failed. `getValidAccessToken` moved INSIDE the try in `deliverBackup`, so a token error can no longer kill the whole backup (no Drive copy AND no download).
- **Errors:** 1 changed error-table key (the 50 MB over-cap message — new text with the hand-gzip advice; old key removed) + 1 changed key (250 MB → 75 MB too-large message), ur + en.
- **Tests:** 14 new (3 in `tests/restore-c3-v14.test.ts`, real PGlite — photo note through the route, no-photo-note control, real-guard gzip bomb through the route; 11 in `tests/restore-c3-v14-pgmem.test.ts`, pg-mem — guard messages, 1 GB bomb timing, cannot-restore warnings, deliverBackup not-recording, Drive-failed header, corrupt-token fallback). Full suite **345/345, 31 files** (331 v13 baseline + 14 new; first run 344/345 on a PGlite WASM crash under parallel load, re-run clean with no code change — see v14 APPLIED.md). tsc clean, production build clean in source AND deploy copy, 140 routes (40 pages + 100 API routes).
- **Deploy:** zip `school-os-saas-v14.zip`, 1,025,766 bytes, 471 files, secret-scan clean. Single start-build (build uuid `01a2b0dc-4bf2-7312-af7f-7bebe94eabfe`, Node 24, pending 05:39:17Z → completed 05:40:26Z, ~69 s). **Live verified both hosts:** `/` → 307, `/login` → 200, `/admin/login` → 200, fake admin login → 401, POST `/api/backup/restore` without session → 401, favicon/manifest.json/icon-192 → 200. No migration in v14 (no schema change); the live DB was not wiped. No GitHub push (parent handles after owner approval).
- **Open:** M9 (no auto-backup on this hosting); H5 window bounds (owner confirmation pending); live throwaway-school backup/restore round trip (needs a live admin session); the admin's browser-side hint decompression (DecompressionStream, no output cap — a hostile 50 MB .gz could freeze the admin's own tab; server-side harmless); a restore still freezes other schools' logins while it runs and can commit after the client disconnects (needs a background job — not fixable in this round on shared hosting).
