import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { schools, users } from "@/db/schema";
import { getCurrentUser } from "@/lib/auth";
import { roleUr } from "@/lib/format";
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

  return (
    <div className="space-y-4">
      <h1 className="page-title">سیٹنگز</h1>
      <div className="card space-y-1">
        <p className="text-lg font-bold">{school?.name ?? "—"}</p>
        <p className="text-sm">شہر: {school?.city || "—"}</p>
        <p className="text-sm">فون: {school?.phone || "—"}</p>
        <p className="text-sm">ای میل: {school?.email || "—"}</p>
        <p className="text-sm">حالت: {school?.status ?? "—"}</p>
        <p className="text-sm">ٹرائل ختم: {school?.trialEndsAt ? school.trialEndsAt.toISOString().slice(0, 10) : "—"}</p>
        <p className="text-sm">لاگ ان لنک: <span dir="ltr" className="break-all">{school ? `https://school.autoverses.com/login?t=${school.code}` : "—"}</span></p>
      </div>

      {(user.role === "principal") && (
        <ApiForm
          title="اسکول کا نام بدلیں"
          action="/api/settings"
          method="POST"
          submitLabel="نام بدلیں"
          fields={[{ name: "name", label: "نیا نام", required: true }]}
        />
      )}

      <div className="card">
        <h2 className="mb-2 text-lg font-bold">صارفین</h2>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-right">
              <th className="py-2">نام</th>
              <th className="py-2">کردار</th>
              <th className="py-2">شاخ</th>
              <th className="py-2">حالت</th>
            </tr>
          </thead>
          <tbody>
            {schoolUsers.map((u) => (
              <tr key={u.id} className="border-b last:border-0">
                <td className="py-2 font-semibold">{u.name}</td>
                <td className="py-2">{roleUr(u.role)}{u.role === "admin" && u.branchId !== null ? " (برانچ ایڈمن)" : ""}</td>
                <td className="py-2">{u.branchId !== null && u.branchId !== undefined ? (branchName.get(u.branchId) ?? `#${u.branchId}`) : "پورا اسکول"}</td>
                <td className="py-2">{u.isActive ? "فعال" : "غیر فعال"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نیا صارف بنائیں"
          action="/api/settings/users"
          submitLabel="صارف بنائیں"
          fields={[
            { name: "name", label: "نام", required: true },
            { name: "role", label: "کردار", type: "select", required: true, options: [
              { value: "admin", label: "ایڈمن" },
              { value: "teacher", label: "استاد" },
              { value: "accountant", label: "اکاؤنٹنٹ" },
              { value: "parent", label: "والدین" },
            ] },
            { name: "branchId", label: "شاخ (خالی = پورا اسکول؛ ایڈمن + شاخ = برانچ ایڈمن)", type: "select", options: allBranches.map((b) => ({ value: String(b.id), label: `${b.name} (${b.code})` })) },
            { name: "username", label: "یوزر نام (خالی ہو تو نام سے بنے گا)" },
            { name: "pin", label: "PIN (4–6 ہندسے)", required: true },
          ]}
        />
      )}

      <ApiForm
        title="اپنا PIN بدلیں"
        action="/api/settings/pin"
        submitLabel="PIN بدلیں"
        fields={[
          { name: "oldPin", label: "پرانا PIN", required: true },
          { name: "newPin", label: "نیا PIN (4–6 ہندسے)", required: true },
        ]}
      />

      {(user.role === "principal" || user.role === "admin") && <BackupSection />}
    </div>
  );
}
