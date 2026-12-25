/**
 * i18n — language context for client components (School v10).
 *
 * The root layout (server) reads the cookie and renders
 * `<LangProvider lang={lang}>` around the whole app, so EVERY client
 * component — the shell, every form, the login pages, the portals —
 * can call `useLang()` for the current language and a bound `t()`.
 * Server components do not use this; they call `getLang()` + `t()`
 * directly (see `./server` and `./dict`).
 */
"use client";

import { createContext, useContext } from "react";
import { LANG_COOKIE, otherLang, type Lang } from "./lang";
import { getT, type TParams } from "./dict";

interface LangContextValue {
  lang: Lang;
  /** Bound translator for the current language. */
  t: (key: string, params?: TParams) => string;
}

const LangContext = createContext<LangContextValue | null>(null);

export function LangProvider({ lang, children }: { lang: Lang; children: React.ReactNode }) {
  return <LangContext.Provider value={{ lang, t: getT(lang) }}>{children}</LangContext.Provider>;
}

/** Current language + bound translator. Throws outside the provider (a bug). */
export function useLang(): LangContextValue {
  const ctx = useContext(LangContext);
  if (!ctx) throw new Error("[i18n] useLang() used outside <LangProvider>");
  return ctx;
}

/**
 * Same as `useLang()`, but falls back to the default language (Urdu)
 * instead of throwing when there is no provider. For shared leaf
 * components that must render anywhere — a page outside the app shell,
 * a standalone test — never crash the render for a missing provider;
 * the app default is Urdu.
 */
export function useLangOrDefault(): LangContextValue {
  const ctx = useContext(LangContext);
  if (!ctx) return { lang: "ur", t: getT("ur") };
  return ctx;
}

/** Bound translator only (shorthand for `useLang().t`). */
export function useT(): (key: string, params?: TParams) => string {
  return useLang().t;
}

/**
 * Persist the language choice (1-year cookie, site-wide) and reload so
 * the server re-renders with the new `<html dir>` + fonts. A full
 * reload (not router.refresh) is deliberate: the direction lives on
 * <html> in the root layout, and a reload is the one path that
 * deterministically re-renders it.
 */
export function switchLang(lang: Lang): void {
  document.cookie = `${LANG_COOKIE}=${lang}; path=/; max-age=31536000; SameSite=Lax`;
  window.location.reload();
}

/** Flip to the other language (the toggle button's action). */
export function toggleLang(current: Lang): void {
  switchLang(otherLang(current));
}
