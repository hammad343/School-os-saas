import { redirect } from "next/navigation";

/**
 * /setup — RETIRED (Worker 5, SaaS). The single-school first-run setup no
 * longer exists as a public path in the SaaS app: one school being set up
 * must not open or close setup for another (spec §3). New schools were
 * briefly registered at /signup → POST /api/schools/signup; public
 * self-signup is now closed too (SaaS v2 — only the super-admin creates
 * schools, at /admin → POST /api/admin/schools). The engine underneath
 * is unchanged — `runFirstSetup` / `setupSchool` / `createSchool` in
 * src/lib/setup.ts are kept, not deleted; only this public entry point is
 * closed. Any visit here goes to /login.
 */
export default function SetupPage() {
  redirect("/login");
}
