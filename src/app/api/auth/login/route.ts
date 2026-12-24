import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { getDb } from "@/db";
import { ensureMigrated } from "@/db/migrate-pglite";
import { createSession, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth";
import { loginWithPin } from "@/lib/setup";
import { SCHOOL_CODE_INVALID_UR, schoolCodeMatchesSchool } from "@/lib/schools";
import {
  getTrustedClientIp,
  releaseSchoolLoginIp,
  reserveSchoolLoginIp,
} from "@/lib/rate-limit";

const loginSchema = z.object({
  // The login page resolves the school from its link code (spec §4)
  // and sends that schoolId. A login without a school is rejected
  // rather than silently resolved to a default school.
  schoolId: z.number().int().positive(),
  userId: z.number().int().positive(),
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits."),
  // H3: the school's login-link code — the page sends the `t` from its
  // own link, and the route refuses when the code names another school
  // (or no school). A bare schoolId + userId must never be enough to
  // guess PINs or lock out another school's users.
  t: z.string().min(1, "Login link code is required."),
});

/**
 * POST /api/auth/login — PIN login, school-bound. 5 wrong PINs → 15-minute
 * lockout. An expired/suspended school is refused with 403 + the Urdu
 * subscription message (spec §4/§6) — that check runs inside
 * `loginWithPin`, before any PIN attempt is counted. The school code
 * `t` must name this school (H3), and a per-IP limit (20 failures /
 * 15 min, reserve-before-check) caps guessing across accounts from one
 * address. A failed login keeps its IP reservation; a successful one
 * releases it.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid login data." }, { status: 400 });
  }
  const ip = getTrustedClientIp(req);
  const ipCheck = reserveSchoolLoginIp(ip);
  if (!ipCheck.allowed) {
    return NextResponse.json(
      {
        error: `Bohat zyada login koshishain. ${Math.ceil(ipCheck.retryAfterSeconds / 60)} minute baad dobara koshish karein.`,
      },
      { status: 429 },
    );
  }
  try {
    await ensureMigrated();
    const db = getDb();
    if (!(await schoolCodeMatchesSchool(db, parsed.data.schoolId, parsed.data.t))) {
      return NextResponse.json({ error: SCHOOL_CODE_INVALID_UR }, { status: 401 });
    }
    const result = await loginWithPin(parsed.data.userId, parsed.data.pin, parsed.data.schoolId);
    if (!result.ok) {
      return NextResponse.json({ error: result.reason }, { status: result.status ?? 401 });
    }
    releaseSchoolLoginIp(ip);
    const token = await createSession(result.userId as number, result.schoolId as number);
    const cookieStore = await cookies();
    cookieStore.set(SESSION_COOKIE, token, sessionCookieOptions());
    return NextResponse.json({ ok: true });
  } catch (err) {
    releaseSchoolLoginIp(ip);
    throw err;
  }
}
