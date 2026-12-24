import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { schools } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { roleUr } from "@/lib/format";
import AppShell from "./AppShell";
import { appNav } from "./nav";

export const dynamic = "force-dynamic";

/** App shell: sidebar navigation for every module page under (app). */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const db = getDb();
  const [school] = await db.select().from(schools).where(eq(schools.id, user.schoolId)).limit(1);
  const settingsLabel =
    user.role === "principal" || user.role === "admin" ? "ترتیبات" : "ترتیبات / PIN";

  return (
    <AppShell
      nav={appNav(user.role, settingsLabel)}
      userName={user.name}
      roleUr={roleUr(user.role)}
      schoolName={school?.name ?? "اسکول OS"}
    >
      {children}
    </AppShell>
  );
}
