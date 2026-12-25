import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { getCurrentUser } from "@/lib/auth";
import { Forbidden } from "../forbidden";

export const dynamic = "force-dynamic";
import { eq } from "drizzle-orm";
import { parentStudents, students, users } from "@/db/schema";
import { getLang } from "@/lib/i18n/server";
import { getT } from "@/lib/i18n/dict";
import { ParentLinker } from "./ParentLinker";

export default async function ParentsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // P0: the parents admin page lists every parent + every student —
  // principal / admin ONLY (the menu hid it, the page itself did not).
  if (!["principal", "admin"].includes(user.role)) return <Forbidden />;
  const db = getDb();
  const [parents, allStudents, links] = await Promise.all([
    db.select().from(users).where(eq(users.schoolId, user.schoolId)),
    db.select().from(students).where(eq(students.schoolId, user.schoolId)),
    db.select().from(parentStudents),
  ]);
  const parentUsers = parents.filter((u) => u.role === "parent");
  const linkedByParent = new Map<number, number[]>();
  for (const l of links) {
    const arr = linkedByParent.get(l.parentId) ?? [];
    arr.push(l.studentId);
    linkedByParent.set(l.parentId, arr);
  }
  const lang = await getLang();
  const t = getT(lang);
  return (
    <div className="space-y-4">
      <h1 className="page-title">{t("parents.title")}</h1>
      {parentUsers.length === 0 ? (
        <p className="text-slate-500">{t("parents.empty")}</p>
      ) : (
        parentUsers.map((p) => (
          <ParentLinker
            key={p.id}
            parentId={p.id}
            parentName={p.name}
            students={allStudents.map((s) => ({ id: s.id, name: s.name, rollNo: s.rollNo }))}
            linkedIds={linkedByParent.get(p.id) ?? []}
          />
        ))
      )}
    </div>
  );
}
