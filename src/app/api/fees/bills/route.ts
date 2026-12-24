import { NextResponse } from "next/server";
import { getDb } from "@/db";
import { authRole, authUser, err, ok } from "@/lib/route-helpers";
import { generateBills, listBills, FeeError } from "@/lib/fees";
import { visibleStudentIds } from "@/lib/scope";

/** GET /api/fees/bills?month=YYYY-MM — bills in this school (parent: linked children only; branch-scoped: own branch only). */
export async function GET(req: Request) {
  const r = await authUser();
  if ("response" in r) return r.response;
  const params = new URL(req.url).searchParams;
  const month = params.get("month") ?? undefined;
  const branchRaw = params.get("branchId");
  const branchId = branchRaw === null ? undefined : branchRaw === "" ? null : Number(branchRaw);
  if (branchId !== undefined && branchId !== null && !Number.isInteger(branchId)) return err("branchId is not valid.", 400);
  let rows = await listBills(getDb(), r.user.schoolId, month);
  // Branch (spec §15): a branch-scoped user sees only their branch's
  // bills (the bill's branch is the student's branch at generation
  // time); a principal may filter by branch.
  const effectiveBranch = r.user.branchId !== null && r.user.branchId !== undefined ? r.user.branchId : branchId;
  if (effectiveBranch !== undefined) rows = rows.filter((b) => b.branchId === effectiveBranch);
  if (r.user.role === "parent") {
    const ids = await visibleStudentIds(getDb(), r.user);
    if (ids !== null) return ok({ bills: rows.filter((b) => ids.includes(b.studentId)) });
  }
  if (r.user.role === "teacher") {
    const ids = await visibleStudentIds(getDb(), r.user);
    if (ids !== null) return ok({ bills: rows.filter((b) => ids.includes(b.studentId)) });
  }
  return ok({ bills: rows });
}

/** POST /api/fees/bills — generate one bill per active student for a month (principal / admin / accountant). */
export async function POST(req: Request) {
  const r = await authRole("principal", "admin", "accountant");
  if ("response" in r) return r.response;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return err("Invalid bill data.", 400);
  try {
    const result = await generateBills(
      getDb(),
      r.user.schoolId,
      {
        month: String(body.month ?? ""),
        fineAmount: Number(body.fineAmount ?? 0),
      },
      r.user,
    );
    return ok({ ok: true, ...result }, 201);
  } catch (e) {
    if (e instanceof FeeError) return err(e.message, e.status);
    throw e;
  }
}
