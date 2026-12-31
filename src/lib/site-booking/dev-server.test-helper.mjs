// Try the bot on this computer with nothing real behind it (docs/bot-pay.md, "Try it locally").
//   node src/lib/site-booking/dev-server.test-helper.mjs        starts the stand-ins and `next dev`
// STUB_PORT (default 4010) and APP_PORT (default 4011) must be free. Control it on the stub port:
//   POST /_say {"text":"Hi"} or {"button":"Yes"}, optional "from"   a signed webhook; answers with what the guest got
//   POST /_pay {"bookingId":"ARC-…","report":true,"times":2}        the guest pays; the site reports it that often
//   POST /_site {"taken":["2027-01-08"],"next":["timeout"],"down":false}
//   GET  /_sent   GET /_state   POST /_reset
// The same file is the preload of `next dev`: there it sends Meta calls to the stub and refuses every other host.

import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
const STUB = `http://127.0.0.1:${process.env.STUB_PORT ?? 4010}`;
const APP = `http://127.0.0.1:${process.env.APP_PORT ?? 4011}`;
const APP_SECRET = "local-app-secret";
const REPORT_SECRET = "local-referral-secret";

if (process.env.BOT_STUB_PRELOAD) {
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "graph.facebook.com") return real(`${STUB}${url.pathname}`, init);
    if (["127.0.0.1", "localhost"].includes(url.hostname)) return real(input, init);
    return Promise.reject(new Error(`dev-server: no real calls (${url.hostname})`));
  };
} else if (process.argv[1] === self) {
  const world = await import("./fake-world.test-helper.ts");
  world.resetWorld();
  let seq = 0;

  const say = async ({ from = "233240000001", text, button, type }) => {
    const seen = world.meta.sent.length;
    let message = { type: type ?? "text", ...(text ? { text: { body: text } } : {}) };
    if (button) {
      const all = world.meta.sent.filter((m) => m.to === from).flatMap((m) => m.interactive?.action.buttons ?? []);
      const reply = all.findLast((b) => b.reply.title === button)?.reply;
      if (!reply) return { error: `no button "${button}"` };
      message = { type: "interactive", interactive: { type: "button_reply", button_reply: reply } };
    }
    const value = { messaging_product: "whatsapp", metadata: { phone_number_id: "PNID" }, contacts: [{ profile: { name: "Ama" } }], messages: [{ from, id: `wamid.in.${Date.now()}.${++seq}`, timestamp: "0", ...message }] };
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value }] }] });
    const signature = `sha256=${createHmac("sha256", APP_SECRET).update(body).digest("hex")}`;
    const res = await fetch(`${APP}/api/whatsapp/webhook`, { method: "POST", body, headers: { "x-hub-signature-256": signature } });
    return { status: res.status, guestGot: world.meta.sent.slice(seen).map(world.shown) };
  };
  const pay = async ({ bookingId, report = true, times = 1 }) => {
    const booking = world.pay(bookingId);
    const seen = world.meta.sent.length;
    const reports = [];
    for (let i = 0; report && booking.status === "confirmed" && i < times; i++) {
      const res = await fetch(`${APP}/api/public/referral/aracuya/booking`, { method: "POST", body: JSON.stringify(world.paidReport(booking)), headers: { Authorization: `Bearer ${REPORT_SECRET}` } });
      reports.push(await res.json());
    }
    return { status: booking.status, reports, guestGot: world.meta.sent.slice(seen).map(world.shown) };
  };
  const control = {
    "/_say": say,
    "/_pay": pay,
    "/_site": (b) => Object.assign(world.site, b),
    "/_sent": () => world.meta.sent.map((m) => ({ to: m.to, text: world.shown(m) })),
    "/_state": () => ({ site: world.site, tables: world.tables }),
    "/_reset": () => (world.resetWorld(), { ok: true }),
  };

  createServer(async (req, res) => {
    let answer;
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString();
      const path = req.url.split("?")[0];
      if (control[path]) answer = Response.json(await control[path](body ? JSON.parse(body) : {}));
      else {
        const host = /^\/v\d+\.\d+\//.test(path) ? "https://graph.facebook.com" : STUB;
        answer = await world.worldFetch(`${host}${req.url}`, { method: req.method, headers: req.headers, ...(body ? { body } : {}) });
      }
    } catch (err) {
      if (req.url.startsWith("/api/bot/")) return req.socket.destroy(); // "down" and "timeout": no answer at all
      answer = Response.json({ error: String(err) }, { status: 500 });
    }
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  }).listen(new URL(STUB).port, "127.0.0.1");

  const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "--webpack", "-p", new URL(APP).port, "-H", "127.0.0.1"], {
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_OPTIONS: `--import ${self}`, BOT_STUB_PRELOAD: "1", NEXT_TELEMETRY_DISABLED: "1",
      SUPABASE_URL: STUB, SUPABASE_SERVICE_ROLE_KEY: "local", WHATSAPP_APP_SECRET: APP_SECRET, ABEIKU_REFERRAL_SECRET: REPORT_SECRET,
      ARACUYA_BOT_URL: STUB, BOT_API_SECRET: world.SITE_SECRET, LIFECYCLE_CRON_ENABLED: "true", NEXT_PUBLIC_APP_URL: APP, ADMIN_JWT_SECRET: "local-only", ANTHROPIC_API_KEY: "",
    },
  });
  app.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
}
