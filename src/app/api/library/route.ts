import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { libraryBooks } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";

/** GET /api/library — books. POST — add a book (principal / admin). */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const rows = await getDb()
    .select()
    .from(libraryBooks)
    .where(eq(libraryBooks.schoolId, r.user.schoolId))
    .orderBy(asc(libraryBooks.title));
  return ok({ books: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid book data.", 400);
  const title = String(body.title ?? "").trim();
  const qty = Math.floor(Number(body.qty ?? 0));
  if (!title) return err("کتاب کا نام ضروری ہے۔", 400);
  if (!Number.isFinite(qty) || qty < 0) return err("تعداد درست نہیں ہے۔", 400);
  const [row] = await getDb()
    .insert(libraryBooks)
    .values({ schoolId: r.user.schoolId, title, author: String(body.author ?? ""), qty, available: qty })
    .returning({ id: libraryBooks.id });
  return ok({ ok: true, bookId: row.id }, 201);
}
