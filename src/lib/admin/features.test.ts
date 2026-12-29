import { describe, expect, it, vi } from "vitest";

const getHotelById = vi.fn();
vi.mock("@/lib/db", () => ({ getHotelById: (...a: unknown[]) => getHotelById(...a) }));
vi.mock("@/lib/admin/auth", () => ({ getSession: async () => null }));

const { adminFeatures, loadAdminFeatures, whatsappConnected } = await import("./features");

const connected = { whatsapp_access_token: "t", whatsapp_phone_number_id: "123" };

describe("adminFeatures (L3)", () => {
  it("a new hotel without WhatsApp sees neither Communication, Simulator nor bot screens", () => {
    expect(adminFeatures({ slug: "new-lodge" }, "admin")).toEqual({ communication: false, simulator: false, botScreens: false });
  });

  it("a hotel with its own WhatsApp connected sees Communication, not Simulator or bot screens", () => {
    expect(adminFeatures({ slug: "new-lodge", ...connected }, "admin")).toEqual({ communication: true, simulator: false, botScreens: false });
  });

  it("a token without a phone number id is not connected", () => {
    expect(whatsappConnected({ whatsapp_access_token: "t", whatsapp_phone_number_id: null })).toBe(false);
  });

  it("exempt hotels (aracuya, test-hotel) see Communication without their own WhatsApp; no bot screens with the bot off", () => {
    for (const slug of ["aracuya", "test-hotel"]) {
      expect(adminFeatures({ slug }, "admin")).toEqual({ communication: true, simulator: false, botScreens: false });
    }
  });

  it("with the bot on, bot screens show; Simulator also needs an exempt hotel or a platform admin", () => {
    const bot = { whatsapp_booking_bot_enabled: true };
    expect(adminFeatures({ slug: "aracuya", ...bot }, "admin")).toEqual({ communication: true, simulator: true, botScreens: true });
    expect(adminFeatures({ slug: "new-lodge", ...bot }, "admin")).toEqual({ communication: false, simulator: false, botScreens: true });
    expect(adminFeatures({ slug: "new-lodge", ...bot }, "platform_admin")).toEqual({ communication: false, simulator: true, botScreens: true });
  });

  it("a platform admin gets no more than the hotel while the bot is off", () => {
    expect(adminFeatures({ slug: "new-lodge" }, "platform_admin")).toEqual({ communication: false, simulator: false, botScreens: false });
  });

  it("loadAdminFeatures never throws: a DB error hides hotel features", async () => {
    getHotelById.mockRejectedValueOnce(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await loadAdminFeatures({ hotelId: "h1", role: "admin" })).toEqual({ communication: false, simulator: false, botScreens: false });
  });

  it("loadAdminFeatures reads the hotel", async () => {
    getHotelById.mockResolvedValueOnce({ slug: "x", ...connected });
    expect((await loadAdminFeatures({ hotelId: "h1", role: "admin" })).communication).toBe(true);
    expect(getHotelById).toHaveBeenLastCalledWith("h1");
  });
});
