import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { busStatus, transportRoutes } from "@/db/schema";
import { authRole, authUser, err, loadSchoolRow, ok, parseId } from "@/lib/route-helpers";

const STATUSES = ["at_school", "departed", "at_stop", "dropped", "idle"] as const;

/** GET /api/transport/[id]/status — current bus status. POST — update it (principal / admin). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Route id is required.", 400);
  const db = getDb();
  const route = await loadSchoolRow(db, transportRoutes, id, r.user.schoolId);
  if (!route) return err("روٹ نہیں ملا۔", 404);
  const [row] = await db
    .select()
    .from(busStatus)
    .where(and(eq(busStatus.schoolId, r.user.schoolId), eq(busStatus.routeId, id)))
    .limit(1);
  return ok({ status: row ?? { routeId: id, status: "idle", note: null } });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const id = parseId((await params).id);
  if (id === null) return err("Route id is required.", 400);
  const body = await req.json().catch(() => null);
  const status = String(body?.status ?? "");
  if (!STATUSES.includes(status as (typeof STATUSES)[number])) return err("بس کی حالت درست نہیں ہے۔", 400);
  const db = getDb();
  const route = await loadSchoolRow(db, transportRoutes, id, r.user.schoolId);
  if (!route) return err("روٹ نہیں ملا۔", 404);
  const [existing] = await db
    .select()
    .from(busStatus)
    .where(and(eq(busStatus.schoolId, r.user.schoolId), eq(busStatus.routeId, id)))
    .limit(1);
  if (existing) {
    await db
      .update(busStatus)
      .set({ status: status as (typeof STATUSES)[number], note: body?.note ? String(body.note) : null, updatedAt: new Date() })
      .where(eq(busStatus.id, existing.id));
    return ok({ ok: true, updated: true });
  }
  await db
    .insert(busStatus)
    .values({ schoolId: r.user.schoolId, routeId: id, status: status as (typeof STATUSES)[number], note: body?.note ? String(body.note) : null });
  return ok({ ok: true }, 201);
}
