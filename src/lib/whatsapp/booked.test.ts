import { describe, expect, it, vi } from "vitest";
import { bookedConfig, bookingRef, buildBooked, sendBooked, type BookedPayload } from "./booked";

const thread = { conversationId: "c1", phone: "233200000000", guestName: "Test Guest", siteRef: "meta-siteboard-rounds" };
const form = { check_in: "2027-01-08", check_out: "2027-01-10", room: "2 Rooms", guests: "3", amount: "2700", currency: "GHS" };
const config = { url: "https://site.test/api/whatsapp-booked", secret: "s3cret" };
const payloadOf = (f: Record<string, unknown> = form) => (buildBooked(f, thread, new Date("2026-12-23T10:00:00Z")) as { payload: BookedPayload }).payload;
const held = { room: "2 Rooms", guests: 3, amount: 2700, currency: "GHS" };
const stay = { check_in: "2027-01-08", check_out: "2027-01-10" };
/** The site: with a 2xx it answers the booking as it holds it. */
const answer = (status: number, booking: object | null = held) =>
  vi.fn(async () => new Response(JSON.stringify(status < 300 && booking ? { ok: true, booking } : {}), { status })) as unknown as typeof fetch;

describe("bookedConfig", () => {
  it("is off until both the URL and the secret are set", () => {
    expect(bookedConfig({})).toBeNull();
    expect(bookedConfig({ ARACUYA_BOOKED_URL: config.url })).toBeNull();
    expect(bookedConfig({ ARACUYA_BOOKED_URL: config.url, ARACUYA_BOOKED_SECRET: " s3cret " })).toEqual(config);
  });
});

describe("buildBooked", () => {
  it("builds the body of the contract", () => {
    expect(payloadOf()).toEqual({
      booking_ref: bookingRef("c1", "2027-01-08", "2027-01-10"),
      guest_name: "Test Guest",
      phone: "+233200000000",
      check_in: "2027-01-08",
      check_out: "2027-01-10",
      room: "2 Rooms",
      guests: 3,
      amount: 2700,
      currency: "GHS",
      site_ref: "meta-siteboard-rounds",
      booked_at: "2026-12-23T10:00:00.000Z",
    });
    const direct = buildBooked(form, { conversationId: "c2", phone: "233200000000" }) as { payload: BookedPayload };
    expect(direct.payload).toMatchObject({ guest_name: "WhatsApp guest", site_ref: null });
  });

  it("requires an amount and refuses bad input", () => {
    for (const bad of [
      { amount: "" },
      { amount: undefined },
      { amount: "0" },
      { amount: "abc" },
      { check_out: "2027-01-08" },
      { check_in: "2027-02-31" },
      { room: "Penthouse" },
      { guests: "0" },
      { currency: "BTC" },
      { currency: "USD" }, // cedis only for now
    ]) {
      expect(buildBooked({ ...form, ...bad }, thread), JSON.stringify(bad)).toHaveProperty("error");
    }
  });

  it("gives a retry the same booking ref, and other dates or threads another", () => {
    expect(payloadOf().booking_ref).toMatch(/^WA-[0-9A-F]{10}$/);
    expect(payloadOf({ ...form, amount: "2800" }).booking_ref).toBe(payloadOf().booking_ref);
    expect(payloadOf({ ...form, check_out: "2027-01-11" }).booking_ref).not.toBe(payloadOf().booking_ref);
    expect(bookingRef("c2", "2027-01-08", "2027-01-10")).not.toBe(payloadOf().booking_ref);
  });
});

describe("sendBooked", () => {
  it("POSTs once with the Bearer secret and the body", async () => {
    const fetchImpl = answer(200);
    expect(await sendBooked(payloadOf(), config, fetchImpl)).toEqual({ status: "booked", booking: { ...stay, ...held }, same: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0];
    expect(url).toBe(config.url);
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer s3cret");
    expect(JSON.parse(init?.body as string)).toEqual(payloadOf());
  });

  it("shows what the site holds, not what was typed, when the ref was already booked with other values", async () => {
    // Same thread and dates (same ref), but the manager now typed 9999 / Entire House.
    const again = payloadOf({ ...form, amount: "9999", room: "Entire House" });
    expect(again.booking_ref).toBe(payloadOf().booking_ref);
    expect(await sendBooked(again, config, answer(200))).toEqual({ status: "booked", booking: { ...stay, ...held }, same: false });
  });

  it("does not call it booked when the site's 2xx doesn't say what it holds", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sendBooked(payloadOf(), config, answer(200, null))).toEqual({ status: "failed" });
    expect(await sendBooked(payloadOf(), config, answer(200, { room: "2 Rooms" }))).toEqual({ status: "failed" });
  });

  it("reports dates already taken on 409", async () => {
    expect(await sendBooked(payloadOf(), config, answer(409))).toEqual({ status: "taken" });
  });

  it("fails without throwing or retrying by itself; the manager's retry sends the same ref", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await sendBooked(payloadOf(), config, down)).toEqual({ status: "failed" });
    expect(down).toHaveBeenCalledTimes(1);
    expect(await sendBooked(payloadOf(), config, answer(500))).toEqual({ status: "failed" });
    expect(await sendBooked(payloadOf(), config, answer(401))).toEqual({ status: "failed" });

    // Retry after the failure: a new request, the same booking_ref.
    const up = answer(200);
    expect(await sendBooked(payloadOf(), config, up)).toMatchObject({ status: "booked", same: true });
    const sent = (f: typeof fetch) => JSON.parse(vi.mocked(f).mock.calls[0][1]?.body as string).booking_ref;
    expect(sent(up)).toBe(sent(down));
  });
});
