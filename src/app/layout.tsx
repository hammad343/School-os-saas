import type { Metadata, Viewport } from "next";
import { Noto_Naskh_Arabic, Noto_Nastaliq_Urdu } from "next/font/google";
import { cookies } from "next/headers";
import "./globals.css";
import { LANG_COOKIE, htmlAttrsForLang, normalizeLang } from "@/lib/i18n/lang";
import { LangProvider } from "@/lib/i18n/LangProvider";
import { getT } from "@/lib/i18n/dict";

// Urdu-first fonts. display=swap = text renders immediately in a fallback
// font, never a render-blocking white screen (the demo's white-screen bug).
const nastaliq = Noto_Nastaliq_Urdu({
  subsets: ["arabic"],
  weight: ["400", "700"],
  display: "swap",
  variable: "--font-nastaliq",
});

const naskh = Noto_Naskh_Arabic({
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
  variable: "--font-naskh",
});

export const viewport: Viewport = {
  themeColor: "#0f766e",
};

/**
 * Title follows the UI language (School v10): "School OS" in English
 * mode, the Urdu brand name in Urdu mode.
 */
export async function generateMetadata(): Promise<Metadata> {
  const store = await cookies();
  const lang = normalizeLang(store.get(LANG_COOKIE)?.value);
  const t = getT(lang);
  return {
    title: t("auth.appName"),
    description:
      "School management — Urdu-first, students, fees, exams, timetable, payroll.",
    // v11: app icons + PWA manifest (Autoverses logo) so the home-screen
    // shortcut shows the logo instead of a generic letter (mirrors Madrasa v31).
    manifest: "/manifest.json",
    icons: {
      icon: [
        { url: "/favicon.ico", sizes: "16x16 32x32", type: "image/x-icon" },
        { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      ],
      apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
    },
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const store = await cookies();
  const lang = normalizeLang(store.get(LANG_COOKIE)?.value);
  const { dir } = htmlAttrsForLang(lang);
  const t = getT(lang);
  return (
    <html lang={lang} dir={dir} className={`${nastaliq.variable} ${naskh.variable}`}>
      <body className={`${lang === "en" ? "font-sans" : "font-urdu"} bg-slate-100 text-slate-900 min-h-screen`}>
        {/* Boot splash: visible on first paint, removed by the inline script
            below once the page loads (and by React on mount as a backup). */}
        <div id="boot-splash" role="status" aria-label={t("auth.loading")}>
          <div className="spinner" aria-hidden="true" />
          <p>{t("auth.bootSplash")}</p>
        </div>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){function hide(){var s=document.getElementById('boot-splash');if(s)s.style.display='none';}if(document.readyState==='complete'){hide();}else{window.addEventListener('load',function(){setTimeout(hide,150);});}setTimeout(hide,8000);})();`,
          }}
        />
        <LangProvider lang={lang}>{children}</LangProvider>
      </body>
    </html>
  );
}
