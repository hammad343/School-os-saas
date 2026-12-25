/**
 * /audit — Audit log: who did what, when (P2; table from migration
 * 0001). Fee payments, bill generation, marks entry, user creation /
 * PIN resets + changes, school status changes. Append-only — the page
 * only reads. Principal / admin only.
 */
import Link from "next/link";
import { and, eq } from "drizzle-orm";
import { requireRole } from "@/lib/auth";
import { getDb } from "@/db";
import { users } from "@/db/schema";
import { AUDIT_ACTIONS, auditActionUr, listAuditLog, type AuditRow } from "@/lib/audit";
import { isBranchScoped } from "@/lib/scope";
import { roleUr } from "@/lib/format";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ action?: string }>;

export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("principal", "admin");
  const params = await searchParams;
  const action =
    params.action && (AUDIT_ACTIONS as readonly string[]).includes(params.action) ? params.action : undefined;
  // M1 (v11): the audit log carries no branchId — branch scope is by
  // actor, same as /api/audit-log: a branch-scoped reader sees only
  // rows written by users of their own branch (the old page passed no
  // filter, so a branch admin saw whole-school entries). A branch with
  // no users has no rows by definition — an empty IN (...) list is
  // never issued.
  const db = getDb();
  let rows: AuditRow[];
  if (isBranchScoped(user)) {
    const branchUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.schoolId, user.schoolId), eq(users.branchId, user.branchId as number)));
    const actorUserIds = branchUsers.map((u) => u.id);
    rows =
      actorUserIds.length === 0
        ? []
        : await listAuditLog(db, user.schoolId, { action, limit: 200, actorUserIds });
  } else {
    rows = await listAuditLog(db, user.schoolId, { action, limit: 200 });
  }

  const lang = await getLang();
  const t = getT(lang);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="page-title">{t("audit.title")}</h1>
        <p className="page-sub">{t("audit.sub")}</p>
      </header>

      <div className="flex gap-2 flex-wrap">
        <Link href="/audit" className={`btn btn-sm ${!action ? "btn-primary" : "btn-outline"}`}>
          {t("audit.all")}
        </Link>
        {AUDIT_ACTIONS.map((a) => (
          <Link
            key={a}
            href={`/audit?action=${a}`}
            className={`btn btn-sm ${action === a ? "btn-primary" : "btn-outline"}`}
          >
            {auditActionUr(a, lang)}
          </Link>
        ))}
      </div>

      {rows.length === 0 && <p className="card text-slate-600">{t("audit.empty")}</p>}
      {rows.length > 0 && (
        <section className="tbl-wrap">
          <table className="tbl min-w-[720px]">
            <thead>
              <tr className="bg-slate-50">
                <th className="px-3 py-2">{t("audit.thDateTime")}</th>
                <th className="px-3 py-2">{t("audit.thAction")}</th>
                <th className="px-3 py-2">{t("audit.thDetail")}</th>
                <th className="px-3 py-2">{t("audit.thReason")}</th>
                <th className="px-3 py-2">{t("audit.thActor")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b last:border-0 align-top">
                  <td className="px-3 py-2 whitespace-nowrap" dir="ltr">
                    {r.createdAt.toISOString().slice(0, 10)} {r.createdAt.toISOString().slice(11, 16)}
                  </td>
                  <td className="px-3 py-2">
                    <span className="badge badge-slate">{auditActionUr(r.action, lang)}</span>
                  </td>
                  <td className="px-3 py-2">{r.detail}</td>
                  <td className="px-3 py-2">{r.reason ?? "—"}</td>
                  <td className="px-3 py-2">
                    {r.actorName} <span className="text-slate-500 text-sm">({roleUr(r.actorRole, lang)})</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
