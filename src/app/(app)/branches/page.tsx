import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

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
  const db = getDb();
  const all = await listBranches(db, user.schoolId);
  const branches = user.branchId !== null && user.branchId !== undefined ? all.filter((b) => b.id === user.branchId) : all;
  const canWrite = user.role === "principal" || (user.role === "admin" && (user.branchId === null || user.branchId === undefined));

  return (
    <div className="space-y-4">
      <h1 className="page-title">شاخیں</h1>
      <p className="text-sm text-slate-600">
        ایک اسکول، کئی کیمپس۔ ہر شاخ اسی اسکول کی ہے — فیس کی سیریز (چالان/رسید) پورے اسکول کی ایک ہی رہتی ہے، شاخ کے حساب سے نہیں بدلتی۔
      </p>
      {branches.length === 0 ? (
        <p className="text-slate-500">ابھی کوئی شاخ نہیں ہے — مرکزی کیمپس ہی چل رہا ہے۔ اوپر سے پہلی شاخ بنائیں۔</p>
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
              طلبہ: {b.studentCount} — عملہ: {b.staffCount} — کلاسیں: {b.classCount} — صارفین: {b.userCount}
            </p>
            {canWrite && (
              <div className="flex flex-wrap gap-2">
                <ApiForm
                  action={`/api/branches/${b.id}`}
                  method="PATCH"
                  fields={[
                    { name: "name", label: "نام", required: true },
                    { name: "city", label: "شہر" },
                    { name: "address", label: "پتہ" },
                  ]}
                  submitLabel="نام تبدیل کریں"
                />
                <ApiForm
                  action={`/api/branches/${b.id}`}
                  method="DELETE"
                  fields={[]}
                  submitLabel="شاخ ہٹائیں"
                  confirmLabel="شاخ ہٹا دیں؟ (صرف خالی شاخ ہٹتی ہے)"
                />
              </div>
            )}
          </div>
        ))
      )}

      {canWrite && (
        <ApiForm
          title="نئی شاخ بنائیں"
          action="/api/branches"
          submitLabel="شاخ بنائیں"
          fields={[
            { name: "name", label: "شاخ کا نام", required: true },
            { name: "city", label: "شہر" },
            { name: "address", label: "پتہ" },
            { name: "code", label: "کوڈ (خالی چھوڑیں تو خود بن جائے گا)" },
          ]}
        />
      )}
      {canWrite && (
        <ApiForm
          title="طالب علم / عملہ / کلاس کو شاخ میں منتقل کریں"
          action="/api/branches/move"
          submitLabel="منتقل کریں"
          fields={[
            { name: "kind", label: "قسم (student / staff / class)", required: true },
            { name: "id", label: "ID", type: "number", required: true },
            { name: "branchId", label: "شاخ کی ID (خالی = مرکزی کیمپس)" },
          ]}
        />
      )}
      <p className="text-sm text-slate-500">
        برانچ ایڈمن (ایڈمن + شاخ) صرف پرنسپل بنا سکتا ہے — سیٹنگز میں صارف بناتے وقت رول admin اور شاخ چنیں۔ پرانے بل اپنی شاخ رکھتے ہیں؛ منتقلی کے بعد کے بل نئی شاخ کے ہوں گے۔
      </p>
    </div>
  );
}
