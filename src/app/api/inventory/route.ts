import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { inventoryItems } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";

/** GET /api/inventory — items (low-stock flag computed client-side from lowStockAt). POST — add an item (principal / admin / accountant). */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: inventory is principal / admin / accountant ONLY.
  if (!["principal", "admin", "accountant"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const rows = await getDb()
    .select()
    .from(inventoryItems)
    .where(eq(inventoryItems.schoolId, r.user.schoolId))
    .orderBy(asc(inventoryItems.name));
  return ok({ items: rows.map((x) => ({ ...x, lowStock: x.qty <= x.lowStockAt })) });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid item data.", 400);
  const name = String(body.name ?? "").trim();
  const qty = Math.floor(Number(body.qty ?? 0));
  const lowStockAt = Math.floor(Number(body.lowStockAt ?? 5));
  if (!name) return err("چیز کا نام ضروری ہے۔", 400);
  if (!Number.isFinite(qty) || qty < 0) return err("تعداد درست نہیں ہے۔", 400);
  const [row] = await getDb()
    .insert(inventoryItems)
    .values({ schoolId: r.user.schoolId, name, qty, lowStockAt })
    .returning({ id: inventoryItems.id });
  return ok({ ok: true, itemId: row.id }, 201);
}
