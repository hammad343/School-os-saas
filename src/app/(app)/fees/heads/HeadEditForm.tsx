"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { formatRs } from "@/lib/format";
import { useLang } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

/**
 * Edit a fee head — H6 (v11) screen for the updateFeeHead API
 * (PATCH /api/fees/heads/[id]). The head is picked from the list's
 * "Edit" link (its id comes from the list, never typed by hand).
 * Future bills use the new values; bills already generated keep
 * theirs. The deactivate/reactivate button calls the same route with
 * { active } — a deactivated head stops charging from the next run.
 */
export interface HeadTarget {
  id: number;
  name: string;
  amount: number;
  classId: number | null;
  active: boolean;
}

export function HeadEditForm({
  head,
  classOptions,
}: {
  head: HeadTarget | null;
  classOptions: { value: string; label: string }[];
}) {
  const router = useRouter();
  const { lang, t } = useLang();
  const [name, setName] = useState(head ? head.name : "");
  const [amount, setAmount] = useState(head ? String(head.amount) : "");
  const [classId, setClassId] = useState(head ? (head.classId === null ? "" : String(head.classId)) : "");
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function patch(body: Record<string, unknown>) {
    if (!head) return;
    setBusy(true);
    setMessage("");
    const res = await fetch(`/api/fees/heads/${head.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(data.error ? translateApiError(data.error, lang) : t("fees.headEditFailed"));
      return false;
    }
    setIsError(false);
    setMessage(t("fees.headEditDone"));
    router.refresh();
    return true;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    await patch({ name, amount: Number(amount), classId: classId === "" ? null : Number(classId) });
  }

  async function toggleActive() {
    if (!head) return;
    await patch({ active: !head.active });
  }

  if (!head) return null;

  return (
    <form onSubmit={submit} className="card space-y-3">
      <h2 className="text-lg font-bold">{t("fees.editHeadTitle")}</h2>
      <p className="text-sm text-slate-500">{t("fees.editHeadHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("fees.colName")}</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} required className="field w-full" />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("fees.amountRs")}</span>
          <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} required className="field w-full" />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("fees.colClass")}</span>
          <select value={classId} onChange={(e) => setClassId(e.target.value)} className="field w-full">
            {classOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <p className="self-end text-sm">
          {head.active ? t("fees.statusActive") : t("fees.statusInactive")}
          {" — "}
          {formatRs(head.amount)}
        </p>
      </div>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className="btn btn-primary">{busy ? t("common.saving") : t("fees.saveHead")}</button>
        <button type="button" disabled={busy} onClick={toggleActive} className="btn btn-secondary">
          {head.active ? t("fees.deactivateHead") : t("fees.reactivateHead")}
        </button>
      </div>
    </form>
  );
}
