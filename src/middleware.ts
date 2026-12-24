import { NextRequest, NextResponse } from "next/server";

// Keep in sync with SESSION_COOKIE in src/lib/auth.ts and
// ADMIN_SESSION_COOKIE in src/lib/admin-auth.ts. Middleware runs on the
// Edge runtime, so it must NOT import auth.ts / admin-auth.ts (node:crypto
// / next/headers are server-only) — it only checks cookie presence.
const SESSION_COOKIE = "school_session";
const ADMIN_SESSION_COOKIE = "school_admin_session";

/** Reachable WITHOUT any session (public entry points). */
const PUBLIC_PATHS = [
  "/login",
  "/signup", // closed in SaaS — the page itself redirects to /login
  "/setup", // retired — the page itself redirects to /login
  "/admin/login",
  "/admin/setup", // DEPLOY: first-admin creation, self-disables once an admin exists
  "/api/auth", // login / logout / me / users (users needs a session or the school link code, ?t=)
  "/api/schools/public",
  "/api/schools/signup", // closed — the route itself answers 410 Gone
  "/api/admin/login",
  "/api/admin/setup", // DEPLOY: first-admin creation, refuses once an admin exists
  "/_next",
];

/**
 * First layer of route protection (spec §4/§5):
 * - /admin/* (except /admin/login) needs the ADMIN session cookie — a
 *   school session does NOT open it.
 * - everything else needs the SCHOOL session cookie.
 * This is NOT the security boundary — pages and API routes still call
 * requireUser() / requireAdmin(), which verify the session server-side.
 * Middleware only redirects.
 */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return NextResponse.next();
  }
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    const adminToken = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
    if (!adminToken) {
      return NextResponse.redirect(new URL("/admin/login", req.url));
    }
    return NextResponse.next();
  }
  if (pathname.startsWith("/api/admin")) {
    const adminToken = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
    if (!adminToken) {
      return NextResponse.json({ error: "Admin sign-in required." }, { status: 401 });
    }
    return NextResponse.next();
  }
  // /api/backup/restore is SUPER-ADMIN ONLY (v7 restore hardening —
  // the principal's access was removed, see the route): it lives
  // outside /api/admin but needs the ADMIN cookie, not the school one.
  // Without this branch the school-session fallback below 307s every
  // admin restore to /login before the route ever sees it (found
  // 23 Dec 2026: the real-Postgres smoke's admin restore got 307).
  if (pathname === "/api/backup/restore") {
    const adminToken = req.cookies.get(ADMIN_SESSION_COOKIE)?.value;
    if (!adminToken) {
      return NextResponse.json({ error: "Admin sign-in required." }, { status: 401 });
    }
    return NextResponse.next();
  }
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) {
    return NextResponse.redirect(new URL("/login", req.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
