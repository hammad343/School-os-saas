import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { inventoryItems } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function InventoryPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: inventory is principal / admin / accountant ONLY.
  if (!["principal", "admin", "accountant"].includes(user.role)) return <Forbidden />;
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const items = await db.select().from(inventoryItems).where(eq(inventoryItems.schoolId, user.schoolId)).orderBy(asc(inventoryItems.name));

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("inventory.title")}</h1>
      <div className="card overflow-x-auto">
        {items.length === 0 ? (
          <p className="text-slate-500">{t("inventory.noItems")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("inventory.colItem")}</th>
                <th className="py-2">{t("inventory.colQty")}</th>
                <th className="py-2">{t("inventory.colLowStock")}</th>
                <th className="py-2">{t("inventory.colStatus")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{i.name}</td>
                  <td className="py-2">{i.qty}</td>
                  <td className="py-2">{i.lowStockAt}</td>
                  <td className="py-2">{i.qty <= i.lowStockAt ? t("inventory.lowStock") : t("inventory.ok")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <>
          <ApiForm
            title={t("inventory.addItem")}
            action="/api/inventory"
            submitLabel={t("inventory.addItem")}
            fields={[
              { name: "name", label: t("inventory.colName"), required: true },
              { name: "qty", label: t("inventory.colQty"), type: "number", required: true },
              { name: "lowStockAt", label: t("inventory.colLowStock"), type: "number" },
            ]}
          />
          <ApiForm
            title={t("inventory.recordMove")}
            action="/api/inventory/moves"
            submitLabel={t("inventory.submitMove")}
            fields={[
              { name: "itemId", label: t("inventory.colItem"), type: "select", required: true, options: items.map((i) => ({ value: String(i.id), label: i.name })) },
              { name: "qty", label: t("inventory.colQty"), type: "number", required: true },
              { name: "type", label: t("inventory.moveType"), type: "select", required: true, options: [
                { value: "in", label: t("inventory.moveIn") },
                { value: "out", label: t("inventory.moveOut") },
              ] },
              { name: "toWhom", label: t("inventory.toWhom") },
              { name: "date", label: t("inventory.date"), type: "date", required: true },
            ]}
          />
        </>
      )}
    </div>
  );
}
