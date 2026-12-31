// Chat message + event logging.
// Every function here returns a Promise that resolves once the database
// writes have finished, and never throws (errors are logged). Callers must
// await them: on serverless hosts (Netlify) the function is frozen as soon as
// the response is returned, so un-awaited writes can be lost.

import { supabase } from "@/lib/supabase/client";
import { queueMessage } from "./hub-sync";

// --- Message Logging ---

/** The inbox list's line for a message; a failed one says so until the next message replaces it. */
const preview = (body: string | null, failed: boolean) => (failed ? `Not delivered: ${body ?? ""}` : body)?.slice(0, 100) ?? null;

export interface LogMessageParams {
  hotelId: string;
  conversationId: string;
  phone: string;
  direction: "inbound" | "outbound";
  messageType: string;
  body: string | null;
  rawPayload?: object;
  waMessageId?: string;
  /** Set when Meta refused the message: no status webhook will come for it. */
  waFailure?: string;
  senderType: "guest" | "bot" | "admin";
  senderName?: string | null;
  guestState?: string;
  step?: string;
}

export async function logMessage(params: LogMessageParams): Promise<void> {
  await recordMessage(params);
}

/**
 * Same writes as logMessage, but also reports whether the chat_messages row
 * was stored. Never throws.
 */
export async function recordMessage(params: LogMessageParams): Promise<boolean> {
  const row = {
    hotel_id: params.hotelId,
    conversation_id: params.conversationId,
    phone: params.phone,
    direction: params.direction,
    message_type: params.messageType,
    body: params.body,
    raw_payload: params.rawPayload ?? {},
    // A refused message has no id from Meta; Siteboard needs one to show it.
    wa_message_id: params.waMessageId ?? (params.waFailure ? `unsent.${crypto.randomUUID()}` : undefined),
    ...(params.waFailure ? { wa_status: "failed", wa_error: params.waFailure, wa_status_at: new Date().toISOString() } : {}),
    sender_type: params.senderType,
    sender_name: params.senderName,
    guest_state: params.guestState,
    step: params.step,
  };
  const insert = supabase
    .from("chat_messages")
    .insert(row)
    .then(({ error }) => {
      if (error) console.error("[ChatLogger] logMessage error:", error.message);
      return !error;
    });

  // Update conversation last_message_at + preview
  const touch = supabase
    .from("conversations")
    .update({
      last_message_at: new Date().toISOString(),
      last_message_preview: preview(params.body, !!params.waFailure),
    })
    .eq("hotel_id", params.hotelId)
    .eq("phone", params.phone)
    .then(({ error }) => {
      if (error) console.error("[ChatLogger] update conversation error:", error.message);
    });

  // Increment unread count for inbound messages
  const unread =
    params.direction === "inbound"
      ? supabase
          .rpc("increment_unread", { p_hotel_id: params.hotelId, p_phone: params.phone })
          .then(({ error }) => {
            if (error) console.error("[ChatLogger] increment_unread error:", error.message);
          })
      : Promise.resolve();

  try {
    const [ok] = await Promise.all([insert, touch, unread]);
    if (ok) await queueMessage(params.hotelId, params.conversationId, { ...row, created_at: new Date().toISOString() });
    return ok;
  } catch (err) {
    console.error("[ChatLogger] recordMessage failed:", err);
    return false;
  }
}

/** A stored message failed after Meta took it: say so in the inbox list, if it is still the chat's last message. Never throws. */
export async function markPreviewFailed(conversationId: string, body: string | null): Promise<void> {
  if (!body) return;
  try {
    const { error } = await supabase
      .from("conversations")
      .update({ last_message_preview: preview(body, true) })
      .eq("id", conversationId)
      .eq("last_message_preview", preview(body, false));
    if (error) console.error("[ChatLogger] markPreviewFailed error:", error.message);
  } catch (err) {
    console.error("[ChatLogger] markPreviewFailed failed:", err);
  }
}

/** Is a message with this WhatsApp id already stored? A failed lookup says no: better twice than lost. */
export async function messageStored(hotelId: string, waMessageId: string): Promise<boolean> {
  try {
    const { data } = await supabase.from("chat_messages").select("id").eq("hotel_id", hotelId).eq("wa_message_id", waMessageId).limit(1);
    return (data?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

// --- Event Logging ---

export interface LogEventParams {
  hotelId: string;
  conversationId: string;
  phone: string;
  eventType: string;
  funnelStep?: string;
  fromState?: string;
  toState?: string;
  aiIntent?: string;
  aiConfidence?: string;
  aiInputText?: string;
  aiResponseTimeMs?: number;
  metadata?: Record<string, unknown>;
}

export async function logEvent(params: LogEventParams): Promise<void> {
  try {
    const { error } = await supabase
      .from("conversation_events")
      .insert({
        hotel_id: params.hotelId,
        conversation_id: params.conversationId,
        phone: params.phone,
        event_type: params.eventType,
        funnel_step: params.funnelStep,
        from_state: params.fromState,
        to_state: params.toState,
        ai_intent: params.aiIntent,
        ai_confidence: params.aiConfidence,
        ai_input_text: params.aiInputText,
        ai_response_time_ms: params.aiResponseTimeMs,
        metadata: params.metadata ?? {},
      });
    if (error) console.error("[ChatLogger] logEvent error:", error.message);
  } catch (err) {
    console.error("[ChatLogger] logEvent failed:", err);
  }
}
