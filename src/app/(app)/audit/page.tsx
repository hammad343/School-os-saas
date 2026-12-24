/**
 * /audit — Audit log: who did what, when (P2; table from migration
 * 0001). Fee payments, bill generation, marks entry, user creation /
 * PIN resets + changes, school status changes. Append-only — the page
 * only reads. Principal / admin only.
 */
import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { getDb } from "@/db";
import { AUDIT_ACTIONS, AUDIT_ACTION_UR, listAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

type SearchParams = Promise<{ action?: string }>;

export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireRole("principal", "admin");
  const params = await searchParams;
  const action =
    params.action && (AUDIT_ACTIONS as readonly string[]).includes(params.action) ? params.action : undefined;
  const rows = await listAuditLog(getDb(), user.schoolId, { action, limit: 200 });

  return (
    <div className="space-y-6">
      <header>
        <h1 className="page-title">آڈٹ لاگ</h1>
        <p className="page-sub">
          کس نے کیا کیا، کب — فیس ادائیگیاں، بل بنانا، نمبر درج کرنا، صارف بنانا / PIN ری سیٹ، اسکول کی حیثیت کی
          تبدیلیاں۔ یہ ریکارڈ کبھی بدلا یا مٹایا نہیں جا سکتا۔
        </p>
      </header>

      <div className="flex gap-2 flex-wrap">
        <Link href="/audit" className={`btn btn-sm ${!action ? "btn-primary" : "btn-outline"}`}>
          سب
        </Link>
        {AUDIT_ACTIONS.map((a) => (
          <Link
            key={a}
            href={`/audit?action=${a}`}
            className={`btn btn-sm ${action === a ? "btn-primary" : "btn-outline"}`}
          >
            {AUDIT_ACTION_UR[a]}
          </Link>
        ))}
      </div>

      {rows.length === 0 && <p className="card text-slate-600">ابھی کوئی آڈٹ ریکارڈ نہیں۔</p>}
      {rows.length > 0 && (
        <section className="tbl-wrap">
          <table className="tbl min-w-[720px]">
            <thead>
              <tr className="bg-slate-50">
                <th className="px-3 py-2">تاریخ / وقت</th>
                <th className="px-3 py-2">عمل</th>
                <th className="px-3 py-2">تفصیل</th>
                <th className="px-3 py-2">وجہ</th>
                <th className="px-3 py-2">کس نے</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b last:border-0 align-top">
                  <td className="px-3 py-2 whitespace-nowrap" dir="ltr">
                    {r.createdAt.toISOString().slice(0, 10)} {r.createdAt.toISOString().slice(11, 16)}
                  </td>
                  <td className="px-3 py-2">
                    <span className="badge badge-slate">{r.actionUr}</span>
                  </td>
                  <td className="px-3 py-2">{r.detail}</td>
                  <td className="px-3 py-2">{r.reason ?? "—"}</td>
                  <td className="px-3 py-2">
                    {r.actorName} <span className="text-slate-500 text-sm">({r.actorRole})</span>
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
