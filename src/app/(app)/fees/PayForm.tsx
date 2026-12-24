"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Pay a fee bill — posts to /api/fees/bills/[id]/pay with the bill id from the form. */
export function PayForm() {
  const router = useRouter();
  const [billId, setBillId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [txnId, setTxnId] = useState("");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/fees/bills/${encodeURIComponent(billId)}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ amount: Number(amount), method, txnId: txnId || undefined }),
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

  return (
    <form onSubmit={submit} className="card space-y-3">
      <h2 className="text-lg font-bold">ادائیگی درج کریں</h2>
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">بل ID</span>
        <input type="number" value={billId} onChange={(e) => setBillId(e.target.value)} required className="field" placeholder="مثلاً 12" />
      </label>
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
      <p className="text-sm text-slate-500">بل کی ID اوپر کی فہرست سے دیکھیں۔ بقایا سے زیادہ رقم مسترد ہوتی ہے۔</p>
    </form>
  );
}
