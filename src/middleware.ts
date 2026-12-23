import { NextRequest, NextResponse } from "next/server";
import { verifySession } from "@/lib/auth/session";
import { blockedAdminApiAllowed } from "@/lib/billing/access";
import { MANAGER_ROLE, managerAllowed } from "@/lib/admin/roles";

const COOKIE_NAME = "admin_session";

type AdminClaims = { billing?: string; role?: string };

const PUBLIC_ADMIN_PAGES = new Set(["/admin/login", "/admin/forgot-password", "/admin/reset-password"]);

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const cookie = request.cookies.get(COOKIE_NAME)?.value;

  // API routes check the session themselves. Here only: a manager is held to the allow-list, and
  // a hotel that signed up but has no card on file (session claim billing=blocked) can't use the
  // admin API.
  if (pathname.startsWith("/api/")) {
    if (!cookie) return NextResponse.next();
    const session = await verifySession<AdminClaims>(cookie, "admin");
    if (session?.role === MANAGER_ROLE && !managerAllowed(pathname)) {
      return NextResponse.json({ error: "Your login can't do this. Ask the hotel owner." }, { status: 403 });
    }
    if (!pathname.startsWith("/api/admin") || blockedAdminApiAllowed(pathname)) return NextResponse.next();
    if (session?.billing === "blocked") {
      return NextResponse.json({ error: "Finish signing up to use this. Add your card to start your free trial." }, { status: 402 });
    }
    return NextResponse.next();
  }

  // Only protect /admin routes (except the signed-out pages: login and forgot/reset password)
  if (!pathname.startsWith("/admin") || PUBLIC_ADMIN_PAGES.has(pathname)) {
    return NextResponse.next();
  }

  // Only an admin session opens /admin: a partner session signed with the same key does not.
  const session = cookie ? await verifySession<AdminClaims>(cookie, "admin") : null;
  if (session) {
    if (session.billing === "blocked") return NextResponse.redirect(new URL("/signup", request.url));
    // /admin sends a manager to their first page (src/app/admin/page.tsx).
    if (session.role === MANAGER_ROLE && !managerAllowed(pathname)) return NextResponse.redirect(new URL("/admin", request.url));
    return NextResponse.next();
  }
  return NextResponse.redirect(new URL("/admin/login", request.url));
}

export const config = {
  // /api/auth (Google and WhatsApp connect) and /api/signup also take the admin session.
  matcher: ["/admin/:path*", "/api/admin/:path*", "/api/auth/:path*", "/api/signup/:path*"],
};
