import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

/**
 * Forbidden — shared "not allowed for this role" card for server pages.
 * Server-side role gates render this instead of the data (the menu hides
 * the link, but the route itself must deny — hiding a menu item is not
 * access control).
 */
export async function Forbidden() {
  const lang = await getLang();
  const t = getT(lang);
  return (
    <div className="card">
      <h1 className="page-title">{t("common.notAllowed")}</h1>
      <p className="text-sm text-slate-600">{t("common.roleNoAccess")}</p>
    </div>
  );
}
