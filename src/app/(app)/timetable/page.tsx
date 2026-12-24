"use client";

import { useEffect, useState } from "react";

interface Slot { id: number; classId: number; day: number; period: number; subject: string; teacherId: number | null; room: string | null }
interface ClassRow { id: number; name: string; section: string }
interface TeacherRow { id: number; name: string }

const DAY_UR: Record<number, string> = { 0: "پیر", 1: "منگل", 2: "بدھ", 3: "جمعرات", 4: "جمعہ", 5: "ہفتہ" };

export default function TimetablePage() {
  const [classes, setClasses] = useState<ClassRow[]>([]);
  const [teachers, setTeachers] = useState<TeacherRow[]>([]);
  const [classId, setClassId] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [subjects, setSubjects] = useState([{ name: "Math", weekly: 5, teacherId: "", room: "" }]);
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch("/api/students/classes").then((r) => r.json()).then((d) => setClasses(d.classes ?? [])).catch(() => {});
    fetch("/api/settings/users").then((r) => r.json()).then((d) => setTeachers((d.users ?? []).filter((u: { role: string }) => u.role === "teacher"))).catch(() => {});
  }, []);

  useEffect(() => {
    if (!classId) { setSlots([]); return; }
    fetch(`/api/timetable?classId=${classId}`).then((r) => r.json()).then((d) => setSlots(d.timetable ?? [])).catch(() => {});
  }, [classId]);

  async function generate() {
    setBusy(true);
    setMessage("");
    const res = await fetch("/api/timetable/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        classId: Number(classId),
        subjects: subjects.filter((s) => s.name.trim()).map((s) => ({ name: s.name.trim(), weekly: Number(s.weekly) || 0, teacherId: s.teacherId ? Number(s.teacherId) : undefined, room: s.room || undefined })),
      }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(data.error ?? "ٹائم ٹیبل نہیں بن سکا۔");
      return;
    }
    setIsError(false);
    setMessage(`ٹائم ٹیبل بن گیا — ${data.placed} جگہیں، ${data.unplaced} نہ رک سکیں۔`);
    const r2 = await fetch(`/api/timetable?classId=${classId}`);
    const d2 = await r2.json().catch(() => ({}));
    setSlots(d2.timetable ?? []);
  }

  return (
    <div className="space-y-4">
      <h1 className="page-title">ٹائم ٹیبل</h1>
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
      </div>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      {classId && slots.length > 0 ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">دن</th>
                <th className="py-2">پیریڈ</th>
                <th className="py-2">مضمون</th>
                <th className="py-2">استاد</th>
                <th className="py-2">کمرہ</th>
              </tr>
            </thead>
            <tbody>
              {slots.map((s) => (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2">{DAY_UR[s.day] ?? s.day}</td>
                  <td className="py-2">{s.period}</td>
                  <td className="py-2 font-semibold">{s.subject}</td>
                  <td className="py-2">{teachers.find((t) => t.id === s.teacherId)?.name ?? "—"}</td>
                  <td className="py-2">{s.room || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : classId ? (
        <p className="text-slate-500">اس کلاس کا ابھی کوئی ٹائم ٹیبل نہیں ہے — نیچے سے بنائیں۔</p>
      ) : null}
      {classId && (
        <div className="card space-y-3">
          <h2 className="text-lg font-bold">خودکار ٹائم ٹیبل بنائیں</h2>
          <p className="text-sm text-slate-600">مشکل مضامین (Math, Science) پہلی دو پیریڈز میں رکھے جاتے ہیں؛ کسی استاد، کلاس یا کمرے کی دو جگہیں ایک ساتھ نہیں ہوتیں۔</p>
          {subjects.map((s, i) => (
            <div key={i} className="flex flex-wrap gap-2">
              <input value={s.name} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder="مضمون" className="field w-32" />
              <input type="number" value={s.weekly} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, weekly: Number(e.target.value) } : x)))} placeholder="ہفتے میں" className="field w-20" />
              <select value={s.teacherId} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, teacherId: e.target.value } : x)))} className="field">
                <option value="">— استاد —</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <input value={s.room} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, room: e.target.value } : x)))} placeholder="کمرہ" className="field w-20" />
            </div>
          ))}
          <div className="flex gap-2">
            <button type="button" onClick={() => setSubjects((a) => [...a, { name: "", weekly: 3, teacherId: "", room: "" }])} className="btn btn-secondary">مضمون شامل کریں</button>
            <button type="button" onClick={generate} disabled={busy} className="btn btn-primary">{busy ? "بن رہا ہے…" : "ٹائم ٹیبل بنائیں"}</button>
          </div>
        </div>
      )}
    </div>
  );
}
