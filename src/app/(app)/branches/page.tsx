import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { listBranches } from "@/lib/branches";
import { ApiForm } from "../forms";

/**
 * Branches page (spec §15): the school's campuses. Principal /
 * school-wide admin create/edit/delete; a branch-scoped user sees
 * ONLY their own branch here (the list below is already scoped).
 * A branch is a campus of the SAME school — not a separate school
 * (separate schools have their own login link + fee series).
 * Moves (student/staff/class → branch) live on this page too, via
 * /api/branches/move.
 */
export default async function BranchesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const all = await listBranches(db, user.schoolId);
  const branches = user.branchId !== null && user.branchId !== undefined ? all.filter((b) => b.id === user.branchId) : all;
  const canWrite = user.role === "principal" || (user.role === "admin" && (user.branchId === null || user.branchId === undefined));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("branches.title")}</h1>
      <p className="text-sm text-slate-600">
        {t("branches.intro")}
      </p>
      {branches.length === 0 ? (
        <p className="text-slate-500">{t("branches.noBranches")}</p>
      ) : (
        branches.map((b) => (
          <div key={b.id} className="card space-y-2">
            <h2 className="text-lg font-bold">
              {b.name} <span className="text-sm font-normal text-slate-500" dir="ltr">({b.code})</span>
            </h2>
            <p className="text-sm text-slate-600">
              {b.city ? `${b.city} — ` : ""}
              {b.address ?? ""}
            </p>
            <p className="text-sm">
              {t("branches.counts", { students: b.studentCount, staff: b.staffCount, classes: b.classCount, users: b.userCount })}
            </p>
            {canWrite && (
              <div className="flex flex-wrap gap-2">
                <ApiForm
                  action={`/api/branches/${b.id}`}
                  method="PATCH"
                  fields={[
                    { name: "name", label: t("branches.colName"), required: true },
                    { name: "city", label: t("branches.city") },
                    { name: "address", label: t("branches.address") },
                  ]}
                  submitLabel={t("branches.rename")}
                />
                <ApiForm
                  action={`/api/branches/${b.id}`}
                  method="DELETE"
                  fields={[]}
                  submitLabel={t("branches.removeBranch")}
                  confirmLabel={t("branches.confirmRemove")}
                />
              </div>
            )}
          </div>
        ))
      )}

      {canWrite && (
        <ApiForm
          title={t("branches.newBranch")}
          action="/api/branches"
          submitLabel={t("branches.createBranch")}
          fields={[
            { name: "name", label: t("branches.branchName"), required: true },
            { name: "city", label: t("branches.city") },
            { name: "address", label: t("branches.address") },
            { name: "code", label: t("branches.codeHint") },
          ]}
        />
      )}
      {canWrite && (
        <ApiForm
          title={t("branches.moveTitle")}
          action="/api/branches/move"
          submitLabel={t("branches.move")}
          fields={[
            { name: "kind", label: t("branches.moveKind"), required: true },
            { name: "id", label: "ID", type: "number", required: true },
            { name: "branchId", label: t("branches.moveBranchId") },
          ]}
        />
      )}
      <p className="text-sm text-slate-500">
        {t("branches.adminNote")}
      </p>
    </div>
  );
}
