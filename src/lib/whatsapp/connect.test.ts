import { describe, it, expect, vi } from "vitest";
import { connectWhatsApp, COEXISTENCE_FINISH, type ConnectDeps, type ConnectInput, type CurrentNumber } from "./connect";

const TOKEN = "EAAtest-token";
const base: ConnectInput = { code: "c0de", wabaId: "waba1", phoneNumberId: "pn1", businessId: "biz1" };

interface Options {
  missing?: string[];
  saveErrors?: (string | null)[];
  current?: CurrentNumber;
  /** Other numbers on the same WhatsApp Business Account. */
  alsoOnWaba?: object[];
  otherHotel?: boolean;
  failPath?: string;
}

// graphNumber: what Graph reports for pn1; "fail" makes the lookup throw.
function deps(graphNumber: object | "fail", o: Options = {}) {
  const saveErrors = [...(o.saveErrors ?? [])];
  return {
    hasHotelColumns: vi.fn(async (columns: string[]) => !columns.some((c) => o.missing?.includes(c))),
    exchangeCode: vi.fn(async () => TOKEN),
    graph: vi.fn(async (path: string) => {
      if (path.endsWith("/phone_numbers")) {
        if (graphNumber === "fail") throw new Error("lookup down");
        return { data: [{ id: "pn1", display_phone_number: "+233 59 000 0000", ...graphNumber }, ...(o.alsoOnWaba ?? [])] };
      }
      if (o.failPath && path.endsWith(o.failPath)) throw new Error("refused by Meta");
      return {};
    }) as unknown as ConnectDeps["graph"] & ReturnType<typeof vi.fn>,
    currentNumber: vi.fn(async () => o.current ?? null),
    usedByAnotherHotel: vi.fn(async (...[]: [string, string?]) => o.otherHotel ?? false),
    saveHotel: vi.fn(async (...[]: [Record<string, unknown>]) => saveErrors.shift() ?? null),
  };
}

const paths = (d: ReturnType<typeof deps>) => d.graph.mock.calls.map((c) => c[0] as string);

function expectStopped(d: ReturnType<typeof deps>, out: { status: number; body: Record<string, unknown> }) {
  expect(out.status).toBe(409);
  expect(out.body.error).toMatch(/nothing was changed on your phone/);
  expect(out.body.error).toMatch(/existing WhatsApp Business app number.*QR code/);
  expect(paths(d)).toEqual(["waba1/phone_numbers"]); // no subscribe, register or sync
  expect(d.saveHotel).not.toHaveBeenCalled();
}

