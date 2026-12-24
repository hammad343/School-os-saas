import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { ForbiddenError, requireRole, UnauthorizedError } from "@/lib/auth";
import { buildDriveAuthUrl, DRIVE_OAUTH_STATE_COOKIE, isDriveConfigured, signDriveState } from "@/lib/drive";

/**
 * GET /api/backup/drive/connect — start the Google Drive OAuth flow for
 * the Principal's OWN account (school backups land in THEIR Drive).
 * Returns { url } for the browser to navigate to. When the OAuth client
 * is not configured (no GOOGLE_CLIENT_ID/SECRET yet), answers 503 with
 * configured:false — the UI then shows "not configured" and the backup
 * button keeps working via the download fallback.
 */
export async function GET(req: Request) {
  let user: Awaited<ReturnType<typeof requireRole>>;
  try {
    user = await requireRole("principal");
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return NextResponse.json({ error: "Sign-in required." }, { status: 401 });
    }
    if (err instanceof ForbiddenError) {
      return NextResponse.json({ error: "Backup sirf Principal kar sakta hai." }, { status: 403 });
    }
    throw err;
  }
  if (!isDriveConfigured()) {
    return NextResponse.json(
      {
        configured: false,
        error:
          "Google Drive connect nahi hai — GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET abhi set nahi hue. Backup phir bhi download ho jayega.",
      },
      { status: 503 },
    );
  }
  const nonce = randomBytes(16).toString("hex");
  const redirectUri = `${new URL(req.url).origin}/api/backup/drive/callback`;
  // H9: the state is signed and bound to THIS principal + school.
  const state = signDriveState({ nonce, kind: "school", userId: user.id, schoolId: user.schoolId });
  const url = buildDriveAuthUrl(redirectUri, state);
  const res = NextResponse.json({ configured: true, url });
  res.cookies.set(DRIVE_OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return res;
}
