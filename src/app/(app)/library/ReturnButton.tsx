"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLangOrDefault } from "@/lib/i18n/LangProvider";

/** Return a library book (PATCH /api/library/issues?id=…). */
export function ReturnButton({ issueId }: { issueId: number }) {
  const router = useRouter();
  const { t } = useLangOrDefault();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      className="btn btn-secondary btn-sm"
      onClick={async () => {
        setBusy(true);
        await fetch(`/api/library/issues?id=${issueId}`, { method: "PATCH" });
        setBusy(false);
        router.refresh();
      }}
    >
      {t("library.return")}
    </button>
  );
}
