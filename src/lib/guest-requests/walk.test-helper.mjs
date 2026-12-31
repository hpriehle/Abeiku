// Try the inbox, the bot and the manager's alert on this computer: made-up guests, a stand-in database and a
// stand-in Meta. Nothing leaves the machine.
//   node src/lib/guest-requests/walk.test-helper.mjs      builds the app if .next is missing, then starts it
// APP_PORT (default 4021) and STUB_PORT (default 4020) must be free. After a code change remove .next first.
// On the stub port:
//   GET  /login?role=admin or manager     signs in and opens the inbox (&to=/admin/settings/guest-info for the guest info)
//   POST /say {"from":"staying","text":"Can we get more towels?"}   a signed webhook; answers with what the guest got
//        from: staying, booked, asking (or a phone number)
//   POST /person {"to":"staying","text":"On my way"}                a person's reply from the WhatsApp Business app
//   POST /alerts                           skips the 2-minute wait and runs the alert job
//   GET  /dan                              what the manager's WhatsApp got
//   POST /set {"metaFail":true}            Meta refuses alerts; {"hotel":{"whatsapp_booking_bot_enabled":false}} = switch off
//   GET  /t (tables)   GET /sent (every call to Meta)
// BOT_TEST_PHONES=233240000001 in front of the command tries the test phones.
// The same file is the preload of the app: there it sends Meta calls to the stub and refuses every other host.

