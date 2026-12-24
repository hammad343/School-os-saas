import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { getVacancy, listAllotments, listRoomsWithBeds } from "@/lib/hostel";
import { ApiForm } from "../forms";

/**
 * Hostel page (spec §14): rooms + beds, vacancy per room + whole
 * hostel, allotments. Principal/admin write; teacher/accountant
 * read-only; a parent sees only their own linked child's allotment
 * (the list below is already role-scoped in lib/hostel.ts).
 * No warden role — warden duties are done by principal/admin users.
 */
export default async function HostelPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const [rooms, vacancy, allotments] = await Promise.all([
    listRoomsWithBeds(db, user.schoolId),
    getVacancy(db, user.schoolId),
    listAllotments(db, user),
  ]);
  const canWrite = user.role === "principal" || user.role === "admin";

  return (
    <div className="space-y-4">
      <h1 className="page-title">ہاسٹل</h1>
      <p className="text-sm text-slate-600">
        کل بستر: {vacancy.totalBeds} — مصروف: {vacancy.occupiedBeds} — خالی: {vacancy.freeBeds}
      </p>
      {rooms.length === 0 ? (
        <p className="text-slate-500">ابھی کوئی کمرہ نہیں ہے۔</p>
      ) : (
        rooms.map((r) => {
          const v = vacancy.rooms.find((x) => x.roomId === r.id);
          return (
            <div key={r.id} className="card space-y-2">
              <h2 className="text-lg font-bold">
                {r.name} — ماہانہ فیس Rs {r.monthlyFee.toLocaleString("en-PK")}
              </h2>
              <p className="text-sm">
                بستر: {v?.totalBeds ?? 0} — مصروف: {v?.occupiedBeds ?? 0} — خالی: {v?.freeBeds ?? 0}
              </p>
              {r.beds.length === 0 ? (
                <p className="text-sm text-slate-500">کوئی بستر نہیں ہے۔</p>
              ) : (
                <div className="space-y-2">
                  {r.beds.map((b) => (
                    <div key={b.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span>
                        بستر {b.bedNo} — {b.status === "occupied" ? "مصروف" : "خالی"}
                      </span>
                      {canWrite && b.status === "free" ? (
                        <ApiForm
                          action={`/api/hostel/beds/${b.id}`}
                          method="DELETE"
                          fields={[]}
                          submitLabel="بستر ہٹائیں"
                          confirmLabel="کیا یہ بستر ہٹا دیا جائے؟"
                        />
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
              {canWrite && (
                <div className="grid gap-3 md:grid-cols-2">
                  <ApiForm
                    title="بستر شامل کریں"
                    action={`/api/hostel/rooms/${r.id}/beds`}
                    submitLabel="بستر شامل کریں"
                    fields={[{ name: "bedNo", label: "بستر کا نمبر/نام", required: true }]}
                  />
                  <ApiForm
                    title="کمرہ تبدیل کریں"
                    action={`/api/hostel/rooms/${r.id}`}
                    method="PATCH"
                    submitLabel="محفوظ کریں"
                    fields={[
                      { name: "name", label: "کمرے کا نام", defaultValue: r.name },
                      { name: "monthlyFee", label: "ماہانہ فیس (Rs)", type: "number", defaultValue: r.monthlyFee },
                    ]}
                  />
                </div>
              )}
            </div>
          );
        })
      )}
      <div className="card space-y-2">
        <h2 className="text-lg font-bold">الاٹمنٹس</h2>
        {allotments.length === 0 ? (
          <p className="text-sm text-slate-500">کوئی الاٹمنٹ نہیں ہے۔</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {allotments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {a.studentName} — کمرہ {a.roomName}، بستر {a.bedNo} — {a.fromDate} سے
                  {a.toDate ? ` ${a.toDate} تک` : ""}
                  {a.status === "vacated" ? " (خالی ہو چکا)" : ""}
                </span>
                {canWrite && a.status === "active" ? (
                  <ApiForm
                    action={`/api/hostel/allotments/${a.id}/vacate`}
                    fields={[]}
                    submitLabel="خالی کریں"
                    confirmLabel="کیا یہ الاٹمنٹ خالی کر دی جائے؟"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      {canWrite && (
        <div className="grid gap-3 md:grid-cols-2">
          <ApiForm
            title="نیا کمرہ بنائیں"
            action="/api/hostel/rooms"
            submitLabel="کمرہ بنائیں"
            fields={[
              { name: "name", label: "کمرے کا نام", required: true },
              { name: "monthlyFee", label: "ماہانہ فیس (Rs)", type: "number", required: true },
            ]}
          />
          <ApiForm
            title="طالب علم کو بستر دیں"
            action="/api/hostel/allotments"
            submitLabel="الاٹ کریں"
            fields={[
              { name: "studentId", label: "طالب علم کا id", type: "number", required: true },
              { name: "bedId", label: "بستر کا id", type: "number", required: true },
              { name: "fromDate", label: "شروع کی تاریخ", type: "date" },
            ]}
          />
        </div>
      )}
    </div>
  );
}
