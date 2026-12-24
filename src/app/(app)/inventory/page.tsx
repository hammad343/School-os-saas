import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { inventoryItems } from "@/db/schema";
import { ApiForm } from "../forms";

export default async function InventoryPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: inventory is principal / admin / accountant ONLY.
  if (!["principal", "admin", "accountant"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const items = await db.select().from(inventoryItems).where(eq(inventoryItems.schoolId, user.schoolId)).orderBy(asc(inventoryItems.name));

  return (
    <div className="space-y-4">
      <h1 className="page-title">انوینٹری</h1>
      <div className="card overflow-x-auto">
        {items.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی چیز نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">چیز</th>
                <th className="py-2">تعداد</th>
                <th className="py-2">کم اسٹاک حد</th>
                <th className="py-2">حالت</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{i.name}</td>
                  <td className="py-2">{i.qty}</td>
                  <td className="py-2">{i.lowStockAt}</td>
                  <td className="py-2">{i.qty <= i.lowStockAt ? "کم اسٹاک" : "ٹھیک"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <>
          <ApiForm
            title="چیز شامل کریں"
            action="/api/inventory"
            submitLabel="چیز شامل کریں"
            fields={[
              { name: "name", label: "نام", required: true },
              { name: "qty", label: "تعداد", type: "number", required: true },
              { name: "lowStockAt", label: "کم اسٹاک حد", type: "number" },
            ]}
          />
          <ApiForm
            title="آنا / جانا درج کریں"
            action="/api/inventory/moves"
            submitLabel="حرکت درج کریں"
            fields={[
              { name: "itemId", label: "چیز", type: "select", required: true, options: items.map((i) => ({ value: String(i.id), label: i.name })) },
              { name: "qty", label: "تعداد", type: "number", required: true },
              { name: "type", label: "قسم", type: "select", required: true, options: [
                { value: "in", label: "آنا" },
                { value: "out", label: "جانا" },
              ] },
              { name: "toWhom", label: "کس کو" },
              { name: "date", label: "تاریخ", type: "date", required: true },
            ]}
          />
        </>
      )}
    </div>
  );
}
