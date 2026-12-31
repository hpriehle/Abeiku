// Decides what happens to an incoming WhatsApp message.
//
// Decision (plan, 2026-11-14): people at the hotel reply to guests; there is no
// booking bot. Abeiku's own booking flow (state-machine.ts) stays in the code
// but only runs for a hotel whose `whatsapp_booking_bot_enabled` is true.
// Every other hotel (the default) just gets the message stored for the inbox:
// no automatic reply, no booking, no "Booking Confirmed", no read receipt.
//
// With the bot on, every message is stored first. Then: a chat where a person replied less than 12 hours
// ago stays quiet; a guest with a paid stay gets the stay module (src/lib/guest-requests); the rest, and
// what that leaves, goes to the booking bot.

import type { Hotel } from "@/lib/db";
import type { Conversation, WhatsAppMessage } from "./types";
import type { LogMessageParams } from "./chat-logger";
import { opsAlert } from "@/lib/ops/alerts";
import { answerBooked, asksText, botIsQuiet, markNeedsPerson, paidStay, requestForManager } from "@/lib/guest-requests";
import { startsNewChat } from "./inbox-alert";
import { BUSINESS_APP_SENDER } from "./hub-sync";

export function isBookingBotEnabled(hotel: Pick<Hotel, "whatsapp_booking_bot_enabled"> | null | undefined): boolean {
  return hotel?.whatsapp_booking_bot_enabled === true;
}

/** BOT_TEST_PHONES ("233…,1703…", digits): while set, the bot answers only these phones, whatever the hotel's switch says. */
export function testPhones(): string[] {
  return (process.env.BOT_TEST_PHONES ?? "").split(",").map((p) => p.replace(/\D/g, "")).filter(Boolean);
}

export function botOnForAll(hotel: Pick<Hotel, "whatsapp_booking_bot_enabled">): boolean {
  return isBookingBotEnabled(hotel) && !testPhones().length;
}

export function botAnswers(hotel: Pick<Hotel, "whatsapp_booking_bot_enabled">, phone: string): boolean {
  return botOnForAll(hotel) || testPhones().includes(phone.replace(/\D/g, ""));
}

/** What the booking bot returns when only a person can take it further. */
export interface NeedsPerson {
  kind: "needs_person";
  /** For staff. */
  reason: string;
  bookingId?: string;
}

/** A thanks, an ok or a reaction: nobody is waiting for an answer. */
function needsNoAnswer(message: WhatsAppMessage): boolean {
  if ((message.type as string) === "reaction") return true;
  const text = message.text?.body;
  if (text === undefined) return false;
  return !text.toLowerCase().replace(/\b(ok|okay|thanks?|thank you|thx|you|so|very|much|great|perfect|noted|alright|cool|nice|bye|good ?night|will do|got it|no problem)\b/g, "").match(/[\p{L}\p{N}?]/u);
}

/** Text shown in the inbox for any kind of incoming (or echoed) message. */
export function inboundPreview(message: WhatsAppMessage): string {
  // Webhook payloads vary by type; read the optional parts loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const m = message as any;
  return (
    m.text?.body ??
    m.interactive?.button_reply?.title ??
    m.interactive?.list_reply?.title ??
    m.button?.text ??
    m.image?.caption ??
    m.video?.caption ??
    m.document?.caption ??
    m.document?.filename ??
    (m.reaction ? `Reacted ${m.reaction.emoji ?? ""}`.trim() : undefined) ??
    (m.type === "template" ? (m.template?.name ? `[template ${m.template.name}]` : "[template]") : undefined) ??
    `[${m.type}]`
  );
}

export interface InboundDeps {
  determineGuestState: (hotelId: string, phone: string) => Promise<Conversation["guest_state"]>;
  getConversation: (hotelId: string, phone: string) => Promise<Conversation | null>;
  upsertConversation: (
    hotelId: string,
    phone: string,
    updates: Partial<Pick<Conversation, "guest_state" | "step" | "context">> & { guest_name?: string }
  ) => Promise<Conversation>;
  recordMessage: (params: LogMessageParams) => Promise<boolean>;
  /** Is this WhatsApp message id stored already? */
  messageStored?: (hotelId: string, waMessageId: string) => Promise<boolean>;
  /** The booking bot. Only called when the hotel has it switched on. */
  handleMessage: (message: WhatsAppMessage, phone: string, name?: string) => Promise<NeedsPerson | void>;
  markAsRead: (messageId: string) => Promise<unknown>;
  /** Time of the chat's last message before this one, reactions left out; null = none. */
  lastMessageAt?: (hotelId: string, conversationId: string) => Promise<string | null>;
  /** First message of a chat, or the first after 24 h of silence. Called after the message is stored; must not throw. */
  onNewChat?: (message: WhatsAppMessage, phone: string, name: string | null | undefined, quietSince: string) => Promise<void>;
}

