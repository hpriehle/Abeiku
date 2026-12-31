import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WhatsAppMessage } from "./types";

const opsAlert = vi.fn(async (..._a: unknown[]) => "sent");
vi.mock("@/lib/ops/alerts", () => ({ opsAlert: (...a: unknown[]) => opsAlert(...a) }));

// One fake chat_messages table: records the filters, answers with `answer`.
const db = vi.hoisted(() => ({ calls: [] as unknown[][], answer: { data: null as { created_at: string } | null, error: null as Error | null } }));
vi.mock("@/lib/supabase/client", () => {
  const chain: Record<string, unknown> = { maybeSingle: async () => db.answer };
  for (const m of ["from", "select", "eq", "neq", "order", "limit"]) chain[m] = (...a: unknown[]) => (db.calls.push([m, ...a]), chain);
  return { supabase: chain };
});

const { startsNewChat, hubSite, firstLine, sendInboxAlert, lastMessageAt } = await import("./inbox-alert");

const msg = (over: object = {}) =>
  ({ from: "233200000001", id: "wamid.1", timestamp: "1", type: "text", text: { body: "Hello\nA room for Friday?" }, ...over }) as unknown as WhatsAppMessage;
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>>(async () => ({ ok: true, status: 200 }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("HUB_INGEST_TOKEN", "hub-token");
  vi.stubEnv("HUB_LEAD_SITES", "aracuya=aracuya");
  vi.stubEnv("HUB_LEAD_URL", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("startsNewChat", () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  it("no earlier message: new chat", () => {
    expect(startsNewChat(null, now)).toBe(true);
    expect(startsNewChat(undefined, now)).toBe(true);
  });
  it("a message a minute ago, or 23 h 59 min ago: not new", () => {
    expect(startsNewChat("2026-12-26T11:59:00Z", now)).toBe(false);
    expect(startsNewChat("2026-12-25T12:01:00Z", now)).toBe(false);
  });
  it("24 h or more of silence: new again", () => {
    expect(startsNewChat("2026-12-25T12:00:00Z", now)).toBe(true);
    expect(startsNewChat("2026-12-25T11:00:00Z", now)).toBe(true);
  });
});

describe("lastMessageAt", () => {
  it("the chat's newest message that is not a reaction or automatic; null when there is none; throws on a database error", async () => {
    db.calls.length = 0;
    db.answer = { data: { created_at: "2026-12-25T10:00:00Z" }, error: null };
    expect(await lastMessageAt("h1", "c1")).toBe("2026-12-25T10:00:00Z");
    expect(db.calls).toEqual(
      expect.arrayContaining([["from", "chat_messages"], ["eq", "hotel_id", "h1"], ["eq", "conversation_id", "c1"], ["neq", "message_type", "reaction"], ["neq", "sender_type", "bot"], ["order", "created_at", { ascending: false }]]),
    );
    db.answer = { data: null, error: null };
    expect(await lastMessageAt("h1", "c1")).toBeNull();
    db.answer = { data: null, error: new Error("db down") };
    await expect(lastMessageAt("h1", "c1")).rejects.toThrow("db down");
  });
});

describe("hubSite", () => {
  it("only the hotels in the map, and only with a token", () => {
    const env = { HUB_INGEST_TOKEN: "t", HUB_LEAD_SITES: "aracuya=aracuya" } as unknown as NodeJS.ProcessEnv;
    expect(hubSite("aracuya", env)).toBe("aracuya");
    expect(hubSite("other-hotel", env)).toBeUndefined();
    expect(hubSite("aracuya", { ...env, HUB_INGEST_TOKEN: "" })).toBeUndefined();
    expect(hubSite("aracuya", { ...env, HUB_LEAD_SITES: undefined })).toBeUndefined();
    expect(hubSite("", { ...env, HUB_LEAD_SITES: "=aracuya" })).toBeUndefined();
  });
});

describe("firstLine", () => {
  it("first line of the text, at most 200 characters", () => {
    expect(firstLine(msg())).toBe("Hello");
    expect(firstLine(msg({ text: { body: "\n  \nSecond\nThird" } }))).toBe("Second");
    expect(firstLine(msg({ text: { body: "x".repeat(500) } }))).toHaveLength(200);
  });
  it("a plain word for a photo, voice note and the rest", () => {
    expect(firstLine(msg({ type: "image", text: undefined, image: { id: "1" } }))).toBe("Photo");
    expect(firstLine(msg({ type: "image", text: undefined, image: { caption: "Our room?" } }))).toBe("Our room?");
    expect(firstLine(msg({ type: "audio", text: undefined }))).toBe("Voice note");
    expect(firstLine(msg({ type: "location", text: undefined }))).toBe("Location");
    expect(firstLine(msg({ type: "unsupported", text: undefined }))).toBe("Message");
  });
});

describe("sendInboxAlert", () => {
  it("messages arriving at the same instant share one alert id", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("HUB_INGEST_TOKEN", "t");
    vi.stubEnv("HUB_LEAD_SITES", "aracuya=aracuya");
    await sendInboxAlert("aracuya", msg(), "233200000001", "Ama", "first");
    await sendInboxAlert("aracuya", { ...msg(), id: "wamid.other" }, "233200000001", "Ama", "first");
    const ids = (fetchSpy.mock.calls as unknown as [string, { body: string }][]).map((c) => JSON.parse(c[1].body).external_id);
    expect(ids).toEqual(["wa-233200000001-first", "wa-233200000001-first"]);
  });

  it("sends name, number and first line to the hub, keyed by the WhatsApp message id", async () => {
    await sendInboxAlert("aracuya", msg(), "233200000001", "Ama");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://hub.clntacq.com/api/ingest/lead");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer hub-token");
    expect(JSON.parse(init.body as string)).toEqual({
      site: "aracuya",
      external_id: "wamid.1",
      name: "Ama",
      phone: "+233200000001",
      message: "New WhatsApp message\n\nHello",
      page: "WhatsApp",
      is_test: false,
    });
    expect(opsAlert).not.toHaveBeenCalled();
  });

  it("no name: WhatsApp guest; HUB_LEAD_URL overrides the address", async () => {
    vi.stubEnv("HUB_LEAD_URL", "http://127.0.0.1:1/lead");
    await sendInboxAlert("aracuya", msg(), "233200000001");
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:1/lead");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).name).toBe("WhatsApp guest");
  });

  it("nothing for another hotel, or with the env unset", async () => {
    await sendInboxAlert("other-hotel", msg(), "233200000001", "Ama");
    vi.stubEnv("HUB_INGEST_TOKEN", "");
    await sendInboxAlert("aracuya", msg(), "233200000001", "Ama");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(opsAlert).not.toHaveBeenCalled();
  });

  it("hub answers 500 or does not answer: one try, an ops alert without guest data or token, no throw", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    await sendInboxAlert("aracuya", msg(), "233200000001", "Ama");
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }));
    await sendInboxAlert("aracuya", msg(), "233200000001", "Ama");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(opsAlert.mock.calls.map((c) => c[2])).toEqual(["Error: hub 500", "TimeoutError: The operation was aborted due to timeout"]);
    expect(JSON.stringify(opsAlert.mock.calls)).not.toMatch(/Ama|233200000001|Hello|hub-token/);
  });
});
