import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { schools } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { roleUr } from "@/lib/format";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import AppShell from "./AppShell";
import { appNav } from "./nav";

export const dynamic = "force-dynamic";

/** App shell: sidebar navigation for every module page under (app). */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const db = getDb();
  const [school] = await db.select().from(schools).where(eq(schools.id, user.schoolId)).limit(1);
  // School v10: the settings label is translated here, in one place.
  const lang = await getLang();
  const t = getT(lang);
  const settingsLabel =
    user.role === "principal" || user.role === "admin"
      ? t("nav.settings")
      : t("nav.settingsPin");

  return (
    <AppShell
      nav={appNav(user.role, settingsLabel, lang)}
      userName={user.name}
      roleUr={roleUr(user.role, lang)}
      schoolName={school?.name ?? t("auth.appName")}
    >
      {children}
    </AppShell>
  );
}
