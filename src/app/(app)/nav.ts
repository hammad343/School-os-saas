/**
 * Shared school navigation. ONE list of links, used by both the app
 * shell under (app) and the dashboard at "/".
 *
 * Role filtering (spec §2, server-side in the query — this is only the
 * nav): teachers do not see payroll/BISE/fees-money pages; accountants
 * do not see payroll or BISE; parents see only their children, notices
 * and reports. The routes themselves enforce the same rules.
 *
 * School v10: labels come from the i18n dictionary — `appNav` takes
 * the UI language (default Urdu, so old call sites keep working) and
 * the settings label is passed in pre-translated by the caller.
 */
import { t } from "@/lib/i18n/dict";
import type { Lang } from "@/lib/i18n/lang";

export interface NavItem {
  href: string;
  label: string;
}

/** href + dictionary key (labels live in `src/lib/i18n/dict/nav.ts`). */
const BASE: { href: string; key: string }[] = [
  { href: "/", key: "nav.dashboard" },
  { href: "/students", key: "nav.students" },
  { href: "/attendance", key: "nav.attendance" },
  { href: "/fees", key: "nav.fees" },
  { href: "/exams", key: "nav.exams" },
  { href: "/bise", key: "nav.bise" },
  { href: "/timetable", key: "nav.timetable" },
  { href: "/papers", key: "nav.papers" },
  { href: "/homework", key: "nav.homework" },
  { href: "/lesson-plans", key: "nav.lessonPlans" },
  { href: "/staff", key: "nav.staff" },
  { href: "/payroll", key: "nav.payroll" },
  { href: "/library", key: "nav.library" },
  { href: "/inventory", key: "nav.inventory" },
  { href: "/transport", key: "nav.transport" },
  { href: "/hostel", key: "nav.hostel" },
  { href: "/branches", key: "nav.branches" },
  { href: "/expenses", key: "nav.expenses" },
  { href: "/notices", key: "nav.notices" },
  { href: "/enquiries", key: "nav.enquiries" },
  { href: "/alumni", key: "nav.alumni" },
  { href: "/reports", key: "nav.reports" },
  { href: "/parents", key: "nav.parents" },
];

const TEACHER_HIDDEN = new Set(["/payroll", "/bise", "/expenses", "/reports", "/staff", "/inventory"]);
const ACCOUNTANT_HIDDEN = new Set(["/payroll", "/bise", "/staff"]);
const PARENT_VISIBLE = new Set(["/", "/students", "/attendance", "/fees", "/exams", "/notices", "/reports", "/homework", "/hostel"]);

export function appNav(role: string, settingsLabel: string, lang: Lang = "ur"): NavItem[] {
  const toItem = (n: { href: string; key: string }): NavItem => ({ href: n.href, label: t(lang, n.key) });
  let list = BASE;
  if (role === "teacher") list = BASE.filter((n) => !TEACHER_HIDDEN.has(n.href));
  else if (role === "accountant") list = BASE.filter((n) => !ACCOUNTANT_HIDDEN.has(n.href));
  else if (role === "parent") list = BASE.filter((n) => PARENT_VISIBLE.has(n.href));
  // P2: audit log is principal/admin only (the page enforces the same).
  const items = list.map(toItem);
  if (role === "principal" || role === "admin") {
    items.push({ href: "/audit", label: t(lang, "nav.auditLog") });
  }
  items.push({ href: "/settings", label: settingsLabel });
  return items;
}