describe("WhatsApp connect guard", () => {
  it("coexistence connects with no /register and saves whatsapp_display_phone", async () => {
    const d = deps({ is_on_biz_app: true, platform_type: "CLOUD_API" });
    // The Business app finish event carries only waba_id: no phone id, no flag.
    const out = await connectWhatsApp(d, { code: "c0de", wabaId: "waba1", finishEvent: COEXISTENCE_FINISH });
    expect(out).toEqual({
      status: 200,
      body: { ok: true, coexistence: true, displayPhone: "+233 59 000 0000", sameNumber: false },
    });
    expect(paths(d)).toEqual(["waba1/phone_numbers", "waba1/subscribed_apps", "pn1/smb_app_data", "pn1/smb_app_data"]);
    expect(d.saveHotel).toHaveBeenCalledTimes(1);
    expect(d.saveHotel.mock.calls[0][0]).toMatchObject({
      whatsapp_access_token: TOKEN,
      whatsapp_phone_number_id: "pn1",
      whatsapp_waba_id: "waba1",
      whatsapp_display_phone: "+233 59 000 0000",
      whatsapp_is_on_biz_app: true,
    });
  });

  it("missing flag stops", async () => {
    const d = deps({ is_on_biz_app: false });
    expectStopped(d, await connectWhatsApp(d, { ...base, finishEvent: "FINISH" }));
  });

  it("false flag without the explicit new-number choice stops", async () => {
    const d = deps({ is_on_biz_app: false });
    expectStopped(d, await connectWhatsApp(d, { ...base, finishEvent: "FINISH", isOnBizApp: false }));
  });

  it("false flag but Graph says on app stops, even with new number ticked", async () => {
    const d = deps({ is_on_biz_app: true, platform_type: "CLOUD_API" });
    const out = await connectWhatsApp(d, { ...base, finishEvent: "FINISH", isOnBizApp: false, newNumber: true });
    expectStopped(d, out);
    expect(out.body.error).toMatch(/without the QR code step/);
  });

  it("failed Graph lookup stops, even with new number ticked", async () => {
    const d = deps("fail");
    expectStopped(d, await connectWhatsApp(d, { ...base, finishEvent: "FINISH", isOnBizApp: false, newNumber: true }));
  });

  it("explicit new number registers", async () => {
    const d = deps({ is_on_biz_app: false, platform_type: "NOT_APPLICABLE" });
    const out = await connectWhatsApp(d, { ...base, finishEvent: "FINISH", newNumber: true });
    expect(out).toMatchObject({ status: 200, body: { ok: true, coexistence: false, sameNumber: false } });
    expect(paths(d)).toEqual(["waba1/phone_numbers", "waba1/subscribed_apps", "pn1/register"]);
    expect(d.saveHotel.mock.calls[0][0]).toMatchObject({
      whatsapp_is_on_biz_app: false,
      whatsapp_registration_pin: expect.stringMatching(/^\d{6}$/),
    });
  });

  it("missing column stops before the code is exchanged", async () => {
    const d = deps({ is_on_biz_app: true }, { missing: ["whatsapp_display_phone"] });
    const out = await connectWhatsApp(d, { ...base, finishEvent: COEXISTENCE_FINISH });
    expect(out.status).toBe(503);
    expect(d.exchangeCode).not.toHaveBeenCalled();
    expect(d.graph).not.toHaveBeenCalled();
    expect(d.saveHotel).not.toHaveBeenCalled();
  });

  it("retries a failed save once", async () => {
    const d = deps({ is_on_biz_app: true }, { saveErrors: ["timeout"] });
    const out = await connectWhatsApp(d, { ...base, finishEvent: COEXISTENCE_FINISH });
    expect(out.status).toBe(200);
    expect(d.saveHotel).toHaveBeenCalledTimes(2);
  });

  it("reports a save that fails twice, with no token in the response or logs, and starts no sync", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const d = deps({ is_on_biz_app: true }, { saveErrors: ["timeout", "timeout"] });
    const out = await connectWhatsApp(d, { ...base, finishEvent: COEXISTENCE_FINISH });
    expect(out.status).toBe(500);
    expect(out.body.error).toMatch(/could not save it after two tries/);
    expect(JSON.stringify([out, logged.mock.calls])).not.toContain(TOKEN);
    expect(paths(d)).not.toContain("pn1/smb_app_data");
    logged.mockRestore();
  });
});

