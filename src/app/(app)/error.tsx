"use client";

/**
 * Error boundary for the Money pages — never a white screen: shows the
 * real error, a retry button, and a way back to PIN login.
 */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="card border-red-200" role="alert">
      <h1 className="card-title text-red-800 mb-2">کچھ غلط ہوا</h1>
      <p className="text-slate-700 mb-1">{error.message || "صفحہ نہیں کھل سکا۔"}</p>
      <p className="text-sm text-slate-500 mb-4">اگر مسئلہ برقرار رہے تو دوبارہ لاگ ان کریں۔</p>
      <div className="flex gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => reset()}
          className="btn btn-primary"
        >
          دوبارہ کوشش کریں
        </button>
        <a href="/login" className="btn btn-secondary">
          PIN سے دوبارہ لاگ ان کریں
        </a>
      </div>
    </div>
  );
}
