"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatRs } from "@/lib/format";
import { useLang } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

/**
 * Void one bill — H6 (v11) screen for the voidBill API
 * (POST /api/fees/bills/[id]/void). The bill is picked from the row's
 * "Void" button (its id comes from the list, never typed by hand).
 * Only unpaid bills are offered: a paid bill must be reversed first
 * (the API refuses it, and the hint says so).
 */
export interface VoidTarget {
  id: number;
  studentName: string;
  challanNo: string;
  totalAmount: number;
  month: string;
}

export function VoidBillForm({ bill }: { bill: VoidTarget | null }) {
  const router = useRouter();
  const { lang, t } = useLang();
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!bill) return;
    if (!window.confirm(t("fees.voidConfirm"))) return;
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/fees/bills/${bill.id}/void`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(data.error ? translateApiError(data.error, lang) : t("fees.voidFailed"));
      return;
    }
    setIsError(false);
    setMessage(t("fees.voidDone"));
    setReason("");
    router.refresh();
  }

  if (!bill) {
    return (
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">{t("fees.voidTitle")}</h2>
        <p className="text-sm text-slate-500">{t("fees.voidEmptyHint")}</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card space-y-3">
      <h2 className="text-lg font-bold">{t("fees.voidTitle")}</h2>
      <p className="text-sm">
        <span className="font-semibold">{bill.studentName}</span>
        {t("fees.challanSep")}
        <span dir="ltr">{bill.challanNo}</span>
        {t("fees.remainingSep")}
        <span className="font-semibold">{formatRs(bill.totalAmount)}</span>
      </p>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">{t("fees.reason")}</span>
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} required className="field" />
      </label>
      <button type="submit" disabled={busy} className="btn btn-primary">{busy ? t("common.saving") : t("fees.void")}</button>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      <p className="text-sm text-slate-500">{t("fees.voidHint")}</p>
    </form>
  );
}
