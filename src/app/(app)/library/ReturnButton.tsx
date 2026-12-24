"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

/** Return a library book (PATCH /api/library/issues?id=…). */
export function ReturnButton({ issueId }: { issueId: number }) {
  const router = useRouter();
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
      واپسی
    </button>
  );
}
