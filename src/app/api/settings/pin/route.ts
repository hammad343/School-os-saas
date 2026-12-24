import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { authUser, err, ok } from "@/lib/route-helpers";
import { changeOwnPin, PinError } from "@/lib/pins";

/** POST /api/settings/pin — change your OWN PIN (old PIN must verify). */
const pinSchema = z.object({
  oldPin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits."),
  newPin: z.string().regex(/^\d{4,6}$/, "PIN must be 4–6 digits."),
});

export async function POST(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = pinSchema.safeParse(body);
  if (!parsed.success) return err("PIN must be 4–6 digits.", 400);
  try {
    await changeOwnPin(getDb(), r.user, parsed.data.oldPin, parsed.data.newPin);
    return ok({ ok: true });
  } catch (e) {
    if (e instanceof PinError) return err(e.message, e.status);
    throw e;
  }
}
