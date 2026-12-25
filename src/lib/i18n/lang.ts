/**
 * i18n — language plumbing (School v10).
 *
 * Two languages: "ur" (Urdu, default — the v9 behaviour) and "en"
 * (English). The preference is a plain cookie (`school_lang`) so it
 * works on every page — including the public login pages and portals —
 * without a session, and survives reloads.
 *
 * This module is PURE (no next/headers, no React): safe to import from
 * client components and from tests. Server code reads the cookie through
 * `getLang()` in `./server`.
 */

export type Lang = "ur" | "en";

/** Cookie that carries the UI language. Long-lived, site-wide. */
export const LANG_COOKIE = "school_lang";

/** Default language — Urdu. The app is Urdu-first until the user flips it. */
export const DEFAULT_LANG: Lang = "ur";

export const LANGS: readonly Lang[] = ["ur", "en"];

/** Only exactly "en" is English; anything else (null, garbage) is Urdu. */
export function normalizeLang(value: string | null | undefined): Lang {
  return value === "en" ? "en" : "ur";
}

/** <html> attributes for a language — the layout direction flips with it. */
export function htmlAttrsForLang(lang: Lang): { lang: Lang; dir: "rtl" | "ltr" } {
  return lang === "en" ? { lang: "en", dir: "ltr" } : { lang: "ur", dir: "rtl" };
}

/** Label of the language the toggle switches TO (shown on the button). */
export function otherLang(lang: Lang): Lang {
  return lang === "en" ? "ur" : "en";
}

/** Button label for the switch, in the language the button itself shows. */
export const LANG_BUTTON_LABEL: Record<Lang, string> = {
  // In Urdu mode the button says "English" (Latin) — the user reads it
  // and knows what they are switching to.
  ur: "English",
  // In English mode the button says "اردو" (Urdu script).
  en: "اردو",
};
