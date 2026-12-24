import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { routeStops, transportRoutes } from "@/db/schema";
import { authRole, authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

/** GET /api/transport/[id]/stops — stops for a route. POST — add a stop (principal / admin). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Route id is required.", 400);
  const db = getDb();
  const route = await loadSchoolRow(db, transportRoutes, id, r.user.schoolId);
  if (!route) return err("روٹ نہیں ملا۔", 404);
  const rows = await db
    .select()
    .from(routeStops)
    .where(and(eq(routeStops.schoolId, r.user.schoolId), eq(routeStops.routeId, id)))
    .orderBy(asc(routeStops.sortOrder));
  return ok({ stops: rows });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Route id is required.", 400);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid stop data.", 400);
  const name = String(body.name ?? "").trim();
  if (!name) return err("اسٹاپ کا نام ضروری ہے۔", 400);
  const db = getDb();
  const route = await loadSchoolRow(db, transportRoutes, id, r.user.schoolId);
  if (!route) return err("روٹ نہیں ملا۔", 404);
  const [row] = await db
    .insert(routeStops)
    .values({ schoolId: r.user.schoolId, routeId: id, name, sortOrder: Math.floor(Number(body.sortOrder ?? 0)) })
    .returning({ id: routeStops.id });
  return ok({ ok: true, stopId: row.id }, 201);
}
