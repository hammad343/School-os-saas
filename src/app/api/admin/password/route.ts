import { NextResponse } from "next/server";
import { z } from "zod";
import {
  AdminUnauthorizedError,
  isValidAdminPassword,
  requireAdmin,
  setAdminPassword,
} from "@/lib/admin-auth";

const passwordSchema = z.object({
  current: z.string().min(1, "Maujooda password ya PIN likhein."),
  next: z.string().min(1, "Naya password likhein.").max(200),
  nextConfirm: z.string().min(1, "Naya password dobara likhein."),
});

/**
 * POST /api/admin/password — the logged-in super-admin sets (or changes)
 * their own password (P0, Madrasa v7 pattern). Admin-only
 * (`requireAdmin()`). The current credential (password if one is set,
 * else the legacy PIN) must verify first; the new password must be
 * strong (min 8 chars, a letter and a number). Once set, the old PIN
 * stops working. This is the migration path for the existing PIN-based
 * admin account — it is also how the lockout is cleared after a lock.
 */
export async function POST(req: Request) {
  try {
    await requireAdmin();
  } catch (err) {
    if (err instanceof AdminUnauthorizedError) {
      return NextResponse.json({ error: "Admin sign-in required." }, { status: 401 });
    }
    throw err;
  }
  const body = await req.json().catch(() => null);
  const parsed = passwordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid data." },
      { status: 400 },
    );
  }
  const { current, next, nextConfirm } = parsed.data;
  if (next !== nextConfirm) {
    return NextResponse.json({ error: "Dono naye password aik jaisay nahi hain." }, { status: 400 });
  }
  if (!isValidAdminPassword(next)) {
    return NextResponse.json(
      { error: "Password kam az kam 8 harf ka ho, jis mein aik harf aur aik hindsa ho." },
      { status: 400 },
    );
  }
  try {
    const admin = await requireAdmin();
    await setAdminPassword({ adminId: admin.id, currentCredential: current, newPassword: next });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Password badalna nakaam hua." },
      { status: 400 },
    );
  }
}
