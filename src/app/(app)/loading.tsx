import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";

export default async function AppLoading() {
  const lang = await getLang();
  const t = getT(lang);
  return (
    <div className="card p-8 text-center" role="status" aria-label={t("common.loading")}>
      <p className="card-title">{t("common.loading")}</p>
      <p className="page-sub">{t("common.pleaseWait")}</p>
    </div>
  );
}
