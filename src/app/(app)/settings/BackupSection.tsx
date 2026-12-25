"use client";

import { useEffect, useState } from "react";
import { useLangOrDefault } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

/** School backup section: full JSON dump (download fallback) + last-backup date. */
export function BackupSection() {
  const { lang, t } = useLangOrDefault();
  const [last, setLast] = useState<string | null>(null);
  const [drive, setDrive] = useState<{ connected: boolean; driveEmail: string | null; configured: boolean } | null>(null);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  // "Auto daily" is NOT possible on this hosting (no cron/workers) —
  // the honest maximum is a staleness nudge: the principal is warned
  // when the last backup is more than 7 days old, and one click makes
  // a fresh backup. True daily automation needs a VPS/cron (blocked).
  // NOTE: this duplicates the rule in lib/backup (isBackupStale) on
  // purpose — BackupSection is a client component and cannot import
  // lib/backup (node:crypto + drizzle). Keep the two in sync: stale
  // means no backup yet, or the last one is more than 7 days old.
  const lastAgeDays = last ? Math.floor((Date.now() - new Date(last).getTime()) / 86400000) : null;
  const stale = last === null || (lastAgeDays !== null && lastAgeDays > 7);

  useEffect(() => {
    fetch("/api/backup")
      .then((r) => r.json())
      .then((d) => {
        setLast(d.lastBackup?.createdAt ?? null);
        setDrive({ connected: !!d.connected, driveEmail: d.driveEmail ?? null, configured: !!d.configured });
      })
      .catch(() => {});
  }, []);

  async function runBackup() {
    setBusy(true);
    setMessage("");
    const res = await fetch("/api/backup", { method: "POST" });
    const contentType = res.headers.get("content-type") ?? "";
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setIsError(true);
      setMessage(translateApiError(data.error ?? t("settings.backupFailed"), lang));
      return;
    }
    if (contentType.includes("application/json")) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? "school-backup.json";
      a.click();
      URL.revokeObjectURL(url);
      setIsError(false);
      setMessage(t("settings.backupDownloaded"));
      setLast(new Date().toISOString());
      return;
    }
    const data = await res.json().catch(() => ({}));
    setIsError(false);
    setMessage(data.destination === "drive" ? t("settings.backupSavedDrive") : t("settings.backupReady"));
    setLast(new Date().toISOString());
  }

  return (
    <div className="card space-y-3">
      <h2 className="text-lg font-bold">{t("settings.backupTitle")}</h2>
      <p className="text-sm text-slate-600">{t("settings.backupSub")}</p>
      {last ? (
        <p className="text-sm">
          {t("settings.lastBackup")} {last.slice(0, 10)}
          {stale && lastAgeDays !== null ? (
            <span className="text-amber-700">{t("settings.backupStaleDays", { days: lastAgeDays })}</span>
          ) : null}
        </p>
      ) : (
        <p className="text-sm text-amber-700">{t("settings.noBackupYet")}</p>
      )}
      <p className="text-sm text-slate-500">{t("settings.noAutoBackup")}</p>
      {drive && !drive.configured ? (
        <p className="text-sm text-slate-500">{t("settings.driveNotConnected")}</p>
      ) : drive?.connected ? (
        <p className="text-sm">{t("settings.driveConnected", { email: drive.driveEmail ?? "" })}</p>
      ) : null}
      <button type="button" onClick={runBackup} disabled={busy} className="btn btn-primary">
        {busy ? t("settings.backupCreating") : t("settings.createBackup")}
      </button>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}

      <h3 className="pt-2 text-base font-bold">{t("settings.restoreTitle")}</h3>
      <p className="text-sm text-slate-600">{t("settings.restoreNote")}</p>
    </div>
  );
}
