import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { eq } from "drizzle-orm";
import { classes } from "@/db/schema";
import { listStudents } from "@/lib/students";
import { formatDateUr } from "@/lib/format";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../forms";

export default async function StudentsPage({ searchParams }: { searchParams: Promise<{ classId?: string; branchId?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const sp = await searchParams;
  const classId = sp.classId ? Number(sp.classId) : undefined;
  // Branch filter (spec §15): the principal filters by branch; a
  // branch-scoped user sees only their own branch (no filter shown).
  // "" = all branches, "main" = main campus only, N = branch id N.
  const branchIdRaw = sp.branchId;
  const branchId =
    branchIdRaw === undefined || branchIdRaw === ""
      ? undefined
      : branchIdRaw === "main"
        ? null
        : Number(branchIdRaw);
  const [allClasses, allBranches, students] = await Promise.all([
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
    (await import("@/lib/branches")).listBranches(db, user.schoolId),
    listStudents(db, user, classId && Number.isInteger(classId) ? classId : undefined, branchId),
  ]);
  const classOptions = allClasses.map((c) => ({ value: String(c.id), label: `${c.name} ${c.section}`.trim() }));
  const branchOptions = allBranches.map((b) => ({ value: String(b.id), label: `${b.name} (${b.code})` }));
  const showBranchFilter = (user.branchId === null || user.branchId === undefined) && allBranches.length > 0;

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("students.title")}</h1>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("students.class")}</span>
          <select name="classId" defaultValue={classId ? String(classId) : ""} className="field">
            <option value="">{t("students.allClasses")}</option>
            {classOptions.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        {showBranchFilter && (
          <label className="block">
            <span className="mb-1 block text-sm font-semibold">{t("students.branch")}</span>
            <select name="branchId" defaultValue={branchId === undefined ? "" : branchId === null ? "main" : String(branchId)} className="field">
              <option value="">{t("students.allBranches")}</option>
              <option value="main">{t("students.mainCampus")}</option>
              {branchOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
        )}
        <button type="submit" className="btn btn-secondary">{t("students.show")}</button>
        <a href="/students/classes" className="btn btn-secondary">{t("students.manageClasses")}</a>
      </form>

      <div className="card overflow-x-auto">
        {students.length === 0 ? (
          <p className="text-slate-500">{t("students.empty")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("students.name")}</th>
                <th className="py-2">{t("students.rollNo")}</th>
                <th className="py-2">{t("students.guardian")}</th>
                <th className="py-2">{t("students.admission")}</th>
                <th className="py-2">{t("students.status")}</th>
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2"><a href={`/students/${s.id}`} className="link font-semibold">{s.name}</a></td>
                  <td className="py-2">{s.rollNo || "—"}</td>
                  <td className="py-2">{s.guardianName || "—"}</td>
                  <td className="py-2">{formatDateUr(s.admissionDate, lang)}</td>
                  <td className="py-2">{s.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title={t("students.addTitle")}
          action="/api/students"
          submitLabel={t("students.addSubmit")}
          fields={[
            { name: "name", label: t("students.name"), required: true },
            { name: "classId", label: t("students.class"), type: "select", required: true, options: classOptions },
            { name: "rollNo", label: t("students.rollNo") },
            { name: "guardianName", label: t("students.guardianName") },
            { name: "guardianPhone", label: t("students.guardianPhone") },
            { name: "bForm", label: t("students.bFormNo") },
            { name: "dob", label: t("students.dob"), type: "date" },
            { name: "address", label: t("students.address") },
            { name: "admissionDate", label: t("students.admissionDate"), type: "date", required: true },
            { name: "concessionPercent", label: t("students.concessionPercent"), type: "number" },
            { name: "concessionFixed", label: t("students.concessionFixed"), type: "number" },
          ]}
        />
      )}
      <p className="text-sm text-slate-500">{t("students.classNote")}</p>
    </div>
  );
}
