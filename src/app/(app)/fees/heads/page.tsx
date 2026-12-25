import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { classes, feeHeads } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { ApiForm } from "../../forms";
import { HeadEditForm } from "./HeadEditForm";

export default async function FeeHeadsPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: fee heads are principal / admin / accountant only.
  if (!["principal", "admin", "accountant"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const [heads, allClasses] = await Promise.all([
    db.select().from(feeHeads).where(eq(feeHeads.schoolId, user.schoolId)).orderBy(asc(feeHeads.name)),
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)),
  ]);
  const classById = new Map(allClasses.map((c) => [c.id, `${c.name} ${c.section}`.trim()]));
  const classOptions = [{ value: "", label: t("fees.allClasses") }, ...allClasses.map((c) => ({ value: String(c.id), label: `${c.name} ${c.section}`.trim() }))];
  // H6 (v11): the head to edit is picked from the row's "Edit" link
  // (?edit=<id>) — its id comes from the list, never typed by hand.
  const params = await searchParams;
  const editId = params.edit ? Number(params.edit) : NaN;
  const editHeadRow = Number.isInteger(editId) ? heads.find((h) => h.id === editId) ?? null : null;
  const editTarget = editHeadRow
    ? { id: editHeadRow.id, name: editHeadRow.name, amount: editHeadRow.amount, classId: editHeadRow.classId, active: editHeadRow.active }
    : null;

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("fees.headsTitle")}</h1>
      <div className="card overflow-x-auto">
        {heads.length === 0 ? (
          <p className="text-slate-500">{t("fees.noHeads")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("fees.colName")}</th>
                <th className="py-2">{t("fees.colAmount")}</th>
                <th className="py-2">{t("fees.colClass")}</th>
                <th className="py-2">{t("fees.colStatus")}</th>
                <th className="py-2">{t("fees.colActions")}</th>
              </tr>
            </thead>
            <tbody>
              {heads.map((h) => (
                <tr key={h.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{h.name}</td>
                  <td className="py-2">{formatRs(h.amount)}</td>
                  <td className="py-2">{h.classId ? classById.get(h.classId) ?? "—" : t("fees.allClasses")}</td>
                  <td className="py-2">{h.active ? t("fees.statusActive") : t("fees.statusInactive")}</td>
                  <td className="py-2">
                    <a href={`/fees/heads?edit=${h.id}`} className="btn btn-secondary">{t("fees.editHead")}</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <HeadEditForm head={editTarget} classOptions={classOptions} />
      {(user.role === "principal" || user.role === "admin" || user.role === "accountant") && (
        <ApiForm
          title={t("fees.newHead")}
          action="/api/fees/heads"
          submitLabel={t("fees.createHead")}
          fields={[
            { name: "name", label: t("fees.colName"), required: true },
            { name: "amount", label: t("fees.amountRs"), type: "number", required: true },
            { name: "classId", label: t("fees.colClass"), type: "select", options: classOptions },
          ]}
        />
      )}
    </div>
  );
}
