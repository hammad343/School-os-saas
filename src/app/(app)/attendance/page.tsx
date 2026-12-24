"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

interface Student { id: number; name: string; rollNo: string }
interface AttRow { studentId: number; status: string }

export default function AttendancePage() {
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
      setMessage(data.error ?? "رجسٹر نہیں مل سکا۔");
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
      setMessage(data.error ?? "حاضری محفوظ نہیں ہوئی۔");
      return;
    }
    setIsError(false);
    setMessage("حاضری محفوظ کر دی گئی۔");
  }

  return (
    <div className="space-y-4">
      <h1 className="page-title">حاضری</h1>
      <div className="card flex flex-wrap gap-3">
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">کلاس</span>
          <select value={classId} onChange={(e) => setClassId(e.target.value)} className="field">
            <option value="">— چنیں —</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>{`${c.name} ${c.section}`.trim()}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">تاریخ</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="field" />
        </label>
      </div>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      {students.length > 0 ? (
        <form onSubmit={submit} className="card space-y-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">طالب علم</th>
                <th className="py-2">حاضری</th>
              </tr>
            </thead>
            <tbody>
              {students.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2">{s.name} {s.rollNo ? `(${s.rollNo})` : ""}</td>
                  <td className="py-2">
                    <select value={marks[s.id] ?? "present"} onChange={(e) => setMarks((m) => ({ ...m, [s.id]: e.target.value }))} className="field">
                      <option value="present">حاضر</option>
                      <option value="absent">غیر حاضر</option>
                      <option value="leave">چھٹی</option>
                      <option value="half">آدھا دن</option>
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="submit" disabled={busy} className="btn btn-primary">{busy ? "محفوظ ہو رہا ہے…" : "حاضری محفوظ کریں"}</button>
        </form>
      ) : (
        <p className="text-slate-500">کلاس اور تاریخ چنیں — رجسٹر یہاں آئے گا۔</p>
      )}
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">6 ہندسوں والا حاضری کوڈ</h2>
        <p className="mb-2 text-sm text-slate-600">ایک کوڈ فی کلاس فی دن؛ طالب علم ایک بار استعمال کر سکتا ہے — دوسری بار alreadyMarked آتا ہے۔</p>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={async () => {
            if (!classId || !date) { setMessage("پہلے کلاس اور تاریخ چنیں۔"); setIsError(true); return; }
            const res = await fetch("/api/attendance/codes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ classId: Number(classId), date }) });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) { setIsError(true); setMessage(data.error ?? "کوڈ نہیں بن سکا۔"); return; }
            setIsError(false);
            setMessage(`آج کا کوڈ: ${data.code} (کلاس ${classId}، ${date})`);
          }}
        >
          آج کا کوڈ بنائیں
        </button>
      </div>
    </div>
  );
}
