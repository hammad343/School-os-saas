import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/db";
import { notices } from "@/db/schema";
import type { CurrentUser } from "./auth";

/**
 * notices.ts — notices (school domain). Audience: all / parents /
 * teachers / students. Parent alerts go through notices + WhatsApp
 * links (`wa.me` — the app never sends WhatsApp itself).
 */

export const NOTICE_AUDIENCE_LABELS_UR: Record<string, string> = {
  all: "سب",
  parents: "والدین",
  teachers: "اساتذہ",
  students: "طلبہ",
  staff: "عملہ",
};

/** School v10: notice-audience labels in English; defaults to Urdu. */
export const NOTICE_AUDIENCE_LABELS_EN: Record<string, string> = {
  all: "All",
  parents: "Parents",
  teachers: "Teachers",
  students: "Students",
  staff: "Staff",
};

/** School v10: audience label in the UI language; defaults to Urdu (v9 behaviour). */
export function noticeAudienceUr(audience: string, lang: "ur" | "en" = "ur"): string {
  if (lang === "en") return NOTICE_AUDIENCE_LABELS_EN[audience] ?? audience;
  return NOTICE_AUDIENCE_LABELS_UR[audience] ?? audience;
}

export type NoticeAudience = "all" | "parents" | "teachers" | "students";
const AUDIENCES: NoticeAudience[] = ["all", "parents", "teachers", "students"];

/** Notices visible to a role: `all` + the role's own audience (parents see parents+all, etc.). */
export function audienceForRole(role: CurrentUser["role"]): NoticeAudience[] {
  if (role === "parent") return ["all", "parents"];
  if (role === "teacher") return ["all", "teachers"];
  return ["all", "parents", "teachers", "students"];
}

export async function listNotices(db: Db, user: CurrentUser) {
  const rows = await db
    .select()
    .from(notices)
    .where(eq(notices.schoolId, user.schoolId))
    .orderBy(desc(notices.date));
  const visible = audienceForRole(user.role);
  if (user.role === "principal" || user.role === "admin" || user.role === "accountant") return rows;
  return rows.filter((n) => visible.includes(n.audience as NoticeAudience));
}

export async function createNotice(
  db: Db,
  user: CurrentUser,
  input: { title: string; text: string; audience: string; date: string },
) {
  const title = input.title.trim();
  const text = input.text.trim();
  if (!title || !text) throw new Error("عنوان اور متن دونوں ضروری ہیں۔");
  if (!AUDIENCES.includes(input.audience as NoticeAudience)) throw new Error("سامعین درست نہیں ہیں۔");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("تاریخ YYYY-MM-DD کی شکل میں لکھیں۔");
  const [row] = await db
    .insert(notices)
    .values({
      schoolId: user.schoolId,
      title,
      text,
      audience: input.audience as NoticeAudience,
      date: input.date,
      createdBy: user.id,
    })
    .returning({ id: notices.id });
  return row;
}

export async function deleteNotice(db: Db, user: CurrentUser, noticeId: number): Promise<boolean> {
  const [row] = await db
    .select()
    .from(notices)
    .where(and(eq(notices.id, noticeId), eq(notices.schoolId, user.schoolId)))
    .limit(1);
  if (!row) return false;
  await db.delete(notices).where(eq(notices.id, noticeId));
  return true;
}
