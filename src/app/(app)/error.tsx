"use client";

import { useLangOrDefault } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

/**
 * Error boundary for the Money pages — never a white screen: shows the
 * real error, a retry button, and a way back to PIN login.
 */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { lang, t } = useLangOrDefault();
  return (
    <div className="card border-red-200" role="alert">
      <h1 className="card-title text-red-800 mb-2">{t("common.errorGeneric")}</h1>
      <p className="text-slate-700 mb-1">
        {error.message ? translateApiError(error.message, lang) : t("common.pageCouldNotOpen")}
      </p>
      <p className="text-sm text-slate-500 mb-4">{t("common.ifProblemPersists")}</p>
      <div className="flex gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => reset()}
          className="btn btn-primary"
        >
          {t("common.retry")}
        </button>
        <a href="/login" className="btn btn-secondary">
          {t("common.loginAgain")}
        </a>
      </div>
    </div>
  );
}
