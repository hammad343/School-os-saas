/**
 * Shared small client components for the module D pages:
 * month/year picker (drives ?month=&year=), loading + error boxes
 * (never a white screen — errors show a message + a retry button).
 */
"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { monthNameUr } from "@/lib/format";
import { useLangOrDefault } from "@/lib/i18n/LangProvider";

export function MonthPicker() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { lang, t } = useLangOrDefault();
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
        aria-label={t("common.month")}
        value={month}
        onChange={(e) => go(Number(e.target.value), year)}
        className="field"
      >
        {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
          <option key={m} value={m}>
            {monthNameUr(m, lang)}
          </option>
        ))}
      </select>
      <select
        aria-label={t("common.year")}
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
  const { t } = useLangOrDefault();
  return (
    <div className="card text-center" role="status">
      <div className="spinner mx-auto mb-3" aria-hidden="true" />
      <p className="text-slate-600">{text ?? t("common.loading")}</p>
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const { t } = useLangOrDefault();
  return (
    <div className="alert alert-error" role="alert">
      <p className="font-bold mb-1">{t("common.error")}</p>
      <p>{error}</p>
      {onRetry && (
        <button type="button" onClick={onRetry} className="btn btn-danger mt-3">
          {t("common.retry")}
        </button>
      )}
      <a href="/login" className="link block mt-3 text-sm">
        {t("common.loginAgain")}
      </a>
    </div>
  );
}

/** Empty view for the Ustad role — no data, just the access note (spec §7). */
export function UstadEmpty({ title }: { title: string }) {
  const { t } = useLangOrDefault();
  return (
    <div className="card text-center">
      <h1 className="page-title mb-2">{title}</h1>
      <p className="text-slate-600">{t("common.noAccess")}</p>
    </div>
  );
}
