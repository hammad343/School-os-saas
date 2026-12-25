/**
 * i18n dictionary — merge + lookup (School v10).
 *
 * Every area module exports `{ ur, en }` with area-prefixed keys
 * (`nav.dashboard`). This file merges them into one dictionary per
 * language. The merge THROWS on a duplicate key — two modules must
 * never define the same key, so a silent overwrite is impossible.
 *
 * Lookup rules in `t()`:
 * - exact key in the requested language → that string;
 * - missing in English → the Urdu string (the UI never shows a raw key);
 * - missing in both → the key itself (only reachable if a module forgot
 *   the key entirely — the completeness test fails the suite first).
 *
 * Values support `{name}` placeholders; `params` replaces them.
 *
 * NOTE (merge): area workers create their own module file and report
 * its export name; the coordinator wires it into `modules` below.
 * Wired at merge (School v10): common, nav, auth, teaching, ops, admin.
 */
import type { Lang } from "../lang";
import { common } from "./common";
import { nav } from "./nav";
import { auth } from "./auth";
import { teaching } from "./teaching";
import { ops } from "./ops";
import { admin } from "./admin";

const modules = [common, nav, auth, teaching, ops, admin] as const;

function merge(lang: "ur" | "en"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const mod of modules) {
    const part = (mod as { ur: Record<string, string>; en: Record<string, string> })[lang];
    for (const [key, value] of Object.entries(part)) {
      if (key in out) {
        throw new Error(`[i18n] duplicate dictionary key: ${key}`);
      }
      out[key] = value;
    }
  }
  return out;
}

export const dictUr = merge("ur");
export const dictEn = merge("en");

/** Every dictionary key (union of all area modules). */
export type DictKey = keyof typeof dictUr & keyof typeof dictEn;

export const dict: Record<Lang, Record<string, string>> = {
  ur: dictUr,
  en: dictEn,
};

export type TParams = Record<string, string | number>;

/**
 * Translate a key. Falls back to Urdu, then to the key itself — the UI
 * never renders a blank or a crash for a missing translation.
 */
export function t(lang: Lang, key: string, params?: TParams): string {
  let value: string | undefined = dict[lang][key] ?? dict.ur[key] ?? key;
  if (params) {
    for (const [name, v] of Object.entries(params)) {
      value = value.split(`{${name}}`).join(String(v));
    }
  }
  return value;
}

/** Bound translator for a fixed language (server pages + `useT()`). */
export function getT(lang: Lang): (key: string, params?: TParams) => string {
  return (key: string, params?: TParams) => t(lang, key, params);
}
