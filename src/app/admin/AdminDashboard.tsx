"use client";

import { useCallback, useEffect, useState } from "react";

interface AdminSchool {
  id: number;
  name: string;
  city: string | null;
  phone: string | null;
  principalName: string;
  /** Per-school login-link code (spec §18) + the full link built from it. */
  code: string;
  loginUrl: string;
  status: "trial" | "active" | "suspended" | "expired";
  /** IANA timezone for the school's dates (M16; default Asia/Karachi). */
  timezone: string;
  trialEndsAt: string | null;
  createdAt: string;
  userCount: number;
  studentCount: number;
}

type Action = "suspend" | "activate" | "mark_expired" | "extend_trial";

const statusUr: Record<AdminSchool["status"], string> = {
  trial: "ٹرائل",
  active: "فعال",
  suspended: "معطل",
  expired: "ختم شدہ",
};

const statusBadge: Record<AdminSchool["status"], string> = {
  trial: "badge-amber",
  active: "badge-green",
  suspended: "badge-red",
  expired: "badge-slate",
};

/** Super-admin school table (spec §5): counts + status only, never school internals. */
export default function AdminDashboard() {
  const [schools, setSchools] = useState<AdminSchool[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [extendDate, setExtendDate] = useState<Record<number, string>>({});

  // New school form (SaaS v2 — admin-provisioned schools; no public signup).
  const [fName, setFName] = useState("");
  const [fCity, setFCity] = useState("");
  const [fPhone, setFPhone] = useState("");
  const [fEmail, setFEmail] = useState("");
  const [fPrincipal, setFPrincipal] = useState("");
  const [fUsername, setFUsername] = useState("");
  const [fPin, setFPin] = useState("");
  const [fPin2, setFPin2] = useState("");
  const [fTimezone, setFTimezone] = useState("Asia/Karachi");
  const [fBusy, setFBusy] = useState(false);
  const [fError, setFError] = useState("");
  // Per-school timezone edit (M16): one row at a time.
  const [tzEdit, setTzEdit] = useState<Record<number, string>>({});
  const [tzBusyId, setTzBusyId] = useState<number | null>(null);
  // Login details shown once after creation (username + school + login
  // link — the PIN is NEVER shown again after creation; the admin shares
  // it out-of-band).
  const [created, setCreated] = useState<{ schoolName: string; username: string; loginUrl: string; trialEndsAt: string | null } | null>(null);

  // Own-password change (P0, Madrasa v7 pattern): once a strong password
  // is set, the old PIN stops working. Also clears a lockout.
  const [pwCurrent, setPwCurrent] = useState("");
  const [pwNext, setPwNext] = useState("");
  const [pwNext2, setPwNext2] = useState("");
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState("");
  const [pwNotice, setPwNotice] = useState("");

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwError("");
    setPwNotice("");
    setPwBusy(true);
    const res = await fetch("/api/admin/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ current: pwCurrent, next: pwNext, nextConfirm: pwNext2 }),
    });
    const data = await res.json().catch(() => ({}));
    setPwBusy(false);
    if (!res.ok) {
      setPwError(data.error ?? "Password nahi badla ja saka.");
      return;
    }
    setPwCurrent("");
    setPwNext("");
    setPwNext2("");
    setPwNotice("Password badal gaya — ab se PIN kaam nahi karega, password se log in karein.");
  }

  // Login-link regenerate (spec §18): per-school button in the table.
  const [regenBusyId, setRegenBusyId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  async function copyText(text: string, id?: number) {
    try {
      await navigator.clipboard?.writeText(text);
      if (id !== undefined) {
        setCopiedId(id);
        setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 2000);
      }
    } catch {
      /* clipboard unavailable — the admin can still select the text */
    }
  }

  async function regenerateCode(t: AdminSchool) {
    if (
      !window.confirm(
        `${t.name} کا پرانا لاگ ان لنک فوراً ختم ہو جائے گا اور نیا لنک بنے گا۔ جاری رکھیں؟`,
      )
    ) {
      return;
    }
    setError("");
    setNotice("");
    setRegenBusyId(t.id);
    const res = await fetch(`/api/admin/schools/${t.id}/regenerate-code`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    setRegenBusyId(null);
    if (!res.ok) {
      setError(data.error ?? "نیا لنک بنانا ناکام ہوا۔");
      return;
    }
    setNotice(`${t.name} — نیا لاگ ان لنک بن گیا۔ پرانا لنک اب کام نہیں کرے گا۔ نیا لنک پرنسپل کو بھیجیں۔`);
    await load();
  }

  // PIN reset (SaaS v2 — admin resets any school user's PIN).
  const [pinSchoolId, setPinSchoolId] = useState("");
  const [pinUsers, setPinUsers] = useState<{ id: number; name: string; role: string; isActive: boolean }[]>([]);
  const [pinUsersError, setPinUsersError] = useState("");
  const [pinNew, setPinNew] = useState<Record<number, string>>({});
  const [pinBusy, setPinBusy] = useState<number | null>(null);
  const [pinMsg, setPinMsg] = useState("");

  // Add a user to an EXISTING school (SaaS v5 — unblocks the pilot
  // school, seeded with no user row). Same PIN rules as school creation;
  // the PIN is never shown again after creation.
  const [addSchoolId, setAddSchoolId] = useState("");
  const [addUsers, setAddUsers] = useState<{ id: number; name: string; role: string; isActive: boolean }[]>([]);
  const [addUsersError, setAddUsersError] = useState("");
  const [addName, setAddName] = useState("");
  const [addRole, setAddRole] = useState("principal");
  const [addPhone, setAddPhone] = useState("");
  const [addPin, setAddPin] = useState("");
  const [addPin2, setAddPin2] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState("");
  const [addCreated, setAddCreated] = useState<{ schoolName: string; username: string; role: string; loginUrl: string } | null>(null);

  // Full-system backup (Workstream B — manual, to the admin's own Drive or download).
  const [bkStatus, setBkStatus] = useState<{
    configured: boolean;
    encryptionConfigured: boolean;
    connected: boolean;
    driveEmail: string | null;
    lastBackup: { filename: string; destination: "drive" | "download"; createdAt: string } | null;
  } | null>(null);
  const [bkError, setBkError] = useState("");
  const [bkNotice, setBkNotice] = useState("");
  const [bkBusy, setBkBusy] = useState(false);
  const [bkConnecting, setBkConnecting] = useState(false);

  async function loadBackupStatus() {
    const res = await fetch("/api/admin/backup");
    const data = await res.json().catch(() => ({}));
    if (res.ok) setBkStatus(data);
  }

  async function connectDrive() {
    setBkError("");
    setBkNotice("");
    setBkConnecting(true);
    const res = await fetch("/api/admin/backup/drive/connect");
    const data = await res.json().catch(() => ({}));
    setBkConnecting(false);
    if (!res.ok || !data.url) {
      setBkError(data.error ?? "Google Drive connect نہیں ہو سکا۔");
      return;
    }
    window.location.href = data.url;
  }

  async function runFullBackup() {
    setBkError("");
    setBkNotice("");
    setBkBusy(true);
    const res = await fetch("/api/admin/backup", { method: "POST" });
    setBkBusy(false);
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json") || contentType.includes("application/sql") || contentType.includes("text/plain")) {
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const match = /filename="([^"]+)"/.exec(disposition);
      const filename = match?.[1] ?? "school-os-full-backup.sql";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.click();
      URL.revokeObjectURL(a.href);
      setBkNotice(`${filename} ڈاؤن لوڈ ہو گیا۔`);
      await loadBackupStatus();
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBkError(data.error ?? "بیک اپ ناکام ہوا۔");
      return;
    }
    setBkNotice(`پورے سسٹم کا بیک اپ Google Drive پر محفوظ ہو گیا (${data.filename ?? ""})۔`);
    await loadBackupStatus();
  }

  // Per-school backup restore (v7 — SUPER-ADMIN ONLY): the principal
  // can download their own backup, but only the admin restores it.
  // The dump must belong to the chosen school and (v3+) be signed.
  const [rsSchoolId, setRsSchoolId] = useState("");
  const [rsFile, setRsFile] = useState<File | null>(null);
  // v9 (H7/M10/M12): replace mode, explicit legacy switch, restore-as-missing-school.
  const [rsReplace, setRsReplace] = useState(false);
  const [rsAllowLegacy, setRsAllowLegacy] = useState(false);
  const [rsAsMissing, setRsAsMissing] = useState(false);
  // School the chosen file belongs to (read client-side, display only —
  // the server re-reads it; never trusted for the restore itself).
  const [rsFileInfo, setRsFileInfo] = useState<{ schoolId: number; schoolName: string | null } | null>(null);
  const [rsBusy, setRsBusy] = useState(false);
  const [rsError, setRsError] = useState("");
  const [rsNotice, setRsNotice] = useState("");

  function onRestoreFile(file: File | null) {
    setRsFile(file);
    setRsFileInfo(null);
    if (!file) return;
    file
      .text()
      .then((text) => {
        try {
          const parsed = JSON.parse(text) as { schoolId?: unknown; schoolName?: unknown };
          if (typeof parsed.schoolId === "number") {
            setRsFileInfo({
              schoolId: parsed.schoolId,
              schoolName: typeof parsed.schoolName === "string" ? parsed.schoolName : null,
            });
          }
        } catch {
          // Not parseable here — the server will report the error.
        }
      })
      .catch(() => {});
  }

  async function runRestore() {
    if (!rsFile || (!rsAsMissing && !rsSchoolId)) return;
    setRsError("");
    setRsNotice("");
    setRsBusy(true);
    const form = new FormData();
    form.append("file", rsFile);
    if (!rsAsMissing) form.append("schoolId", rsSchoolId);
    form.append("mode", rsReplace ? "replace" : "merge");
    form.append("allowLegacy", rsAllowLegacy ? "true" : "false");
    form.append("asMissing", rsAsMissing ? "true" : "false");
    const res = await fetch("/api/backup/restore", { method: "POST", body: form });
    const data = await res.json().catch(() => ({}));
    setRsBusy(false);
    if (!res.ok) {
      setRsError(data.error ?? "بحالی ناکام ہوئی۔");
      return;
    }
    const total = Object.values((data.rowsRestored ?? {}) as Record<string, number>).reduce((s, n) => s + n, 0);
    const deleted = Object.values((data.rowsDeleted ?? {}) as Record<string, number>).reduce((s, n) => s + n, 0);
    // M9: a restore is a material write — prompt for a fresh backup right away.
    setRsNotice(
      `بحالی مکمل — ${total} قطاریں واپس آ گئیں${deleted > 0 ? `، ${deleted} پرانی قطاریں ہٹائی گئیں` : ""}۔ ${data.note ?? ""} بحالی کے بعد نیا بیک اپ بنائیں تاکہ بحال شدہ ڈیٹا محفوظ ہو۔`,
    );
    await load();
  }

  async function loadPinUsers(schoolId: number) {
    setPinUsersError("");
    setPinUsers([]);
    const res = await fetch(`/api/admin/schools/${schoolId}/users`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setPinUsersError(data.error ?? "صارفین کی فہرست نہیں مل سکی۔");
      return;
    }
    setPinUsers(data.users ?? []);
  }

  async function resetPin(userId: number, userName: string) {
    const newPin = pinNew[userId] ?? "";
    if (!/^\d{4,6}$/.test(newPin)) {
      setPinMsg("");
      setPinUsersError("نیا PIN صرف 4 سے 6 ہندسوں کا ہو۔");
      return;
    }
    setPinUsersError("");
    setPinMsg("");
    setPinBusy(userId);
    const res = await fetch(`/api/admin/schools/${pinSchoolId}/users/${userId}/reset-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: newPin }),
    });
    const data = await res.json().catch(() => ({}));
    setPinBusy(null);
    if (!res.ok) {
      setPinUsersError(data.error ?? "PIN ری سیٹ ناکام ہوا۔");
      return;
    }
    setPinNew((m) => ({ ...m, [userId]: "" }));
    setPinMsg(`${userName} کا PIN بدل گیا — نیا PIN انہیں خود بتائیں (یہاں دوبارہ نظر نہیں آئے گا)۔`);
  }

  async function loadAddUsers(schoolId: number) {
    setAddUsersError("");
    setAddUsers([]);
    const res = await fetch(`/api/admin/schools/${schoolId}/users`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAddUsersError(data.error ?? "صارفین کی فہرست نہیں مل سکی۔");
      return;
    }
    setAddUsers(data.users ?? []);
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setAddError("");
    setAddCreated(null);
    if (!addName.trim()) {
      setAddError("نام درج کرنا ضروری ہے۔");
      return;
    }
    if (!/^\d{4,6}$/.test(addPin)) {
      setAddError("PIN صرف 4 سے 6 ہندسوں کا ہو۔");
      return;
    }
    if (addPin !== addPin2) {
      setAddError("دونوں PIN ایک جیسے نہیں ہیں۔");
      return;
    }
    setAddBusy(true);
    const res = await fetch(`/api/admin/schools/${addSchoolId}/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: addName,
        role: addRole,
        pin: addPin,
        phone: addPhone.trim() || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setAddBusy(false);
    if (!res.ok) {
      setAddError(data.error ?? "صارف بنانا ناکام ہوا۔");
      return;
    }
    // PIN is cleared from the form and NEVER shown again — only the
    // username + school + login link are displayed, for the admin to copy.
    setAddCreated({
      schoolName: data.schoolName,
      username: data.name,
      role: data.role,
      loginUrl: data.loginUrl,
    });
    setAddName("");
    setAddPhone("");
    setAddPin("");
    setAddPin2("");
    await loadAddUsers(Number(addSchoolId));
    await load();
  }

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/schools");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error ?? "فہرست نہیں مل سکی۔");
      return;
    }
    setSchools(data.schools ?? []);
  }, []);

  useEffect(() => {
    load();
    loadBackupStatus();
    const params = new URLSearchParams(window.location.search);
    const result = params.get("drive");
    if (result === "connected") setBkNotice("Google Drive جڑ گیا — اب پورے سسٹم کا بیک اپ Drive پر جائے گا۔");
    if (result === "error") setBkError("Google Drive جڑ نہیں سکا — دوبارہ کوشش کریں۔");
  }, [load]);

  async function act(t: AdminSchool, action: Action) {
    setError("");
    setNotice("");
    setBusyId(t.id);
    const statusByAction: Record<Action, string> = {
      suspend: "suspended",
      activate: "active",
      mark_expired: "expired",
      extend_trial: "trial",
    };
    const body: Record<string, string> = { status: statusByAction[action] };
    if (action === "extend_trial" && extendDate[t.id]) {
      body.trialEndsAt = new Date(`${extendDate[t.id]}T00:00:00`).toISOString();
    }
    const res = await fetch(`/api/admin/schools/${t.id}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    setBusyId(null);
    if (!res.ok) {
      setError(data.error ?? "کارروائی ناکام ہوئی۔");
      return;
    }
    setNotice(`${t.name} — حیثیت اب ${statusUr[data.status as AdminSchool["status"]]} ہے۔`);
    await load();
  }

  async function logout() {
    await fetch("/api/admin/logout", { method: "POST" });
    window.location.href = "/admin/login";
  }

  async function createSchool(e: React.FormEvent) {
    e.preventDefault();
    setFError("");
    setCreated(null);
    if (!/^\d{4,6}$/.test(fPin)) {
      setFError("ابتدائی PIN صرف 4 سے 6 ہندسوں کا ہو۔");
      return;
    }
    if (fPin !== fPin2) {
      setFError("دونوں PIN ایک جیسے نہیں ہیں۔");
      return;
    }
    setFBusy(true);
    const res = await fetch("/api/admin/schools", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        schoolName: fName,
        principalName: fPrincipal,
        username: fUsername.trim() || undefined,
        phone: fPhone,
        email: fEmail.trim() || undefined,
        city: fCity.trim() || undefined,
        pin: fPin,
        timezone: fTimezone.trim() || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    setFBusy(false);
    if (!res.ok) {
      if (res.status === 409) {
        setFError("اس نام یا فون نمبر سے اسکول پہلے سے موجود ہے۔");
      } else {
        setFError(data.error ?? "اسکول بنانا ناکام ہوا۔");
      }
      return;
    }
    // PIN is cleared from the form and NEVER shown again — only the
    // username + school + login link are displayed, for the admin to copy.
    setCreated({
      schoolName: data.login.schoolName,
      username: data.login.username,
      loginUrl: data.login.loginUrl,
      trialEndsAt: data.school.trialEndsAt,
    });
    setFName("");
    setFCity("");
    setFPhone("");
    setFEmail("");
    setFPrincipal("");
    setFUsername("");
    setFPin("");
    setFPin2("");
    setFTimezone("Asia/Karachi");
    await load();
  }

  // M16: change one school's timezone (PATCH /api/admin/schools/[id]/timezone).
  async function saveTimezone(t: AdminSchool) {
    const value = (tzEdit[t.id] ?? t.timezone).trim();
    if (!value) {
      setError("ٹائم زون خالی نہیں ہو سکتا۔");
      return;
    }
    setError("");
    setNotice("");
    setTzBusyId(t.id);
    const res = await fetch(`/api/admin/schools/${t.id}/timezone`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: value }),
    });
    const data = await res.json().catch(() => ({}));
    setTzBusyId(null);
    if (!res.ok) {
      setError(data.error ?? "ٹائم زون نہیں بدلا جا سکا۔");
      return;
    }
    setNotice(`${t.name} — ٹائم زون اب ${data.timezone} ہے۔`);
    setTzEdit((d) => {
      const next = { ...d };
      delete next[t.id];
      return next;
    });
    await load();
  }

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="bg-teal-950 text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div>
            <p className="font-naskh text-xl font-bold leading-snug">اسکول OS — ایڈمن</p>
            <p className="text-sm text-teal-100/70">تمام اسکولوں کی حیثیت اور تعداد</p>
          </div>
          <button onClick={logout} className="btn-light">
            لاگ آؤٹ
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <header className="mb-4">
        <div>
          <h1 className="page-title">ایڈمن — اسکول</h1>
          <p className="page-sub">
            تمام اسکولوں کی حیثیت اور تعداد — ایڈمن کسی اسکول کے لیجر، طلبہ، رسیدوں یا تنخواہ کے اندر
            نہیں دیکھ سکتا، صرف تعداد اور حیثیت۔
          </p>
        </div>
      </header>

      <section className="alert alert-warn mb-4">
        <strong>ادائیگی دستی (manual) ہے:</strong> ابھی کوئی آن لائن پیمنٹ گیٹ وے نہیں ہے — ایپ
        پیسے نہیں لیتی۔ ادائیگی JazzCash / بینک سے وصول ہوتی ہے، اور ادائیگی کی تصدیق کے بعد ایڈمن
        یہاں سے حیثیت <strong>فعال (active)</strong> کرتا ہے۔ ٹرائل 30 دن کا ہوتا ہے؛ ٹرائل ختم ہونے
        پر لاگ ان خود بخود بند ہو جاتا ہے۔
      </section>

      {error && <p className="alert alert-error mb-4">{error}</p>}
      {notice && <p className="alert alert-success mb-4">{notice}</p>}

      <section className="card mb-4">
        <h2 className="card-title mb-1">نئی اسکول بنائیں</h2>
        <p className="page-sub mb-4">
          عوامی رجسٹریشن بند ہے — نئی اسکول صرف ایڈمن بناتا ہے۔ بنتے ہی 30 دن کا ٹرائل شروع ہوگا؛
          لاگ ان کی تفصیل (نام + اسکول + لاگ ان لنک) نیچے نظر آئے گی، PIN دوبارہ نظر نہیں آئے گا — اسے پرنسپل کو
          خود بتائیں۔ کوئی ای میل نہیں بھیجی جاتی۔
        </p>
        <form onSubmit={createSchool} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="label">اسکول کا نام</span>
            <input value={fName} onChange={(e) => setFName(e.target.value)} required className="field w-full" placeholder="جامعہ قاسم العلوم" />
          </label>
          <label className="block">
            <span className="label">شہر</span>
            <input value={fCity} onChange={(e) => setFCity(e.target.value)} className="field w-full" placeholder="ملتان" />
          </label>
          <label className="block">
            <span className="label">فون نمبر</span>
            <input value={fPhone} onChange={(e) => setFPhone(e.target.value)} required inputMode="tel" dir="ltr" className="field w-full" placeholder="0300-1234567" />
          </label>
          <label className="block">
            <span className="label">ای میل (اختیاری)</span>
            <input value={fEmail} onChange={(e) => setFEmail(e.target.value)} type="email" dir="ltr" className="field w-full" placeholder="name@example.com" />
          </label>
          <label className="block">
            <span className="label">پرنسپل کا نام</span>
            <input value={fPrincipal} onChange={(e) => setFPrincipal(e.target.value)} required className="field w-full" />
          </label>
          <label className="block">
            <span className="label">لاگ ان نام (اختیاری — خالی ہو تو پرنسپل کا نام)</span>
            <input value={fUsername} onChange={(e) => setFUsername(e.target.value)} className="field w-full" placeholder="مثلاً: طاسین صاحب" />
          </label>
          <label className="block">
            <span className="label">ابتدائی PIN (4–6 ہندسے)</span>
            <input value={fPin} onChange={(e) => setFPin(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
          </label>
          <label className="block">
            <span className="label">PIN دوبارہ لکھیں</span>
            <input value={fPin2} onChange={(e) => setFPin2(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
          </label>
          <label className="block">
            <span className="label">ٹائم زون (IANA — خالی ہو تو Asia/Karachi)</span>
            <input value={fTimezone} onChange={(e) => setFTimezone(e.target.value)} list="tz-list" dir="ltr" className="field w-full" placeholder="Asia/Karachi" />
            <datalist id="tz-list">
              <option value="Asia/Karachi" />
              <option value="UTC" />
              <option value="Asia/Dubai" />
              <option value="Asia/Riyadh" />
              <option value="Europe/London" />
              <option value="America/New_York" />
              <option value="America/Chicago" />
              <option value="America/Los_Angeles" />
              <option value="Australia/Sydney" />
            </datalist>
          </label>
          {fError && <p className="alert alert-error sm:col-span-2">{fError}</p>}
          <button type="submit" disabled={fBusy} className="btn btn-primary sm:col-span-2">
            {fBusy ? "بن رہا ہے…" : "اسکول بنائیں — 30 دن ٹرائل"}
          </button>
        </form>
        {created && (
          <div className="alert alert-success mt-4">
            <p className="font-bold text-green-800 mb-2">اسکول بن گیا — لاگ ان کی تفصیل:</p>
            <p>
              اسکول: <strong>{created.schoolName}</strong>
            </p>
            <p>
              لاگ ان نام: <strong>{created.username}</strong>
            </p>
            <p className="break-all" dir="ltr">
              لاگ ان لنک: <strong>{created.loginUrl}</strong>
            </p>
            <p>ٹرائل ختم: {created.trialEndsAt ? created.trialEndsAt.slice(0, 10) : "—"}</p>
            <button
              type="button"
              onClick={() => copyText(`اسکول: ${created.schoolName}\nلاگ ان نام: ${created.username}\nلاگ ان لنک: ${created.loginUrl}`)}
              className="btn btn-success btn-sm mt-2"
            >
              تفصیل کاپی کریں
            </button>
            <p className="text-slate-600 mt-2">PIN یہاں نظر نہیں آتا — جو PIN آپ نے ابھی ڈالا تھا وہی پرنسپل کو بتائیں۔</p>
          </div>
        )}
      </section>

      <section className="tbl-wrap">
        <table className="tbl min-w-[720px]">
          <thead>
            <tr className="bg-slate-50">
              <th className="px-3 py-2">اسکول</th>
              <th className="px-3 py-2">شہر</th>
              <th className="px-3 py-2">پرنسپل</th>
              <th className="px-3 py-2">فون</th>
              <th className="px-3 py-2">لاگ ان لنک</th>
              <th className="px-3 py-2">ٹائم زون</th>
              <th className="px-3 py-2">حیثیت</th>
              <th className="px-3 py-2">ٹرائل ختم</th>
              <th className="px-3 py-2">صارفین</th>
              <th className="px-3 py-2">طلبہ</th>
              <th className="px-3 py-2">رجسٹرڈ</th>
              <th className="px-3 py-2">کارروائی</th>
            </tr>
          </thead>
          <tbody>
            {schools.length === 0 && (
              <tr>
                <td colSpan={12} className="px-3 py-4 text-slate-500">
                  ابھی کوئی اسکول رجسٹرڈ نہیں ہے۔
                </td>
              </tr>
            )}
            {schools.map((t) => (
              <tr key={t.id} className="border-b last:border-0 align-top">
                <td className="px-3 py-2 font-semibold">{t.name}</td>
                <td className="px-3 py-2">{t.city ?? "—"}</td>
                <td className="px-3 py-2">{t.principalName}</td>
                <td className="px-3 py-2" dir="ltr">
                  {t.phone ?? "—"}
                </td>
                <td className="px-3 py-2" dir="ltr">
                  <span className="text-xs break-all">{t.loginUrl}</span>
                  <span className="flex gap-1 mt-1">
                    <button
                      type="button"
                      onClick={() => copyText(t.loginUrl, t.id)}
                      className="btn btn-outline btn-sm"
                    >
                      {copiedId === t.id ? "کاپی ہو گیا" : "لنک کاپی کریں"}
                    </button>
                    <button
                      type="button"
                      disabled={regenBusyId === t.id}
                      onClick={() => regenerateCode(t)}
                      className="btn btn-amber btn-sm"
                      title="نیا کوڈ بنے گا — پرانا لنک فوراً ختم ہو جائے گا"
                    >
                      {regenBusyId === t.id ? "بن رہا ہے…" : "نیا لنک بنائیں"}
                    </button>
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className="flex items-center gap-1">
                    <input
                      type="text"
                      value={tzEdit[t.id] ?? t.timezone}
                      onChange={(e) => setTzEdit((d) => ({ ...d, [t.id]: e.target.value }))}
                      className="field w-36 text-xs px-1 py-1"
                      dir="ltr"
                      title="IANA ٹائم زون — مثلاً Asia/Karachi یا America/New_York"
                    />
                    <button
                      type="button"
                      disabled={tzBusyId === t.id || (tzEdit[t.id] ?? t.timezone) === t.timezone}
                      onClick={() => saveTimezone(t)}
                      className="btn btn-outline btn-sm"
                    >
                      {tzBusyId === t.id ? "…" : "محفوظ کریں"}
                    </button>
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className={`badge ${statusBadge[t.status]}`}>
                    {statusUr[t.status]}
                  </span>
                </td>
                <td className="px-3 py-2">{t.trialEndsAt ? t.trialEndsAt.slice(0, 10) : "—"}</td>
                <td className="px-3 py-2">{t.userCount}</td>
                <td className="px-3 py-2">{t.studentCount}</td>
                <td className="px-3 py-2">{t.createdAt.slice(0, 10)}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    {t.status !== "active" && (
                      <button
                        disabled={busyId === t.id}
                        onClick={() => act(t, "activate")}
                        className="btn btn-success btn-sm"
                      >
                        فعال کریں
                      </button>
                    )}
                    {t.status !== "suspended" && (
                      <button
                        disabled={busyId === t.id}
                        onClick={() => act(t, "suspend")}
                        className="btn btn-danger btn-sm"
                      >
                        معطل کریں
                      </button>
                    )}
                    {t.status !== "expired" && (
                      <button
                        disabled={busyId === t.id}
                        onClick={() => act(t, "mark_expired")}
                        className="btn btn-dark btn-sm"
                      >
                        ختم شدہ
                      </button>
                    )}
                    <span className="flex items-center gap-1">
                      <input
                        type="date"
                        value={extendDate[t.id] ?? ""}
                        onChange={(e) => setExtendDate((d) => ({ ...d, [t.id]: e.target.value }))}
                        className="field w-32 text-xs px-1 py-1"
                        title="ٹرائل کی نئی آخری تاریخ (خالی = آج سے 30 دن)"
                      />
                      <button
                        disabled={busyId === t.id}
                        onClick={() => act(t, "extend_trial")}
                        className="btn btn-amber btn-sm"
                      >
                        ٹرائل بڑھائیں
                      </button>
                    </span>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">کسی صارف کا PIN ری سیٹ کریں</h2>
        <p className="page-sub mb-4">
          ایڈمن کسی بھی اسکول کے کسی بھی صارف کا PIN بدل سکتا ہے — پرانا PIN درکار نہیں۔ نیا PIN بدلتے
          ہی کام کرتا ہے؛ یہاں PIN کبھی نظر نہیں آتا۔
        </p>
        <div className="flex flex-wrap gap-2 items-center mb-3">
          <select
            value={pinSchoolId}
            onChange={(e) => {
              setPinSchoolId(e.target.value);
              setPinUsers([]);
              setPinMsg("");
              if (e.target.value) loadPinUsers(Number(e.target.value));
            }}
            className="field"
          >
            <option value="">اسکول چنیں…</option>
            {schools.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.city ?? "—"})
              </option>
            ))}
          </select>
        </div>
        {pinUsersError && <p className="alert alert-error mb-3">{pinUsersError}</p>}
        {pinMsg && <p className="alert alert-success mb-3">{pinMsg}</p>}
        {pinUsers.length > 0 && (
          <ul className="divide-y">
            {pinUsers.map((u) => (
              <li key={u.id} className="py-2 flex flex-wrap items-center gap-2 justify-between">
                <span>
                  {u.name} · {u.role === "principal" ? "پرنسپل" : u.role === "admin" ? "ایڈمن" : u.role === "teacher" ? "استاد" : u.role === "accountant" ? "اکاؤنٹنٹ" : "والدین"}
                  {!u.isActive && <span className="text-red-700"> (بند)</span>}
                </span>
                <span className="flex items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    value={pinNew[u.id] ?? ""}
                    onChange={(e) => setPinNew((m) => ({ ...m, [u.id]: e.target.value.replace(/\D/g, "").slice(0, 6) }))}
                    placeholder="نیا PIN (4–6 ہندسے)"
                    className="field w-44 tracking-widest"
                  />
                  <button
                    disabled={pinBusy === u.id}
                    onClick={() => resetPin(u.id, u.name)}
                    className="btn btn-dark btn-sm"
                  >
                    {pinBusy === u.id ? "بدل رہا ہے…" : "PIN ری سیٹ کریں"}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">کسی اسکول میں نیا صارف بنائیں</h2>
        <p className="page-sub mb-4">
          کسی موجودہ اسکول کے لیے لاگ ان بنائیں — مثلاً جامعہ قاسم العلوم کے پرنسپل کا لاگ ان، جو
          پہلے سے موجود اسکول میں صارف نہ ہونے کی وجہ سے نہیں بن سکا تھا۔ نیا صارف اسی اسکول کی
          پہلی شاخ سے جڑتا ہے۔ ایک نام ایک اسکول میں ایک بار ہی ہو سکتا ہے۔ PIN یہاں دوبارہ نظر
          نہیں آئے گا — جو PIN آپ ڈالیں گے وہی صارف کو بتائیں۔
        </p>
        <div className="flex flex-wrap gap-2 items-center mb-3">
          <select
            value={addSchoolId}
            onChange={(e) => {
              setAddSchoolId(e.target.value);
              setAddUsers([]);
              setAddCreated(null);
              setAddError("");
              if (e.target.value) loadAddUsers(Number(e.target.value));
            }}
            className="field"
          >
            <option value="">اسکول چنیں…</option>
            {schools.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.city ?? "—"})
              </option>
            ))}
          </select>
        </div>
        {addUsersError && <p className="alert alert-error mb-3">{addUsersError}</p>}
        {addSchoolId && addUsers.length > 0 && (
          <ul className="divide-y mb-3">
            {addUsers.map((u) => (
              <li key={u.id} className="py-1 text-sm">
                {u.name} ·{" "}
                {u.role === "principal" ? "پرنسپل" : u.role === "admin" ? "ایڈمن" : u.role === "teacher" ? "استاد" : u.role === "accountant" ? "اکاؤنٹنٹ" : "والدین"}
                {!u.isActive && <span className="text-red-700"> (بند)</span>}
              </li>
            ))}
          </ul>
        )}
        {addSchoolId && (
          <form onSubmit={createUser} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="label">صارف کا نام (لاگ ان نام)</span>
              <input value={addName} onChange={(e) => setAddName(e.target.value)} required className="field w-full" placeholder="مثلاً: قاری محمد طاسین صاحب" />
            </label>
            <label className="block">
              <span className="label">عہدہ</span>
              <select value={addRole} onChange={(e) => setAddRole(e.target.value)} className="field w-full">
                <option value="principal">پرنسپل</option>
                <option value="admin">ایڈمن</option>
                <option value="parent">والدین</option>
                <option value="teacher">استاد</option>
                <option value="accountant">اکاؤنٹنٹ</option>
              </select>
            </label>
            <label className="block">
              <span className="label">فون نمبر (اختیاری)</span>
              <input value={addPhone} onChange={(e) => setAddPhone(e.target.value)} inputMode="tel" dir="ltr" className="field w-full" placeholder="0300-1234567" />
            </label>
            <span className="block" />
            <label className="block">
              <span className="label">PIN (4–6 ہندسے)</span>
              <input value={addPin} onChange={(e) => setAddPin(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
            </label>
            <label className="block">
              <span className="label">PIN دوبارہ لکھیں</span>
              <input value={addPin2} onChange={(e) => setAddPin2(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
            </label>
            {addError && <p className="alert alert-error sm:col-span-2">{addError}</p>}
            <button type="submit" disabled={addBusy} className="btn btn-primary sm:col-span-2">
              {addBusy ? "بن رہا ہے…" : "صارف بنائیں"}
            </button>
          </form>
        )}
        {addCreated && (
          <div className="alert alert-success mt-4">
            <p className="font-bold text-green-800 mb-2">صارف بن گیا — لاگ ان کی تفصیل:</p>
            <p>
              اسکول: <strong>{addCreated.schoolName}</strong>
            </p>
            <p>
              لاگ ان نام: <strong>{addCreated.username}</strong>
            </p>
            <p>
              عہدہ:{" "}
              <strong>
                {addCreated.role === "principal" ? "پرنسپل" : addCreated.role === "admin" ? "ایڈمن" : addCreated.role === "teacher" ? "استاد" : addCreated.role === "accountant" ? "اکاؤنٹنٹ" : "والدین"}
              </strong>
            </p>
            <p className="break-all" dir="ltr">
              لاگ ان لنک: <strong>{addCreated.loginUrl}</strong>
            </p>
            <button
              type="button"
              onClick={() => copyText(`اسکول: ${addCreated.schoolName}\nلاگ ان نام: ${addCreated.username}\nلاگ ان لنک: ${addCreated.loginUrl}`)}
              className="btn btn-success btn-sm mt-2"
            >
              تفصیل کاپی کریں
            </button>
            <p className="text-slate-600 mt-2">PIN یہاں نظر نہیں آتا — جو PIN آپ نے ابھی ڈالا تھا وہی صارف کو بتائیں۔</p>
          </div>
        )}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">اپنا پاس ورڈ بدلیں</h2>
        <p className="page-sub mb-4">
          مضبوط پاس ورڈ (کم از کم 8 حروف، ایک حرف اور ایک ہندسہ) سیٹ کریں — اس کے بعد پرانا PIN کام
          نہیں کرے گا۔ یہی وہ راستہ ہے جس سے موجودہ PIN والے اکاؤنٹ کو پاس ورڈ پر منتقل کیا جاتا ہے،
          اور لاک آؤٹ بھی اسی سے کھلتا ہے۔
        </p>
        <form onSubmit={changePassword} className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="label">موجودہ پاس ورڈ / PIN</span>
            <input value={pwCurrent} onChange={(e) => setPwCurrent(e.target.value)} required type="password" autoComplete="current-password" className="field w-full" />
          </label>
          <label className="block">
            <span className="label">نیا پاس ورڈ</span>
            <input value={pwNext} onChange={(e) => setPwNext(e.target.value)} required type="password" autoComplete="new-password" className="field w-full" />
          </label>
          <label className="block">
            <span className="label">نیا پاس ورڈ (دوبارہ)</span>
            <input value={pwNext2} onChange={(e) => setPwNext2(e.target.value)} required type="password" autoComplete="new-password" className="field w-full" />
          </label>
          <div className="sm:col-span-3">
            <button type="submit" disabled={pwBusy} className="btn btn-primary">
              {pwBusy ? "بدل رہا ہے…" : "پاس ورڈ بدلیں"}
            </button>
          </div>
        </form>
        {pwError && <p className="alert alert-error mt-3">{pwError}</p>}
        {pwNotice && <p className="alert alert-success mt-3">{pwNotice}</p>}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">پورے سسٹم کا بیک اپ</h2>
        <p className="page-sub mb-4">
          تمام اسکولوں کی انوینٹری کا بیک اپ — جب چاہیں بنائیں، کوئی خودکار شیڈول نہیں ہے۔ Drive جڑا ہو تو
          فائل آپ کے Google Drive پر جاتی ہے، ورنہ یہیں ڈاؤن لوڈ ہو جاتی ہے۔ بیک اپ میں لاگ ان سیشن،
          PIN یا ایڈمن کی اسناد شامل نہیں ہوتے۔ یہ فائل ایڈمن پینل میں کبھی کھلتی نہیں — یہ صرف
          ڈیزاسٹر ریکوری کے لیے ہے۔
        </p>
        {bkError && <p className="alert alert-error mb-3">{bkError}</p>}
        {bkNotice && <p className="alert alert-success mb-3">{bkNotice}</p>}
        {bkStatus === null ? (
          <p className="text-sm text-slate-500">لوڈ ہو رہا ہے…</p>
        ) : (
          <>
            <p className="page-sub mb-3">
              {bkStatus.connected
                ? `Google Drive جڑا ہوا ہے${bkStatus.driveEmail ? ` — ${bkStatus.driveEmail}` : ""}۔ بیک اپ Drive پر جائے گا۔`
                : bkStatus.configured
                  ? "Google Drive ابھی جڑا نہیں ہے — بیک اپ بٹن دبانے پر فائل ڈاؤن لوڈ ہو جائے گی۔"
                  : "Google Drive ابھی سیٹ اپ نہیں ہوا (Google Cloud میں OAuth کلائنٹ بنانا ہے) — بیک اپ بٹن دبانے پر فائل ڈاؤن لوڈ ہو جائے گی۔"}
            </p>
            {bkStatus.lastBackup && (
              <p className="page-sub mb-3">
                آخری بیک اپ: {bkStatus.lastBackup.createdAt.slice(0, 10)} — {bkStatus.lastBackup.filename} (
                {bkStatus.lastBackup.destination === "drive" ? "Google Drive" : "ڈاؤن لوڈ"})۔
              </p>
            )}
            {/* M9 staleness nudge (admin UI): no cron/worker exists on
                this hosting, so a true scheduled auto-backup is NOT
                possible — the honest maximum is this warning + one
                click. Same 7-day rule as the school settings page. */}
            {bkStatus.lastBackup ? (
              Math.floor((Date.now() - new Date(bkStatus.lastBackup.createdAt).getTime()) / 86400000) > 7 ? (
                <p className="page-sub mb-3 text-amber-700">
                  آخری بیک اپ 7 دن سے پرانا ہے — نیا بیک اپ بنائیں۔ خودکار روزانہ بیک اپ اس ہوسٹنگ پر ممکن
                  نہیں (کوئی شیڈولر نہیں ہے)۔
                </p>
              ) : null
            ) : (
              <p className="page-sub mb-3 text-amber-700">
                ابھی کوئی بیک اپ نہیں ہے — پہلا بیک اپ ابھی بنائیں۔ خودکار روزانہ بیک اپ اس ہوسٹنگ پر ممکن
                نہیں (کوئی شیڈولر نہیں ہے)۔
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {!bkStatus.connected && bkStatus.configured && (
                <button
                  type="button"
                  onClick={connectDrive}
                  disabled={bkConnecting}
                  className="btn btn-outline"
                >
                  {bkConnecting ? "جڑ رہا ہے…" : "Google Drive سے جوڑیں"}
                </button>
              )}
              <button
                type="button"
                onClick={runFullBackup}
                disabled={bkBusy}
                className="btn btn-primary"
              >
                {bkBusy ? "بیک اپ بن رہا ہے…" : "پورے سسٹم کا بیک اپ بنائیں"}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">اسکول کا بیک اپ بحال کریں</h2>
        <p className="page-sub mb-4">
          صرف سپر ایڈمن بحال کر سکتا ہے — اسکول منتخب کریں اور اسی اسکول کی JSON بیک اپ فائل دیں۔ دوسرے
          اسکول کا بیک اپ، بدلی ہوئی فائل، یا بغیر دستخط والی نئی فائل مسترد ہو جاتی ہے۔ بحالی سے اسکول کی
          حیثیت، ٹرائل یا لاگ ان کوڈ نہیں بدلتا، پرانے صارفین کا PIN اور کردار ویسے ہی رہتے ہیں، اور فیس
          کاؤنٹر کبھی پیچھے نہیں جاتا۔ نئے صارفین کے PIN دوبارہ سیٹ کرنے ہوں گے۔
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label">اسکول</span>
            <select
              value={rsSchoolId}
              onChange={(e) => setRsSchoolId(e.target.value)}
              disabled={rsAsMissing}
              className="field w-full"
            >
              <option value="">— منتخب کریں —</option>
              {schools.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">بیک اپ فائل (JSON)</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => onRestoreFile(e.target.files?.[0] ?? null)}
              className="field w-full"
            />
          </label>
        </div>
        {rsFileInfo && (
          <p className="page-sub mt-3">
            یہ فائل اسکول #{rsFileInfo.schoolId}
            {rsFileInfo.schoolName ? ` (${rsFileInfo.schoolName})` : ""} کی ہے۔
          </p>
        )}
        <div className="mt-3 space-y-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={rsAsMissing} onChange={(e) => setRsAsMissing(e.target.checked)} className="mt-1" />
            <span>
              غائب اسکول کے طور پر بحال کریں — اسکول فہرست میں نہیں ہے (ڈیٹا بیس ختم ہو گیا تھا)۔ اسکول
              فائل والی شناخت سے نیا بنے گا، نیا لاگ ان کوڈ اور ٹرائل حیثیت ملے گی۔
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={rsReplace} onChange={(e) => setRsReplace(e.target.checked)} className="mt-1" />
            <span>
              پرانا ڈیٹا مکمل بدل دیں (replace) — فائل میں نہ آنے والی قطاریں ہٹا دی جائیں گی۔ عام بحالی
              (merge) میں پرانی قطاریں رہتی ہیں؛ replace تب چنیں جب بحالی ٹوٹے ہوئے حوالوں یا بدلے ہوئے
              ٹائم ٹیبل کی وجہ سے ناکام ہو۔
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={rsAllowLegacy} onChange={(e) => setRsAllowLegacy(e.target.checked)} className="mt-1" />
            <span>
              پرانا بغیر دستخط والا بیک اپ قبول کریں — صرف اس صورت میں جب فائل دستخط سے پہلے کی ہو اور
              کوئی دستخط شدہ بیک اپ نہ بچا ہو۔ بغیر دستخط والی فائل کی جانچ نہیں ہو سکتی۔
            </span>
          </label>
        </div>
        <div className="mt-3">
          <button type="button" onClick={runRestore} disabled={rsBusy || !rsFile || (!rsAsMissing && !rsSchoolId)} className="btn btn-primary">
            {rsBusy ? "بحالی ہو رہی ہے…" : "بیک اپ بحال کریں"}
          </button>
        </div>
        {rsError && <p className="alert alert-error mt-3">{rsError}</p>}
        {rsNotice && <p className="alert alert-success mt-3">{rsNotice}</p>}
      </section>
    </main>
    </div>
  );
}
