"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatRs } from "@/lib/format";
import { useLang } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

/**
 * Reverse one payment — H6 (v11) screen for the reversePayment API
 * (POST /api/fees/payments/[id]/reverse). The payment is picked from
 * the payments list's "Reverse" button (its id comes from the list,
 * never typed by hand). The bill's amountPaid drops by the payment in
 * the same transaction; the payment itself is never hard-deleted.
 */
export interface ReverseTarget {
  id: number;
  receiptNo: string;
  amount: number;
}

export function ReversePaymentForm({ payment }: { payment: ReverseTarget | null }) {
  const router = useRouter();
  const { lang, t } = useLang();
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!payment) return;
    if (!window.confirm(t("fees.reverseConfirm"))) return;
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/fees/payments/${payment.id}/reverse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(data.error ? translateApiError(data.error, lang) : t("fees.reverseFailed"));
      return;
    }
    setIsError(false);
    setMessage(t("fees.reverseDone"));
    setReason("");
    router.refresh();
  }

  if (!payment) {
    return (
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">{t("fees.reverseTitle")}</h2>
        <p className="text-sm text-slate-500">{t("fees.reverseEmptyHint")}</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card space-y-3">
      <h2 className="text-lg font-bold">{t("fees.reverseTitle")}</h2>
      <p className="text-sm">
        <span dir="ltr">{payment.receiptNo}</span>
        {t("fees.remainingSep")}
        <span className="font-semibold">{formatRs(payment.amount)}</span>
      </p>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">{t("fees.reason")}</span>
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} required className="field" />
      </label>
      <button type="submit" disabled={busy} className="btn btn-primary">{busy ? t("common.saving") : t("fees.reverse")}</button>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
    </form>
  );
}
