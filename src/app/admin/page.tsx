import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/admin-auth";
import AdminDashboard from "./AdminDashboard";

export const dynamic = "force-dynamic";

/**
 * /admin — super-admin dashboard (spec §5). Server guard first: only the
 * admin session opens this page. The table itself is a client component
 * that loads counts/status from GET /api/admin/schools and posts actions
 * to POST /api/admin/schools/[id]/status.
 *
 * Design decision (spec §5): the admin sees counts and status ONLY — never
 * a school's ledger, students, receipts, or payroll.
 */
export default async function AdminPage() {
  try {
    await requireAdmin();
  } catch {
    redirect("/admin/login");
  }
  return <AdminDashboard />;
}
