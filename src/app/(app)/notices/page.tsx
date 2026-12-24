import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { listNotices } from "@/lib/notices";
import { formatDateUr } from "@/lib/format";
import { ApiForm } from "../forms";

export default async function NoticesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const notices = await listNotices(getDb(), user);

  return (
    <div className="space-y-4">
      <h1 className="page-title">نوٹس</h1>
      {notices.length === 0 ? (
        <p className="text-slate-500">ابھی کوئی نوٹس نہیں ہے۔</p>
      ) : (
        notices.map((n) => (
          <div key={n.id} className="card">
            <h2 className="text-lg font-bold">{n.title}</h2>
            <p className="text-sm">{n.text}</p>
            <p className="mt-1 text-xs text-slate-500">{formatDateUr(n.date)} — {n.audience}</p>
          </div>
        ))
      )}
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نیا نوٹس"
          action="/api/notices"
          submitLabel="نوٹس لگائیں"
          fields={[
            { name: "title", label: "عنوان", required: true },
            { name: "text", label: "متن", type: "textarea", required: true },
            { name: "audience", label: "کن کے لیے", type: "select", required: true, options: [
              { value: "all", label: "سب کے لیے" },
              { value: "teachers", label: "اساتذہ" },
              { value: "parents", label: "والدین" },
              { value: "students", label: "طلبہ" },
              { value: "staff", label: "عملہ" },
            ] },
            { name: "date", label: "تاریخ", type: "date" },
          ]}
        />
      )}
    </div>
  );
}
