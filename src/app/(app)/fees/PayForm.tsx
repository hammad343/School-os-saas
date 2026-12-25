"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatRs } from "@/lib/format";
import { useLang } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

/**
 * Pay a fee bill — posts to /api/fees/bills/[id]/pay with the bill id
 * from the row's "Pay" button (C2, v9). The free ID field is gone: the
 * bill is picked from the list, and the form shows the student name +
 * remaining amount to confirm before any money moves. Each submission
 * carries a fresh idempotency key, so a retried POST cannot charge
 * twice.
 */
export interface PayTarget {
  id: number;
  studentName: string;
  challanNo: string;
  remaining: number;
}

export function PayForm({ bill }: { bill: PayTarget | null }) {
  const router = useRouter();
  const { lang, t } = useLang();
  const [amount, setAmount] = useState(bill ? String(bill.remaining) : "");
  const [method, setMethod] = useState("cash");
  const [txnId, setTxnId] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);
  // N2 (v11): one key per PAYMENT, not per form instance. The old code
  // created one key and kept it after a successful payment, so the form
  // stayed open for the same bill and a second payment was treated as
  // a retry of the first — the money never entered the books while the
  // screen said "payment recorded". A fresh key is minted after every
  // success, so the next payment is a new payment; a genuine double
  // submit (same key, same bill, same amount) still replays the
  // original receipt instead of charging twice.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!bill) return;
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/fees/bills/${bill.id}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: Number(amount), method, txnId: txnId || undefined, idempotencyKey }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(data.error ? translateApiError(data.error, lang) : t("fees.payFailed"));
      return;
    }
    setIsError(false);
    setMessage(t("fees.payRecorded", { receipt: data.receiptNo ?? "" }));
    setAmount("");
    setTxnId("");
    // N2 (v11): the next payment on this bill must carry a NEW key —
    // reusing this one would replay the receipt above instead of
    // recording the new payment.
    setIdempotencyKey(crypto.randomUUID());
    router.refresh();
  }

  if (!bill) {
    return (
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">{t("fees.recordPayment")}</h2>
        <p className="text-sm text-slate-500">{t("fees.payEmptyHint")}</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card space-y-3">
      <h2 className="text-lg font-bold">{t("fees.recordPayment")}</h2>
      <p className="text-sm">
        <span className="font-semibold">{bill.studentName}</span>
        {t("fees.challanSep")}
        <span dir="ltr">{bill.challanNo}</span>
        {t("fees.remainingSep")}
        <span className="font-semibold">{formatRs(bill.remaining)}</span>
      </p>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">{t("fees.amountRs")}</span>
        <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} required className="field" />
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">{t("fees.method")}</span>
        <select value={method} onChange={(e) => setMethod(e.target.value)} className="field">
          <option value="cash">{t("fees.methodCash")}</option>
          <option value="jazzcash">JazzCash</option>
          <option value="easypaisa">Easypaisa</option>
          <option value="onebill">OneBill</option>
          <option value="raast">Raast</option>
          <option value="bank">{t("fees.methodBank")}</option>
        </select>
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">{t("fees.txnNo")}</span>
        <input type="text" value={txnId} onChange={(e) => setTxnId(e.target.value)} className="field" />
      </label>
      <button type="submit" disabled={busy} className="btn btn-primary">{busy ? t("common.saving") : t("fees.recordPayment")}</button>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      <p className="text-sm text-slate-500">{t("fees.overpayRejected")}</p>
    </form>
  );
}
