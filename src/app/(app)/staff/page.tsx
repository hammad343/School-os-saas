import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { and, asc, eq, sql } from "drizzle-orm";
import { staff } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { ApiForm } from "../forms";
import { branchCondition } from "@/lib/scope";

export default async function StaffPage({ searchParams }: { searchParams: Promise<{ branchId?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: staff records (incl. salaries) are principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const sp = await searchParams;
  // Branch filter (spec §15): the principal filters by branch; a
  // branch-scoped user sees only their own branch (no filter shown).
  const branchIdRaw = sp.branchId;
  const branchId =
    branchIdRaw === undefined || branchIdRaw === ""
      ? undefined
      : branchIdRaw === "main"
        ? null
        : Number(branchIdRaw);
  const conditions = [eq(staff.schoolId, user.schoolId)];
  const bc = branchCondition(user, staff.branchId);
  if (bc) conditions.push(bc);
  else if (branchId !== undefined) {
    if (branchId === null) conditions.push(sql`(${staff.branchId} IS NULL)`);
    else conditions.push(eq(staff.branchId, branchId));
  }
  const [rows, allBranches] = await Promise.all([
    db.select().from(staff).where(and(...conditions)).orderBy(asc(staff.name)),
    (await import("@/lib/branches")).listBranches(db, user.schoolId),
  ]);
  const showBranchFilter = (user.branchId === null || user.branchId === undefined) && allBranches.length > 0;

  return (
    <div className="space-y-4">
      <h1 className="page-title">عملہ</h1>
      {showBranchFilter && (
        <form method="get" className="card flex flex-wrap items-end gap-3">
          <label className="block">
            <span className="mb-1 block text-sm font-semibold">شاخ</span>
            <select name="branchId" defaultValue={branchId === undefined ? "" : branchId === null ? "main" : String(branchId)} className="field">
              <option value="">تمام شاخیں</option>
              <option value="main">مرکزی کیمپس</option>
              {allBranches.map((b) => (
                <option key={b.id} value={String(b.id)}>{b.name} ({b.code})</option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-secondary">دکھائیں</button>
        </form>
      )}
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی عملہ نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">نام</th>
                <th className="py-2">عہدہ</th>
                <th className="py-2">تنخواہ</th>
                <th className="py-2">فون</th>
                <th className="py-2">شمولیت</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2"><a href={`/payroll/${s.id}`} className="link font-semibold">{s.name}</a></td>
                  <td className="py-2">{s.jobTitle}</td>
                  <td className="py-2">{formatRs(s.salary)}</td>
                  <td className="py-2" dir="ltr">{s.phone || "—"}</td>
                  <td className="py-2">{s.joiningDate ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نیا عملہ شامل کریں"
          action="/api/staff"
          submitLabel="عملہ شامل کریں"
          fields={[
            { name: "name", label: "نام", required: true },
            { name: "jobTitle", label: "عہدہ", required: true },
            { name: "salary", label: "ماہانہ تنخواہ (روپے)", type: "number", required: true },
            { name: "phone", label: "فون" },
            { name: "joiningDate", label: "شمولیت کی تاریخ", type: "date" },
          ]}
        />
      )}
    </div>
  );
}
