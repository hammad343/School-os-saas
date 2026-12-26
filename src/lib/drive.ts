import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { driveConnections } from "@/db/schema";
import { decryptToken, encryptToken, isDriveEncryptionConfigured } from "./drive-crypto";

/**
 * drive.ts — Google Drive OAuth (drive.file scope) + upload, for manual
 * backups (SaaS v2, Workstream B).
 *
 * NO googleapis dependency: the whole flow is plain `fetch` against
 * Google's OAuth 2.0 + Drive v3 REST endpoints, which keeps the bundle
 * small and the flow fully mockable in tests (every function takes an
 * optional `fetchFn`; tests inject a fake, production passes nothing).
 *
 * Owners: a school's Principal connects THEIR OWN Google account (their
 * backups land in their Drive); the super-admin connects THEIRS (full
 * system dumps land in the admin's Drive). The two owners never share a
 * connection row.
 *
 * NO Google Cloud OAuth client exists yet — the client id/secret come
 * from env (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`). When they are
 * absent, `isDriveConfigured()` is false and the app degrades gracefully:
 * the connect button shows "not configured" and the backup button always
 * downloads the file locally. See the Google Cloud setup steps in
 * SAAS-SPEC.md (Workstream B) — project, consent screen, web-application
 * credentials, the two authorized redirect URIs, drive.file scope.
 *
 * Tokens are NEVER logged and NEVER returned by any API — they live
 * encrypted in `drive_connections` and are decrypted only in-process to
 * call Google.
 */

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Cookie holding the OAuth `state` nonce (set by /connect, verified on /callback). */
export const DRIVE_OAUTH_STATE_COOKIE = "drive_oauth_state";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

/**
 * H9 (v9): the OAuth `state` is SIGNED and bound to the user + school,
 * so a state value cannot be forged by hand to attach someone else's
 * Drive. Format: `base64url(payload).hex-hmac` where the HMAC key is
 * derived from SESSION_SECRET with its own purpose string (never the
 * secret itself). The signed string travels both as the `state` query
 * param (to Google and back) and in the cookie — the callback requires
 * them to match AND the signature to verify AND the bound user/school
 * to be the caller.
 *
 * NOTE: these helpers live in lib/drive.ts (not in the connect route)
 * because Next.js route files may only export HTTP handlers — an
 * exported helper in a route file fails `next build` ("not a valid
 * Route export field").
 */
export interface DriveStatePayload {
  nonce: string;
  kind: "school" | "admin";
  userId: number;
  schoolId?: number;
  adminUserId?: number;
}

function driveStateKey(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("SESSION_SECRET is not set.");
  return createHmac("sha256", secret).update("school-os-drive-state-v1").digest();
}

/** Sign a state payload (see above). */
export function signDriveState(payload: DriveStatePayload): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", driveStateKey()).update(body).digest("hex");
  return `${body}.${sig}`;
}

/** Verify a signed state string; the payload, or null when forged / tampered / malformed. */
export function verifyDriveState(raw: string | null | undefined): DriveStatePayload | null {
  if (!raw) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  let expected: string;
  try {
    expected = createHmac("sha256", driveStateKey()).update(body).digest("hex");
  } catch {
    return null;
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as DriveStatePayload;
    if (!parsed || typeof parsed.nonce !== "string") return null;
    if (parsed.kind !== "school" && parsed.kind !== "admin") return null;
    if (typeof parsed.userId !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

export type DriveOwner =
  | { kind: "school"; schoolId: number }
  | { kind: "admin"; adminUserId: number };

export interface DriveTokens {
  accessToken: string;
  refreshToken: string | null;
  /** Seconds until the access token expires (Google: 3600). */
  expiresIn: number;
  scope: string | null;
}

export interface DriveConnection {
  owner: DriveOwner;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scope: string | null;
  driveEmail: string | null;
}

export class DriveError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "DriveError";
    this.status = status;
  }
}

type FetchFn = typeof fetch;

/** Are the Google OAuth client credentials present (can Drive be used at all)? */
export function isDriveConfigured(): boolean {
  return !!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET;
}

export { isDriveEncryptionConfigured };

function clientId(): string {
  const id = process.env.GOOGLE_CLIENT_ID;
  if (!id) throw new DriveError("Google Drive is not configured (GOOGLE_CLIENT_ID is missing).", 503);
  return id;
}

function clientSecret(): string {
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!secret) throw new DriveError("Google Drive is not configured (GOOGLE_CLIENT_SECRET is missing).", 503);
  return secret;
}

