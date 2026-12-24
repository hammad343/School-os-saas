import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { ForbiddenError, requireRole, UnauthorizedError } from "@/lib/auth";
import {
  DRIVE_OAUTH_STATE_COOKIE,
  exchangeDriveCode,
  fetchDriveAccountEmail,
  saveDriveConnection,
} from "@/lib/drive";
import { verifyDriveState } from "@/lib/drive";

/**
 * GET /api/backup/drive/callback — Google redirects here after the
 * Principal approves Drive access. H9: ONLY the principal may finish
 * the flow (`requireRole("principal")` — the old code only checked for
 * any logged-in user), and the `state` must be the SIGNED value issued
 * by /connect, matching the cookie AND bound to this principal + this
 * school — a forged state, or a state issued to another user/school,
 * is refused. Then exchanges the code for tokens and stores them
 * ENCRYPTED. Back to /settings with ?drive=connected (or ?drive=error).
 * The Google account connected here is the Principal's OWN — their
 * backups go to their Drive only.
 */
export async function GET(req: Request) {
  let user: Awaited<ReturnType<typeof requireRole>>;
  try {
    user = await requireRole("principal");
  } catch (err) {
    if (err instanceof UnauthorizedError) return NextResponse.redirect(new URL("/login", req.url));
    if (err instanceof ForbiddenError) {
      return NextResponse.redirect(new URL("/settings?drive=error", req.url));
    }
    throw err;
  }
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookieStore = await cookies();
  const savedRaw = cookieStore.get(DRIVE_OAUTH_STATE_COOKIE)?.value;
  // The state must be the exact signed value /connect issued (cookie
  // match), its signature must verify, and it must be bound to THIS
  // principal + THIS school.
  const verified = verifyDriveState(state);
  const stateOk =
    !!state &&
    state === savedRaw &&
    !!verified &&
    verified.kind === "school" &&
    verified.userId === user.id &&
    verified.schoolId === user.schoolId;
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
