import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ADMIN_SESSION_COOKIE, destroyAdminSession } from "@/lib/admin-auth";

/** POST /api/admin/logout — deletes the server-side admin session and clears its cookie. */
export async function POST() {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
  if (token) await destroyAdminSession(token);
  cookieStore.set(ADMIN_SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  return NextResponse.json({ ok: true });
}
