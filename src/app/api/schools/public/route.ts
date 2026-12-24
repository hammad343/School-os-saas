import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { ensureMigrated } from "@/db/migrate-pglite";
import { SCHOOL_CODE_INVALID_UR, resolveSchoolByCode } from "@/lib/schools";

/**
 * GET /api/schools/public — resolve ONE school from its login-link code
 * (spec §4).
 *
 * - `?t=<code>` → ONLY that school (id, name, city, status). The code
 *   itself is the secret: without it, no school is ever named.
 * - Without `?t=` → **410 Gone** — the public school list is REMOVED.
 * - Unknown / malformed code → 404 with the SAME generic Urdu message
 *   every time — no "not found" distinction that would let anyone
 *   enumerate codes, and no school info of any kind.
 *
 * Public on purpose: the login page needs it BEFORE any session exists.
 * Returns id, name, city, status ONLY — no emails, no phones, no user
 * lists. The code alone opens nothing: the PIN is still required, and
 * the users + login routes enforce the subscription again server-side.
 */
export async function GET(req: Request) {
  await ensureMigrated();
  const code = new URL(req.url).searchParams.get("t");
  if (!code) {
    return NextResponse.json(
      {
        error:
          "اسکولوں کی فہرست اب یہاں نہیں ملتی — لاگ ان کے لیے اپنی اسکول کا لاگ ان لنک استعمال کریں۔",
      },
      { status: 410 },
    );
  }
  const db = getDb();
  const school = await resolveSchoolByCode(db, code);
  if (!school) {
    return NextResponse.json({ error: SCHOOL_CODE_INVALID_UR }, { status: 404 });
  }
  return NextResponse.json({ school });
}
