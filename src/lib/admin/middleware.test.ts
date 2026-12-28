import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { signSession } from "@/lib/auth/session";

async function visit(pathname: string, role?: string) {
  const headers: Record<string, string> = {};
  if (role) headers.cookie = `admin_session=${await signSession("admin", { userId: "u1", hotelId: "h1", role })}`;
  const res = await middleware(new NextRequest(`http://localhost${pathname}`, { headers }));
  return { status: res.status, location: res.headers.get("location"), passed: res.headers.get("x-middleware-next") === "1" };
}

const CLOSED_PAGES = ["/admin/dashboard", "/admin/settings", "/admin/settings/team", "/admin/settings/whatsapp", "/admin/payments", "/admin/influencers", "/admin/plan", "/admin/platform", "/admin/communication/whatsapp", "/admin/brand-new"];
const CLOSED_APIS = ["/api/admin/team", "/api/admin/hotel", "/api/admin/payments", "/api/admin/paystack", "/api/admin/influencers", "/api/admin/billing/cancel", "/api/admin/platform/stats", "/api/admin/account/password", "/api/admin/calendar-feeds", "/api/admin/brand-new", "/api/auth/whatsapp/callback", "/api/auth/google", "/api/signup/card"];
const OPEN = ["/admin", "/admin/communication/inbox", "/admin/calendar", "/admin/bookings", "/api/admin/chats/reply", "/api/admin/whatsapp-booked", "/api/admin/bookings/b1", "/api/admin/calendar", "/api/admin/auth/logout"];

describe("middleware: role manager", () => {
  it("opens the inbox, calendar and bookings, pages and APIs", async () => {
    for (const p of OPEN) expect((await visit(p, "manager")).passed, p).toBe(true);
  });
  it("sends every other page back to /admin", async () => {
    for (const p of CLOSED_PAGES) {
      const res = await visit(p, "manager");
      expect(res.status, p).toBe(307);
      expect(res.location, p).toBe("http://localhost/admin");
    }
  });
  it("answers 403 on every other API, also the connect and sign-up routes outside /api/admin", async () => {
    for (const p of CLOSED_APIS) expect((await visit(p, "manager")).status, p).toBe(403);
  });
});

describe("middleware: existing roles are unchanged", () => {
  it("admin, platform_admin and owner pass everywhere", async () => {
    for (const role of ["admin", "platform_admin", "owner"]) {
      for (const p of [...OPEN, ...CLOSED_PAGES, ...CLOSED_APIS]) expect((await visit(p, role)).passed, `${role} ${p}`).toBe(true);
    }
  });
  it("signed out: pages go to the login page, APIs pass to their own check", async () => {
    expect((await visit("/admin/calendar")).location).toBe("http://localhost/admin/login");
    expect((await visit("/api/admin/team")).passed).toBe(true);
    expect((await visit("/admin/reset-password")).passed).toBe(true);
  });
});
