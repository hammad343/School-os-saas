import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { admissionEnquiries } from "@/db/schema";
import { ApiForm } from "../forms";

const ENQUIRY_STATUS_KEYS: Record<string, string> = {
  pending: "enquiries.statusPending",
  approved: "enquiries.statusApproved",
  rejected: "enquiries.statusRejected",
};

export default async function EnquiriesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: admission enquiries are principal / admin ONLY.
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const rows = await db.select().from(admissionEnquiries).where(eq(admissionEnquiries.schoolId, user.schoolId)).orderBy(asc(admissionEnquiries.createdAt));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("enquiries.title")}</h1>
      <p className="text-sm text-slate-600">{t("enquiries.noPublicLink")}</p>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">{t("enquiries.noEnquiries")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("enquiries.colStudent")}</th>
                <th className="py-2">{t("enquiries.colGuardian")}</th>
                <th className="py-2">{t("enquiries.colPhone")}</th>
                <th className="py-2">{t("enquiries.colClass")}</th>
                <th className="py-2">{t("enquiries.colStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{e.studentName}</td>
                  <td className="py-2">{e.guardianName}</td>
                  <td className="py-2" dir="ltr">{e.guardianPhone}</td>
                  <td className="py-2">{e.classApplied}</td>
                  <td className="py-2">{t(ENQUIRY_STATUS_KEYS[e.status] ?? "enquiries.statusPending")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title={t("enquiries.newEnquiry")}
          action="/api/enquiries"
          submitLabel={t("enquiries.addEnquiry")}
          fields={[
            { name: "studentName", label: t("enquiries.studentName"), required: true },
            { name: "guardianName", label: t("enquiries.guardianName"), required: true },
            { name: "guardianPhone", label: t("enquiries.guardianPhone"), required: true },
            { name: "classApplied", label: t("enquiries.classApplied"), required: true },
          ]}
        />
      )}
    </div>
  );
}
