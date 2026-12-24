"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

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
 *   A wrong/unknown code shows the same generic Urdu error every time,
 *   with no school info leaked.
 * - Without ?t=: a short Urdu message only — use your school's login
 *   link. No names, no links, no list.
 *
 * The code is NOT a password: the PIN is still required (step 2 below),
 * and the login route enforces the subscription again server-side.
 */
export default function LoginPage() {
  const router = useRouter();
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
      setNotice("نئی اسکول خود رجسٹر نہیں ہو سکتی — نئی اسکول صرف ایڈمن بناتا ہے۔ رجسٹریشن کے لیے ایڈمن سے رابطہ کریں۔");
    }
    setCode(params.get("t"));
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
            data.error ??
              "Ye login link durust nahi hai — apni school ka login link dobara kholen ya admin se rabta karein.",
          );
          return;
        }
        const t = data.school as PublicSchool;
        setSchool(t);
        // Load this school's loginable users (names + roles only).
        // The link code goes along: /api/auth/users is code-or-session
        // gated (spec §18) — without it the route answers 401.
        const res = await fetch(
          `/api/auth/users?schoolId=${t.id}&t=${encodeURIComponent(code)}`,
        );
        const udata = await res.json().catch(() => ({}));
        if (!res.ok) {
          setUsersError(udata.error ?? "صارفین کی فہرست نہیں مل سکی۔");
          return;
        }
        setUsers(udata.users ?? []);
      })
      .catch(() =>
        setSchoolError(
          "Ye login link durust nahi hai — apni school ka login link dobara kholen ya admin se rabta karein.",
        ),
      )
      .finally(() => setLoadingSchool(false));
  }, [code]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!school) {
      setError("پہلے اپنا اسکول کا لنک کھولیں۔");
      return;
    }
    if (!userId) {
      setError("پہلے اپنا نام چنیں۔");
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
      setError(data.error ?? "لاگ ان ناکام ہوا۔");
      return;
    }
    router.replace("/");
    router.refresh();
  }

  const roleUr: Record<string, string> = {
    principal: "پرنسپل",
    admin: "ایڈمن",
    teacher: "استاد",
    accountant: "اکاؤنٹنٹ",
    parent: "والدین",
  };

  return (
    <main className="auth">
      <p className="font-naskh text-xl font-bold text-teal-800 mb-1">اسکول OS</p>
      <h1 className="page-title mb-2">لاگ ان</h1>
      {notice && <p className="alert alert-warn mb-4">{notice}</p>}

      {/* No link (?t= missing): short message only — no school list, no names. */}
      {code === null && (
        <section className="card space-y-3">
          <p>
            لاگ ان کے لیے اپنی اسکول کا لنک استعمال کریں — لنک ایڈمن نے آپ کو دیا تھا۔
          </p>
          <p className="text-sm text-slate-500">
            لنک نہیں ہے تو ایڈمن سے رابطہ کریں۔
          </p>
        </section>
      )}

      {/* Wrong / unknown code: the same generic error every time — no school info. */}
      {code !== null && schoolError && <p className="alert alert-error">{schoolError}</p>}
      {code !== null && loadingSchool && !school && !schoolError && (
        <p className="text-slate-500 text-sm">چیک ہو رہا ہے…</p>
      )}

      {/* Resolved school: name + PIN only. */}
      {school && (
        <form onSubmit={submit} className="card space-y-4">
          <h2 className="font-bold">{school.name} — اپنا نام اور PIN</h2>
          {usersError && <p className="alert alert-error">{usersError}</p>}
          <label className="block">
            <span className="label">نام</span>
            <select
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              required
              className="field w-full"
            >
              <option value="">— چنیں —</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({roleUr[u.role] ?? u.role})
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
            {busy ? "چیک ہو رہا ہے…" : "لاگ ان"}
          </button>
          <p className="text-sm text-slate-500">5 غلط PIN پر 15 منٹ کی پابندی لگ جائے گی۔</p>
        </form>
      )}

      <p className="text-center mt-4 text-sm text-slate-500">
        نئی اسکول چاہیے؟ رجسٹریشن صرف ایڈمن کرتا ہے — ایڈمن سے رابطہ کریں۔
      </p>
    </main>
  );
}
