"use client";

import { useEffect, useState } from "react";
import { useLang } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

interface Slot { id: number; classId: number; day: number; period: number; subject: string; teacherId: number | null; room: string | null }
interface ClassRow { id: number; name: string; section: string }
interface TeacherRow { id: number; name: string }

export default function TimetablePage() {
  const { lang, t } = useLang();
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
      setMessage(data.error ? translateApiError(data.error, lang) : t("timetable.generateFailed"));
      return;
    }
    setIsError(false);
    setMessage(t("timetable.generated", { placed: data.placed, unplaced: data.unplaced }));
    const r2 = await fetch(`/api/timetable?classId=${classId}`);
    const d2 = await r2.json().catch(() => ({}));
    setSlots(d2.timetable ?? []);
  }

  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("timetable.title")}</h1>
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
      </div>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      {classId && slots.length > 0 ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-end">
                <th className="py-2">{t("timetable.day")}</th>
                <th className="py-2">{t("timetable.period")}</th>
                <th className="py-2">{t("exams.subject")}</th>
                <th className="py-2">{t("students.teacher")}</th>
                <th className="py-2">{t("timetable.room")}</th>
              </tr>
            </thead>
            <tbody>
              {slots.map((s) => {
                const dayKey = `timetable.day${s.day}`;
                const dayLabel = t(dayKey);
                return (
                <tr key={s.id} className="border-b last:border-0">
                  <td className="py-2">{dayLabel === dayKey ? s.day : dayLabel}</td>
                  <td className="py-2">{s.period}</td>
                  <td className="py-2 font-semibold">{s.subject}</td>
                  <td className="py-2">{teachers.find((t) => t.id === s.teacherId)?.name ?? "—"}</td>
                  <td className="py-2">{s.room || "—"}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : classId ? (
        <p className="text-slate-500">{t("timetable.empty")}</p>
      ) : null}
      {classId && (
        <div className="card space-y-3">
          <h2 className="text-lg font-bold">{t("timetable.autoTitle")}</h2>
          <p className="text-sm text-slate-600">{t("timetable.autoNote")}</p>
          {subjects.map((s, i) => (
            <div key={i} className="flex flex-wrap gap-2">
              <input value={s.name} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} placeholder={t("exams.subject")} className="field w-32" />
              <input type="number" value={s.weekly} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, weekly: Number(e.target.value) } : x)))} placeholder={t("timetable.weekly")} className="field w-20" />
              <select value={s.teacherId} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, teacherId: e.target.value } : x)))} className="field">
                <option value="">{t("timetable.teacherPlaceholder")}</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
              <input value={s.room} onChange={(e) => setSubjects((arr) => arr.map((x, j) => (j === i ? { ...x, room: e.target.value } : x)))} placeholder={t("timetable.room")} className="field w-20" />
            </div>
          ))}
          <div className="flex gap-2">
            <button type="button" onClick={() => setSubjects((a) => [...a, { name: "", weekly: 3, teacherId: "", room: "" }])} className="btn btn-secondary">{t("timetable.addSubject")}</button>
            <button type="button" onClick={generate} disabled={busy} className="btn btn-primary">{busy ? t("timetable.generating") : t("timetable.generate")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
