import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { visibleStudentIds } from "@/lib/scope";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export const dynamic = "force-dynamic";
import { and, desc, eq, inArray } from "drizzle-orm";
import { classes, feeBills, feePayments, students } from "@/db/schema";
import { formatRs } from "@/lib/format";
import { currentMonthForSchool } from "@/lib/dates";
import { ApiForm } from "../forms";
import { PayForm } from "./PayForm";
import { VoidBillForm } from "./VoidBillForm";
import { ReversePaymentForm } from "./ReversePaymentForm";

export default async function FeesPage({ searchParams }: { searchParams: Promise<{ month?: string; pay?: string; void?: string; reverse?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const lang = await getLang();
  const t = getT(lang);
  const db = getDb();
  const params = await searchParams;
  const month = params.month ?? (await currentMonthForSchool(db, user.schoolId));
  // P0: the old page loaded ALL bills + ALL students for every role —
  // a parent saw every family's bills. Teacher: assigned classes only;
  // parent: linked children only.
  const allBills = await db.select().from(feeBills).where(eq(feeBills.schoolId, user.schoolId));
  const ids = await visibleStudentIds(db, user);
  const bills = ids === null ? allBills : allBills.filter((b) => ids.includes(b.studentId));
  const monthBills = bills.filter((b) => b.month === month);
  const allStudents = await db.select().from(students).where(eq(students.schoolId, user.schoolId));
  const visibleStudents = ids === null ? allStudents : allStudents.filter((s) => ids.includes(s.id));
  const studentById = new Map(visibleStudents.map((s) => [s.id, s]));
  const allClasses = await db.select().from(classes).where(eq(classes.schoolId, user.schoolId));
  const classById = new Map(allClasses.map((c) => [c.id, c]));
  // C2 (v9): the bill to pay is picked from the row below (its "Pay"
  // button passes b.id) — never typed by hand. The old free ID field
  // invited typing the challan digits, which land on another student's
  // bill (challan numbers restart per school, bill IDs do not).
  const canPay = user.role === "principal" || user.role === "admin" || user.role === "accountant";
  const payId = params.pay ? Number(params.pay) : NaN;
  const payBillRow = Number.isInteger(payId) ? monthBills.find((b) => b.id === payId) ?? null : null;
  const payStudent = payBillRow ? studentById.get(payBillRow.studentId) : undefined;
  const payTarget =
    canPay && payBillRow && !payBillRow.voidedAt && payBillRow.status !== "carried" && payBillRow.totalAmount - payBillRow.amountPaid > 0
      ? {
          id: payBillRow.id,
          studentName: payStudent?.name ?? String(payBillRow.studentId),
          challanNo: payBillRow.challanNo,
          remaining: payBillRow.totalAmount - payBillRow.amountPaid,
        }
      : null;
  // H6 (v11): the bill to void is picked from the row's "Void" button
  // (?void=<id>) — same pattern as PayForm, never typed by hand.
  // Only unpaid, live bills are offered: a paid bill must be reversed
  // first (the API refuses a void on it).
  const voidId = params.void ? Number(params.void) : NaN;
  const voidBillRow = Number.isInteger(voidId) ? monthBills.find((b) => b.id === voidId) ?? null : null;
  const voidStudent = voidBillRow ? studentById.get(voidBillRow.studentId) : undefined;
  const voidTarget =
    canPay && voidBillRow && !voidBillRow.voidedAt && voidBillRow.status !== "carried" && voidBillRow.amountPaid === 0
      ? {
          id: voidBillRow.id,
          studentName: voidStudent?.name ?? String(voidBillRow.studentId),
          challanNo: voidBillRow.challanNo,
          totalAmount: voidBillRow.totalAmount,
          month: voidBillRow.month,
        }
      : null;
  // H6 (v11): this month's payments, so a wrong payment can be
  // reversed from the list below (its id comes from the row, never
  // typed by hand). Reversed payments stay visible, marked reversed.
  const monthPayments = canPay && monthBills.length > 0
    ? await db
        .select()
        .from(feePayments)
        .where(
          and(
            eq(feePayments.schoolId, user.schoolId),
            inArray(
              feePayments.billId,
              monthBills.map((b) => b.id),
            ),
          ),
        )
        .orderBy(desc(feePayments.paidAt))
    : [];
  const reverseId = params.reverse ? Number(params.reverse) : NaN;
  const reversePaymentRow = Number.isInteger(reverseId) ? monthPayments.find((p) => p.id === reverseId) ?? null : null;
  const reverseTarget =
    canPay && reversePaymentRow && !reversePaymentRow.reversedAt
      ? { id: reversePaymentRow.id, receiptNo: reversePaymentRow.receiptNo, amount: reversePaymentRow.amount }
      : null;

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("fees.title")}</h1>
      <p className="text-sm text-slate-600">{t("fees.noteNoGateway")}</p>
      <form method="get" className="card flex flex-wrap items-end gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("fees.month")}</span>
          <input type="month" name="month" defaultValue={month} className="field" />
        </label>
        <button type="submit" className="btn btn-secondary">{t("fees.show")}</button>
        <a href="/fees/heads" className="btn btn-secondary">{t("fees.headsTitle")}</a>
        <a href={`/fees/defaulters?month=${month}`} className="btn btn-secondary">{t("fees.defaultersLink")}</a>
      </form>

      <div className="card overflow-x-auto">
        {monthBills.length === 0 ? (
          <p className="text-slate-500">{t("fees.noBills", { month })}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-start">
                <th className="py-2">{t("fees.colChallan")}</th>
                <th className="py-2">{t("fees.colStudent")}</th>
                <th className="py-2">{t("fees.colTotal")}</th>
                <th className="py-2">{t("fees.colPaid")}</th>
                <th className="py-2">{t("fees.colRemaining")}</th>
                <th className="py-2">{t("fees.colStatus")}</th>
                {canPay ? <th className="py-2">{t("fees.pay")}</th> : null}
                {canPay ? <th className="py-2">{t("fees.colActions")}</th> : null}
              </tr>
            </thead>
            <tbody>
              {monthBills.map((b) => {
                const st = studentById.get(b.studentId);
                const remaining = b.totalAmount - b.amountPaid;
                return (
                  <tr key={b.id} className="border-b last:border-0">
                    <td className="py-2" dir="ltr">{b.challanNo}</td>
                    <td className="py-2">{st?.name ?? b.studentId}</td>
                    <td className="py-2">{formatRs(b.totalAmount)}</td>
                    <td className="py-2">{formatRs(b.amountPaid)}</td>
                    <td className="py-2">{formatRs(remaining)}</td>
                    <td className="py-2">
                      {b.voidedAt
                        ? t("fees.statusVoided")
                        : b.status === "paid"
                          ? t("fees.statusPaid")
                          : b.status === "partial"
                            ? t("fees.statusPartial")
                            : b.status === "carried"
                              ? t("fees.statusCarried")
                              : t("fees.statusDue")}
                    </td>
                    {canPay ? (
                      <td className="py-2">
                        {!b.voidedAt && b.status !== "carried" && remaining > 0 ? (
                          <a href={`/fees?month=${month}&pay=${b.id}`} className="btn btn-secondary">{t("fees.pay")}</a>
                        ) : null}
                      </td>
                    ) : null}
                    {canPay ? (
                      <td className="py-2">
                        {!b.voidedAt && b.status !== "carried" && b.amountPaid === 0 ? (
                          <a href={`/fees?month=${month}&void=${b.id}`} className="btn btn-secondary">{t("fees.void")}</a>
                        ) : null}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {(user.role === "principal" || user.role === "admin" || user.role === "accountant") && (
        <>
          <div className="card overflow-x-auto">
            <h2 className="mb-2 text-lg font-bold">{t("fees.paymentsTitle")}</h2>
            {monthPayments.length === 0 ? (
              <p className="text-slate-500">{t("fees.noPayments")}</p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-start">
                    <th className="py-2">{t("fees.colReceipt")}</th>
                    <th className="py-2">{t("fees.colStudent")}</th>
                    <th className="py-2">{t("fees.colAmount")}</th>
                    <th className="py-2">{t("fees.colMethod")}</th>
                    <th className="py-2">{t("fees.colStatus")}</th>
                    <th className="py-2">{t("fees.colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {monthPayments.map((p) => {
                    const bill = monthBills.find((b) => b.id === p.billId);
                    const st = bill ? studentById.get(bill.studentId) : undefined;
                    return (
                      <tr key={p.id} className="border-b last:border-0">
                        <td className="py-2" dir="ltr">{p.receiptNo}</td>
                        <td className="py-2">{st?.name ?? bill?.studentId ?? "—"}</td>
                        <td className="py-2">{formatRs(p.amount)}</td>
                        <td className="py-2">{p.method}</td>
                        <td className="py-2">{p.reversedAt ? t("fees.statusReversed") : t("fees.statusPaid")}</td>
                        <td className="py-2">
                          {!p.reversedAt ? (
                            <a href={`/fees?month=${month}&reverse=${p.id}`} className="btn btn-secondary">{t("fees.reverse")}</a>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          <ReversePaymentForm payment={reverseTarget} />
          <VoidBillForm bill={voidTarget} />
          <ApiForm
            title={t("fees.voidRunTitle")}
            action="/api/fees/bills/void-run"
            submitLabel={t("fees.voidRun")}
            confirmLabel={t("fees.voidRunConfirm")}
            fields={[
              { name: "month", label: t("fees.month"), type: "month", required: true, defaultValue: month },
              { name: "reason", label: t("fees.reason"), required: true },
            ]}
          />
          <p className="text-sm text-slate-500">{t("fees.voidRunHint")}</p>
        </>
      )}

      {(user.role === "principal" || user.role === "admin" || user.role === "accountant") && (
        <>
          <ApiForm
            title={t("fees.generateTitle", { month })}
            action="/api/fees/bills"
            submitLabel={t("fees.generate")}
            fields={[
              { name: "month", label: t("fees.month"), type: "month", required: true, defaultValue: month },
              { name: "fineAmount", label: t("fees.finePerBill"), type: "number" },
            ]}
          />
          <PayForm key={payTarget?.id ?? "none"} bill={payTarget} />
          <p className="text-sm text-slate-500">{t("fees.payHint")}</p>
        </>
      )}
    </div>
  );
}
