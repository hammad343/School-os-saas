/**
 * Shared small client components for the module D pages:
 * month/year picker (drives ?month=&year=), loading + error boxes
 * (never a white screen — errors show a message + a retry button).
 */
"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { MONTH_NAMES_UR } from "@/lib/format";

export function MonthPicker() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const now = new Date();
  const month = Number(searchParams.get("month") ?? now.getMonth() + 1);
  const year = Number(searchParams.get("year") ?? now.getFullYear());

  function go(nextMonth: number, nextYear: number) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("month", String(nextMonth));
    params.set("year", String(nextYear));
    router.push(`?${params.toString()}`);
  }

  const years = [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1];

  return (
    <div className="flex items-center gap-2">
      <select
        aria-label="مہینہ"
        value={month}
        onChange={(e) => go(Number(e.target.value), year)}
        className="field"
      >
        {MONTH_NAMES_UR.map((name, i) => (
          <option key={i + 1} value={i + 1}>
            {name}
          </option>
        ))}
      </select>
      <select
        aria-label="سال"
        value={year}
        onChange={(e) => go(month, Number(e.target.value))}
        className="field"
      >
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </div>
  );
}

export function LoadingBox({ text }: { text?: string }) {
  return (
    <div className="card text-center" role="status">
      <div className="spinner mx-auto mb-3" aria-hidden="true" />
      <p className="text-slate-600">{text ?? "کھل رہا ہے…"}</p>
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="alert alert-error" role="alert">
      <p className="font-bold mb-1">غلطی ہوئی</p>
      <p>{error}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn btn-danger mt-3">
          دوبارہ کوشش کریں
        </button>
      )}
      <a href="/login" className="link block mt-3 text-sm">
        PIN سے دوبارہ لاگ ان کریں
      </a>
    </div>
  );
}

/** Empty view for the Ustad role — no data, just the access note (spec §7). */
export function UstadEmpty({ title }: { title: string }) {
  return (
    <div className="card text-center">
      <h1 className="page-title mb-2">{title}</h1>
      <p className="text-slate-600">آپ کو اس حصے کی اجازت نہیں ہے۔</p>
    </div>
  );
}
