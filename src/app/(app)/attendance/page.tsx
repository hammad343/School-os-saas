"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { attendanceUr } from "@/lib/format";
import { useLang } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

interface Student { id: number; name: string; rollNo: string }
interface AttRow { studentId: number; status: string }

export default function AttendancePage() {
  const { lang, t } = useLang();
  const searchParams = useSearchParams();
  const [classId, setClassId] = useState(searchParams.get("classId") ?? "");
  // M15: the date starts EMPTY unless ?date= was given, and is filled
  // from /api/attendance/today — the SCHOOL's today in its own
  // timezone. The old `new Date().toISOString().slice(0, 10)` is a UTC
  // date: before 05:00 in Pakistan it showed yesterday.
  const [date, setDate] = useState(searchParams.get("date") ?? "");
  const [classes, setClasses] = useState<{ id: number; name: string; section: string }[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [marks, setMarks] = useState<Record<number, string>>({});
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/students/classes").then((r) => r.json()).then((d) => setClasses(d.classes ?? [])).catch(() => {});
  }, []);

  // M15: fetch the school's today from the server when no ?date= was
  // given. Only if that fetch fails do we fall back to the browser
  // date (best effort — the server value is the correct one).
  useEffect(() => {
    if (searchParams.get("date")) return;
    fetch("/api/attendance/today")
      .then((r) => r.json())
      .then((d) => {
        if (typeof d.today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.today)) setDate(d.today);
        else setDate(new Date().toISOString().slice(0, 10));
      })
      .catch(() => setDate(new Date().toISOString().slice(0, 10)));
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, []);

  async function load() {
    if (!classId || !date) return;
    setMessage("");
    const res = await fetch(`/api/attendance?classId=${classId}&date=${date}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setIsError(true);
      setMessage(data.error ? translateApiError(data.error, lang) : t("attendance.loadFailed"));
      return;
    }
    setStudents(data.students ?? []);
    const m: Record<number, string> = {};
    for (const s of data.students ?? []) m[s.id] = "present";
    for (const a of (data.attendance ?? []) as AttRow[]) m[a.studentId] = a.status;
    setMarks(m);
  }

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [classId, date]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    const res = await fetch("/api/attendance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        classId: Number(classId),
        date,
        marks: Object.entries(marks).map(([studentId, status]) => ({ studentId: Number(studentId), status })),
      }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(data.error ? translateApiError(data.error, lang) : t("attendance.saveFailed"));
      return;
    }
    setIsError(false);
    setMessage(t("attendance.saved"));
  }

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("attendance.title")}</h1>
      <div className="card flex flex-wrap gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("students.class")}</span>
          <select value={classId} onChange={(e) => setClassId(e.target.value)} className="field">
            <option value="">{t("common.choose")}</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>{`${c.name} ${c.section}`.trim()}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">{t("attendance.date")}</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="field" />
        </label>
      </div>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      {students.length > 0 ? (
        <form onSubmit={submit} className="card space-y-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("students.student")}</th>
                <th className="py-2">{t("attendance.title")}</th>
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2">{s.name} {s.rollNo ? `(${s.rollNo})` : ""}</td>
                  <td className="py-2">
                    <select value={marks[s.id] ?? "present"} onChange={(e) => setMarks((m) => ({ ...m, [s.id]: e.target.value }))} className="field">
                      <option value="present">{attendanceUr("present", lang)}</option>
                      <option value="absent">{attendanceUr("absent", lang)}</option>
                      <option value="leave">{attendanceUr("leave", lang)}</option>
                      <option value="half">{attendanceUr("half", lang)}</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="submit" disabled={busy} className="btn btn-primary">{busy ? t("common.saving") : t("attendance.saveSubmit")}</button>
        </form>
      ) : (
        <p className="text-slate-500">{t("attendance.empty")}</p>
      )}
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">{t("attendance.codeTitle")}</h2>
        <p className="mb-2 text-sm text-slate-600">{t("attendance.codeNote")}</p>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={async () => {
            if (!classId || !date) { setMessage(t("attendance.chooseFirst")); setIsError(true); return; }
            const res = await fetch("/api/attendance/codes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ classId: Number(classId), date }) });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) { setIsError(true); setMessage(data.error ? translateApiError(data.error, lang) : t("attendance.codeFailed")); return; }
            setIsError(false);
            setMessage(t("attendance.codeMessage", { code: data.code, classId, date }));
          }}
        >
          {t("attendance.createCode")}
        </button>
      </div>
    </div>
  );
}
