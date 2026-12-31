import { describe, it, expect, vi } from "vitest";
import type { Hotel } from "@/lib/db";
import { processInbound as run, isBookingBotEnabled, inboundPreview, type InboundDeps } from "./inbound";
import type { Conversation, WhatsAppMessage } from "./types";

// People and stays have their own tests (src/lib/guest-requests); here nobody replied and nobody is booked.
vi.mock("@/lib/guest-requests", () => ({
  answerFeedback: async () => false,
  answerBooked: async () => false,
  asksText: () => "",
  botIsQuiet: async () => false,
  markNeedsPerson: async () => {},
  needsNoAnswer: () => false,
  paidStay: async () => null,
  requestForManager: async () => {},
}));
const processInbound = (d: InboundDeps, hotel: Pick<Hotel, "id" | "whatsapp_booking_bot_enabled">, m: WhatsAppMessage, phone: string, name?: string) =>
  run(d, hotel as Hotel, m, phone, name);

const msg: WhatsAppMessage = { from: "233200000000", id: "wamid.1", timestamp: "1", type: "text", text: { body: "Do you have a room on Friday?" } };

function deps(existing: Partial<Conversation> | null = null) {
  const conv = { id: "c1", phone: msg.from, guest_state: "lead", step: "idle", guest_name: null, ...existing } as Conversation;
  return {
    determineGuestState: vi.fn(async () => "lead" as const),
    getConversation: vi.fn(async () => (existing ? conv : null)),
    upsertConversation: vi.fn(async () => conv),
    recordMessage: vi.fn(async () => true),
    handleMessage: vi.fn(async () => {}),
    markAsRead: vi.fn(async () => ({})),
  } satisfies InboundDeps;
}

