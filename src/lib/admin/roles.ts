// Roles of a hotel login (admin_users.role). 'admin' and 'platform_admin' see everything they did
// before. 'manager' (added in Settings > Team) only gets the inbox, the calendar and bookings:
// an allow-list checked in src/middleware.ts, so a new page or API route is closed to managers
// until it is added here.

export const MANAGER_ROLE = "manager";

/** Each entry opens that path and everything under it. */
const MANAGER_PREFIXES = [
  "/admin/communication/inbox",
  "/admin/calendar",
  "/admin/bookings",
  "/api/admin/chats",
  "/api/admin/chat-bot",
  "/api/admin/whatsapp-booked",
  "/api/admin/bookings",
  "/api/admin/calendar",
  // Sign in, log out, signed-out, set a password from a setup link.
  "/api/admin/auth",
];

/** Only these exact paths: both just redirect (to the manager's first page, to the inbox). */
const MANAGER_EXACT = ["/admin", "/admin/communication"];

export function managerAllowed(pathname: string): boolean {
  return MANAGER_EXACT.includes(pathname) || MANAGER_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Who may add and remove people in Settings > Team. */
export function canManageTeam(role: string | undefined | null): boolean {
  return role === "admin" || role === "platform_admin";
}

/** Error text for a username, or null if it's fine. No "@", so it can never look like an email login. */
export function usernameProblem(value: unknown): string | null {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]{1,29}$/.test(value)) {
    return "Use 2 to 30 letters or numbers for the username (dots, dashes and underscores are fine, no spaces or @).";
  }
  return null;
}
