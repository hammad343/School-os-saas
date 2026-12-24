import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { expenses } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { parseRsAmount } from "@/lib/money";

/**
 * GET /api/expenses — kharcha register. POST — add an expense
 * (principal / admin / accountant). Honest limit: "App khud paisay
 * nahi leti — yahan payment record hoti hai, gateway nahi hai."
 */
const CATEGORIES = ["bijli", "rent", "maintenance", "stationery", "other"] as const;

export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  // P0: the kharcha register is principal / admin / accountant ONLY.
  // The old code returned every expense to teachers and parents too.
  if (!["principal", "admin", "accountant"].includes(r.user.role)) {
    return err("آپ کو اس حصے کی اجازت نہیں ہے۔", 403);
  }
  const rows = await getDb()
    .select()
    .from(expenses)
    .where(eq(expenses.schoolId, r.user.schoolId))
    .orderBy(asc(expenses.date));
  return ok({ expenses: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid expense data.", 400);
  const category = String(body.category ?? "");
  const amount = parseRsAmount(body.amount);
  const date = String(body.date ?? "");
  if (!CATEGORIES.includes(category as (typeof CATEGORIES)[number])) return err("خرچ کی قسم درست نہیں ہے۔", 400);
  if (amount === null) return err("رقم درست نہیں ہے۔", 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return err("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔", 400);
  const [row] = await getDb()
    .insert(expenses)
    .values({
      schoolId: r.user.schoolId,
      category: category as (typeof CATEGORIES)[number],
      amount,
      date,
      note: body.note ? String(body.note) : null,
      receiptRef: body.receiptRef ? String(body.receiptRef) : null,
    })
    .returning({ id: expenses.id });
  return ok({ ok: true, expenseId: row.id }, 201);
}
