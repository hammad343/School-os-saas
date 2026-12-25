/**
 * i18n — Urdu/English switch button (School v10).
 *
 * Shows the language it switches TO, in that language's own script:
 * "English" in Urdu mode, the Urdu-script label in English mode. One tap flips the
 * whole UI (words + direction + typography) and persists the choice.
 */
"use client";

import { LANG_BUTTON_LABEL } from "./lang";
import { toggleLang, useLang } from "./LangProvider";

export default function LanguageToggle({ className }: { className?: string }) {
  const { lang, t } = useLang();
  return (
    <button
      type="button"
      onClick={() => toggleLang(lang)}
      aria-label={t("common.language")}
      title={t("common.language")}
      className={
        className ??
        "rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-sm font-bold text-slate-700 hover:bg-slate-50"
      }
    >
      {LANG_BUTTON_LABEL[lang]}
    </button>
  );
}
