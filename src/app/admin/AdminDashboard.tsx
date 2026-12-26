"use client";

import { useCallback, useEffect, useState } from "react";
import { roleUr } from "@/lib/format";
import { useLang } from "@/lib/i18n/LangProvider";
import LanguageToggle from "@/lib/i18n/LanguageToggle";
import { translateApiError } from "@/lib/i18n/translateApiError";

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

const statusBadge: Record<AdminSchool["status"], string> = {
  trial: "badge-amber",
  active: "badge-green",
  suspended: "badge-red",
  expired: "badge-slate",
};

/** Super-admin school table (spec §5): counts + status only, never school internals. */
export default function AdminDashboard() {
  const { lang, t } = useLang();
  const statusLabel = (s: AdminSchool["status"]) =>
    ({
      trial: t("admin.statusTrial"),
      active: t("admin.statusActive"),
      suspended: t("admin.statusSuspended"),
      expired: t("admin.statusExpired"),
    })[s];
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
      setPwError(translateApiError(data.error ?? t("admin.passwordChangeFailed"), lang));
      return;
    }
    setPwCurrent("");
    setPwNext("");
    setPwNext2("");
    setPwNotice(t("admin.passwordChanged"));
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

  async function regenerateCode(sch: AdminSchool) {
    if (
      !window.confirm(
        t("admin.regenConfirm", { name: sch.name }),
      )
    ) {
      return;
    }
    setError("");
    setNotice("");
    setRegenBusyId(sch.id);
    const res = await fetch(`/api/admin/schools/${sch.id}/regenerate-code`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    setRegenBusyId(null);
    if (!res.ok) {
      setError(translateApiError(data.error ?? t("admin.regenFailed"), lang));
      return;
    }
    setNotice(t("admin.regenDone", { name: sch.name }));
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
      setBkError(translateApiError(data.error ?? t("admin.driveConnectFailed"), lang));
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
      setBkNotice(t("admin.fileDownloaded", { filename }));
      await loadBackupStatus();
      return;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setBkError(translateApiError(data.error ?? t("admin.backupFailed"), lang));
      return;
    }
    setBkNotice(t("admin.backupSavedDrive", { filename: data.filename ?? "" }));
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
    // C3 close-out (v12): backups are gzipped (.json.gz) — decompress
    // in the browser when the API is available, so the "this file
    // belongs to school…" hint still works. Plain .json files parse
    // directly. If decompression is unavailable or fails, the hint
    // simply stays hidden — the server still restores the file.
    const readText = async (): Promise<string> => {
      const isGz = file.name.endsWith(".gz") || file.type === "application/gzip";
      if (!isGz) return file.text();
      const stream = file.stream().pipeThrough(new DecompressionStream("gzip"));
      return new Response(stream).text();
    };
    readText()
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
      setRsError(translateApiError(data.error ?? t("admin.restoreFailed"), lang));
      return;
    }
    const total = Object.values((data.rowsRestored ?? {}) as Record<string, number>).reduce((s, n) => s + n, 0);
    const deleted = Object.values((data.rowsDeleted ?? {}) as Record<string, number>).reduce((s, n) => s + n, 0);
    // M9: a restore is a material write — prompt for a fresh backup right away.
    setRsNotice(
      t("admin.restoreDone", {
        total,
        deleted: deleted > 0 ? t("admin.restoreDeletedRows", { deleted }) : "",
        note: data.note ?? "",
      }),
    );
    await load();
  }

  async function loadPinUsers(schoolId: number) {
    setPinUsersError("");
    setPinUsers([]);
    const res = await fetch(`/api/admin/schools/${schoolId}/users`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setPinUsersError(translateApiError(data.error ?? t("login.usersLoadFailed"), lang));
      return;
    }
    setPinUsers(data.users ?? []);
  }

  async function resetPin(userId: number, userName: string) {
    const newPin = pinNew[userId] ?? "";
    if (!/^\d{4,6}$/.test(newPin)) {
      setPinMsg("");
      setPinUsersError(t("admin.pinDigits"));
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
      setPinUsersError(translateApiError(data.error ?? t("admin.pinResetFailed"), lang));
      return;
    }
    setPinNew((m) => ({ ...m, [userId]: "" }));
    setPinMsg(t("admin.pinResetDone", { name: userName }));
  }

  async function loadAddUsers(schoolId: number) {
    setAddUsersError("");
    setAddUsers([]);
    const res = await fetch(`/api/admin/schools/${schoolId}/users`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAddUsersError(translateApiError(data.error ?? t("login.usersLoadFailed"), lang));
      return;
    }
    setAddUsers(data.users ?? []);
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setAddError("");
    setAddCreated(null);
    if (!addName.trim()) {
      setAddError(t("admin.nameRequired"));
      return;
    }
    if (!/^\d{4,6}$/.test(addPin)) {
      setAddError(t("admin.pinDigits"));
      return;
    }
    if (addPin !== addPin2) {
      setAddError(t("admin.pinsMismatch"));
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
      setAddError(translateApiError(data.error ?? t("admin.createUserFailed"), lang));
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
      setError(translateApiError(data.error ?? t("admin.listFailed"), lang));
      return;
    }
    setSchools(data.schools ?? []);
  }, []);

  useEffect(() => {
    load();
    loadBackupStatus();
    const params = new URLSearchParams(window.location.search);
    const result = params.get("drive");
    if (result === "connected") setBkNotice(t("admin.driveConnected"));
    if (result === "error") setBkError(t("admin.driveConnectError"));
  }, [load]);

  async function act(sch: AdminSchool, action: Action) {
    setError("");
    setNotice("");
    setBusyId(sch.id);
    const statusByAction: Record<Action, string> = {
      suspend: "suspended",
      activate: "active",
      mark_expired: "expired",
      extend_trial: "trial",
    };
    const body: Record<string, string> = { status: statusByAction[action] };
    if (action === "extend_trial" && extendDate[sch.id]) {
      body.trialEndsAt = new Date(`${extendDate[sch.id]}T00:00:00`).toISOString();
    }
    const res = await fetch(`/api/admin/schools/${sch.id}/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    setBusyId(null);
    if (!res.ok) {
      setError(translateApiError(data.error ?? t("admin.actionFailed"), lang));
      return;
    }
    setNotice(t("admin.statusNow", { name: sch.name, status: statusLabel(data.status as AdminSchool["status"]) }));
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
      setFError(t("admin.initialPinDigits"));
      return;
    }
    if (fPin !== fPin2) {
      setFError(t("admin.pinsMismatch"));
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
        setFError(t("admin.schoolExists"));
      } else {
        setFError(translateApiError(data.error ?? t("admin.createSchoolFailed"), lang));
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
  async function saveTimezone(sch: AdminSchool) {
    const value = (tzEdit[sch.id] ?? sch.timezone).trim();
    if (!value) {
      setError(t("admin.timezoneEmpty"));
      return;
    }
    setError("");
    setNotice("");
    setTzBusyId(sch.id);
    const res = await fetch(`/api/admin/schools/${sch.id}/timezone`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: value }),
    });
    const data = await res.json().catch(() => ({}));
    setTzBusyId(null);
    if (!res.ok) {
      setError(translateApiError(data.error ?? t("admin.timezoneFailed"), lang));
      return;
    }
    setNotice(t("admin.timezoneNow", { name: sch.name, timezone: data.timezone }));
    setTzEdit((d) => {
      const next = { ...d };
      delete next[sch.id];
      return next;
    });
    await load();
  }

  return (
    <div className="min-h-screen bg-slate-100">
      <header className="bg-teal-950 text-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div>
            <p className="font-naskh text-xl font-bold leading-snug">{t("admin.headerBrand")}</p>
            <p className="text-sm text-teal-100/70">{t("admin.headerSub")}</p>
          </div>
          <div className="flex items-center gap-2">
            <LanguageToggle className="rounded-xl border border-white/20 bg-white/10 px-3 py-1.5 text-sm font-bold text-white hover:bg-white/20" />
            <button onClick={logout} className="btn-light">
              {t("common.logout")}
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <header className="mb-4">
        <div>
          <h1 className="page-title">{t("admin.pageTitle")}</h1>
          <p className="page-sub">
            {t("admin.pageSub")}
          </p>
        </div>
      </header>

      <section className="alert alert-warn mb-4">
        <strong>{t("admin.manualPaymentTitle")}</strong> {t("admin.manualPaymentBefore")}
        <strong>{t("admin.manualPaymentActive")}</strong>
        {t("admin.manualPaymentAfter")}
      </section>

      {error && <p className="alert alert-error mb-4">{error}</p>}
      {notice && <p className="alert alert-success mb-4">{notice}</p>}

      <section className="card mb-4">
        <h2 className="card-title mb-1">{t("admin.createSchoolTitle")}</h2>
        <p className="page-sub mb-4">
          {t("admin.createSchoolSub")}
        </p>
        <form onSubmit={createSchool} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="label">{t("admin.schoolName")}</span>
            <input value={fName} onChange={(e) => setFName(e.target.value)} required className="field w-full" placeholder={t("admin.phSchoolName")} />
          </label>
          <label className="block">
            <span className="label">{t("admin.city")}</span>
            <input value={fCity} onChange={(e) => setFCity(e.target.value)} className="field w-full" placeholder={t("admin.phCity")} />
          </label>
          <label className="block">
            <span className="label">{t("admin.phone")}</span>
            <input value={fPhone} onChange={(e) => setFPhone(e.target.value)} required inputMode="tel" dir="ltr" className="field w-full" placeholder="0300-1234567" />
          </label>
          <label className="block">
            <span className="label">{t("admin.emailOptional")}</span>
            <input value={fEmail} onChange={(e) => setFEmail(e.target.value)} type="email" dir="ltr" className="field w-full" placeholder="name@example.com" />
          </label>
          <label className="block">
            <span className="label">{t("admin.principalName")}</span>
            <input value={fPrincipal} onChange={(e) => setFPrincipal(e.target.value)} required className="field w-full" />
          </label>
          <label className="block">
            <span className="label">{t("admin.loginNameOptional")}</span>
            <input value={fUsername} onChange={(e) => setFUsername(e.target.value)} className="field w-full" placeholder={t("admin.phLoginName")} />
          </label>
          <label className="block">
            <span className="label">{t("admin.initialPin")}</span>
            <input value={fPin} onChange={(e) => setFPin(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
          </label>
          <label className="block">
            <span className="label">{t("admin.pinAgain")}</span>
            <input value={fPin2} onChange={(e) => setFPin2(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
          </label>
          <label className="block">
            <span className="label">{t("admin.timezoneLabel")}</span>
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
            {fBusy ? t("admin.creating") : t("admin.createSchoolSubmit")}
          </button>
        </form>
        {created && (
          <div className="alert alert-success mt-4">
            <p className="font-bold text-green-800 mb-2">{t("admin.schoolCreated")}</p>
            <p>
              {t("admin.schoolLabel")} <strong>{created.schoolName}</strong>
            </p>
            <p>
              {t("admin.loginNameLabel")} <strong>{created.username}</strong>
            </p>
            <p className="break-all" dir="ltr">
              {t("admin.loginLinkLabel")} <strong>{created.loginUrl}</strong>
            </p>
            <p>{t("admin.trialEndsLabel")} {created.trialEndsAt ? created.trialEndsAt.slice(0, 10) : "—"}</p>
            <button
              type="button"
              onClick={() => copyText(t("admin.copyDetailsText", { school: created.schoolName, username: created.username, loginUrl: created.loginUrl }))}
              className="btn btn-success btn-sm mt-2"
            >
              {t("admin.copyDetails")}
            </button>
            <p className="text-slate-600 mt-2">{t("admin.pinNotShown")}</p>
          </div>
        )}
      </section>

      <section className="tbl-wrap">
        <table className="tbl min-w-[720px]">
          <thead>
            <tr className="bg-slate-50">
              <th className="px-3 py-2">{t("admin.thSchool")}</th>
              <th className="px-3 py-2">{t("admin.thCity")}</th>
              <th className="px-3 py-2">{t("admin.thPrincipal")}</th>
              <th className="px-3 py-2">{t("admin.thPhone")}</th>
              <th className="px-3 py-2">{t("admin.thLoginLink")}</th>
              <th className="px-3 py-2">{t("admin.thTimezone")}</th>
              <th className="px-3 py-2">{t("admin.thStatus")}</th>
              <th className="px-3 py-2">{t("admin.thTrialEnds")}</th>
              <th className="px-3 py-2">{t("admin.thUsers")}</th>
              <th className="px-3 py-2">{t("admin.thStudents")}</th>
              <th className="px-3 py-2">{t("admin.thRegistered")}</th>
              <th className="px-3 py-2">{t("admin.thAction")}</th>
            </tr>
          </thead>
          <tbody>
            {schools.length === 0 && (
              <tr>
                <td colSpan={12} className="px-3 py-4 text-slate-500">
                  {t("admin.noSchools")}
                </td>
              </tr>
            )}
            {schools.map((sch) => (
              <tr key={sch.id} className="border-b last:border-0 align-top">
                <td className="px-3 py-2 font-semibold">{sch.name}</td>
                <td className="px-3 py-2">{sch.city ?? "—"}</td>
                <td className="px-3 py-2">{sch.principalName}</td>
                <td className="px-3 py-2" dir="ltr">
                  {sch.phone ?? "—"}
                </td>
                <td className="px-3 py-2" dir="ltr">
                  <span className="text-xs break-all">{sch.loginUrl}</span>
                  <span className="flex gap-1 mt-1">
                    <button
                      type="button"
                      onClick={() => copyText(sch.loginUrl, sch.id)}
                      className="btn btn-outline btn-sm"
                    >
                      {copiedId === sch.id ? t("admin.copied") : t("admin.copyLink")}
                    </button>
                    <button
                      type="button"
                      disabled={regenBusyId === sch.id}
                      onClick={() => regenerateCode(sch)}
                      className="btn btn-amber btn-sm"
                      title={t("admin.regenTitle")}
                    >
                      {regenBusyId === sch.id ? t("admin.creating") : t("admin.regenLink")}
                    </button>
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className="flex items-center gap-1">
                    <input
                      type="text"
                      value={tzEdit[sch.id] ?? sch.timezone}
                      onChange={(e) => setTzEdit((d) => ({ ...d, [sch.id]: e.target.value }))}
                      className="field w-36 text-xs px-1 py-1"
                      dir="ltr"
                      title={t("admin.tzTitle")}
                    />
                    <button
                      type="button"
                      disabled={tzBusyId === sch.id || (tzEdit[sch.id] ?? sch.timezone) === sch.timezone}
                      onClick={() => saveTimezone(sch)}
                      className="btn btn-outline btn-sm"
                    >
                      {tzBusyId === sch.id ? "…" : t("common.save")}
                    </button>
                  </span>
                </td>
                <td className="px-3 py-2">
                  <span className={`badge ${statusBadge[sch.status]}`}>
                    {statusLabel(sch.status)}
                  </span>
                </td>
                <td className="px-3 py-2">{sch.trialEndsAt ? sch.trialEndsAt.slice(0, 10) : "—"}</td>
                <td className="px-3 py-2">{sch.userCount}</td>
                <td className="px-3 py-2">{sch.studentCount}</td>
                <td className="px-3 py-2">{sch.createdAt.slice(0, 10)}</td>
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">
                    {sch.status !== "active" && (
                      <button
                        disabled={busyId === sch.id}
                        onClick={() => act(sch, "activate")}
                        className="btn btn-success btn-sm"
                      >
                        {t("admin.activate")}
                      </button>
                    )}
                    {sch.status !== "suspended" && (
                      <button
                        disabled={busyId === sch.id}
                        onClick={() => act(sch, "suspend")}
                        className="btn btn-danger btn-sm"
                      >
                        {t("admin.suspend")}
                      </button>
                    )}
                    {sch.status !== "expired" && (
                      <button
                        disabled={busyId === sch.id}
                        onClick={() => act(sch, "mark_expired")}
                        className="btn btn-dark btn-sm"
                      >
                        {t("admin.markExpired")}
                      </button>
                    )}
                    <span className="flex items-center gap-1">
                      <input
                        type="date"
                        value={extendDate[sch.id] ?? ""}
                        onChange={(e) => setExtendDate((d) => ({ ...d, [sch.id]: e.target.value }))}
                        className="field w-32 text-xs px-1 py-1"
                        title={t("admin.extendTrialTitle")}
                      />
                      <button
                        disabled={busyId === sch.id}
                        onClick={() => act(sch, "extend_trial")}
                        className="btn btn-amber btn-sm"
                      >
                        {t("admin.extendTrial")}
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
        <h2 className="card-title mb-1">{t("admin.resetPinTitle")}</h2>
        <p className="page-sub mb-4">
          {t("admin.resetPinSub")}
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
            <option value="">{t("admin.chooseSchool")}</option>
            {schools.map((sch) => (
              <option key={sch.id} value={sch.id}>
                {sch.name} ({sch.city ?? "—"})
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
                  {u.name} · {roleUr(u.role, lang)}
                  {!u.isActive && <span className="text-red-700"> {t("admin.inactive")}</span>}
                </span>
                <span className="flex items-center gap-2">
                  <input
                    type="password"
                    inputMode="numeric"
                    value={pinNew[u.id] ?? ""}
                    onChange={(e) => setPinNew((m) => ({ ...m, [u.id]: e.target.value.replace(/\D/g, "").slice(0, 6) }))}
                    placeholder={t("admin.newPinPlaceholder")}
                    className="field w-44 tracking-widest"
                  />
                  <button
                    disabled={pinBusy === u.id}
                    onClick={() => resetPin(u.id, u.name)}
                    className="btn btn-dark btn-sm"
                  >
                    {pinBusy === u.id ? t("admin.changing") : t("admin.resetPinButton")}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">{t("admin.addUserTitle")}</h2>
        <p className="page-sub mb-4">
          {t("admin.addUserSub")}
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
            <option value="">{t("admin.chooseSchool")}</option>
            {schools.map((sch) => (
              <option key={sch.id} value={sch.id}>
                {sch.name} ({sch.city ?? "—"})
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
                {roleUr(u.role, lang)}
                {!u.isActive && <span className="text-red-700"> {t("admin.inactive")}</span>}
              </li>
            ))}
          </ul>
        )}
        {addSchoolId && (
          <form onSubmit={createUser} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="label">{t("admin.userNameLabel")}</span>
              <input value={addName} onChange={(e) => setAddName(e.target.value)} required className="field w-full" placeholder={t("admin.phUserName")} />
            </label>
            <label className="block">
              <span className="label">{t("admin.roleLabel")}</span>
              <select value={addRole} onChange={(e) => setAddRole(e.target.value)} className="field w-full">
                <option value="principal">{roleUr("principal", lang)}</option>
                <option value="admin">{roleUr("admin", lang)}</option>
                <option value="parent">{roleUr("parent", lang)}</option>
                <option value="teacher">{roleUr("teacher", lang)}</option>
                <option value="accountant">{roleUr("accountant", lang)}</option>
              </select>
            </label>
            <label className="block">
              <span className="label">{t("admin.phoneOptional")}</span>
              <input value={addPhone} onChange={(e) => setAddPhone(e.target.value)} inputMode="tel" dir="ltr" className="field w-full" placeholder="0300-1234567" />
            </label>
            <span className="block" />
            <label className="block">
              <span className="label">{t("admin.pinLabel")}</span>
              <input value={addPin} onChange={(e) => setAddPin(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
            </label>
            <label className="block">
              <span className="label">{t("admin.pinAgain")}</span>
              <input value={addPin2} onChange={(e) => setAddPin2(e.target.value.replace(/\D/g, "").slice(0, 6))} required inputMode="numeric" type="password" autoComplete="new-password" className="field w-full tracking-widest" placeholder="••••" />
            </label>
            {addError && <p className="alert alert-error sm:col-span-2">{addError}</p>}
            <button type="submit" disabled={addBusy} className="btn btn-primary sm:col-span-2">
              {addBusy ? t("admin.creating") : t("admin.createUserSubmit")}
            </button>
          </form>
        )}
        {addCreated && (
          <div className="alert alert-success mt-4">
            <p className="font-bold text-green-800 mb-2">{t("admin.userCreated")}</p>
            <p>
              {t("admin.schoolLabel")} <strong>{addCreated.schoolName}</strong>
            </p>
            <p>
              {t("admin.loginNameLabel")} <strong>{addCreated.username}</strong>
            </p>
            <p>
              {t("admin.roleColon")}{" "}
              <strong>{roleUr(addCreated.role, lang)}</strong>
            </p>
            <p className="break-all" dir="ltr">
              {t("admin.loginLinkLabel")} <strong>{addCreated.loginUrl}</strong>
            </p>
            <button
              type="button"
              onClick={() => copyText(t("admin.copyDetailsText", { school: addCreated.schoolName, username: addCreated.username, loginUrl: addCreated.loginUrl }))}
              className="btn btn-success btn-sm mt-2"
            >
              {t("admin.copyDetails")}
            </button>
            <p className="text-slate-600 mt-2">{t("admin.pinNotShownUser")}</p>
          </div>
        )}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">{t("admin.changePasswordTitle")}</h2>
        <p className="page-sub mb-4">
          {t("admin.changePasswordSub")}
        </p>
        <form onSubmit={changePassword} className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="label">{t("admin.currentPassword")}</span>
            <input value={pwCurrent} onChange={(e) => setPwCurrent(e.target.value)} required type="password" autoComplete="current-password" className="field w-full" />
          </label>
          <label className="block">
            <span className="label">{t("admin.newPassword")}</span>
            <input value={pwNext} onChange={(e) => setPwNext(e.target.value)} required type="password" autoComplete="new-password" className="field w-full" />
          </label>
          <label className="block">
            <span className="label">{t("admin.newPasswordAgain")}</span>
            <input value={pwNext2} onChange={(e) => setPwNext2(e.target.value)} required type="password" autoComplete="new-password" className="field w-full" />
          </label>
          <div className="sm:col-span-3">
            <button type="submit" disabled={pwBusy} className="btn btn-primary">
              {pwBusy ? t("admin.changing") : t("admin.changePasswordButton")}
            </button>
          </div>
        </form>
        {pwError && <p className="alert alert-error mt-3">{pwError}</p>}
        {pwNotice && <p className="alert alert-success mt-3">{pwNotice}</p>}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">{t("admin.fullBackupTitle")}</h2>
        <p className="page-sub mb-4">
          {t("admin.fullBackupSub")}
        </p>
        {bkError && <p className="alert alert-error mb-3">{bkError}</p>}
        {bkNotice && <p className="alert alert-success mb-3">{bkNotice}</p>}
        {bkStatus === null ? (
          <p className="text-sm text-slate-500">{t("common.loading")}</p>
        ) : (
          <>
            <p className="page-sub mb-3">
              {bkStatus.connected
                ? t("admin.driveConnectedStatus", { email: bkStatus.driveEmail ? ` — ${bkStatus.driveEmail}` : "" })
                : bkStatus.configured
                  ? t("admin.driveNotConnected")
                  : t("admin.driveNotSetup")}
            </p>
            {bkStatus.lastBackup && (
              <p className="page-sub mb-3">
                {t("admin.lastBackup", {
                  date: bkStatus.lastBackup.createdAt.slice(0, 10),
                  filename: bkStatus.lastBackup.filename,
                  destination: t(
                    bkStatus.lastBackup.destination === "drive" ? "admin.destDrive" : "admin.destDownload",
                  ),
                })}
              </p>
            )}
            {/* M9 staleness nudge (admin UI): no cron/worker exists on
                this hosting, so a true scheduled auto-backup is NOT
                possible — the honest maximum is this warning + one
                click. Same 7-day rule as the school settings page. */}
            {bkStatus.lastBackup ? (
              Math.floor((Date.now() - new Date(bkStatus.lastBackup.createdAt).getTime()) / 86400000) > 7 ? (
                <p className="page-sub mb-3 text-amber-700">
                  {t("admin.backupStale")}
                </p>
              ) : null
            ) : (
              <p className="page-sub mb-3 text-amber-700">
                {t("admin.noBackupYet")}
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
                  {bkConnecting ? t("admin.connecting") : t("admin.connectDrive")}
                </button>
              )}
              <button
                type="button"
                onClick={runFullBackup}
                disabled={bkBusy}
                className="btn btn-primary"
              >
                {bkBusy ? t("admin.backupCreating") : t("admin.createFullBackup")}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="card mt-4">
        <h2 className="card-title mb-1">{t("admin.restoreTitle")}</h2>
        <p className="page-sub mb-4">
          {t("admin.restoreSub")}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="label">{t("admin.schoolField")}</span>
            <select
              value={rsSchoolId}
              onChange={(e) => setRsSchoolId(e.target.value)}
              disabled={rsAsMissing}
              className="field w-full"
            >
              <option value="">{t("admin.chooseSelect")}</option>
              {schools.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">{t("admin.backupFileLabel")}</span>
            <input
              type="file"
              accept=".json,.gz,application/json,application/gzip"
              onChange={(e) => onRestoreFile(e.target.files?.[0] ?? null)}
              className="field w-full"
            />
          </label>
        </div>
        {rsFileInfo && (
          <p className="page-sub mt-3">
            {t("admin.fileBelongsTo", {
              id: rsFileInfo.schoolId,
              name: rsFileInfo.schoolName ? ` (${rsFileInfo.schoolName})` : "",
            })}
          </p>
        )}
        <div className="mt-3 space-y-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={rsAsMissing} onChange={(e) => setRsAsMissing(e.target.checked)} className="mt-1" />
            <span>
              {t("admin.restoreAsMissing")}
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={rsReplace} onChange={(e) => setRsReplace(e.target.checked)} className="mt-1" />
            <span>
              {t("admin.restoreReplace")}
            </span>
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={rsAllowLegacy} onChange={(e) => setRsAllowLegacy(e.target.checked)} className="mt-1" />
            <span>
              {t("admin.restoreAllowLegacy")}
            </span>
          </label>
        </div>
        <div className="mt-3">
          <button type="button" onClick={runRestore} disabled={rsBusy || !rsFile || (!rsAsMissing && !rsSchoolId)} className="btn btn-primary">
            {rsBusy ? t("admin.restoring") : t("admin.restoreButton")}
          </button>
        </div>
        {rsError && <p className="alert alert-error mt-3">{rsError}</p>}
        {rsNotice && <p className="alert alert-success mt-3">{rsNotice}</p>}
      </section>
    </main>
    </div>
  );
}
