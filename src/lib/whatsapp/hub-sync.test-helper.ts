// One local HTTP server playing Supabase (just enough PostgREST), Meta and the hub, for the
// tests that drive the real WhatsApp routes.

import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

type Row = Record<string, unknown>;
type Answer = { status: number; body: unknown };

const UNIQUE: Record<string, string> = { whatsapp_siteboard_sends: "client_id", conversations: "phone" };

export async function startFakes() {
  const state = {
    url: "",
    tables: {} as Record<string, Row[]>,
    /** What the hub accepted or saw, in order. */
    hub: [] as { path: string; auth?: string; body: Row }[],
    meta: [] as Row[],
    hubStatus: 200,
    metaAnswer: null as Answer | null,
    /** Database functions by name; any other rpc answers 204. */
    rpc: {} as Record<string, (args: Row) => unknown>,
    /** Runs while Meta "handles" a send, before its answer. */
    onMeta: null as ((id: string) => Promise<void>) | null,
    close: () => new Promise((r) => server.close(r)),
  };
  let seq = 0;

  function rest(table: string, method: string, q: URLSearchParams, req: IncomingMessage, body: unknown): Answer {
    if (table.startsWith("rpc")) {
      const fn = state.rpc[table.slice(4)];
      return fn ? { status: 200, body: fn(body as Row) } : { status: 204, body: null };
    }
    const rows = (state.tables[table] ??= []);
    const tests = [...q].filter(([k]) => !["select", "order", "limit", "offset", "columns"].includes(k));
    const match = (r: Row) =>
      tests.every(([col, cond]) => {
        const [, op, v] = /^(\w+)\.([\s\S]*)$/.exec(cond) ?? [];
        const cell = r[col] == null ? null : String(r[col]);
        if (op === "eq") return cell === v;
        if (op === "neq") return cell !== v;
        if (op === "gte") return cell !== null && cell >= v;
        if (op === "is") return cell === null;
        throw new Error(`fake PostgREST: ${table} ${col}=${cond}`);
      });
    let hit: Row[];
    if (method === "POST") {
      const key = UNIQUE[table];
      const row = body as Row;
      if (key && rows.some((r) => r[key] === row[key])) return { status: 409, body: { code: "23505", message: "duplicate key" } };
      hit = [{ id: ++seq, created_at: new Date().toISOString(), ...row }];
      rows.push(...hit);
    } else {
      hit = rows.filter(match);
      if (method === "PATCH") hit.forEach((r) => Object.assign(r, body));
      if (method === "DELETE") state.tables[table] = rows.filter((r) => !hit.includes(r));
    }
    for (const o of (q.get("order") ?? "").split(",").filter(Boolean).reverse()) {
      const [col, dir] = o.split(".");
      hit = [...hit].sort((a, b) => ((a[col] as string) < (b[col] as string) ? -1 : (a[col] as string) > (b[col] as string) ? 1 : 0) * (dir === "desc" ? -1 : 1));
    }
    const from = Number(q.get("offset") ?? 0);
    hit = hit.slice(from, from + Number(q.get("limit") ?? 1000));
    if (req.headers.accept?.includes("pgrst.object")) {
      return hit.length === 1 ? { status: 200, body: hit[0] } : { status: 406, body: { code: "PGRST116", details: `Results contain ${hit.length} rows`, message: "" } };
    }
    return { status: 200, body: hit };
  }

  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const url = new URL(req.url!, "http://fake");
    const body = raw ? JSON.parse(raw) : null;
    let answer: Answer;
    try {
      if (url.pathname.startsWith("/rest/v1/")) {
        answer = rest(url.pathname.slice(9), req.method!, url.searchParams, req, body);
      } else if (url.pathname.startsWith("/api/ingest/")) {
        if (state.hubStatus === 200) state.hub.push({ path: url.pathname, auth: req.headers.authorization, body });
        answer = { status: state.hubStatus, body: { ok: state.hubStatus === 200 } };
      } else if (url.pathname.endsWith("/messages")) {
        state.meta.push(body);
        const id = `wamid.OUT${state.meta.length}`;
        await state.onMeta?.(id);
        answer = state.metaAnswer ?? { status: 200, body: { messages: [{ id }] } };
      } else answer = { status: 404, body: {} };
    } catch (err) {
      answer = { status: 500, body: { message: String(err) } };
    }
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(answer.body === null ? undefined : JSON.stringify(answer.body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return state;
}

export const HOTEL = {
  id: "h1", slug: "aracuya", name: "Aracuya", active: true, whatsapp_booking_bot_enabled: false,
  whatsapp_phone_number_id: "PNID", whatsapp_access_token: "meta-token",
};

/** A webhook body from Meta with one change. */
export const webhookBody = (field: string, value: object) =>
  JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field, value: { metadata: { phone_number_id: "PNID" }, ...value } }] }] });
