"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLangOrDefault } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

interface StudentOpt { id: number; name: string; rollNo: string | null }

/** Link/unlink children to a parent account (POST /api/parents/link with the full set). */
export function ParentLinker({
  parentId,
  parentName,
  students,
  linkedIds,
}: {
  parentId: number;
  parentName: string;
  students: StudentOpt[];
  linkedIds: number[];
}) {
  const router = useRouter();
  const { lang, t } = useLangOrDefault();
  const [checked, setChecked] = useState<Set<number>>(new Set(linkedIds));
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);

  function toggle(id: number) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save() {
    setBusy(true);
    setMessage("");
    const res = await fetch("/api/parents/link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentId, studentIds: [...checked] }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(translateApiError(data.error ?? t("parents.linkFailed"), lang));
      return;
    }
    setIsError(false);
    setMessage(t("parents.linkSaved"));
    router.refresh();
  }

  return (
    <div className="card space-y-2">
      <h2 className="text-lg font-bold">{parentName}</h2>
      {students.length === 0 ? (
        <p className="text-sm text-slate-500">{t("parents.noStudents")}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {students.map((s) => (
            <label key={s.id} className="flex cursor-pointer items-center gap-1 rounded border px-2 py-1 text-sm">
              <input type="checkbox" checked={checked.has(s.id)} onChange={() => toggle(s.id)} className="h-4 w-4 accent-teal-700" />
              {s.name} {s.rollNo ? `(${s.rollNo})` : ""}
            </label>
          ))}
        </div>
      )}
      <button type="button" onClick={save} disabled={busy} className="btn btn-primary">{busy ? t("common.saving") : t("parents.saveLink")}</button>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
    </div>
  );
}
