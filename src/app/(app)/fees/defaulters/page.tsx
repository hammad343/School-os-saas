import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { listDefaulters } from "@/lib/fees";
import { currentMonthForSchool } from "@/lib/dates";
import { formatRs } from "@/lib/format";

export default async function DefaultersPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: defaulters carry names + guardian phones — principal / admin /
  // accountant only.
  if (!["principal", "admin", "accountant"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const month = (await searchParams).month ?? (await currentMonthForSchool(getDb(), user.schoolId));
  const rows = await listDefaulters(getDb(), user.schoolId, month);
  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("fees.defaultersTitle", { month })}</h1>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">{t("fees.noDefaulters")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("fees.colStudent")}</th>
                <th className="py-2">{t("fees.colClass")}</th>
                <th className="py-2">{t("fees.colChallan")}</th>
                <th className="py-2">{t("fees.colRemaining")}</th>
                <th className="py-2">{t("fees.colPhone")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.billId as number} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{d.studentName as string}</td>
                  <td className="py-2">{d.className as string}</td>
                  <td className="py-2" dir="ltr">{d.challanNo as string}</td>
                  <td className="py-2">{formatRs(d.remaining as number)}</td>
                  <td className="py-2" dir="ltr">{(d.guardianPhone as string) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
