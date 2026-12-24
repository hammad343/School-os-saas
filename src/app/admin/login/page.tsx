"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Super-admin sign-in (spec §5): email + password (legacy PIN still works while no password is set), separate from school login. */
export default function AdminLoginPage() {
  const router = useRouter();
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
      setError(data.error ?? "لاگ ان ناکام ہوا۔");
      return;
    }
    router.replace("/admin");
    router.refresh();
  }

  return (
    <main className="auth">
      <p className="font-naskh text-xl font-bold text-teal-800 mb-1">اسکول OS — ایڈمن</p>
      <h1 className="page-title mb-2">ایڈمن لاگ ان</h1>
      <p className="page-sub mb-6">یہ صفحہ صرف سسٹم ایڈمن کے لیے ہے — اسکول کا لاگ ان یہاں نہیں ہوتا۔</p>
      <form onSubmit={submit} className="card space-y-4">
        <label className="block">
          <span className="label">ای میل</span>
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
          <span className="label">پاس ورڈ (یا پرانا PIN)</span>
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
          {busy ? "چیک ہو رہا ہے…" : "ایڈمن لاگ ان"}
        </button>
      </form>
      <p className="text-center mt-4">
        <a href="/login" className="link text-sm">
          اسکول کا لاگ ان
        </a>
      </p>
    </main>
  );
}
