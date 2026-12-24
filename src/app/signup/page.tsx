import { redirect } from "next/navigation";

/**
 * /signup — CLOSED (SaaS v2, admin-provisioned schools). Public
 * self-signup no longer exists: a school cannot create itself — new
 * schools are created ONLY by the super-admin at /admin. Any visit here
 * goes to /login, with a short note explaining that only the admin
 * creates new schools.
 */
export default function SignupPage() {
  redirect("/login?notice=signup-closed");
}
