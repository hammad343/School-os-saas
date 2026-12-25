import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { busStatus, routeStops, transportRoutes } from "@/db/schema";
import { ApiForm } from "../forms";

const BUS_STATUS_KEYS: Record<string, string> = {
  at_school: "transport.statusAtSchool",
  departed: "transport.statusDeparted",
  at_stop: "transport.statusAtStop",
  dropped: "transport.statusDropped",
  idle: "transport.statusIdle",
};

export default async function TransportPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const [routes, stops, status] = await Promise.all([
    db.select().from(transportRoutes).where(eq(transportRoutes.schoolId, user.schoolId)).orderBy(asc(transportRoutes.name)),
    db.select().from(routeStops).where(eq(routeStops.schoolId, user.schoolId)),
    db.select().from(busStatus).where(eq(busStatus.schoolId, user.schoolId)),
  ]);
  const statusByRoute = new Map(status.map((s) => [s.routeId, s]));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("transport.title")}</h1>
      <p className="text-sm text-slate-600">{t("transport.noGpsNote")}</p>
      {routes.length === 0 ? (
        <p className="text-slate-500">{t("transport.noRoutes")}</p>
      ) : (
        routes.map((r) => {
          const routeStopsList = stops.filter((s) => s.routeId === r.id);
          const st = statusByRoute.get(r.id);
          return (
            <div key={r.id} className="card space-y-2">
              <h2 className="text-lg font-bold">{r.name}</h2>
              <p className="text-sm">{t("transport.driverLabel")} {r.driverName || "—"} ({r.driverPhone || "—"})</p>
              <p className="text-sm">{t("transport.statusLabel")} {st ? `${t(BUS_STATUS_KEYS[st.status] ?? "transport.statusIdle")} — ${st.note || ""}` : "—"}</p>
              <p className="text-sm font-semibold">{t("transport.stops")}</p>
              {routeStopsList.length === 0 ? (
                <p className="text-sm text-slate-500">{t("transport.noStops")}</p>
              ) : (
                <ul className="list-inside list-disc text-sm">
                  {routeStopsList.map((s) => (
                    <li key={s.id}>{s.name} ({t("transport.sortOrder", { n: s.sortOrder })})</li>
                  ))}
                </ul>
              )}
              {(user.role === "principal" || user.role === "admin") && (
                <div className="grid gap-3 md:grid-cols-2">
                  <ApiForm
                    title={t("transport.addStop")}
                    action={`/api/transport/${r.id}/stops`}
                    submitLabel={t("transport.addStop")}
                    fields={[
                      { name: "name", label: t("transport.stopName"), required: true },
                      { name: "sortOrder", label: t("transport.sortOrderLabel"), type: "number" },
                    ]}
                  />
                  <ApiForm
                    title={t("transport.updateDriverStatus")}
                    action={`/api/transport/${r.id}/status`}
                    submitLabel={t("transport.saveStatus")}
                    fields={[
                      { name: "status", label: t("transport.statusField"), type: "select", required: true, options: [
                        { value: "at_school", label: t("transport.statusAtSchool") },
                        { value: "departed", label: t("transport.statusDeparted") },
                        { value: "at_stop", label: t("transport.statusAtStop") },
                        { value: "dropped", label: t("transport.statusDropped") },
                        { value: "idle", label: t("transport.statusIdle") },
                      ] },
                      { name: "note", label: t("transport.note") },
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
          title={t("transport.newRoute")}
          action="/api/transport"
          submitLabel={t("transport.createRoute")}
          fields={[
            { name: "name", label: t("transport.routeName"), required: true },
            { name: "driverName", label: t("transport.driverName") },
            { name: "driverPhone", label: t("transport.driverPhone") },
          ]}
        />
      )}
    </div>
  );
}
