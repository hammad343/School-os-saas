"use client";

import { useEffect, useState } from "react";

/** School backup section: full JSON dump (download fallback) + last-backup date. */
export function BackupSection() {
  const [last, setLast] = useState<string | null>(null);
  const [drive, setDrive] = useState<{ connected: boolean; driveEmail: string | null; configured: boolean } | null>(null);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  // "Auto daily" is NOT possible on this hosting (no cron/workers) —
  // the honest maximum is a staleness nudge: the principal is warned
  // when the last backup is more than 7 days old, and one click makes
  // a fresh backup. True daily automation needs a VPS/cron (blocked).
  const lastAgeDays = last ? Math.floor((Date.now() - new Date(last).getTime()) / 86400000) : null;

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
      setMessage(data.error ?? "بیک اپ ناکام ہوا۔");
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
      setMessage("بیک اپ ڈاؤن لوڈ ہو گیا — فائل محفوظ کر لیں۔");
      setLast(new Date().toISOString());
      return;
    }
    const data = await res.json().catch(() => ({}));
    setIsError(false);
    setMessage(data.destination === "drive" ? "بیک اپ Google Drive پر محفوظ ہو گیا۔" : "بیک اپ تیار ہے۔");
    setLast(new Date().toISOString());
  }

  return (
    <div className="card space-y-3">
      <h2 className="text-lg font-bold">بیک اپ</h2>
      <p className="text-sm text-slate-600">
        مکمل ڈیٹا کی JSON فائل — Drive جڑا ہو تو وہاں محفوظ ہوتی ہے، ورنہ ڈاؤن لوڈ ہو جاتی ہے۔
      </p>
      {last ? (
        <p className="text-sm">
          آخری بیک اپ: {last.slice(0, 10)}
          {lastAgeDays !== null && lastAgeDays > 7 ? (
            <span className="text-amber-700"> — {lastAgeDays} دن پرانا ہے، نیا بیک اپ بنائیں۔</span>
          ) : null}
        </p>
      ) : (
        <p className="text-sm text-amber-700">ابھی کوئی بیک اپ نہیں ہے — پہلا بیک اپ ابھی بنائیں۔</p>
      )}
      <p className="text-sm text-slate-500">
        خودکار روزانہ بیک اپ اس ہوسٹنگ پر ممکن نہیں (کوئی شیڈولر نہیں ہے) — آخری بیک اپ کی تاریخ یہاں نظر آتی
        ہے، اور 7 دن سے پرانا بیک اپ ہو تو انتباہ ملتا ہے۔
      </p>
      {drive && !drive.configured ? (
        <p className="text-sm text-slate-500">Google Drive جڑا نہیں ہے — بیک اپ ڈاؤن لوڈ ہو گا۔ Drive سیٹ اپ ایڈمن کا کام ہے۔</p>
      ) : drive?.connected ? (
        <p className="text-sm">Drive جڑا ہے: {drive.driveEmail ?? ""}</p>
      ) : null}
      <button type="button" onClick={runBackup} disabled={busy} className="btn btn-primary">
        {busy ? "بیک اپ بن رہا ہے…" : "مکمل بیک اپ بنائیں"}
      </button>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}

      <h3 className="pt-2 text-base font-bold">بیک اپ بحال کریں</h3>
      <p className="text-sm text-slate-600">
        بحالی صرف سپر ایڈمن کرتا ہے — بیک اپ فائل ایڈمن کو بھیجیں، وہ ایڈمن پینل سے بحال کرے گا۔ اسکول کی
        حیثیت، ٹرائل یا لاگ ان کوڈ بحالی سے نہیں بدلتا۔
      </p>
    </div>
  );
}
