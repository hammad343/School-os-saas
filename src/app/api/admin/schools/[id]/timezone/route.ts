import { getDb } from "@/db";
import { authAdmin, err, ok, parseId } from "@/lib/route-helpers";
import { setSchoolTimezone } from "@/lib/dates";

/**
 * PATCH /api/admin/schools/[id]/timezone — super-admin sets a school's
 * timezone (M16). Admin-only. The value must be a real IANA name
 * (e.g. Asia/Karachi, America/New_York, Europe/London); anything else
 * is 400, never a silent fallback. Default for a school with no
 * explicit value stays Asia/Karachi (the column default).
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authAdmin();
  if (denied) return denied.response;
  const id = parseId((await params).id);
  if (id === null) return err("School id is required.", 400);
  const body = await req.json().catch(() => null);
  const timezone = typeof body?.timezone === "string" ? body.timezone.trim() : "";
  try {
    const saved = await setSchoolTimezone(getDb(), id, timezone);
    return ok({ ok: true, schoolId: id, timezone: saved });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    if (message.includes("Timezone")) return err(message, 400);
    if (message.includes("School nahi mili")) return err("School nahi mila.", 404);
    throw e;
  }
}
