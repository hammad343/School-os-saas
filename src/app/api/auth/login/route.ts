import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { createSession, SESSION_COOKIE, sessionCookieOptions } from "@/lib/auth";
import { loginWithPin } from "@/lib/setup";

const loginSchema = z.object({
  // The login page resolves the school from its link code (spec §4)
  // and sends that schoolId. A login without a school is rejected
  // rather than silently resolved to a default school.
  schoolId: z.number().int().positive(),
  userId: z.number().int().positive(),
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits."),
});

/**
 * POST /api/auth/login — PIN login, school-bound. 5 wrong PINs → 15-minute
 * lockout. An expired/suspended school is refused with 403 + the Urdu
 * subscription message (spec §4/§6) — that check runs inside
 * `loginWithPin`, before any PIN attempt is counted.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid login data." }, { status: 400 });
  }
  const result = await loginWithPin(parsed.data.userId, parsed.data.pin, parsed.data.schoolId);
  if (!result.ok) {
    return NextResponse.json({ error: result.reason }, { status: result.status ?? 401 });
  }
  const token = await createSession(result.userId as number, result.schoolId as number);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, sessionCookieOptions());
  return NextResponse.json({ ok: true });
}
