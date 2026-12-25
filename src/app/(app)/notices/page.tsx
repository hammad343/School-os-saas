import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { listNotices, noticeAudienceUr } from "@/lib/notices";
import { formatDateUr } from "@/lib/format";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ApiForm } from "../forms";

export default async function NoticesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const notices = await listNotices(getDb(), user);

  const lang = await getLang();
  const t = getT(lang);

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("notices.title")}</h1>
      {notices.length === 0 ? (
        <p className="text-slate-500">{t("notices.empty")}</p>
      ) : (
        notices.map((n) => (
          <div key={n.id} className="card">
            <h2 className="text-lg font-bold">{n.title}</h2>
            <p className="text-sm">{n.text}</p>
            <p className="mt-1 text-xs text-slate-500">{formatDateUr(n.date, lang)} — {noticeAudienceUr(n.audience, lang)}</p>
          </div>
        ))
      )}
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title={t("notices.newTitle")}
          action="/api/notices"
          submitLabel={t("notices.submit")}
          fields={[
            { name: "title", label: t("notices.fieldTitle"), required: true },
            { name: "text", label: t("notices.fieldText"), type: "textarea", required: true },
            { name: "audience", label: t("notices.fieldAudience"), type: "select", required: true, options: [
              { value: "all", label: t("notices.audienceAll") },
              { value: "teachers", label: noticeAudienceUr("teachers", lang) },
              { value: "parents", label: noticeAudienceUr("parents", lang) },
              { value: "students", label: noticeAudienceUr("students", lang) },
              { value: "staff", label: noticeAudienceUr("staff", lang) },
            ] },
            { name: "date", label: t("notices.fieldDate"), type: "date" },
          ]}
        />
      )}
    </div>
  );
}
