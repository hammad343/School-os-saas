import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import {
  DRIVE_OAUTH_STATE_COOKIE,
  exchangeDriveCode,
  fetchDriveAccountEmail,
  saveDriveConnection,
} from "@/lib/drive";

/**
 * GET /api/backup/drive/callback — Google redirects here after the
 * Principal approves Drive access. Verifies the `state` nonce against the
 * cookie set by /connect (so a callback cannot be replayed for another
 * school), exchanges the code for tokens, and stores them ENCRYPTED.
 * Then back to /settings with ?drive=connected (or ?drive=error).
 * The Google account connected here is the Principal's OWN — their
 * backups go to their Drive only.
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.redirect(new URL("/login", req.url));
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieStore = await cookies();
  const savedRaw = cookieStore.get(DRIVE_OAUTH_STATE_COOKIE)?.value;
  let stateOk = false;
  try {
    const saved = savedRaw ? (JSON.parse(savedRaw) as { nonce?: unknown; kind?: unknown }) : null;
    stateOk = !!saved && saved.kind === "school" && typeof saved.nonce === "string" && saved.nonce === state;
  } catch {
    stateOk = false;
  }
  const done = (result: "connected" | "error") => {
    const res = NextResponse.redirect(new URL(`/settings?drive=${result}`, req.url));
    res.cookies.set(DRIVE_OAUTH_STATE_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
    return res;
  };
  if (!code || !stateOk) return done("error");
  try {
    const redirectUri = `${url.origin}/api/backup/drive/callback`;
    const tokens = await exchangeDriveCode(code, redirectUri);
    const email = await fetchDriveAccountEmail(tokens.accessToken);
    await saveDriveConnection(getDb(), { kind: "school", schoolId: user.schoolId }, tokens, email);
    return done("connected");
  } catch {
    return done("error");
  }
}
