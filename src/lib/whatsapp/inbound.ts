// Decides what happens to an incoming WhatsApp message.
//
// Decision (plan, 2026-11-14): people at the hotel reply to guests; there is no
// booking bot. Abeiku's own booking flow (state-machine.ts) stays in the code
// but only runs for a hotel whose `whatsapp_booking_bot_enabled` is true.
// Every other hotel (the default) just gets the message stored for the inbox:
// no automatic reply, no booking, no "Booking Confirmed", no read receipt.

import type { Hotel } from "@/lib/db";
import type { Conversation, WhatsAppMessage } from "./types";
import type { LogMessageParams } from "./chat-logger";
import { startsNewChat } from "./inbox-alert";
import { BUSINESS_APP_SENDER } from "./hub-sync";

export function isBookingBotEnabled(hotel: Pick<Hotel, "whatsapp_booking_bot_enabled"> | null | undefined): boolean {
  return hotel?.whatsapp_booking_bot_enabled === true;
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
  handleMessage: (message: WhatsAppMessage, phone: string, name?: string) => Promise<void>;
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

/** Route one incoming message: booking bot if switched on for the hotel, else inbox only. */
export async function processInbound(
  deps: InboundDeps,
  hotel: Pick<Hotel, "id" | "whatsapp_booking_bot_enabled">,
  message: WhatsAppMessage,
  senderPhone: string,
  senderName?: string
): Promise<"bot" | "stored"> {
  if (isBookingBotEnabled(hotel)) {
    try {
      await deps.markAsRead(message.id);
    } catch {
      // Non-critical
    }
    await deps.handleMessage(message, senderPhone, senderName);
    return "bot";
  }
  await storeInboundOnly(deps, hotel.id, message, senderPhone, senderName);
  return "stored";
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
