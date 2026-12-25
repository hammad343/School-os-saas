/**
 * i18n — server helper (School v10).
 *
 * Reads the language cookie on the server. Kept in its own file so the
 * dictionary (`./dict`) stays client-safe — client components must never
 * import next/headers.
 */
import { cookies } from "next/headers";
import { LANG_COOKIE, normalizeLang, type Lang } from "./lang";

/** Language for this request, from the cookie. Defaults to Urdu. */
export async function getLang(): Promise<Lang> {
  const store = await cookies();
  return normalizeLang(store.get(LANG_COOKIE)?.value);
}
