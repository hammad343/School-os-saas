# School OS SaaS

Multi-tenant school management for Pakistani low-fee schools — students,
admissions, attendance (+ 6-digit codes), fees (heads / bills / challan /
defaulters), exams (+ report card, merit list), BISE (+ export), timetable
(+ generator), staff / payroll (+ advances, leave), parents, notices,
homework, lesson plans, library, inventory, transport, papers (+ question
bank), expenses, ID cards, alumni, enquiries, reports, settings / backup.
**Urdu-first, RTL.** Target price: Rs 1,000–2,000/month.

> **Status: build in progress (21 Dec 2026).** Source is the SaaS app;
> the deploy copy lives in `~/workspace/school-os-saas-hostinger/`
> (PGlite-backed, Hostinger). See `SAAS-SPEC.md` (§1–§13) — it governs
> everything — and `~/workspace/school-os-saas-hostinger/DEPLOY-NOTES.md`
> for the live deploy.

## The rules that matter

- **No public signup.** Schools are created by the super-admin only
  (`/admin`); each school gets a per-school login link `/login?t=<code>`.
- **The app starts EMPTY** — no default classes, no seeded data.
- **Money is integer PKR**, via `src/lib/math.ts` only.
- **Tenant isolation is server-side**: every id lookup is scoped by
  `schoolId` — a wrong-school id is a 404, never a leak.
- **Admin sees counts/status only** — never a school's data.
- **No PIN is ever set by the agent** — the super-admin / principal
  chooses it.
- **Honest limits, in-app**: no live GPS, no payment gateway, papers
  come from the question bank (no AI-generated questions), no public
  admission link.

## Run locally

```sh
npm install
npm test          # vitest (pg-mem harness, no Postgres needed)
npx tsc --noEmit
npm run build
npm run dev       # needs DATABASE_URL (Postgres)
```

## Deploy

The deploy copy (`~/workspace/school-os-saas-hostinger/`) is the source
plus PGlite deploy-only diffs (see its `DEPLOY-NOTES.md`). Never edit the
live site by hand — change the source, re-copy, re-deploy.
