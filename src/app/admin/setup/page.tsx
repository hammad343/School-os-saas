import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { ensureMigrated } from "@/db/migrate-pglite";
import { adminUsers } from "@/db/schema";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import LanguageToggle from "@/lib/i18n/LanguageToggle";
import AdminSetupForm from "./SetupForm";

// Never prerender at build time: this page checks the live DB (is there
// an admin yet?) — there is no database during `next build`.
export const dynamic = "force-dynamic";

/**
 * /admin/setup — SAAS DEPLOY ONLY (not in the SaaS source repo).
 *
 * First super-admin account, created by Naeem himself in the browser.
 * Needed because this deploy runs on PGlite (no Postgres DATABASE_URL),
 * and `scripts/create-admin.mjs` only works against Postgres — there is
 * no shell on Hostinger shared hosting to run it against the live DB.
 * The page self-disables the moment ANY admin exists (redirect to
 * /admin/login), and the API route refuses again server-side. The PIN is
 * Naeem's own, hashed with bcrypt before storage, never logged.
 */
export default async function AdminSetupPage() {
  await ensureMigrated();
  const db = getDb();
  const existing = await db.select({ id: adminUsers.id }).from(adminUsers).limit(1);
  if (existing.length > 0) redirect("/admin/login");

  const lang = await getLang();
  const t = getT(lang);

  return (
    <main className="max-w-md mx-auto p-6">
      <div className="mb-2 flex justify-end">
        <LanguageToggle />
      </div>
      <h1 className="text-3xl font-bold mb-2">{t("setup.title")}</h1>
      <p className="text-stone-600 mb-6">{t("setup.sub")}</p>
      <AdminSetupForm />
      <p className="text-center mt-4">
        <a href="/admin/login" className="text-teal-800 underline font-semibold text-sm">
          {t("setup.haveAccount")}
        </a>
      </p>
    </main>
  );
}
