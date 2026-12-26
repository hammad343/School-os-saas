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
  // C3 close-out (v12): the download-time restorable-limit warning
  // (server header X-Backup-Warning: "size-near-limit" /
  // "size-very-large") + the excluded-photos note, shown after a
  // download or a Drive save so the user is never surprised by a
  // backup that will not restore.
  const [warning, setWarning] = useState("");
  const [photosExcluded, setPhotosExcluded] = useState(0);
  // v14: Drive was connected but the backup did not reach it (token /
  // upload failed) — the download is the fallback and the user must be
  // told, instead of believing the copy is on Drive.
  const [driveFailed, setDriveFailed] = useState(false);

  function formatMb(bytes: number): string {
    return `${(bytes / 1048576).toFixed(1)} MB`;
  }

  function showWarning(code: string, sizeBytes: number, uncompressedBytes: number) {
    if (code === "cannot-restore") {
      // v14: past a restore cap — the file is delivered but does NOT
      // count as a good backup (see deliverBackup). Show the raw size,
      // the number that decides restorability.
      setWarning(t("settings.backupWarnCannotRestore", { size: formatMb(uncompressedBytes) }));
    } else if (code === "size-very-large") {
      setWarning(t("settings.backupWarnVeryLarge", { size: formatMb(uncompressedBytes) }));
    } else if (code === "size-near-limit") {
      setWarning(t("settings.backupWarnNearLimit", { size: formatMb(sizeBytes) }));
    } else {
      setWarning("");
    }
  }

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
    setWarning("");
    setPhotosExcluded(0);
    setDriveFailed(false);
    const res = await fetch("/api/backup", { method: "POST" });
    const contentType = res.headers.get("content-type") ?? "";
    const disposition = res.headers.get("content-disposition") ?? "";
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setIsError(true);
      setMessage(translateApiError(data.error ?? t("settings.backupFailed"), lang));
      return;
    }
    // C3 close-out (v12): the download is a gzipped file
    // (application/gzip + attachment disposition), not JSON — the old
    // content-type check sent it down the Drive-JSON branch and the
    // download never started. The Drive success response is JSON with
    // NO attachment disposition, so it falls through to the JSON
    // branch below; do NOT test content-type here.
    if (disposition.includes("attachment") || contentType.includes("application/gzip")) {
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = disposition.match(/filename="([^"]+)"/)?.[1] ?? "school-backup.json.gz";
      a.click();
      URL.revokeObjectURL(url);
      const warnCode = res.headers.get("x-backup-warning") ?? "";
      const sizeBytes = Number(res.headers.get("x-backup-size-bytes") ?? "0");
      const uncompressedBytes = Number(res.headers.get("x-backup-uncompressed-bytes") ?? "0");
      showWarning(warnCode, sizeBytes, uncompressedBytes);
      setPhotosExcluded(Number(res.headers.get("x-backup-photos-excluded") ?? "0"));
      // v14: X-Backup-Drive-Failed means the Drive copy did not happen
      // and this download is the only copy — say so.
      setDriveFailed(res.headers.get("x-backup-drive-failed") === "1");
      setIsError(false);
      setMessage(t("settings.backupDownloaded"));
      // v14: a cannot-restore file is NOT recorded as a good backup —
      // do not move the "last backup" date either, or the UI would
      // claim a healthy backup the server never recorded.
      if (warnCode !== "cannot-restore") setLast(new Date().toISOString());
      return;
    }
    const data = await res.json().catch(() => ({}));
    showWarning(
      typeof data.warning === "string" ? data.warning : "",
      typeof data.sizeBytes === "number" ? data.sizeBytes : 0,
      typeof data.uncompressedBytes === "number" ? data.uncompressedBytes : 0,
    );
    setPhotosExcluded(
      typeof data.photosExcluded?.count === "number" ? data.photosExcluded.count : 0,
    );
    setIsError(false);
    setMessage(data.destination === "drive" ? t("settings.backupSavedDrive") : t("settings.backupReady"));
    // v14: same rule as the download branch — a cannot-restore file is
    // not recorded, so the "last backup" date must not move.
    if (!data.cannotRestore) setLast(new Date().toISOString());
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
      {warning ? <p className="alert alert-warning">{warning}</p> : null}
      {driveFailed ? <p className="alert alert-warning">{t("settings.backupDriveFailed")}</p> : null}
      {photosExcluded > 0 ? <p className="text-sm text-slate-600">{t("settings.backupPhotosExcluded", { count: photosExcluded })}</p> : null}

      <h3 className="pt-2 text-base font-bold">{t("settings.restoreTitle")}</h3>
      <p className="text-sm text-slate-600">{t("settings.restoreNote")}</p>
    </div>
  );
}
