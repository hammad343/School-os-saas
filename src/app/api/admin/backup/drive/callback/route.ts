import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { requireAdmin } from "@/lib/admin-auth";
import {
  DRIVE_OAUTH_STATE_COOKIE,
  exchangeDriveCode,
  fetchDriveAccountEmail,
  saveDriveConnection,
} from "@/lib/drive";

/**
 * GET /api/admin/backup/drive/callback — Google redirects here after the
 * super-admin approves Drive access. Verifies the `state` nonce against
 * the cookie set by /connect, exchanges the code, stores the tokens
 * ENCRYPTED under the admin owner. Then back to /admin with
 * ?drive=connected (or ?drive=error).
 */
export async function GET(req: Request) {
  let admin;
  try {
    admin = await requireAdmin();
  } catch {
    return NextResponse.redirect(new URL("/admin/login", req.url));
  }
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieStore = await cookies();
  const savedRaw = cookieStore.get(DRIVE_OAUTH_STATE_COOKIE)?.value;
  let stateOk = false;
  try {
    const saved = savedRaw ? (JSON.parse(savedRaw) as { nonce?: unknown; kind?: unknown }) : null;
    stateOk = !!saved && saved.kind === "admin" && typeof saved.nonce === "string" && saved.nonce === state;
  } catch {
    stateOk = false;
  }
  const done = (result: "connected" | "error") => {
    const res = NextResponse.redirect(new URL(`/admin?drive=${result}`, req.url));
    res.cookies.set(DRIVE_OAUTH_STATE_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
    return res;
  };
  if (!code || !stateOk) return done("error");
  try {
    const redirectUri = `${url.origin}/api/admin/backup/drive/callback`;
    const tokens = await exchangeDriveCode(code, redirectUri);
    const email = await fetchDriveAccountEmail(tokens.accessToken);
    await saveDriveConnection(getDb(), { kind: "admin", adminUserId: admin.id }, tokens, email);
    return done("connected");
  } catch {
    return done("error");
  }
}
