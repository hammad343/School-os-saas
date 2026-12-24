import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { visibleStudentIds } from "@/lib/scope";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { libraryBooks, libraryIssues, students } from "@/db/schema";
import { ApiForm } from "../forms";
import { ReturnButton } from "./ReturnButton";

export default async function LibraryPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const [books, allIssues, allStudents] = await Promise.all([
    db.select().from(libraryBooks).where(eq(libraryBooks.schoolId, user.schoolId)).orderBy(asc(libraryBooks.title)),
    db.select().from(libraryIssues).where(eq(libraryIssues.schoolId, user.schoolId)),
    db.select().from(students).where(eq(students.schoolId, user.schoolId)),
  ]);
  // P0: a parent sees only their own children's issues, a teacher only
  // their own classes' students' issues (the book catalogue itself is
  // visible to every role).
  const ids = await visibleStudentIds(db, user);
  const issues = ids === null ? allIssues : allIssues.filter((i) => ids.includes(i.studentId));
  const bookById = new Map(books.map((b) => [b.id, b]));
  const studentById = new Map(allStudents.map((s) => [s.id, s]));
  const openIssues = issues.filter((i) => !i.returnedAt);

  return (
    <div className="space-y-4">
      <h1 className="page-title">لائبریری</h1>
      <div className="card overflow-x-auto">
        {books.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی کتاب نہیں ہے۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">کتاب</th>
                <th className="py-2">مصنف</th>
                <th className="py-2">کل</th>
                <th className="py-2">دستیاب</th>
              </tr>
            </thead>
            <tbody>
              {books.map((b) => (
                <tr key={b.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{b.title}</td>
                  <td className="py-2">{b.author || "—"}</td>
                  <td className="py-2">{b.qty}</td>
                  <td className="py-2">{b.available}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2 className="mb-2 text-lg font-bold">جاری کتابیں</h2>
        {openIssues.length === 0 ? <p className="text-slate-500">کوئی کتاب جاری نہیں ہے۔</p> : (
          <ul className="space-y-1 text-sm">
            {openIssues.map((i) => (
              <li key={i.id}>
                {bookById.get(i.bookId)?.title ?? i.bookId} — {studentById.get(i.studentId)?.name ?? i.studentId} — {new Date(i.issuedAt).toISOString().slice(0, 10)} —{" "}
                <ReturnButton issueId={i.id} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <>
          <ApiForm
            title="کتاب شامل کریں"
            action="/api/library"
            submitLabel="کتاب شامل کریں"
            fields={[
              { name: "title", label: "کتاب کا نام", required: true },
              { name: "author", label: "مصنف" },
              { name: "qty", label: "تعداد", type: "number", required: true },
            ]}
          />
          <ApiForm
            title="کتاب جاری کریں"
            action="/api/library/issues"
            submitLabel="جاری کریں"
            fields={[
              { name: "bookId", label: "کتاب", type: "select", required: true, options: books.map((b) => ({ value: String(b.id), label: `${b.title} (${b.available} دستیاب)` })) },
              { name: "studentId", label: "طالب علم", type: "select", required: true, options: allStudents.map((s) => ({ value: String(s.id), label: s.name })) },
            ]}
          />
        </>
      )}
    </div>
  );
}