/**
 * The OAuth authorization URL the user's browser is sent to. `redirectUri`
 * must EXACTLY match one of the authorized redirect URIs registered in
 * Google Cloud (school callback or admin callback). `access_type=offline`
 * + `prompt=consent` force Google to issue a refresh token, so backups
 * keep working without re-login.
 */
export function buildDriveAuthUrl(redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: redirectUri,
    response_type: "code",
    scope: DRIVE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    state,
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

/** Exchange the `code` from Google's callback for access + refresh tokens. */
export async function exchangeDriveCode(
  code: string,
  redirectUri: string,
  fetchFn: FetchFn = fetch,
): Promise<DriveTokens> {
  const res = await fetchFn(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: clientId(),
      client_secret: clientSecret(),
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof data.access_token !== "string") {
    throw new DriveError(
      `Google token exchange failed (${res.status}). ${(typeof data.error_description === "string" && data.error_description) || "Check the OAuth client credentials and redirect URI."}`,
      502,
    );
  }
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
    expiresIn: typeof data.expires_in === "number" ? data.expires_in : 3600,
    scope: typeof data.scope === "string" ? data.scope : null,
  };
}

/** Trade a refresh token for a fresh access token (Google may rotate the refresh token — keep the new one when returned). */
export async function refreshDriveAccessToken(
  refreshToken: string,
  fetchFn: FetchFn = fetch,
): Promise<DriveTokens> {
  const res = await fetchFn(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: clientId(),
      client_secret: clientSecret(),
      grant_type: "refresh_token",
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof data.access_token !== "string") {
    throw new DriveError(
      `Google token refresh failed (${res.status}). The Drive connection may need to be re-connected.`,
      502,
    );
  }
  return {
    accessToken: data.access_token,
    // Google usually does NOT rotate the refresh token on refresh — keep
    // the old one when none is returned.
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : refreshToken,
    expiresIn: typeof data.expires_in === "number" ? data.expires_in : 3600,
    scope: typeof data.scope === "string" ? data.scope : null,
  };
}

/** Best-effort account email for display ("Connected as …") — never required. */
export async function fetchDriveAccountEmail(
  accessToken: string,
  fetchFn: FetchFn = fetch,
): Promise<string | null> {
  try {
    const res = await fetchFn(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return typeof data.email === "string" ? data.email : null;
  } catch {
    return null;
  }
}

/**
 * Upload a file to the connected Google Drive (multipart upload). With
 * the drive.file scope the file is visible only to this app + the user.
 * Returns the Drive file id. Throws DriveError on failure — callers fall
 * back to the local download.
 *
 * C3 close-out (v12): `content` may be a Buffer (a gzipped backup —
 * the normal case now) or a string (legacy callers / tests). A Buffer
 * is sent as raw bytes with mimeType application/gzip; a string keeps
 * the old behaviour. Google's multipart upload caps at 5 MB, so the
 * gzip format is what makes large-school Drive backups work at all.
 */
export async function uploadFileToDrive(
  accessToken: string,
  filename: string,
  content: string | Buffer,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const boundary = `school-os-backup-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const isBinary = Buffer.isBuffer(content);
  const mimeType = isBinary ? "application/gzip" : "application/sql";
  const metadata = JSON.stringify({ name: filename, mimeType });
  const head = Buffer.from(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
      `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    "utf8",
  );
  const tail = Buffer.from(`\r\n--${boundary}--`, "utf8");
  const body = isBinary
    ? Buffer.concat([head, content, tail])
    : head.toString("utf8") + content + tail.toString("utf8");
  const res = await fetchFn(GOOGLE_UPLOAD_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof data.id !== "string") {
    throw new DriveError(`Google Drive upload failed (${res.status}).`, 502);
  }
  return data.id;
}

