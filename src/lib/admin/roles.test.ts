import { describe, it, expect } from "vitest";
import { readdirSync } from "fs";
import path from "path";
import { managerAllowed, usernameProblem, canManageTeam } from "./roles";

/** Every URL path under src/app/<dir> that has a page.tsx or route.ts ([id] becomes x1). */
function urlsUnder(dir: string, file: string): string[] {
  const root = path.resolve(__dirname, "../../app");
  return (readdirSync(path.join(root, dir), { recursive: true }) as string[])
    .filter((f) => path.basename(f) === file)
    .map((f) => path.posix.join("/", dir, path.dirname(f).split(path.sep).join("/")).replace(/\[[^\]]+\]/g, "x1").replace(/\/\.$/, ""));
}

describe("manager allow-list", () => {
  it("of all admin pages, a manager opens only the inbox, calendar and bookings", () => {
    const pages = urlsUnder("admin", "page.tsx");
    expect(pages.length).toBeGreaterThan(20);
    expect(pages.filter(managerAllowed).sort()).toEqual([
      "/admin", // redirects to the inbox
      "/admin/bookings",
      "/admin/calendar",
      "/admin/communication", // redirects to the inbox
      "/admin/communication/inbox",
    ]);
  });

  it("of all admin API routes, a manager reaches only chats, bookings, calendar and sign-in", () => {
    const open = urlsUnder("api/admin", "route.ts").filter(managerAllowed);
    for (const p of open) expect(p).toMatch(/^\/api\/admin\/(chats|chat-bot|whatsapp-booked|bookings|calendar|auth)(\/|$)/);
    expect(open).toContain("/api/admin/chats/reply");
    expect(open).toContain("/api/admin/chat-bot");
    expect(open).toContain("/api/admin/bookings/x1");
  });

  it("is closed by default: unknown and look-alike paths are refused", () => {
    for (const p of [
      "/admin/some-new-page",
      "/api/admin/some-new-route",
      "/api/admin/calendar-feeds",
      "/api/admin/team",
      "/admin/settings/team",
      "/admin/communication/whatsapp",
      "/admin/settings/whatsapp",
      "/api/auth/whatsapp/callback",
      "/api/signup/card",
      "/admin/bookingsx",
    ]) {
      expect(managerAllowed(p), p).toBe(false);
    }
  });
});

describe("usernames", () => {
  it("can't look like an email, have spaces or capitals", () => {
    expect(usernameProblem("dan")).toBeNull();
    expect(usernameProblem("dan.k_2")).toBeNull();
    for (const bad of ["dan@hotel.com", "d", "Dan", "dan k", "", "@dan", null, "x".repeat(31)]) expect(usernameProblem(bad)).toBeTruthy();
  });
  it("only admin and platform_admin manage the team", () => {
    expect(canManageTeam("admin")).toBe(true);
    expect(canManageTeam("platform_admin")).toBe(true);
    expect(canManageTeam("manager")).toBe(false);
    expect(canManageTeam(undefined)).toBe(false);
  });
});
