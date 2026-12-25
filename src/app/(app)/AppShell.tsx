"use client";

import { useState } from "react";
import { usePathname } from "next/navigation";
import type { NavItem } from "./nav";
import { useLangOrDefault } from "@/lib/i18n/LangProvider";
import LanguageToggle from "@/lib/i18n/LanguageToggle";

/**
 * App shell — deep-teal sidebar on the start side + page content. On
 * phones it is a slide-over drawer. School v10: the sidebar sits on the
 * right in Urdu (RTL) and on the left in English (LTR).
 *
 * Layout: a deep-teal sidebar on the right (RTL start side) + page
 * content. On desktop the sidebar is always visible; on phones it is a
 * slide-over drawer opened from the hamburger in the slim mobile top
 * bar, and closes when a link is tapped or the backdrop is tapped.
 * The user chip and logout live in the sidebar footer.
 */
export default function AppShell({
  nav,
  userName,
  roleUr,
  schoolName,
  branchSwitcher,
  children,
}: {
  nav: NavItem[];
  userName: string;
  roleUr: string;
  schoolName: string;
  branchSwitcher?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  // School v10: the sidebar sits on the start side — right in Urdu (RTL),
  // left in English (LTR) — and the content offset follows it.
  const { lang, t } = useLangOrDefault();
  const isEn = lang === "en";

  function isActive(href: string) {
    return pathname === href || (href !== "/" && pathname.startsWith(href + "/"));
  }

  return (
    <div className="min-h-screen bg-slate-100">
      {/* Slim mobile top bar — hamburger + brand only; desktop has the sidebar. */}
      <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-slate-200 bg-white/95 px-4 py-3 backdrop-blur lg:hidden">
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={t("common.menuOpen")}
          aria-expanded={open}
          className="rounded-xl border border-slate-200 bg-white p-2 text-slate-700 hover:bg-slate-50"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate font-naskh text-base font-bold leading-tight text-slate-900">{t("auth.appName")}</p>
          <p className="truncate text-xs text-slate-500">{schoolName}</p>
        </div>
        <LanguageToggle />
        <span className="badge badge-teal shrink-0">{roleUr}</span>
      </header>

      {/* Backdrop for the mobile drawer. */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar — start side (right in RTL, left in LTR). Hidden off-canvas on phones. */}
      <aside
        className={`fixed inset-y-0 ${isEn ? "left-0" : "right-0"} z-50 flex w-72 flex-col bg-teal-950 text-white shadow-xl transition-transform duration-200 lg:translate-x-0 ${
          open ? "translate-x-0" : isEn ? "-translate-x-full" : "translate-x-full"
        }`}
        aria-label={t("common.mainPages")}
      >
        <div className="border-b border-white/10 px-5 pb-4 pt-5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-naskh text-xl font-bold leading-snug">{t("auth.appName")}</p>
              <p className="mt-0.5 truncate text-sm text-teal-100/70">{schoolName}</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label={t("common.menuClose")}
              className="rounded-lg p-1.5 text-teal-100/70 hover:bg-white/10 hover:text-white lg:hidden"
            >
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M4 4l10 10M14 4L4 14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3" aria-label={t("common.mainPages")}>
          <ul className="space-y-0.5">
            {nav.map((n) => (
              <li key={n.href}>
                <a
                  href={n.href}
                  onClick={() => setOpen(false)}
                  aria-current={isActive(n.href) ? "page" : undefined}
                  className={`nav-link ${isActive(n.href) ? "nav-link-active" : ""}`}
                >
                  {n.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="space-y-3 border-t border-white/10 px-4 py-4">
          <LanguageToggle className="w-full rounded-xl border border-white/20 bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20" />
          {branchSwitcher ? (
            <div className="rounded-xl bg-white/10 px-3 py-2.5 text-white [&_label]:text-teal-100/80 [&_select]:w-full [&_select]:text-slate-900">
              {branchSwitcher}
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="min-w-0 truncate text-sm font-semibold">
              {userName} <span className="text-teal-100/60">({roleUr})</span>
            </span>
          </div>
          <form action="/api/auth/logout" method="post">
            <button type="submit" className="btn-light w-full">
              {t("common.logout")}
            </button>
          </form>
        </div>
      </aside>

      {/* Content — offset by the sidebar width on desktop. */}
      <div className={isEn ? "lg:pl-72" : "lg:pr-72"}>
        <main className="mx-auto w-full max-w-5xl px-4 py-5 sm:px-6 sm:py-6">{children}</main>
      </div>
    </div>
  );
}
