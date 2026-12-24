/**
 * Shared school navigation. ONE list of links, used by both the app
 * shell under (app) and the dashboard at "/".
 *
 * Role filtering (spec §2, server-side in the query — this is only the
 * nav): teachers do not see payroll/BISE/fees-money pages; accountants
 * do not see payroll or BISE; parents see only their children, notices
 * and reports. The routes themselves enforce the same rules.
 */
export interface NavItem {
  href: string;
  label: string;
}

const BASE: NavItem[] = [
  { href: "/", label: "ڈیش بورڈ" },
  { href: "/students", label: "طلبہ" },
  { href: "/attendance", label: "حاضری" },
  { href: "/fees", label: "فیس" },
  { href: "/exams", label: "امتحانات" },
  { href: "/bise", label: "BISE" },
  { href: "/timetable", label: "ٹائم ٹیبل" },
  { href: "/papers", label: "پیپرز" },
  { href: "/homework", label: "ہوم ورک" },
  { href: "/lesson-plans", label: "سبق منصوبہ" },
  { href: "/staff", label: "عملہ" },
  { href: "/payroll", label: "تنخواہ" },
  { href: "/library", label: "لائبریری" },
  { href: "/inventory", label: "انوینٹری" },
  { href: "/transport", label: "ٹرانسپورٹ" },
  { href: "/hostel", label: "ہاسٹل" },
  { href: "/branches", label: "شاخیں" },
  { href: "/expenses", label: "اخراجات" },
  { href: "/notices", label: "نوٹس" },
  { href: "/enquiries", label: "داخلہ درخواستیں" },
  { href: "/alumni", label: "سابق طلبہ" },
  { href: "/reports", label: "رپورٹس" },
  { href: "/parents", label: "والدین" },
];

const TEACHER_HIDDEN = new Set(["/payroll", "/bise", "/expenses", "/reports", "/staff", "/inventory"]);
const ACCOUNTANT_HIDDEN = new Set(["/payroll", "/bise", "/staff"]);
const PARENT_VISIBLE = new Set(["/", "/students", "/attendance", "/fees", "/exams", "/notices", "/reports", "/homework", "/hostel"]);

export function appNav(role: string, settingsLabel: string): NavItem[] {
  let list = BASE;
  if (role === "teacher") list = BASE.filter((n) => !TEACHER_HIDDEN.has(n.href));
  else if (role === "accountant") list = BASE.filter((n) => !ACCOUNTANT_HIDDEN.has(n.href));
  else if (role === "parent") list = BASE.filter((n) => PARENT_VISIBLE.has(n.href));
  // P2: audit log is principal/admin only (the page enforces the same).
  if (role === "principal" || role === "admin") {
    list = [...list, { href: "/audit", label: "آڈٹ لاگ" }];
  }
  return [...list, { href: "/settings", label: settingsLabel }];
}
