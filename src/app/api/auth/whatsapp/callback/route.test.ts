import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// The real POST handler end to end; only Meta (global fetch) and the Supabase client are faked.
const db = vi.hoisted(() => ({ updates: [] as Record<string, unknown>[], selectError: null as object | null,
  hotel: {} as Record<string, string | null>, others: [] as object[], ownerFilter: "" }));
vi.mock("@/lib/admin/auth", () => ({ getSession: async () => ({ hotelId: "h1" }) }));
vi.mock("@/lib/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({ limit: async () => ({ error: db.selectError }), single: async () => ({ data: db.hotel, error: null }) }),
        neq: () => ({ or: (filter: string) => ((db.ownerFilter = filter), { limit: async () => ({ data: db.others, error: null }) }) }),
      }),
      update: (values: Record<string, unknown>) => ({ eq: async () => (db.updates.push(values), { error: null }) }),
    }),
  },
}));

const TOKEN = "EAAtest-token";
let metaCalls: string[] = [];

async function post(body: object) {
  const { POST } = await import("./route");
  const res = await POST(
    new NextRequest("http://localhost/api/auth/whatsapp/callback", { method: "POST", body: JSON.stringify(body) }),
  );
  const text = await res.text();
  expect(text).not.toContain(TOKEN);
  return { status: res.status, json: JSON.parse(text) };
}

beforeEach(() => {
  process.env.WHATSAPP_APP_ID = "app";
  process.env.WHATSAPP_APP_SECRET = "secret";
  db.updates = [];
  db.selectError = null;
  db.hotel = { whatsapp_access_token: null, whatsapp_phone_number_id: null, whatsapp_display_phone: null };
  db.others = [];
  metaCalls = [];
  vi.stubGlobal("fetch", async (url: URL | string) => {
    const path = new URL(url).pathname;
    metaCalls.push(path);
    const json = path.endsWith("/oauth/access_token")
      ? { access_token: TOKEN }
      : path.endsWith("/phone_numbers")
        ? { data: [{ id: "pn1", display_phone_number: "+233 59 000 0000", is_on_biz_app: true, platform_type: "CLOUD_API" }] }
        : {};
    return new Response(JSON.stringify(json));
  });
});

describe("POST /api/auth/whatsapp/callback", () => {
  it("2026-12-18 replay: signup finished without the QR step for a Business app number: stops, no /register, nothing saved", async () => {
    const out = await post({ code: "c", wabaId: "waba1", phoneNumberId: "pn1", finishEvent: "FINISH", isOnBizApp: false });
    expect(out.status).toBe(409);
    expect(out.json.error).toMatch(/nothing was changed on your phone.*without the QR code step.*scan the QR code/);
    expect(metaCalls.filter((p) => !p.endsWith("/oauth/access_token") && !p.endsWith("/phone_numbers"))).toEqual([]);
    expect(db.updates).toEqual([]);
  });

  it("Business app flow (QR step done): connects, no /register, saves whatsapp_display_phone", async () => {
    const out = await post({ code: "c", wabaId: "waba1", finishEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" });
    expect(out).toEqual({ status: 200, json: { ok: true, coexistence: true, displayPhone: "+233 59 000 0000", sameNumber: false } });
    expect(metaCalls.some((p) => p.endsWith("/register"))).toBe(false);
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0]).toMatchObject({ whatsapp_phone_number_id: "pn1", whatsapp_display_phone: "+233 59 000 0000" });
  });

  it("missing hotels column: stops before any call to Meta", async () => {
    db.selectError = { code: "42703", message: "column hotels.whatsapp_display_phone does not exist" };
    const out = await post({ code: "c", wabaId: "waba1", finishEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" });
    expect(out.status).toBe(503);
    expect(metaCalls).toEqual([]);
  });

  describe("hotel already connected to +233 59 795 7528", () => {
    beforeEach(() => {
      db.hotel = { whatsapp_access_token: "old-token", whatsapp_phone_number_id: "old1", whatsapp_display_phone: "+233 59 795 7528" };
    });

    it("switches in one update", async () => {
      const out = await post({ code: "c", wabaId: "waba1", finishEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" });
      expect(out.json).toMatchObject({ ok: true, displayPhone: "+233 59 000 0000", sameNumber: false });
      expect(db.updates).toHaveLength(1);
      expect(db.updates[0]).toMatchObject({ whatsapp_phone_number_id: "pn1", whatsapp_registration_pin: null });
    });

    it("refuses /register even when the browser says new number", async () => {
      const out = await post({ code: "c", wabaId: "waba1", phoneNumberId: "pn1", finishEvent: "FINISH", newNumber: true });
      expect(out.status).toBe(409);
      expect(metaCalls.some((p) => p.endsWith("/register"))).toBe(false);
      expect(db.updates).toEqual([]);
    });

    it("refuses another hotel's number, matched by Meta id or phone number", async () => {
      db.others = [{ id: "h2" }];
      const out = await post({ code: "c", wabaId: "waba1", finishEvent: "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" });
      expect(out.status).toBe(409);
      expect(db.ownerFilter).toBe('whatsapp_phone_number_id.eq."pn1",whatsapp_display_phone.eq."+233 59 000 0000"');
      expect(db.updates).toEqual([]);
    });
  });
});