import { spawn, spawnSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const STUB_PORT = process.env.STUB_PORT ?? "4020";
const APP_PORT = process.env.APP_PORT ?? "4021";
const STUB = `http://127.0.0.1:${STUB_PORT}`;
const APP = `http://127.0.0.1:${APP_PORT}`;
const SECRET = "local-walk-only";
const GUESTS = { staying: ["233240000001", "Ama"], booked: ["233240000002", "Kofi"], asking: ["233240000003", "Esi"] };

const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const bk = (id, phone, name, a, b, o = {}) => ({ id, hotel_id: "h1", phone, guest_name: name, source: "aracuya_web", rooms_count: 2, check_in: day(a), check_out: day(b), payment_status: "paid", booking_status: "confirmed", booking_group_id: null, paid_at: day(-5), created_at: day(-5), breakfast_time: null, breakfast_date: null, breakfast_daily: null, breakfast_daily_asked_at: null, dietary_needs: null, ...o });
const conv = (id, phone, name, hoursAgo, text) => ({ id, hotel_id: "h1", phone, guest_name: name, guest_state: "lead", step: "idle", context: {}, last_message_at: new Date(Date.now() - hoursAgo * 36e5).toISOString(), last_message_preview: text, unread_count: 0, created_at: day(-9), needs_person_at: null, needs_person_reason: null, bot_silenced_at: null, bot_resumed_at: null });
const T = {
  hotels: [{ id: "h1", slug: "aracuya", name: "Aracuya", active: true, currency: "GHS", check_in_time: "15:00", check_out_time: "11:00", whatsapp_booking_bot_enabled: true, whatsapp_phone_number_id: "PNID", whatsapp_access_token: "fake", alert_whatsapp: "+233550000001", wifi_password: null, wifi_name: null, breakfast_hours: null, house_notes: null, room_service_menu: [], local_recommendations: [], created_at: day(-99), billing_status: "active" }],
  admin_users: [{ id: "u1", hotel_id: "h1", email: "owner@hotel.test", role: "admin", session_version: 0, email_verified_at: day(-9) }, { id: "u2", hotel_id: "h1", email: null, username: "dan", role: "manager", session_version: 0, email_verified_at: day(-9) }],
  bookings: [bk("b1", "+233 24 000 0001", "Ama Staying", -1, 2), bk("b2", "+233240000002", "Kofi Booked", 7, 9), bk("b3", "233240000003", "Esi Asking", 7, 9, { payment_status: "unpaid" })],
  conversations: Array.from({ length: 34 }, (_, i) => conv(`old${i}`, `2332411${String(i).padStart(5, "0")}`, `Lead ${i + 1}`, i + 1, "How much is a room?")),
};
const meta = [];
let metaFail = false;
const UNIQUE = { conversations: ["hotel_id", "phone"] };
function rest(table, method, q, h, body) {
  if (table.startsWith("rpc/")) { if (table.endsWith("increment_unread")) { const c = T.conversations.find((c) => c.phone === body.p_phone); if (c) c.unread_count++; } return [204, null]; }
  const rows = (T[table] ??= []);
  const test = (cell, op, v) => { cell = cell == null ? null : String(cell);
    if (op === "eq") return cell === v; if (op === "neq") return cell !== v; if (op === "gte") return cell !== null && cell >= v; if (op === "lte") return cell !== null && cell <= v; if (op === "gt") return cell !== null && cell > v; if (op === "lt") return cell !== null && cell < v;
    if (op === "is") return v === "null" ? cell === null : cell === v; if (op === "in") return v.slice(1, -1).split(",").map((x) => x.replace(/^"|"$/g, "")).includes(cell);
    if (op === "ilike") return cell !== null && cell.toLowerCase().includes(v.replace(/%/g, "").toLowerCase()); throw new Error(op); };
  const f = [...q].filter(([k]) => !["select", "order", "limit", "offset", "columns", "on_conflict"].includes(k));
  const hit0 = (r) => f.every(([k, c]) => { if (k === "or") return c.slice(1, -1).split(",").some((p) => { const [a, op, ...v] = p.split("."); return test(r[a], op, v.join(".")); }); if (c.startsWith("not.")) { const [, op, ...v] = c.split("."); return !test(r[k], op, v.join(".")); } const [op, ...v] = c.split("."); return test(r[k], op, v.join(".")); });
  let hit;
  if (method === "POST") hit = [body].flat().map((row) => { const u = UNIQUE[table]; const have = u && rows.find((r) => u.every((k) => r[k] === row[k])); if (have) return Object.assign(have, row); const made = { id: randomUUID(), created_at: new Date().toISOString(), ...(table === "conversations" ? { unread_count: 0, context: {}, guest_name: null, step: "idle", guest_state: "lead" } : {}), ...row }; rows.push(made); return made; });
  else { hit = rows.filter(hit0); if (method === "PATCH") hit.forEach((r) => Object.assign(r, body)); if (method === "DELETE") T[table] = rows.filter((r) => !hit.includes(r)); }
  for (const o of (q.get("order") ?? "").split(",").filter(Boolean).reverse()) { const [c, d] = o.split("."); hit = [...hit].sort((a, b) => (a[c] == null ? 1 : b[c] == null ? -1 : (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (d === "desc" ? -1 : 1))); }
  const total = hit.length, from = +(q.get("offset") ?? 0); hit = hit.slice(from, from + +(q.get("limit") ?? 1000));
  if (h.accept?.includes("pgrst.object")) return hit.length === 1 ? [200, hit[0], total] : [406, { code: "PGRST116", details: `Results contain ${hit.length} rows`, message: "" }];
  return [200, hit, total];
}
const digits = (who) => GUESTS[who]?.[0] ?? String(who).replace(/\D/g, "");
async function webhook(field, value) {
  const raw = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field, value: { metadata: { phone_number_id: "PNID" }, ...value } }] }] });
  const signature = "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
  return (await fetch(`${APP}/api/whatsapp/webhook`, { method: "POST", headers: { "x-hub-signature-256": signature }, body: raw })).status;
}
const message = (text) => ({ id: `wamid.${randomUUID()}`, timestamp: "0", type: "text", text: { body: text } });

/** Like Meta: a template's values may not have line breaks, tabs or more than 4 spaces in a row. */
function graph(body) {
  if (body?.status === "read") return [200, {}];
  const values = (body?.template?.components ?? []).flatMap((c) => c.parameters ?? []).map((p) => p.text ?? "");
  const refused = metaFail && body?.type === "template" ? "Business eligibility payment issue" : values.some((v) => /[\n\t]| {5}/.test(v)) ? "Param text cannot have new-line/tab characters" : null;
  if (refused) return [400, { error: { message: refused, code: 131042 } }];
  meta.push(body);
  return [200, { messages: [{ id: `wamid.OUT${meta.length}` }] }];
}