/** Store an incoming message for the inbox without replying. */
export async function storeInboundOnly(
  deps: InboundDeps,
  hotelId: string,
  message: WhatsAppMessage,
  senderPhone: string,
  senderName?: string
): Promise<boolean> {
  const guestState = await deps.determineGuestState(hotelId, senderPhone);
  let conversation = await deps.getConversation(hotelId, senderPhone);
  // Read here, before recordMessage below stores the new message.
  let newChat = false;
  let quietSince = "first";
  if ((message.type as string) !== "reaction") {
    let lastAt = (conversation as { last_message_at?: string | null } | null)?.last_message_at;
    try {
      // last_message_at also moves for reactions, which must not count: ask the messages themselves.
      if (conversation && deps.lastMessageAt) lastAt = await deps.lastMessageAt(hotelId, conversation.id);
    } catch {
      // Keep last_message_at: a failed lookup must never lose the message.
    }
    newChat = startsNewChat(lastAt);
    quietSince = lastAt ?? "first";
  }
  if (!conversation) {
    conversation = await deps.upsertConversation(hotelId, senderPhone, {
      guest_state: guestState,
      step: "idle",
      guest_name: senderName,
    });
  } else if (conversation.guest_state !== guestState || (senderName && !conversation.guest_name)) {
    conversation = await deps.upsertConversation(hotelId, senderPhone, {
      guest_state: guestState,
      ...(senderName && !conversation.guest_name ? { guest_name: senderName } : {}),
    });
  }

  const stored = await deps.recordMessage({
    hotelId,
    conversationId: conversation.id,
    phone: senderPhone,
    direction: "inbound",
    messageType: message.type,
    body: inboundPreview(message),
    rawPayload: message as unknown as object,
    waMessageId: message.id,
    senderType: "guest",
    senderName,
    guestState,
    step: conversation.step,
  });
  if (newChat) await deps.onNewChat?.(message, senderPhone, senderName ?? conversation.guest_name, quietSince);
  return stored;
}

/** Route one incoming message. It is always stored; "bot" = something automatic answered or handed it to a person. */
export async function processInbound(
  deps: InboundDeps,
  hotel: Hotel,
  message: WhatsAppMessage,
  senderPhone: string,
  senderName?: string
): Promise<"bot" | "stored"> {
  const botOn = botAnswers(hotel, senderPhone);
  // Meta delivers a webhook again when we were slow: never answer or alert twice.
  if (botOn && (await deps.messageStored?.(hotel.id, message.id))) return "stored";
  await storeInboundOnly(deps, hotel.id, message, senderPhone, senderName);

  const chat = botOn ? await deps.getConversation(hotel.id, senderPhone) : null;
  if (!chat || (message.type as string) === "reaction" || (await quiet(hotel.id, chat.id))) {
    if (!needsNoAnswer(message)) await markNeedsPerson(hotel.id, senderPhone, null);
    return "stored";
  }

  try {
    await deps.markAsRead(message.id);
  } catch {
    // Non-critical
  }
  const stay = await paidStay(hotel.id, senderPhone).catch(async (err) => {
    await opsAlert("guest-request", `The stays of ${hotel.name} could not be read for a WhatsApp message`, err);
    return null;
  });
  if (stay && (await answerBooked(hotel, chat, stay, message))) return "bot";

  // Only a booked guest's request goes to the manager's WhatsApp; anyone else is marked in the inbox.
  const handOver = (reason: string) =>
    stay ? requestForManager(hotel, chat, stay, reason, true) : markNeedsPerson(hotel.id, senderPhone, reason);
  try {
    const result = await deps.handleMessage(message, senderPhone, senderName);
    if (result?.kind === "needs_person") await handOver(result.reason);
  } catch (err) {
    await handOver(asksText(message));
    throw err;
  }
  return "bot";
}

/** Unknown counts as quiet: better no automatic answer than one over a person's. */
async function quiet(hotelId: string, conversationId: string): Promise<boolean> {
  try {
    return await botIsQuiet(hotelId, conversationId);
  } catch (err) {
    await opsAlert("bot-quiet", "The WhatsApp bot stayed quiet: it could not see if a person replied (docs/go-live-bot-people.sql?)", err);
    return true;
  }
}

/**
 * Coexistence: a message staff sent from the WhatsApp Business app on their
 * phone (smb_message_echoes). Stored as an outbound admin message so the
 * inbox shows both sides of the conversation.
 */
export async function storeEcho(
  deps: Pick<InboundDeps, "getConversation" | "upsertConversation" | "recordMessage" | "messageStored">,
  hotelId: string,
  echo: WhatsAppMessage & { to: string },
): Promise<boolean> {
  // Meta may echo a message sent through the API (inbox, Siteboard), or deliver an echo twice.
  if (await deps.messageStored?.(hotelId, echo.id)) return true;
  const conversation =
    (await deps.getConversation(hotelId, echo.to)) ?? (await deps.upsertConversation(hotelId, echo.to, { step: "idle" }));
  return deps.recordMessage({
    hotelId,
    conversationId: conversation.id,
    phone: echo.to,
    direction: "outbound",
    messageType: echo.type,
    body: inboundPreview(echo),
    rawPayload: echo as unknown as object,
    waMessageId: echo.id,
    senderType: "admin",
    senderName: BUSINESS_APP_SENDER,
    guestState: conversation.guest_state,
    step: conversation.step,
  });
}
