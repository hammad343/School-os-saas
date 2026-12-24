import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { AdminUnauthorizedError, requireAdmin } from "@/lib/admin-auth";
import { buildDriveAuthUrl, DRIVE_OAUTH_STATE_COOKIE, isDriveConfigured } from "@/lib/drive";
import { signDriveState } from "@/lib/drive";

/**
 * GET /api/admin/backup/drive/connect — start the Google Drive OAuth flow
 * for the SUPER-ADMIN's own account (full-system backups land in THEIR
 * Drive). When the OAuth client is not configured yet, answers 503 with
 * configured:false — the backup button keeps working via download.
 */
export async function GET(req: Request) {
  let admin: Awaited<ReturnType<typeof requireAdmin>>;
  try {
    admin = await requireAdmin();
  } catch (err) {
    if (err instanceof AdminUnauthorizedError) {
      return NextResponse.json({ error: "Admin sign-in required." }, { status: 401 });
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
  const redirectUri = `${new URL(req.url).origin}/api/admin/backup/drive/callback`;
  // H9 (v9, coordinator merge — same signing as the school flow): the
  // state is HMAC-signed and bound to THIS super-admin, so a forged
  // state cannot attach someone else's Drive.
  const state = signDriveState({ nonce, kind: "admin", userId: admin.id, adminUserId: admin.id });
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
