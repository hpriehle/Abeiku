import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { MemoryResetStore, SETUP_TOKEN_TTL_MS, hashToken } from "@/lib/auth/password-reset";
import { fakeAccountDb } from "@/lib/auth/fake-account-db";
import { readAccountState, sessionIsCurrent } from "@/lib/auth/account";
import type { TeamUser } from "@/lib/db/team";

let session: { userId: string; hotelId: string; role: string } | null = null;
let users: TeamUser[] = [];
let resets = new MemoryResetStore();
const hashPassword = vi.fn(async (pw: string) => `hashed:${pw}`);
const sendEmail = vi.fn(async () => ({ success: true }));

vi.mock("@/lib/admin/auth", () => ({
  getSession: async () => session,
  hashPassword: (pw: string) => hashPassword(pw),
  createSessionToken: async () => "token",
  getSessionCookieOptions: () => ({ name: "admin_session", options: { path: "/" } }),
}));
vi.mock("@/lib/auth/password-reset", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/password-reset")>()),
  getResetStore: async () => resets,
}));
vi.mock("@/lib/auth/rate-limit", async (orig) => {
  const real = await orig<typeof import("@/lib/auth/rate-limit")>();
  const store = new real.MemoryAttemptStore();
  return { ...real, getAttemptStore: async () => store };
});
vi.mock("@/lib/auth/account", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/account")>()),
  getAccountDb: async () => fakeAccountDb(users as never),
}));
vi.mock("@/lib/notifications/email", () => ({ sendEmail: () => sendEmail() }));
vi.mock("@/lib/db", () => ({
  getAdminUserById: async (id: string) => users.find((u) => u.id === id) ?? null,
  setAdminUserPassword: async (id: string, hash: string) => {
    users.find((u) => u.id === id)!.password_hash = hash;
  },
  getHotelById: async (id: string) => ({ id, name: "Hotel" }),
}));
// In-memory stand-in for src/lib/db/team.ts, with the same hotel and role filters.
vi.mock("@/lib/db/team", () => ({
  NO_PASSWORD: "!",
  listTeam: async (hotelId: string) => users.filter((u) => u.hotel_id === hotelId),
  getManager: async (hotelId: string, id: string) =>
    users.find((u) => u.id === id && u.hotel_id === hotelId && u.role === "manager") ?? null,
  createManager: async (u: { hotel_id: string; name: string; username: string; email: string | null }) => {
    if (users.some((x) => x.username === u.username || (u.email && x.email === u.email))) return "taken";
    const row = { ...u, id: `m${users.length}`, role: "manager", password_hash: "!", created_at: "" };
    users.push(row);
    return row;
  },
  removeManager: async (hotelId: string, id: string) => {
    users = users.filter((u) => !(u.id === id && u.hotel_id === hotelId && u.role === "manager"));
  },
  closeOpenLinks: async (id: string) => {
    for (const r of resets.rows) if (r.admin_user_id === id && !r.used_at) r.used_at = "closed";
  },
}));

const team = await import("./route");
const one = await import("./[id]/route");
const link = await import("./[id]/setup-link/route");
const reset = await import("../auth/reset/route");

const ADMIN_H1 = { userId: "a1", hotelId: "h1", role: "admin" };
const ADMIN_H2 = { userId: "a2", hotelId: "h2", role: "admin" };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) =>
  new NextRequest("http://localhost/api/admin/team", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;
const setPassword = (token: string, password = "long-enough-1") =>
  reset.POST(new NextRequest("http://localhost/api/admin/auth/reset", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, password }) }));

async function addDan() {
  session = ADMIN_H1;
  const res = await team.POST(post({ name: "Dan", username: "Dan" }));
  expect(res.status).toBe(200);
  return (await res.json()) as { id: string; setup_url: string };
}

beforeEach(() => {
  session = null;
  resets = new MemoryResetStore();
  sendEmail.mockClear();
  users = [
    { id: "a1", hotel_id: "h1", email: "owner@h1.com", username: null, name: "Owner", role: "admin", password_hash: "x", created_at: "" },
    { id: "a2", hotel_id: "h2", email: "owner@h2.com", username: null, name: "Other", role: "admin", password_hash: "x", created_at: "" },
  ];
});

