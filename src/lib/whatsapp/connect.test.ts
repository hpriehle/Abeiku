import { describe, it, expect, vi } from "vitest";
import { connectWhatsApp, COEXISTENCE_FINISH, type ConnectDeps, type ConnectInput } from "./connect";

const TOKEN = "EAAtest-token";
const base: ConnectInput = { code: "c0de", wabaId: "waba1", phoneNumberId: "pn1", businessId: "biz1" };

// graphNumber: what Graph reports for pn1; "fail" makes the lookup throw.
function deps(graphNumber: object | "fail", o: { missing?: string[]; saveErrors?: (string | null)[] } = {}) {
  const saveErrors = [...(o.saveErrors ?? [])];
  return {
    hasHotelColumns: vi.fn(async (columns: string[]) => !columns.some((c) => o.missing?.includes(c))),
    exchangeCode: vi.fn(async () => TOKEN),
    graph: vi.fn(async (path: string) => {
      if (path.endsWith("/phone_numbers")) {
        if (graphNumber === "fail") throw new Error("lookup down");
        return { data: [{ id: "pn1", display_phone_number: "+233 59 000 0000", ...graphNumber }] };
      }
      return {};
    }) as unknown as ConnectDeps["graph"] & ReturnType<typeof vi.fn>,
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
    expect(out).toEqual({ status: 200, body: { ok: true, coexistence: true } });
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
    expect(out).toEqual({ status: 200, body: { ok: true, coexistence: false } });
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
