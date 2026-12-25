import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { desc, eq } from "drizzle-orm";
import { expenses } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { ApiForm } from "../forms";

const CATEGORY_KEYS: Record<string, string> = {
  bijli: "expenses.categoryBijli",
  rent: "expenses.categoryRent",
  maintenance: "expenses.categoryMaintenance",
  stationery: "expenses.categoryStationery",
  other: "expenses.categoryOther",
};

export default async function ExpensesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: the kharcha register is principal / admin / accountant ONLY.
  if (!["principal", "admin", "accountant"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const rows = await db.select().from(expenses).where(eq(expenses.schoolId, user.schoolId)).orderBy(desc(expenses.date));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("expenses.title")}</h1>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? (
          <p className="text-slate-500">{t("expenses.noExpenses")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("expenses.colDate")}</th>
                <th className="py-2">{t("expenses.colCategory")}</th>
                <th className="py-2">{t("expenses.colAmount")}</th>
                <th className="py-2">{t("expenses.colNote")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-b last:border-0">
                  <td className="py-2">{e.date}</td>
                  <td className="py-2">{t(CATEGORY_KEYS[e.category] ?? "expenses.categoryOther")}</td>
                  <td className="py-2">{formatRs(e.amount)}</td>
                  <td className="py-2">{e.note || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin" || user.role === "accountant") && (
        <ApiForm
          title={t("expenses.newExpense")}
          action="/api/expenses"
          submitLabel={t("expenses.addExpense")}
          fields={[
            { name: "category", label: t("expenses.colCategory"), type: "select", required: true, options: [
              { value: "bijli", label: t("expenses.categoryBijli") },
              { value: "rent", label: t("expenses.categoryRent") },
              { value: "maintenance", label: t("expenses.categoryMaintenance") },
              { value: "stationery", label: t("expenses.categoryStationery") },
              { value: "other", label: t("expenses.categoryOther") },
            ] },
            { name: "amount", label: t("expenses.amountRs"), type: "number", required: true },
            { name: "date", label: t("expenses.colDate"), type: "date", required: true },
            { name: "note", label: t("expenses.colNote") },
            { name: "receiptRef", label: t("expenses.receiptRef") },
          ]}
        />
      )}
    </div>
  );
}
