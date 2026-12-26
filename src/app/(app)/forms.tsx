"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLangOrDefault } from "@/lib/i18n/LangProvider";
import { translateApiError } from "@/lib/i18n/translateApiError";

export interface FormField {
  name: string;
  label: string;
  type?: "text" | "number" | "date" | "month" | "select" | "textarea" | "checkbox";
  required?: boolean;
  placeholder?: string;
  options?: { value: string; label: string }[];
  defaultValue?: string | number | boolean;
  // v13: label of the empty ("all / none") option of a select. When
  // absent the empty option reads common.choose, as before. Used by
  // optional filter selects (papers chapter / class) where the empty
  // choice means "all", not "choose one".
  emptyLabel?: string;
}

/**
 * ApiForm — generic JSON form for the module pages. Posts to an API
 * route, shows the Urdu error/success message, then refreshes the page
 * (server components re-read the DB). No page reload, no custom client
 * code per module.
 */
export function ApiForm({
  action,
  method = "POST",
  fields,
  submitLabel,
  title,
  confirmLabel,
}: {
  action: string;
  method?: "POST" | "PATCH" | "DELETE";
  fields: FormField[];
  submitLabel: string;
  title?: string;
  confirmLabel?: string;
}) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const [busy, setBusy] = useState(false);
  // School v10: server errors stay Urdu; the client translates them.
  const { lang, t } = useLangOrDefault();

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setMessage("");
    setIsError(false);
    const form = new FormData(e.currentTarget);
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      if (f.type === "checkbox") {
        body[f.name] = form.get(f.name) !== null;
        continue;
      }
      const v = form.get(f.name);
      if (v === null || v === "") continue;
      body[f.name] = f.type === "number" ? Number(v) : String(v);
    }
    if (confirmLabel && !window.confirm(confirmLabel)) return;
    setBusy(true);
    const res = await fetch(action, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setIsError(true);
      setMessage(translateApiError(data.error ?? t("common.errorGeneric"), lang));
      return;
    }
    setMessage(t("common.saved"));
    e.currentTarget.reset();
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="card space-y-3">
      {title ? <h2 className="text-lg font-bold">{title}</h2> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <label key={f.name} className="block">
            <span className="mb-1 block text-sm font-semibold">{f.label}</span>
            {f.type === "select" ? (
              <select name={f.name} required={f.required} defaultValue={f.defaultValue == null ? "" : String(f.defaultValue)} className="field w-full">
                <option value="">{f.emptyLabel ?? t("common.choose")}</option>
                {(f.options ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : f.type === "textarea" ? (
              <textarea name={f.name} required={f.required} placeholder={f.placeholder} defaultValue={typeof f.defaultValue === "string" ? f.defaultValue : ""} className="field w-full" rows={3} />
            ) : f.type === "checkbox" ? (
              <input name={f.name} type="checkbox" defaultChecked={f.defaultValue === true} className="h-5 w-5 accent-teal-700" />
            ) : (
              <input
                name={f.name}
                type={f.type ?? "text"}
                required={f.required}
                placeholder={f.placeholder}
                defaultValue={typeof f.defaultValue === "string" ? f.defaultValue : f.defaultValue != null ? String(f.defaultValue) : ""}
                className="field w-full"
              />
            )}
          </label>
        ))}
      </div>
      {message ? <p className={isError ? "alert alert-error" : "alert alert-success"}>{message}</p> : null}
      <button type="submit" disabled={busy} className="btn btn-primary">
        {busy ? t("common.saving") : submitLabel}
      </button>
    </form>
  );
}

/** Small POST button (delete / decide actions) with a confirm step. */
export function ApiButton({
  action,
  label,
  confirmLabel,
  danger,
}: {
  action: string;
  label: string;
  confirmLabel?: string;
  danger?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  // School v10: server errors stay Urdu; the client translates them.
  const { lang, t } = useLangOrDefault();
  async function go() {
    if (confirmLabel && !window.confirm(confirmLabel)) return;
    setBusy(true);
    const res = await fetch(action, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    setBusy(false);
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(translateApiError(data.error ?? t("common.errorGeneric"), lang));
      return;
    }
    router.refresh();
  }
  return (
    <button type="button" onClick={go} disabled={busy} className={`btn ${danger ? "btn-danger" : "btn-secondary"}`}>
      {busy ? "…" : label}
    </button>
  );
}
