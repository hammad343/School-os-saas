/**
 * Forbidden — shared "not allowed for this role" card for server pages.
 * Server-side role gates render this instead of the data (the menu hides
 * the link, but the route itself must deny — hiding a menu item is not
 * access control).
 */
export function Forbidden() {
  return (
    <div className="card">
      <h1 className="page-title">اجازت نہیں ہے</h1>
      <p className="text-sm text-slate-600">آپ کے کردار کو اس حصے کی اجازت نہیں ہے۔</p>
    </div>
  );
}
