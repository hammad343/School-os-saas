import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import {
  ADMIN_SESSION_COOKIE,
  adminSessionCookieOptions,
  createAdminSession,
  loginAdmin,
} from "@/lib/admin-auth";
import { checkAdminLoginIp, recordAdminLoginIpFailure } from "@/lib/rate-limit";

const adminLoginSchema = z.object({
  email: z.string().trim().email("Email is not valid."),
  // One credential field: the strong password, or the legacy 4–6 digit
  // PIN while the account has no password set (loginAdmin decides).
  // The form sends `password`; older callers may still send `pin`.
  password: z.string().min(1).max(200).optional(),
  pin: z.string().regex(/^\d{4,6}$/).optional(),
});

/**
 * POST /api/admin/login — super-admin sign-in (spec §5). Email +
 * password (or legacy PIN) against `admin_users`. Mints the SEPARATE
 * admin session cookie (`school_admin_session`) — never the school
 * cookie. Two rate limits guard it: per-IP (10 failures / 15 min) and
 * per-account lockout (5 failures → 15 min, in loginAdmin). Wrong
 * credentials answer 401 with ONE generic message (no user-enumeration
 * detail); a lockout answers 429.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = adminLoginSchema.safeParse(body);
  const credential = parsed.success ? (parsed.data.password ?? parsed.data.pin) : undefined;
  if (!parsed.success || !credential) {
    return NextResponse.json({ error: "Invalid login data." }, { status: 400 });
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const ipCheck = checkAdminLoginIp(ip);
  if (!ipCheck.allowed) {
    return NextResponse.json(
      {
        error: `Bohat zyada login koshishain. ${Math.ceil(ipCheck.retryAfterSeconds / 60)} minute baad dobara koshish karein.`,
      },
      { status: 429 },
    );
  }
  const result = await loginAdmin(parsed.data.email, credential);
  if (!result.ok) {
    recordAdminLoginIpFailure(ip);
    if (result.locked) {
      return NextResponse.json({ error: result.reason }, { status: 429 });
    }
    return NextResponse.json({ error: result.reason }, { status: 401 });
  }
  const token = await createAdminSession(result.adminId);
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_SESSION_COOKIE, token, adminSessionCookieOptions());
  return NextResponse.json({ ok: true });
}
