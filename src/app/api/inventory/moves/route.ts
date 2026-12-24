import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { inventoryItems, inventoryMoves } from "@/db/schema";
import { authRole, err, loadSchoolRow, ok } from "@/lib/route-helpers";
import { eq } from "drizzle-orm";

/** POST /api/inventory/moves — record an in/out move and adjust the item qty (principal / admin / accountant). */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid move data.", 400);
  const itemId = Number(body.itemId);
  const qty = Math.floor(Number(body.qty ?? 0));
  const type = String(body.type ?? "");
  const date = String(body.date ?? "");
  if (!Number.isInteger(itemId) || !Number.isFinite(qty) || qty <= 0 || !["in", "out"].includes(type) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return err("چیز، تعداد، قسم اور تاریخ درست لکھیں۔", 400);
  }
  const db = getDb();
  const item = await loadSchoolRow(db, inventoryItems, itemId, r.user.schoolId);
  if (!item) return err("چیز نہیں ملی۔", 404);
  if (type === "out" && qty > item.qty) return err(`اسٹاک کم ہے — دستیاب ${item.qty} ہے۔`, 400);
  const [row] = await db
    .insert(inventoryMoves)
    .values({ schoolId: r.user.schoolId, itemId, qty, type: type as "in" | "out", toWhom: body.toWhom ? String(body.toWhom) : null, date })
    .returning({ id: inventoryMoves.id });
  await db
    .update(inventoryItems)
    .set({ qty: type === "in" ? item.qty + qty : item.qty - qty })
    .where(eq(inventoryItems.id, itemId));
  return ok({ ok: true, moveId: row.id }, 201);
}