function ownerWhere(owner: DriveOwner) {
  return owner.kind === "school"
    ? and(eq(driveConnections.ownerType, "school"), eq(driveConnections.schoolId, owner.schoolId))
    : and(eq(driveConnections.ownerType, "admin"), eq(driveConnections.adminUserId, owner.adminUserId));
}

/**
 * Save (insert or replace) an owner's Drive connection. Tokens are
 * encrypted before they touch the DB; the plaintext is never stored or
 * logged. One connection per owner — reconnecting replaces the old one.
 */
export async function saveDriveConnection(
  db: Db,
  owner: DriveOwner,
  tokens: DriveTokens,
  driveEmail: string | null = null,
): Promise<void> {
  const encryptedAccessToken = encryptToken(tokens.accessToken);
  const encryptedRefreshToken = tokens.refreshToken ? encryptToken(tokens.refreshToken) : null;
  const expiresAt = new Date(Date.now() + tokens.expiresIn * 1000);
  const values =
    owner.kind === "school"
      ? {
          ownerType: "school",
          schoolId: owner.schoolId,
          adminUserId: null,
          encryptedAccessToken,
          encryptedRefreshToken,
          expiresAt,
          scope: tokens.scope,
          driveEmail,
        }
      : {
          ownerType: "admin",
          schoolId: null,
          adminUserId: owner.adminUserId,
          encryptedAccessToken,
          encryptedRefreshToken,
          expiresAt,
          scope: tokens.scope,
          driveEmail,
        };
  const existing = await db.select({ id: driveConnections.id }).from(driveConnections).where(ownerWhere(owner)).limit(1);
  if (existing.length > 0) {
    await db
      .update(driveConnections)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(driveConnections.id, existing[0].id));
  } else {
    await db.insert(driveConnections).values(values);
  }
}

/** Load an owner's connection with tokens DECRYPTED (in-process only — never return this from an API). */
export async function getDriveConnection(db: Db, owner: DriveOwner): Promise<DriveConnection | null> {
  const [row] = await db.select().from(driveConnections).where(ownerWhere(owner)).limit(1);
  if (!row) return null;
  return {
    owner,
    accessToken: decryptToken(row.encryptedAccessToken),
    refreshToken: row.encryptedRefreshToken ? decryptToken(row.encryptedRefreshToken) : null,
    expiresAt: row.expiresAt,
    scope: row.scope,
    driveEmail: row.driveEmail,
  };
}

/** Public status for the UI: connected or not, and as which account (no tokens). */
export async function getDriveConnectionStatus(
  db: Db,
  owner: DriveOwner,
): Promise<{ connected: boolean; driveEmail: string | null }> {
  const [row] = await db
    .select({ driveEmail: driveConnections.driveEmail })
    .from(driveConnections)
    .where(ownerWhere(owner))
    .limit(1);
  return { connected: !!row, driveEmail: row?.driveEmail ?? null };
}

/** Disconnect: delete the owner's stored tokens. */
export async function deleteDriveConnection(db: Db, owner: DriveOwner): Promise<void> {
  await db.delete(driveConnections).where(ownerWhere(owner));
}

/**
 * A usable access token for an owner: the stored one when still valid,
 * otherwise a refresh (and the refreshed tokens are saved back). Returns
 * null when there is no connection, or when the token is expired and no
 * refresh token exists (the owner must reconnect). A failed refresh also
 * returns null — the caller falls back to the local download.
 */
export async function getValidAccessToken(
  db: Db,
  owner: DriveOwner,
  fetchFn: FetchFn = fetch,
): Promise<string | null> {
  const conn = await getDriveConnection(db, owner);
  if (!conn) return null;
  // 60s of grace so a token expiring mid-upload does not fail the backup.
  if (conn.expiresAt && conn.expiresAt.getTime() > Date.now() + 60_000) {
    return conn.accessToken;
  }
  if (!conn.refreshToken) return null;
  try {
    const refreshed = await refreshDriveAccessToken(conn.refreshToken, fetchFn);
    await saveDriveConnection(db, owner, refreshed, conn.driveEmail);
    return refreshed.accessToken;
  } catch {
    return null;
  }
}
