// An in-memory stand-in for the Supabase client (only what the stay code uses), and a fake Meta.

type Row = Record<string, unknown>;

export const db = { tables: {} as Record<string, Row[]> };
let seq = 0;

const UNIQUE: Record<string, string[]> = { stay_messages: ["stay_key", "message"], conversations: ["hotel_id", "phone"] };

function query(table: string) {
  const rows = () => (db.tables[table] ??= []);
  const tests: ((r: Row) => boolean)[] = [];
  const orders: [string, number][] = [];
  let act: () => { data: Row[]; error: { message: string } | null } = () => ({ data: rows().filter(hit), error: null });
  let max = Infinity;
  const hit = (r: Row) => tests.every((t) => t(r));
  const insert = (row: Row, ignore: boolean) => {
    const taken = UNIQUE[table] && rows().some((r) => UNIQUE[table].every((k) => r[k] === row[k]));
    if (taken) return { data: [], error: ignore ? null : { message: "duplicate key" } };
    const made = { id: `row${++seq}`, created_at: new Date().toISOString(), attempts: 1, ...row };
    rows().push(made);
    return { data: [made], error: null };
  };
  const run = () => {
    const { data, error } = act();
    const sorted = [...data].sort((a, b) => {
      for (const [col, dir] of orders) if (a[col] !== b[col]) return String(a[col]) < String(b[col]) ? -dir : dir;
      return 0;
    });
    return { data: structuredClone(sorted.slice(0, max)), error };
  };
  const one = () => {
    const { data, error } = run();
    return { data: data[0] ?? null, error };
  };
  const filter = (f: (r: Row) => boolean) => (tests.push(f), q);
  const q = {
    select: () => q,
    insert: (row: Row) => ((act = () => insert(row, false)), q),
    upsert: (row: Row, o: { ignoreDuplicates?: boolean }) => ((act = () => insert(row, !!o.ignoreDuplicates)), q),
    update: (patch: Row) => (
      (act = () => {
        const found = rows().filter(hit);
        found.forEach((r) => Object.assign(r, patch));
        return { data: found, error: null };
      }),
      q
    ),
    eq: (c: string, v: unknown) => filter((r) => r[c] === v),
    neq: (c: string, v: unknown) => filter((r) => r[c] !== v),
    is: (c: string, v: unknown) => filter((r) => (r[c] ?? null) === v),
    gte: (c: string, v: string) => filter((r) => String(r[c]) >= v),
    in: (c: string, v: unknown[]) => filter((r) => v.includes(r[c])),
    order: (c: string, o?: { ascending: boolean }) => (orders.push([c, o?.ascending === false ? -1 : 1]), q),
    limit: (n: number) => ((max = n), q),
    maybeSingle: async () => one(),
    single: async () => one(),
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
  };
  return q;
}

export const supabase = { from: query, rpc: async () => ({ data: null, error: null }) };
export const getSupabase = () => supabase;

/** Every body sent to "Meta", in order. */
export const meta = { sent: [] as Row[], answer: null as (() => Response | Promise<Response>) | null };

export async function fakeFetch(_url: string | URL | Request, init?: RequestInit): Promise<Response> {
  meta.sent.push(JSON.parse(String(init?.body)));
  const id = `wamid.${meta.sent.length}`;
  return meta.answer ? meta.answer() : Response.json({ messages: [{ id }] });
}

export const metaError = (status: number, code: number) => () => Response.json({ error: { message: "refused", code } }, { status });

export const HOTEL = {
  id: "h1", slug: "aracuya", name: "Aracuya", active: true, whatsapp_booking_bot_enabled: true, currency: "GHS",
  whatsapp_phone_number_id: "PNID", whatsapp_access_token: "meta-token", check_in_time: "15:00", wifi_password: null as string | null,
  room_service_menu: [] as unknown[], google_place_id: null,
};

export function booking(over: Row = {}): Row {
  return {
    id: `b${++seq}`, hotel_id: "h1", phone: "+233 24 000 0001", guest_name: "Ama Mensah", source: "aracuya_web", rooms_count: 3,
    check_in: "2027-01-08", check_out: "2027-01-09", payment_status: "paid", booking_status: "confirmed", booking_group_id: null,
    paid_at: "2027-01-02T12:00:00Z", created_at: "2027-01-02T12:00:00Z", arrival_time: null, breakfast_time: null, breakfast_date: null,
    breakfast_daily: null, breakfast_daily_asked_at: null, breakfast_daily_time: null, dietary_needs: null, ...over,
  };
}

export function reset(...bookings: Row[]) {
  db.tables = { hotels: [{ ...HOTEL }], bookings };
  meta.sent = [];
  meta.answer = null;
  process.env.LIFECYCLE_CRON_ENABLED = "true";
  process.env.CRON_SECRET = "s";
}