describe("Settings > Team", () => {
  it("adds a manager with just a name and a username, and gives a link; nothing is emailed", async () => {
    const { id, setup_url } = await addDan();
    expect(users.find((u) => u.id === id)).toMatchObject({ hotel_id: "h1", role: "manager", username: "dan", email: null, password_hash: "!" });
    expect(setup_url).toMatch(/\/admin\/reset-password\?token=[\w-]{20,}&setup=1$/);
    expect(sendEmail).not.toHaveBeenCalled();
    // Stored hashed, 7 days.
    expect(resets.rows).toHaveLength(1);
    expect(resets.rows[0].token_hash).toBe(hashToken(tokenOf(setup_url)));
    expect(JSON.stringify(resets.rows)).not.toContain(tokenOf(setup_url));
    expect(new Date(resets.rows[0].expires_at).getTime() - Date.now()).toBeGreaterThan(SETUP_TOKEN_TTL_MS - 5000);
  });

  it("refuses a username that is taken, looks like an email, or is missing", async () => {
    await addDan();
    expect((await team.POST(post({ name: "Dan 2", username: "DAN" }))).status).toBe(409);
    expect((await team.POST(post({ name: "X", username: "x@hotel.com" }))).status).toBe(400);
    expect((await team.POST(post({ name: "X" }))).status).toBe(400);
    expect((await team.POST(post({ name: "X", username: "xavier", email: "owner@h2.com" }))).status).toBe(409);
    expect((await team.POST(post({ name: "X", username: "xavier", email: "nope" }))).status).toBe(400);
  });

  it("only the hotel's admin: a manager and a signed-out visitor are refused", async () => {
    const { id } = await addDan();
    for (const [who, status] of [[{ userId: id, hotelId: "h1", role: "manager" }, 403], [null, 401]] as const) {
      session = who;
      expect((await team.GET()).status).toBe(status);
      expect((await team.POST(post({ name: "Eve", username: "eve" }))).status).toBe(status);
      expect((await link.POST(new Request("http://x"), ctx(id))).status).toBe(status);
      expect((await one.DELETE(new Request("http://x"), ctx(id))).status).toBe(status);
    }
    expect(users.some((u) => u.id === id)).toBe(true);
  });

  it("another hotel's admin can't see, re-link or remove this hotel's manager, and nobody removes an admin", async () => {
    const { id } = await addDan();
    session = ADMIN_H2;
    expect(((await (await team.GET()).json()) as { people: { id: string }[] }).people.map((p) => p.id)).toEqual(["a2"]);
    expect((await link.POST(new Request("http://x"), ctx(id))).status).toBe(404);
    expect((await one.DELETE(new Request("http://x"), ctx(id))).status).toBe(404);
    session = ADMIN_H1;
    expect((await one.DELETE(new Request("http://x"), ctx("a1"))).status).toBe(404);
    expect(users.map((u) => u.id)).toEqual(["a1", "a2", id]);
    expect(resets.rows).toHaveLength(1);
  });

  it("the link sets the password once, signs the manager in, and can't be used again", async () => {
    const { id, setup_url } = await addDan();
    const res = await setPassword(tokenOf(setup_url));
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("admin_session=token");
    expect(users.find((u) => u.id === id)!.password_hash).toBe("hashed:long-enough-1");
    expect(sendEmail).not.toHaveBeenCalled(); // no email on the account
    const again = await setPassword(tokenOf(setup_url), "another-password");
    expect(again.status).toBe(400);
    expect(users.find((u) => u.id === id)!.password_hash).toBe("hashed:long-enough-1");
  });

  it("an expired link is refused", async () => {
    const { id, setup_url } = await addDan();
    resets.rows[0].expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await setPassword(tokenOf(setup_url))).status).toBe(400);
    expect(users.find((u) => u.id === id)!.password_hash).toBe("!");
  });

  it("a new link closes the old one, and using it ends the manager's sessions", async () => {
    const { id, setup_url: first } = await addDan();
    await setPassword(tokenOf(first));
    const db = fakeAccountDb(users as never);
    const svBefore = (await readAccountState(db, id)).sessionVersion!;
    expect(sessionIsCurrent(svBefore, await readAccountState(db, id))).toBe(true);

    const a = ((await (await link.POST(new Request("http://x"), ctx(id))).json()) as { setup_url: string }).setup_url;
    const b = ((await (await link.POST(new Request("http://x"), ctx(id))).json()) as { setup_url: string }).setup_url;
    expect((await setPassword(tokenOf(a))).status).toBe(400);
    expect((await setPassword(tokenOf(b), "second-password")).status).toBe(200);
    expect(sessionIsCurrent(svBefore, await readAccountState(db, id))).toBe(false);
  });

  it("a removed manager is locked out: session refused, link dead, the admin stays", async () => {
    const { id, setup_url } = await addDan();
    expect((await one.DELETE(new Request("http://x"), ctx(id))).status).toBe(200);
    expect(users.map((u) => u.id)).toEqual(["a1", "a2"]);
    expect(sessionIsCurrent(0, await readAccountState(fakeAccountDb(users as never), id))).toBe(false);
    expect(sessionIsCurrent(0, await readAccountState(fakeAccountDb(users as never), "a1"))).toBe(true);
    // In the database the links go with the row (ON DELETE CASCADE); here the route finds no user to sign in.
    const res = await setPassword(tokenOf(setup_url));
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
