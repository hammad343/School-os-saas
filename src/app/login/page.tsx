"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { roleUr } from "@/lib/format";
import { useLang } from "@/lib/i18n/LangProvider";
import LanguageToggle from "@/lib/i18n/LanguageToggle";
import { translateApiError } from "@/lib/i18n/translateApiError";

interface PublicSchool {
  id: number;
  name: string;
  city: string | null;
  status: "trial" | "active" | "suspended" | "expired";
}

interface LoginUser {
  id: number;
  name: string;
  role: string;
}

/**
 * Link-only login (spec §18): each school logs in through its own link,
 * /login?t=<code>. There is NO school picker and NO school list anywhere
 * on this page.
 *
 * - With ?t=: the code resolves to exactly ONE school (GET
 *   /api/schools/public?t=<code>) — that school's name + PIN form only.
 *   A wrong/unknown code shows the same generic error every time,
 *   with no school info leaked.
 * - Without ?t=: a short message only — use your school's login
 *   link. No names, no links, no list.
 *
 * The code is NOT a password: the PIN is still required (step 2 below),
 * and the login route enforces the subscription again server-side.
 */
export default function LoginPage() {
  const router = useRouter();
  const { lang, t } = useLang();
  const [code, setCode] = useState<string | null>(null);
  const [school, setSchool] = useState<PublicSchool | null>(null);
  const [schoolError, setSchoolError] = useState("");
  const [loadingSchool, setLoadingSchool] = useState(false);
  const [users, setUsers] = useState<LoginUser[]>([]);
  const [usersError, setUsersError] = useState("");
  const [userId, setUserId] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // SaaS v2: public signup is closed — /signup redirects here with
  // ?notice=signup-closed. Read from window.location (not
  // useSearchParams) so no Suspense boundary is needed.
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("notice") === "signup-closed") {
      setNotice(t("login.signupClosedNotice"));
    }
    setCode(params.get("t"));
    // The notice text is fixed at mount (the language is fixed per page load).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!code) return;
    setLoadingSchool(true);
    setSchoolError("");
    fetch(`/api/schools/public?t=${encodeURIComponent(code)}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          setSchoolError(
            translateApiError(data.error ?? t("login.badLink"), lang),
          );
          return;
        }
        const s = data.school as PublicSchool;
        setSchool(s);
        // Load this school's loginable users (names + roles only).
        // The link code goes along: /api/auth/users is code-or-session
        // gated (spec §18) — without it the route answers 401.
        const res = await fetch(
          `/api/auth/users?schoolId=${s.id}&t=${encodeURIComponent(code)}`,
        );
        const udata = await res.json().catch(() => ({}));
        if (!res.ok) {
          setUsersError(translateApiError(udata.error ?? t("login.usersLoadFailed"), lang));
          return;
        }
        setUsers(udata.users ?? []);
      })
      .catch(() => setSchoolError(t("login.badLink")))
      .finally(() => setLoadingSchool(false));
    // The error strings are fixed at mount (the language is fixed per page load).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!school) {
      setError(t("login.openLinkFirst"));
      return;
    }
    if (!userId) {
      setError(t("login.chooseNameFirst"));
      return;
    }
    setBusy(true);
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // H3: the login-link code goes along — the route refuses a login
      // whose code does not name this school.
      body: JSON.stringify({ schoolId: school.id, userId: Number(userId), pin, t: code }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(translateApiError(data.error ?? t("login.failed"), lang));
      return;
    }
    router.replace("/");
    router.refresh();
  }

  return (
    <main className="auth">
      <div className="mb-2 flex justify-end">
        <LanguageToggle />
      </div>
      <p className="font-naskh text-xl font-bold text-teal-800 mb-1">{t("auth.appName")}</p>
      <h1 className="page-title mb-2">{t("login.title")}</h1>
      {notice && <p className="alert alert-warn mb-4">{notice}</p>}

      {/* No link (?t= missing): short message only — no school list, no names. */}
      {code === null && (
        <section className="card space-y-3">
          <p>{t("login.useLink")}</p>
          <p className="text-sm text-slate-500">{t("login.noLinkContactAdmin")}</p>
        </section>
      )}

      {/* Wrong / unknown code: the same generic error every time — no school info. */}
      {code !== null && schoolError && <p className="alert alert-error">{schoolError}</p>}
      {code !== null && loadingSchool && !school && !schoolError && (
        <p className="text-slate-500 text-sm">{t("login.checking")}</p>
      )}

      {/* Resolved school: name + PIN only. */}
      {school && (
        <form onSubmit={submit} className="card space-y-4">
          <h2 className="font-bold">
            {school.name} — {t("login.nameAndPin")}
          </h2>
          {usersError && <p className="alert alert-error">{usersError}</p>}
          <label className="block">
            <span className="label">{t("login.name")}</span>
            <select
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              required
              className="field w-full"
            >
              <option value="">{t("common.choose")}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({roleUr(u.role, lang)})
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">PIN</span>
            <input
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
              required
              inputMode="numeric"
              type="password"
              autoComplete="current-password"
              className="field w-full tracking-widest"
              placeholder="••••"
            />
          </label>
          {error && <p className="alert alert-error">{error}</p>}
          <button type="submit" disabled={busy} className="btn btn-primary w-full">
            {busy ? t("login.checking") : t("login.submit")}
          </button>
          <p className="text-sm text-slate-500">{t("login.lockoutNote")}</p>
        </form>
      )}

      <p className="text-center mt-4 text-sm text-slate-500">{t("login.needSchool")}</p>
    </main>
  );
}
