import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { inventoryItems, inventoryMoves } from "@/db/schema";
import { authRole, err, loadSchoolRow, ok } from "@/lib/route-helpers";
import { and, eq, sql } from "drizzle-orm";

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
  // M8: move + stock adjustment in ONE transaction with a CONDITIONAL
  // atomic update (`qty - n ... WHERE qty >= n` for "out"). The old
  // read-then-write let two concurrent "out" moves both pass the
  // check and drive stock negative. 0 rows updated = stock moved
  // under us — the move insert rolls back with it.
  try {
    const move = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(inventoryMoves)
        .values({ schoolId: r.user.schoolId, itemId, qty, type: type as "in" | "out", toWhom: body.toWhom ? String(body.toWhom) : null, date })
        .returning({ id: inventoryMoves.id });
      const conditions = [eq(inventoryItems.id, itemId)];
      if (type === "out") conditions.push(sql`${inventoryItems.qty} >= ${qty}`);
      const [updated] = await tx
        .update(inventoryItems)
        .set({ qty: type === "in" ? sql`${inventoryItems.qty} + ${qty}` : sql`${inventoryItems.qty} - ${qty}` })
        .where(and(...conditions))
        .returning({ id: inventoryItems.id });
      if (!updated) throw new Error("INVENTORY_STOCK_CHANGED");
      return row;
    });
    return ok({ ok: true, moveId: move.id }, 201);
  } catch (e) {
    if (e instanceof Error && e.message === "INVENTORY_STOCK_CHANGED") {
      return err("اسٹاک بدل گیا ہے — دوبارہ کوشش کریں۔", 409);
    }
    throw e;
  }
}
