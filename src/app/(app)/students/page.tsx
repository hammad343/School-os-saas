import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { eq } from "drizzle-orm";
import { classes } from "@/db/schema";
import { listStudents } from "@/lib/students";
import { formatDateUr } from "@/lib/format";
import { ApiForm } from "../forms";

export default async function StudentsPage({ searchParams }: { searchParams: Promise<{ classId?: string; branchId?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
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
      <h1 className="page-title">طلبہ</h1>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">کلاس</span>
          <select name="classId" defaultValue={classId ? String(classId) : ""} className="field">
            <option value="">تمام کلاسیں</option>
            {classOptions.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
        {showBranchFilter && (
          <label className="block">
            <span className="mb-1 block text-sm font-semibold">شاخ</span>
            <select name="branchId" defaultValue={branchId === undefined ? "" : branchId === null ? "main" : String(branchId)} className="field">
              <option value="">تمام شاخیں</option>
              <option value="main">مرکزی کیمپس</option>
              {branchOptions.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </label>
        )}
        <button type="submit" className="btn btn-secondary">دکھائیں</button>
        <a href="/students/classes" className="btn btn-secondary">کلاسیں بنائیں / دیکھیں</a>
      </form>

      <div className="card overflow-x-auto">
        {students.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی طالب علم نہیں ہے — نیچے سے پہلا طالب علم شامل کریں۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">نام</th>
                <th className="py-2">رول نمبر</th>
                <th className="py-2">سرپرست</th>
                <th className="py-2">داخلہ</th>
                <th className="py-2">حالت</th>
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2"><a href={`/students/${s.id}`} className="link font-semibold">{s.name}</a></td>
                  <td className="py-2">{s.rollNo || "—"}</td>
                  <td className="py-2">{s.guardianName || "—"}</td>
                  <td className="py-2">{formatDateUr(s.admissionDate)}</td>
                  <td className="py-2">{s.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نیا طالب علم شامل کریں"
          action="/api/students"
          submitLabel="طالب علم شامل کریں"
          fields={[
            { name: "name", label: "نام", required: true },
            { name: "classId", label: "کلاس", type: "select", required: true, options: classOptions },
            { name: "rollNo", label: "رول نمبر" },
            { name: "guardianName", label: "سرپرست کا نام" },
            { name: "guardianPhone", label: "سرپرست کا فون" },
            { name: "bForm", label: "B-Form نمبر" },
            { name: "dob", label: "تاریخ پیدائش", type: "date" },
            { name: "address", label: "پتہ" },
            { name: "admissionDate", label: "داخلہ کی تاریخ", type: "date", required: true },
            { name: "concessionPercent", label: "رعایت %", type: "number" },
            { name: "concessionFixed", label: "رعایت (روپے)", type: "number" },
          ]}
        />
      )}
      <p className="text-sm text-slate-500">کلاس بنانا صرف اس صفحے سے ہوتا ہے — کلاسیں /students/classes پر بنتی ہیں۔</p>
    </div>
  );
}
