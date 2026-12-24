"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatRs } from "@/lib/format";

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
  const [amount, setAmount] = useState(bill ? String(bill.remaining) : "");
  const [method, setMethod] = useState("cash");
  const [txnId, setTxnId] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);
  // One key per form instance (the page remounts the form per bill via
  // key={bill.id}), so a double-submit or a retried POST replays the
  // same payment instead of recording it twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());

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
      setMessage(data.error ?? "ادائیگی درج نہیں ہوئی۔");
      return;
    }
    setIsError(false);
    setMessage(`ادائیگی درج کر دی گئی — رسید ${data.receiptNo ?? ""}`);
    setAmount("");
    setTxnId("");
    router.refresh();
  }

  if (!bill) {
    return (
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">ادائیگی درج کریں</h2>
        <p className="text-sm text-slate-500">اوپر کی فہرست میں کسی بل کی قطار پر &ldquo;ادائیگی&rdquo; دبائیں — طالب علم کا نام اور بقایا رقم یہاں تصدیق کے لیے دکھائی جائے گی۔</p>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="card space-y-3">
      <h2 className="text-lg font-bold">ادائیگی درج کریں</h2>
      <p className="text-sm">
        <span className="font-semibold">{bill.studentName}</span>
        {" — چالان "}
        <span dir="ltr">{bill.challanNo}</span>
        {" — بقایا "}
        <span className="font-semibold">{formatRs(bill.remaining)}</span>
      </p>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">رقم (روپے)</span>
        <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} required className="field" />
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">طریقہ</span>
        <select value={method} onChange={(e) => setMethod(e.target.value)} className="field">
          <option value="cash">نقد</option>
          <option value="jazzcash">JazzCash</option>
          <option value="easypaisa">Easypaisa</option>
          <option value="onebill">OneBill</option>
          <option value="raast">Raast</option>
          <option value="bank">بینک</option>
        </select>
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">ٹرانزیکشن نمبر</span>
        <input type="text" value={txnId} onChange={(e) => setTxnId(e.target.value)} className="field" />
      </label>
      <button type="submit" disabled={busy} className="btn btn-primary">{busy ? "محفوظ ہو رہا ہے…" : "ادائیگی درج کریں"}</button>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      <p className="text-sm text-slate-500">بقایا سے زیادہ رقم مسترد ہوتی ہے۔</p>
    </form>
  );
}
