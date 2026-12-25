"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLang } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

/** First-admin form (SAAS DEPLOY ONLY) — name, email, strong password of Naeem's own choosing. */
export default function AdminSetupForm() {
  const router = useRouter();
  const { lang, t } = useLang();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // M14: the first-admin setup token — must match the SETUP_TOKEN env
  // var on the server. Without it the route refuses (503 when the var
  // itself is not set, 403 on a wrong token).
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const res = await fetch("/api/admin/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password, token }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(translateApiError(data.error ?? t("setup.createFailed"), lang));
      return;
    }
    router.replace("/admin/login");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="bg-white rounded-xl border p-5 space-y-4">
      <label className="block">
        <span className="block mb-1 font-semibold">{t("setup.name")}</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          className="w-full border rounded-lg px-3 py-2"
          placeholder="Naeem Ullah"
        />
      </label>
      <label className="block">
        <span className="block mb-1 font-semibold">{t("login.email")}</span>
        <input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          type="email"
          dir="ltr"
          autoComplete="username"
          className="w-full border rounded-lg px-3 py-2"
          placeholder="admin@example.com"
        />
      </label>
      <label className="block">
        <span className="block mb-1 font-semibold">{t("setup.passwordLabel")}</span>
        <input
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          type="password"
          autoComplete="new-password"
          className="w-full border rounded-lg px-3 py-2 tracking-widest"
          placeholder="••••••••"
        />
      </label>
      <label className="block">
        <span className="block mb-1 font-semibold">{t("setup.tokenLabel")}</span>
        <input
          value={token}
          onChange={(e) => setToken(e.target.value)}
          required
          type="password"
          autoComplete="off"
          dir="ltr"
          className="w-full border rounded-lg px-3 py-2 tracking-widest"
          placeholder="setup token"
        />
      </label>
      {error && <p className="text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
      <button
        type="submit"
        disabled={busy}
        className="w-full bg-teal-700 text-white py-2.5 rounded-lg font-bold hover:bg-teal-800 disabled:opacity-50"
      >
        {busy ? t("admin.creating") : t("setup.createButton")}
      </button>
    </form>
  );
}
