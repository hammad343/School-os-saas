import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { schools, users } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { roleUr } from "@/lib/format";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../forms";
import { BackupSection } from "./BackupSection";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const [school] = await db.select().from(schools).where(eq(schools.id, user.schoolId)).limit(1);
  const schoolUsers = await db
    .select()
    .from(users)
    .where(eq(users.schoolId, user.schoolId))
    .orderBy(asc(users.name));
  const allBranches = await (await import("@/lib/branches")).listBranches(db, user.schoolId);
  const branchName = new Map(allBranches.map((b) => [b.id, `${b.name} (${b.code})`]));

  const lang = await getLang();
  const t = getT(lang);
  const statusLabel: Record<string, string> = {
    trial: t("admin.statusTrial"),
    active: t("admin.statusActive"),
    suspended: t("admin.statusSuspended"),
    expired: t("admin.statusExpired"),
  };

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("settings.title")}</h1>
      <div className="card space-y-1">
        <p className="text-lg font-bold">{school?.name ?? "—"}</p>
        <p className="text-sm">{t("settings.city")} {school?.city || "—"}</p>
        <p className="text-sm">{t("settings.phone")} {school?.phone || "—"}</p>
        <p className="text-sm">{t("settings.email")} {school?.email || "—"}</p>
        <p className="text-sm">{t("settings.status")} {school?.status ? (statusLabel[school.status] ?? school.status) : "—"}</p>
        <p className="text-sm">{t("settings.trialEnds")} {school?.trialEndsAt ? school.trialEndsAt.toISOString().slice(0, 10) : "—"}</p>
        <p className="text-sm">{t("settings.loginLink")} <span dir="ltr" className="break-all">{school ? `https://school.autoverses.com/login?t=${school.code}` : "—"}</span></p>
      </div>

      {(user.role === "principal") && (
        <ApiForm
          title={t("settings.renameSchool")}
          action="/api/settings"
          method="POST"
          submitLabel={t("settings.renameSubmit")}
          fields={[{ name: "name", label: t("settings.newName"), required: true }]}
        />
      )}

      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("settings.usersTitle")}</h2>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-end">
              <th className="py-2">{t("settings.thName")}</th>
              <th className="py-2">{t("settings.thRole")}</th>
              <th className="py-2">{t("settings.thBranch")}</th>
              <th className="py-2">{t("settings.thStatus")}</th>
            </tr>
          </thead>
          <tbody>
            {schoolUsers.map((u) => (
              <tr key={u.id} className="border-b last:border-0">
                <td className="py-2 font-semibold">{u.name}</td>
                <td className="py-2">{roleUr(u.role, lang)}{u.role === "admin" && u.branchId !== null ? t("settings.branchAdminSuffix") : ""}</td>
                <td className="py-2">{u.branchId !== null && u.branchId !== undefined ? (branchName.get(u.branchId) ?? `#${u.branchId}`) : t("settings.wholeSchool")}</td>
                <td className="py-2">{u.isActive ? t("settings.active") : t("settings.inactive")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title={t("settings.createUserTitle")}
          action="/api/settings/users"
          submitLabel={t("settings.createUserSubmit")}
          fields={[
            { name: "name", label: t("settings.fieldName"), required: true },
            { name: "role", label: t("settings.fieldRole"), type: "select", required: true, options: [
              { value: "admin", label: roleUr("admin", lang) },
              { value: "teacher", label: roleUr("teacher", lang) },
              { value: "accountant", label: roleUr("accountant", lang) },
              { value: "parent", label: roleUr("parent", lang) },
            ] },
            { name: "branchId", label: t("settings.fieldBranch"), type: "select", options: allBranches.map((b) => ({ value: String(b.id), label: `${b.name} (${b.code})` })) },
            { name: "username", label: t("settings.fieldUsername") },
            { name: "pin", label: t("settings.fieldPin"), required: true },
          ]}
        />
      )}

      <ApiForm
        title={t("settings.changePinTitle")}
        action="/api/settings/pin"
        submitLabel={t("settings.changePinSubmit")}
        fields={[
          { name: "oldPin", label: t("settings.oldPin"), required: true },
          { name: "newPin", label: t("settings.newPin"), required: true },
        ]}
      />

      {(user.role === "principal" || user.role === "admin") && <BackupSection />}
    </div>
  );
}