async function control(path, query, body) {
  if (path === "/t") return [200, T];
  if (path === "/sent") return [200, meta];
  if (path === "/dan") {
    return [200, meta.filter((m) => m.template?.name === "stay_guest_request").map((m) => { const [guest, room, request] = m.template.components[0].parameters.map((p) => p.text); return { to: m.to, guest, room, request }; })];
  }
  if (path === "/set") {
    if ("metaFail" in body) metaFail = body.metaFail;
    Object.assign(T.hotels[0], body.hotel);
    return [200, { metaFail }];
  }
  if (path === "/say") {
    const before = meta.length, from = digits(body.from), name = GUESTS[body.from]?.[1] ?? "Guest";
    const status = await webhook("messages", { contacts: [{ profile: { name } }], messages: [{ from, ...message(body.text) }] });
    return [200, { status, guestGot: meta.slice(before).filter((m) => m.to === from).map((m) => m.text?.body ?? m.interactive?.body?.text ?? m.type) }];
  }
  if (path === "/person") return [200, { status: await webhook("smb_message_echoes", { message_echoes: [{ from: "233", to: digits(body.to), ...message(body.text) }] }) }];
  if (path === "/alerts") {
    for (const r of T.guest_requests ?? []) if (r.status === "pending") r.created_at = new Date(Date.parse(r.created_at) - 121_000).toISOString();
    const r = await fetch(`${APP}/api/cron/guest-alerts`, { method: "POST", headers: { authorization: `Bearer ${SECRET}` } });
    return [200, await r.json()];
  }
  if (path === "/login") {
    const { SignJWT } = await import("jose");
    const role = query.get("role") === "manager" ? "manager" : "admin";
    const user = T.admin_users.find((u) => u.role === role);
    const token = await new SignJWT({ userId: user.id, hotelId: "h1", email: user.email ?? "", hotelName: "Aracuya", role, sv: 0, typ: "admin" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1d").sign(new TextEncoder().encode(SECRET));
    const to = query.get("to");
    return [302, null, undefined, { "set-cookie": `admin_session=${token}; Path=/; HttpOnly`, location: APP + (to?.startsWith("/admin") ? to : "/admin/communication") }];
  }
  return [404, { error: "See the top of walk.test-helper.mjs" }];
}

function serve() {
  // The app keeps its connections open: never close one it is about to use.
  createServer({ keepAliveTimeout: 600_000 }, async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const url = new URL(req.url, STUB);
    let a;
    try {
      const body = raw ? JSON.parse(raw) : {};
      if (url.pathname.startsWith("/rest/v1/")) a = rest(url.pathname.slice(9), req.method, url.searchParams, req.headers, body);
      else if (url.pathname.startsWith("/meta/")) a = graph(body);
      else a = await control(url.pathname, url.searchParams, body);
    } catch (e) {
      a = [500, { message: String(e) }];
    }
    const [status, json, total, headers] = a;
    res.writeHead(status, { "content-type": "application/json", ...(total === undefined ? {} : { "content-range": `0-${total}/${total}` }), ...headers });
    res.end(json === null ? undefined : JSON.stringify(json, null, url.pathname.startsWith("/rest/") ? 0 : 2));
  }).listen(+STUB_PORT, "127.0.0.1");
}

function main() {
  const env = {
    ...process.env,
    SUPABASE_URL: STUB, SUPABASE_SERVICE_ROLE_KEY: SECRET, JWT_SECRET: SECRET, WHATSAPP_APP_SECRET: SECRET, CRON_SECRET: SECRET,
    LIFECYCLE_CRON_ENABLED: "true", NEXT_TELEMETRY_DISABLED: "1", STUB_PORT,
  };
  const next = "node_modules/next/dist/bin/next";
  if (!existsSync(".next/BUILD_ID")) {
    console.log("Building the app first (a few minutes)...");
    const built = spawnSync(process.execPath, [next, "build", "--webpack"], { env, stdio: ["ignore", "ignore", "inherit"] });
    if (built.status !== 0) process.exit(built.status ?? 1);
  }
  serve();
  const app = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", APP_PORT], { env: { ...env, NODE_OPTIONS: `--import=${import.meta.url}` }, stdio: "inherit" });
  app.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill());
  console.log(`Admin:   ${STUB}/login?role=admin\nManager: ${STUB}/login?role=manager\nDan's WhatsApp: ${STUB}/dan`);
}

if (process.argv[1] === self) main();
else {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input?.url ?? input);
    if (url.host === "graph.facebook.com") return real(`${STUB}/meta${url.pathname}`, init);
    if (!["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol.startsWith("http")) return Promise.reject(new Error(`blocked: ${url.host}`));
    return real(input, init);
  };
}
