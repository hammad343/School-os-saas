import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { ensureMigrated } from "@/db/migrate-pglite";
import { adminUsers } from "@/db/schema";
import { createAdminUser, SETUP_TOKEN_ENV_VAR, verifySetupToken } from "@/lib/admin-auth";

const setupSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(200),
  email: z.string().trim().email("Email is not valid.").max(200),
  // Strong password (preferred) or the legacy 4–6 digit PIN.
  password: z.string().min(1).max(200).optional(),
  pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits.").optional(),
  // M14: the first-admin setup token (SETUP_TOKEN env var on the server).
  // Without it, setup is refused — an empty admin table must never mean
  // an open door.
  token: z.string().min(1, "Setup token is required."),
});

/**
 * POST /api/admin/setup — SAAS DEPLOY ONLY (not in the SaaS source repo).
 * Creates the FIRST super-admin account, and only the first: if ANY admin
 * row already exists the route answers 403. The credential comes from
 * Naeem himself (strong password preferred, legacy PIN accepted), is
 * bcrypt-hashed by createAdminUser, and is never logged.
 * The Postgres-only scripts/create-admin.mjs cannot run on this PGlite
 * deploy (no shell on shared hosting), so this route is the way in.
 * M14: the caller must also supply the setup token (`token` field,
 * matched against the SETUP_TOKEN env var). Secure default: when the
 * env var is NOT configured, setup is DENIED with a 503 naming the var
 * — an empty admin table never means an open door. The live site
 * already has a super-admin, so production setup is unreachable there;
 * a fresh install needs the token set on the server first.
 */
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = setupSchema.safeParse(body);
  const hasCredential =
    parsed.success && (parsed.data.password !== undefined || parsed.data.pin !== undefined);
  if (!parsed.success || !hasCredential) {
    return NextResponse.json(
      { error: parsed.success ? "Password ya PIN zaroori hai." : (parsed.error.issues[0]?.message ?? "Invalid data.") },
      { status: 400 },
    );
  }
  const tokenCheck = verifySetupToken(parsed.data.token);
  if (!tokenCheck.ok) {
    if (tokenCheck.unconfigured) {
      return NextResponse.json(
        {
          error: `Admin setup is not configured — set the ${SETUP_TOKEN_ENV_VAR} environment variable on the server first.`,
        },
        { status: 503 },
      );
    }
    return NextResponse.json({ error: "Setup token ghalat hai." }, { status: 403 });
  }
  try {
    await ensureMigrated();
    const db = getDb();
    const existing = await db.select({ id: adminUsers.id }).from(adminUsers).limit(1);
    if (existing.length > 0) {
      return NextResponse.json({ error: "Admin account already exists." }, { status: 403 });
    }
    const admin = await createAdminUser({
      name: parsed.data.name,
      email: parsed.data.email,
      password: parsed.data.password,
      pin: parsed.data.pin,
    });
    return NextResponse.json({ ok: true, email: admin.email }, { status: 201 });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const message = err instanceof Error ? err.message : "";
    if (code === "23505" || message.includes("duplicate key")) {
      return NextResponse.json({ error: "An admin with this email already exists." }, { status: 409 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Admin setup failed." },
      { status: 400 },
    );
  }
}