describe("Connect a different number (hotel already connected)", () => {
  const current: CurrentNumber = { phoneNumberId: "old1", displayPhone: "+233 59 795 7528" };
  const onApp = { is_on_biz_app: true, platform_type: "CLOUD_API" };
  const oldOnWaba = { id: "old1", display_phone_number: "+233 59 795 7528", ...onApp };
  const appFlow: ConnectInput = { code: "c0de", wabaId: "waba1", businessId: "biz1", finishEvent: COEXISTENCE_FINISH };

  it("replaces everything in one save, clears the old pin, and never touches the old number at Meta", async () => {
    const d = deps(onApp, { current });
    const out = await connectWhatsApp(d, appFlow);
    expect(out).toMatchObject({ status: 200, body: { displayPhone: "+233 59 000 0000", sameNumber: false } });
    expect(d.saveHotel).toHaveBeenCalledTimes(1);
    expect(d.saveHotel.mock.calls[0][0]).toEqual({
      whatsapp_access_token: TOKEN,
      whatsapp_phone_number_id: "pn1",
      whatsapp_waba_id: "waba1",
      whatsapp_display_phone: "+233 59 000 0000",
      whatsapp_is_on_biz_app: true,
      whatsapp_business_id: "biz1",
      whatsapp_registration_pin: null,
      updated_at: expect.any(String),
    });
    expect(paths(d)).toEqual(["waba1/phone_numbers", "waba1/subscribed_apps", "pn1/smb_app_data", "pn1/smb_app_data"]);
    expect(d.graph.mock.calls.every((c) => c[2]?.method !== "DELETE")).toBe(true);
  });

  it("old and new number on the same WhatsApp Business Account: picks the new one", async () => {
    const d = deps(onApp, { current, alsoOnWaba: [oldOnWaba] });
    await connectWhatsApp(d, appFlow);
    expect(d.saveHotel.mock.calls[0][0]).toMatchObject({ whatsapp_phone_number_id: "pn1" });
  });

  it("two possible new numbers: stops instead of guessing", async () => {
    const d = deps(onApp, { current, alsoOnWaba: [oldOnWaba, { id: "pn2", ...onApp }] });
    expectStopped(d, await connectWhatsApp(d, appFlow));
  });

  it.each([{ is_on_biz_app: false }, {}, onApp])("never registers, whatever the browser sends (Graph: %j)", async (graph) => {
    const d = deps(graph, { current });
    const out = await connectWhatsApp(d, { ...base, finishEvent: "FINISH", isOnBizApp: false, newNumber: true });
    expectStopped(d, out);
    expect(out.body.error).toMatch(/^The new number was not connected.*Press Continue again/);
    expect(out.body.error).not.toMatch(/tick/);
  });

  it("failed lookup leaves the row alone", async () => {
    const d = deps("fail", { current });
    expectStopped(d, await connectWhatsApp(d, appFlow));
  });

  it("failed code exchange leaves the row alone", async () => {
    const d = deps(onApp, { current });
    d.exchangeCode.mockResolvedValueOnce(null as unknown as string);
    const out = await connectWhatsApp(d, appFlow);
    expect(out.status).toBe(502);
    expect(out.body.error).toMatch(/Press Continue again/);
    expect(d.graph).not.toHaveBeenCalled();
    expect(d.saveHotel).not.toHaveBeenCalled();
  });

  it("failed subscribe leaves the row alone: the new number would get no messages", async () => {
    const d = deps(onApp, { current, failPath: "/subscribed_apps" });
    const out = await connectWhatsApp(d, appFlow);
    expect(out.status).toBe(502);
    expect(out.body.error).toMatch(/Press Continue again/);
    expect(d.saveHotel).not.toHaveBeenCalled();
  });

  it("failed save: says so and starts no sync", async () => {
    const d = deps(onApp, { current, saveErrors: ["down", "down"] });
    const out = await connectWhatsApp(d, appFlow);
    expect(out.status).toBe(500);
    expect(out.body.error).toMatch(/so the new number is not connected here yet.*Press Continue again/);
    expect(paths(d)).not.toContain("pn1/smb_app_data");
  });

  it("an extra column missing stops before Meta: a partial save would keep the old number's flags", async () => {
    const d = deps(onApp, { current, missing: ["whatsapp_registration_pin"] });
    expect((await connectWhatsApp(d, appFlow)).status).toBe(503);
    expect(d.exchangeCode).not.toHaveBeenCalled();
  });

  it("current number can't be read: nothing is sent to Meta", async () => {
    const d = deps(onApp);
    d.currentNumber.mockRejectedValueOnce(new Error("db down"));
    await expect(connectWhatsApp(d, appFlow)).rejects.toThrow("db down");
    expect(d.exchangeCode).not.toHaveBeenCalled();
  });

  it.each([
    ["with the QR step", { finishEvent: COEXISTENCE_FINISH }, onApp, true],
    ["without it, number not on the app", { finishEvent: "FINISH", newNumber: true }, { is_on_biz_app: false }, false],
  ])("same number, %s: refreshes the token, keeps its pin, no /register", async (_name, input, graph, biz) => {
    const d = deps(graph, { current: { phoneNumberId: "pn1", displayPhone: "+233 59 000 0000" } });
    const out = await connectWhatsApp(d, { ...base, ...input });
    expect(out).toMatchObject({ status: 200, body: { sameNumber: true } });
    expect(d.saveHotel.mock.calls[0][0]).toMatchObject({ whatsapp_access_token: TOKEN, whatsapp_is_on_biz_app: biz });
    expect(d.saveHotel.mock.calls[0][0]).not.toHaveProperty("whatsapp_registration_pin");
    expect(paths(d)).not.toContain("pn1/register");
  });

  it("same phone number under a new Meta id is still the same number", async () => {
    const d = deps(onApp, { current: { phoneNumberId: "old1", displayPhone: "+233590000000" } });
    expect((await connectWhatsApp(d, appFlow)).body.sameNumber).toBe(true);
  });

  it.each([undefined, current])("number of another hotel is refused before anything changes (current: %j)", async (cur) => {
    const d = deps(onApp, { current: cur, otherHotel: true });
    const out = await connectWhatsApp(d, appFlow);
    expect(out.status).toBe(409);
    expect(out.body.error).toMatch(/already connected to another hotel in Abeiku/);
    expect(d.usedByAnotherHotel).toHaveBeenCalledWith("pn1", "+233 59 000 0000");
    expect(paths(d)).toEqual(["waba1/phone_numbers"]);
    expect(d.saveHotel).not.toHaveBeenCalled();
  });
});
