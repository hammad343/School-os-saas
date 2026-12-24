import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { busStatus, routeStops, transportRoutes } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function TransportPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const [routes, stops, status] = await Promise.all([
    db.select().from(transportRoutes).where(eq(transportRoutes.schoolId, user.schoolId)).orderBy(asc(transportRoutes.name)),
    db.select().from(routeStops).where(eq(routeStops.schoolId, user.schoolId)),
    db.select().from(busStatus).where(eq(busStatus.schoolId, user.schoolId)),
  ]);
  const statusByRoute = new Map(status.map((s) => [s.routeId, s]));

  return (
    <div className="space-y-4">
      <h1 className="page-title">ٹرانسپورٹ</h1>
      <p className="text-sm text-slate-600">Live GPS nahi hai — driver phone app chahiye; yahan routes, stops aur driver status updates hain.</p>
      {routes.length === 0 ? (
        <p className="text-slate-500">ابھی کوئی روٹ نہیں ہے۔</p>
      ) : (
        routes.map((r) => {
          const routeStopsList = stops.filter((s) => s.routeId === r.id);
          const st = statusByRoute.get(r.id);
          return (
            <div key={r.id} className="card space-y-2">
              <h2 className="text-lg font-bold">{r.name}</h2>
              <p className="text-sm">ڈرائیور: {r.driverName || "—"} ({r.driverPhone || "—"})</p>
              <p className="text-sm">حالت: {st ? `${st.status} — ${st.note || ""}` : "—"}</p>
              <p className="text-sm font-semibold">اسٹاپس:</p>
              {routeStopsList.length === 0 ? (
                <p className="text-sm text-slate-500">کوئی اسٹاپ نہیں ہے۔</p>
              ) : (
                <ul className="list-inside list-disc text-sm">
                  {routeStopsList.map((s) => (
                    <li key={s.id}>{s.name} (ترتیب {s.sortOrder})</li>
                  ))}
                </ul>
              )}
              {(user.role === "principal" || user.role === "admin") && (
                <div className="grid gap-3 md:grid-cols-2">
                  <ApiForm
                    title="اسٹاپ شامل کریں"
                    action={`/api/transport/${r.id}/stops`}
                    submitLabel="اسٹاپ شامل کریں"
                    fields={[
                      { name: "name", label: "اسٹاپ کا نام", required: true },
                      { name: "sortOrder", label: "ترتیب", type: "number" },
                    ]}
                  />
                  <ApiForm
                    title="ڈرائیور حالت اپ ڈیٹ کریں"
                    action={`/api/transport/${r.id}/status`}
                    submitLabel="حالت محفوظ کریں"
                    fields={[
                      { name: "status", label: "حالت", type: "select", required: true, options: [
                        { value: "at_school", label: "اسکول میں" },
                        { value: "departed", label: "روانہ" },
                        { value: "at_stop", label: "اسٹاپ پر" },
                        { value: "dropped", label: "چھوڑ دیا" },
                        { value: "idle", label: "کھڑا ہے" },
                      ] },
                      { name: "note", label: "نوٹ" },
                    ]}
                  />
                </div>
              )}
            </div>
          );
        })
      )}
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نیا روٹ بنائیں"
          action="/api/transport"
          submitLabel="روٹ بنائیں"
          fields={[
            { name: "name", label: "روٹ کا نام", required: true },
            { name: "driverName", label: "ڈرائیور کا نام" },
            { name: "driverPhone", label: "ڈرائیور کا فون" },
          ]}
        />
      )}
    </div>
  );
}
