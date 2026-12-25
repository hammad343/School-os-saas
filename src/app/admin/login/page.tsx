"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLang } from "@/lib/i18n/LangProvider";
import LanguageToggle from "@/lib/i18n/LanguageToggle";
import { translateApiError } from "@/lib/i18n/translateApiError";

/** Super-admin sign-in (spec §5): email + password (legacy PIN still works while no password is set), separate from school login. */
export default function AdminLoginPage() {
  const router = useRouter();
  const { lang, t } = useLang();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(translateApiError(data.error ?? t("login.failed"), lang));
      return;
    }
    router.replace("/admin");
    router.refresh();
  }

  return (
    <main className="auth">
      <div className="mb-2 flex justify-end">
        <LanguageToggle />
      </div>
      <p className="font-naskh text-xl font-bold text-teal-800 mb-1">{t("admin.headerBrand")}</p>
      <h1 className="page-title mb-2">{t("login.adminTitle")}</h1>
      <p className="page-sub mb-6">{t("login.adminSub")}</p>
      <form onSubmit={submit} className="card space-y-4">
        <label className="block">
          <span className="label">{t("login.email")}</span>
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            type="email"
            dir="ltr"
            autoComplete="username"
            className="field w-full"
            placeholder="admin@example.com"
          />
        </label>
        <label className="block">
          <span className="label">{t("login.passwordOrPin")}</span>
          <input
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            type="password"
            autoComplete="current-password"
            className="field w-full tracking-widest"
            placeholder="••••••••"
          />
        </label>
        {error && <p className="alert alert-error">{error}</p>}
        <button
          type="submit"
          disabled={busy}
          className="btn btn-primary w-full"
        >
          {busy ? t("login.checking") : t("login.adminSubmit")}
        </button>
      </form>
      <p className="text-center mt-4">
        <a href="/login" className="link text-sm">
          {t("login.schoolLoginLink")}
        </a>
      </p>
    </main>
  );
}
