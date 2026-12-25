import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { getVacancy, listAllotments, listRoomsWithBeds } from "@/lib/hostel";
import { formatRs } from "@/lib/format";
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
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const [rooms, vacancy, allotments] = await Promise.all([
    listRoomsWithBeds(db, user.schoolId),
    getVacancy(db, user.schoolId),
    listAllotments(db, user),
  ]);
  const canWrite = user.role === "principal" || user.role === "admin";

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("hostel.title")}</h1>
      <p className="text-sm text-slate-600">
        {t("hostel.summary", { total: vacancy.totalBeds, occupied: vacancy.occupiedBeds, free: vacancy.freeBeds })}
      </p>
      {rooms.length === 0 ? (
        <p className="text-slate-500">{t("hostel.noRooms")}</p>
      ) : (
        rooms.map((r) => {
          const v = vacancy.rooms.find((x) => x.roomId === r.id);
          return (
            <div key={r.id} className="card space-y-2">
              <h2 className="text-lg font-bold">
                {r.name} — {t("hostel.monthlyFee")} {formatRs(r.monthlyFee)}
              </h2>
              <p className="text-sm">
                {t("hostel.bedsSummary", { total: v?.totalBeds ?? 0, occupied: v?.occupiedBeds ?? 0, free: v?.freeBeds ?? 0 })}
              </p>
              {r.beds.length === 0 ? (
                <p className="text-sm text-slate-500">{t("hostel.noBeds")}</p>
              ) : (
                <div className="space-y-2">
                  {r.beds.map((b) => (
                    <div key={b.id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span>
                        {t("hostel.bed")} {b.bedNo} — {b.status === "occupied" ? t("hostel.occupied") : t("hostel.free")}
                      </span>
                      {canWrite && b.status === "free" ? (
                        <ApiForm
                          action={`/api/hostel/beds/${b.id}`}
                          method="DELETE"
                          fields={[]}
                          submitLabel={t("hostel.removeBed")}
                          confirmLabel={t("hostel.confirmRemoveBed")}
                        />
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
              {canWrite && (
                <div className="grid gap-3 md:grid-cols-2">
                  <ApiForm
                    title={t("hostel.addBed")}
                    action={`/api/hostel/rooms/${r.id}/beds`}
                    submitLabel={t("hostel.addBed")}
                    fields={[{ name: "bedNo", label: t("hostel.bedNoLabel"), required: true }]}
                  />
                  <ApiForm
                    title={t("hostel.editRoom")}
                    action={`/api/hostel/rooms/${r.id}`}
                    method="PATCH"
                    submitLabel={t("common.save")}
                    fields={[
                      { name: "name", label: t("hostel.roomName"), defaultValue: r.name },
                      { name: "monthlyFee", label: t("hostel.monthlyFeeRs"), type: "number", defaultValue: r.monthlyFee },
                    ]}
                  />
                </div>
              )}
            </div>
          );
        })
      )}
      <div className="card space-y-2">
        <h2 className="text-lg font-bold">{t("hostel.allotments")}</h2>
        {allotments.length === 0 ? (
          <p className="text-sm text-slate-500">{t("hostel.noAllotments")}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {allotments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {a.studentName} — {t("hostel.roomLabel")} {a.roomName}{t("hostel.listSep")}{t("hostel.bed")} {a.bedNo} — {a.toDate ? t("hostel.allotRange", { from: a.fromDate, to: a.toDate }) : t("hostel.allotFrom", { from: a.fromDate })}
                  {a.status === "vacated" ? t("hostel.vacatedNote") : ""}
                </span>
                {canWrite && a.status === "active" ? (
                  <ApiForm
                    action={`/api/hostel/allotments/${a.id}/vacate`}
                    fields={[]}
                    submitLabel={t("hostel.vacate")}
                    confirmLabel={t("hostel.confirmVacate")}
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
            title={t("hostel.newRoom")}
            action="/api/hostel/rooms"
            submitLabel={t("hostel.createRoom")}
            fields={[
              { name: "name", label: t("hostel.roomName"), required: true },
              { name: "monthlyFee", label: t("hostel.monthlyFeeRs"), type: "number", required: true },
            ]}
          />
          <ApiForm
            title={t("hostel.allotBed")}
            action="/api/hostel/allotments"
            submitLabel={t("hostel.allot")}
            fields={[
              { name: "studentId", label: t("hostel.studentIdLabel"), type: "number", required: true },
              { name: "bedId", label: t("hostel.bedIdLabel"), type: "number", required: true },
              { name: "fromDate", label: t("hostel.fromDate"), type: "date" },
            ]}
          />
        </div>
      )}
    </div>
  );
}
