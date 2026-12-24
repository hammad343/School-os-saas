import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { transportRoutes } from "@/db/schema";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";

/**
 * GET /api/transport — routes. POST — create a route (principal / admin).
 * Honest limit (CONTRACT): "Live GPS nahi hai — driver phone app
 * chahiye; yahan routes, stops aur driver status updates hain."
 */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const rows = await getDb()
    .select()
    .from(transportRoutes)
    .where(eq(transportRoutes.schoolId, r.user.schoolId))
    .orderBy(asc(transportRoutes.name));
  return ok({ routes: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid route data.", 400);
  const name = String(body.name ?? "").trim();
  if (!name) return err("روٹ کا نام ضروری ہے۔", 400);
  const [row] = await getDb()
    .insert(transportRoutes)
    .values({ schoolId: r.user.schoolId, name, driverName: String(body.driverName ?? ""), driverPhone: String(body.driverPhone ?? "") })
    .returning({ id: transportRoutes.id });
  return ok({ ok: true, routeId: row.id }, 201);
}
