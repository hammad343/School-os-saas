import { NextResponse } from "next/server";
import { ensureMigrated } from "@/db/migrate-pglite";

/**
 * POST /api/schools/signup — CLOSED (spec §3). Public self-signup no
 * longer exists: a school cannot create itself. New schools are created
 * ONLY by the super-admin at /admin → POST /api/admin/schools. This
 * route answers 410 Gone so any stale client gets a clear pointer
 * instead of silently creating a school.
 */
export async function POST() {
  await ensureMigrated();
  return NextResponse.json(
    { error: "نیا اسکول خود رجسٹر نہیں ہو سکتا — نیا اسکول صرف ایڈمن بناتا ہے۔ رجسٹریشن کے لیے ایڈمن سے رابطہ کریں۔" },
    { status: 410 },
  );
}
