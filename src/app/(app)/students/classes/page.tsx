import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";

export const dynamic = "force-dynamic";
import { asc, eq } from "drizzle-orm";
import { classes, students, users } from "@/db/schema";
import { ApiForm } from "../../forms";

export default async function ClassesPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const db = getDb();
  const [allClasses, teachers] = await Promise.all([
    db.select().from(classes).where(eq(classes.schoolId, user.schoolId)).orderBy(asc(classes.name)),
    db.select().from(users).where(eq(users.schoolId, user.schoolId)),
  ]);
  const teacherOptions = teachers
    .filter((t) => t.role === "teacher")
    .map((t) => ({ value: String(t.id), label: t.name }));
  const counts = new Map<number, number>();
  const allStudents = await db.select({ classId: students.classId }).from(students).where(eq(students.schoolId, user.schoolId));
  for (const s of allStudents) counts.set(s.classId, (counts.get(s.classId) ?? 0) + 1);

  return (
    <div className="space-y-4">
      <h1 className="page-title">کلاسیں</h1>
      <div className="card overflow-x-auto">
        {allClasses.length === 0 ? (
          <p className="text-slate-500">ابھی کوئی کلاس نہیں ہے — ایپ خالی شروع ہوتی ہے، کلاسیں یہاں بنتی ہیں۔</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-right">
                <th className="py-2">کلاس</th>
                <th className="py-2">سیکشن</th>
                <th className="py-2">طلبہ</th>
                <th className="py-2">حذف</th>
              </tr>
            </thead>
            <tbody>
              {allClasses.map((c) => (
                <tr key={c.id} className="border-b last:border-0">
                  <td className="py-2 font-semibold">{c.name}</td>
                  <td className="py-2">{c.section || "—"}</td>
                  <td className="py-2">{counts.get(c.id) ?? 0}</td>
                  <td className="py-2">
                    {(user.role === "principal" || user.role === "admin") && (counts.get(c.id) ?? 0) === 0 ? (
                      <ApiForm
                        action={`/api/students/classes?id=${c.id}`}
                        method="DELETE"
                        fields={[]}
                        submitLabel="حذف کریں"
                        confirmLabel="یہ کلاس حذف کر دیں؟"
                      />
                    ) : (
                      <span className="text-xs text-slate-400">طلبہ موجود ہیں</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {(user.role === "principal" || user.role === "admin") && (
        <ApiForm
          title="نئی کلاس بنائیں"
          action="/api/students/classes"
          submitLabel="کلاس بنائیں"
          fields={[
            { name: "name", label: "کلاس کا نام (مثلاً Class 5)", required: true },
            { name: "section", label: "سیکشن (مثلاً A)" },
            { name: "teacherId", label: "استاد", type: "select", options: teacherOptions },
          ]}
        />
      )}
    </div>
  );
}
