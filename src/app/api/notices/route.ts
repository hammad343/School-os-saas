import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { createNotice, listNotices } from "@/lib/notices";
import { todayForSchool } from "@/lib/dates";

/** GET /api/notices — notices visible to this role. POST — create (principal / admin). */
export async function GET() {
  const r = await authUser();
  if ("response" in r) return r.response;
  const rows = await listNotices(getDb(), r.user);
  return ok({ notices: rows });
}

export async function POST(req: Request) {
  const r = await authRole("principal", "admin");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid notice data.", 400);
  try {
    const row = await createNotice(getDb(), r.user, {
      title: String(body.title ?? ""),
      text: String(body.text ?? ""),
      audience: String(body.audience ?? "all"),
      date: String(body.date ?? (await todayForSchool(getDb(), r.user.schoolId))),
    });
    return ok({ ok: true, noticeId: row.id }, 201);
  } catch (e) {
    return err(e instanceof Error ? e.message : "کچھ غلط ہوا۔", 400);
  }
}