describe("WhatsApp booking bot switch (F2 item 3)", () => {
  it("is off unless explicitly true", () => {
    expect(isBookingBotEnabled({ whatsapp_booking_bot_enabled: undefined })).toBe(false);
    expect(isBookingBotEnabled({ whatsapp_booking_bot_enabled: null })).toBe(false);
    expect(isBookingBotEnabled({ whatsapp_booking_bot_enabled: false })).toBe(false);
    expect(isBookingBotEnabled(null)).toBe(false);
    expect(isBookingBotEnabled({ whatsapp_booking_bot_enabled: true })).toBe(true);
  });

  it("bot off (default): stores the message for the inbox, never runs the bot or replies", async () => {
    const d = deps();
    const out = await processInbound(d, { id: "h1" }, msg, msg.from, "Ama");
    expect(out).toBe("stored");
    expect(d.handleMessage).not.toHaveBeenCalled(); // no booking, no "Booking Confirmed"
    expect(d.markAsRead).not.toHaveBeenCalled(); // no read receipt until a person reads it
    expect(d.upsertConversation).toHaveBeenCalledWith("h1", msg.from, { guest_state: "lead", step: "idle", guest_name: "Ama" });
    expect(d.recordMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        hotelId: "h1",
        conversationId: "c1",
        direction: "inbound",
        senderType: "guest",
        body: "Do you have a room on Friday?",
        waMessageId: "wamid.1",
      })
    );
  });

  it("bot off: existing conversation is reused and the name filled in", async () => {
    const d = deps({ guest_name: null });
    await processInbound(d, { id: "h1", whatsapp_booking_bot_enabled: false }, msg, msg.from, "Ama");
    expect(d.upsertConversation).toHaveBeenCalledWith("h1", msg.from, { guest_state: "lead", guest_name: "Ama" });
    expect(d.handleMessage).not.toHaveBeenCalled();
  });

  it("bot on: stores the message, then hands it to the booking flow", async () => {
    const d = deps({});
    const out = await processInbound(d, { id: "h1", whatsapp_booking_bot_enabled: true }, msg, msg.from, "Ama");
    expect(out).toBe("bot");
    expect(d.handleMessage).toHaveBeenCalledWith(msg, msg.from, "Ama");
    expect(d.recordMessage).toHaveBeenCalledTimes(1);
    expect(d.recordMessage.mock.invocationCallOrder[0]).toBeLessThan(d.handleMessage.mock.invocationCallOrder[0]);
  });

  it("first message of a chat: onNewChat once, after the message is stored", async () => {
    const order: string[] = [];
    const d = { ...deps(), onNewChat: vi.fn(async () => void order.push("alert")) };
    d.recordMessage.mockImplementation(async () => (order.push("stored"), true));
    await processInbound(d, { id: "h1" }, msg, msg.from, "Ama");
    expect(order).toEqual(["stored", "alert"]);
    expect(d.onNewChat).toHaveBeenCalledWith(msg, msg.from, "Ama", "first");
  });

  it("onNewChat: not inside 24 h of the last message, again after 25 h; the stored name is used", async () => {
    const ago = (h: number) => ({ guest_name: "Kofi", last_message_at: new Date(Date.now() - h * 3600_000).toISOString() }) as Partial<Conversation>;
    const recent = { ...deps(ago(1 / 60)), onNewChat: vi.fn(async () => {}) };
    await processInbound(recent, { id: "h1" }, msg, msg.from);
    expect(recent.recordMessage).toHaveBeenCalled();
    expect(recent.onNewChat).not.toHaveBeenCalled();

    const old = { ...deps(ago(25)), onNewChat: vi.fn(async () => {}) };
    await processInbound(old, { id: "h1" }, msg, msg.from);
    expect(old.onNewChat).toHaveBeenCalledWith(msg, msg.from, "Kofi", expect.any(String));
  });

  it("the 24 h check uses the time from before the new message is recorded", async () => {
    const conv = { guest_name: "Kofi", last_message_at: new Date(Date.now() - 25 * 3600_000).toISOString() };
    const d = { ...deps(conv as Partial<Conversation>), onNewChat: vi.fn(async () => {}) };
    // What the real recordMessage does: move last_message_at to now.
    const live = await d.getConversation();
    d.recordMessage.mockImplementation(async () => (((live as unknown as typeof conv).last_message_at = new Date().toISOString()), true));
    await processInbound(d, { id: "h1" }, msg, msg.from);
    expect(d.onNewChat).toHaveBeenCalledTimes(1);
    await processInbound(d, { id: "h1" }, msg, msg.from);
    expect(d.onNewChat).toHaveBeenCalledTimes(1);
  });

  it("a reaction never starts a chat; the lookup that leaves reactions out decides, not last_message_at", async () => {
    const reaction = { ...msg, id: "wamid.r", type: "reaction", text: undefined, reaction: { emoji: "👍" } } as unknown as WhatsAppMessage;
    const first = { ...deps(), onNewChat: vi.fn(async () => {}) };
    await processInbound(first, { id: "h1" }, reaction, msg.from, "Ama");
    expect(first.recordMessage).toHaveBeenCalled();
    expect(first.onNewChat).not.toHaveBeenCalled();

    // A reaction just moved last_message_at, but the last real message is 30 h old.
    const conv = { last_message_at: new Date().toISOString() } as Partial<Conversation>;
    const lastMessageAt = vi.fn(async () => new Date(Date.now() - 30 * 3600_000).toISOString() as string | null);
    const d = { ...deps(conv), onNewChat: vi.fn(async () => {}), lastMessageAt };
    await processInbound(d, { id: "h1" }, msg, msg.from);
    expect(lastMessageAt).toHaveBeenCalledWith("h1", "c1");
    expect(d.onNewChat).toHaveBeenCalledTimes(1);

    // Only reactions so far (lookup finds nothing): the first text is a new chat.
    lastMessageAt.mockResolvedValueOnce(null);
    await processInbound(d, { id: "h1" }, msg, msg.from);
    expect(d.onNewChat).toHaveBeenCalledTimes(2);
  });

  it("lookup fails: the message is still stored and last_message_at decides", async () => {
    const conv = { last_message_at: new Date().toISOString() } as Partial<Conversation>;
    const d = { ...deps(conv), onNewChat: vi.fn(async () => {}), lastMessageAt: vi.fn(async () => Promise.reject(new Error("db down"))) };
    await processInbound(d, { id: "h1" }, msg, msg.from);
    expect(d.recordMessage).toHaveBeenCalled();
    expect(d.onNewChat).not.toHaveBeenCalled();
  });

  it("previews non-text messages", () => {
    expect(inboundPreview({ ...msg, type: "image", text: undefined })).toBe("[image]");
  });
});
