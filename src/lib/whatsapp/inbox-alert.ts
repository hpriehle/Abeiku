// "New WhatsApp message" alert into the hotel's Siteboard inbox (the hub).
// Sent for a guest's first message in a chat, or the first after 24 h with no
// message in either direction. See docs/whatsapp-inbox-alert.md.

import { opsAlert } from "@/lib/ops/alerts";
import { supabase } from "@/lib/supabase/client";
import type { WhatsAppMessage } from "./types";

const QUIET_MS = 24 * 60 * 60 * 1000;

/** `lastMessageAt` is the conversation's last message time from BEFORE the new message was recorded. */
export function startsNewChat(lastMessageAt: string | null | undefined, now = Date.now()): boolean {
  // No (or unreadable) time gives NaN, which is never < QUIET_MS: a new chat.
  return !(now - Date.parse(lastMessageAt ?? "") < QUIET_MS);
}

/** Time of the chat's last message in either direction, reactions and automatic messages left out (they neither alert nor count). Null = none yet. Throws on a database error. */
export async function lastMessageAt(hotelId: string, conversationId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("chat_messages")
    .select("created_at")
    .eq("hotel_id", hotelId)
    .eq("conversation_id", conversationId)
    .neq("message_type", "reaction")
    .neq("sender_type", "bot")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.created_at ?? null;
}

/** Hub site for a hotel, from HUB_LEAD_SITES ("slug=site,slug=site"). Undefined = alerts off for this hotel. */
export function hubSite(hotelSlug: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!env.HUB_INGEST_TOKEN) return undefined;
  for (const pair of (env.HUB_LEAD_SITES ?? "").split(",")) {
    const [slug, site] = pair.split("=").map((s) => s.trim());
    if (slug && slug === hotelSlug && site) return site;
  }
  return undefined;
}

export const KIND_WORDS: Record<string, string> = {
  image: "Photo",
  audio: "Voice note",
  video: "Video",
  document: "Document",
  sticker: "Sticker",
  location: "Location",
  contacts: "Contact",
};

/** First line of what the guest wrote (max 200 characters), or a plain word for a photo, voice note etc. */
export function firstLine(message: WhatsAppMessage): string {
  // Webhook payloads vary by type; read the optional parts loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const m = message as any;
  const text: string =
    m.text?.body ??
    m.interactive?.button_reply?.title ??
    m.interactive?.list_reply?.title ??
    m.button?.text ??
    m.image?.caption ??
    m.video?.caption ??
    m.document?.caption ??
    "";
  const line = String(text).split("\n").map((s) => s.trim()).find(Boolean);
  return (line ?? KIND_WORDS[m.type] ?? "Message").slice(0, 200);
}

/** One try, 3 seconds. Never throws: a hub that fails raises an ops alert and nothing else. */
export async function sendInboxAlert(hotelSlug: string, message: WhatsAppMessage, phone: string, name?: string | null, quietSince?: string): Promise<void> {
  const site = hubSite(hotelSlug);
  if (!site) return;
  try {
    const res = await fetch(process.env.HUB_LEAD_URL || "https://hub.clntacq.com/api/ingest/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.HUB_INGEST_TOKEN}` },
      body: JSON.stringify({
        site,
        // The hub drops a repeat id. Messages arriving at the same instant (a photo album) all see the
        // same earlier message time, so they share one id and alert once.
        external_id: quietSince ? `wa-${phone.replace(/\D/g, "")}-${quietSince}` : message.id,
        name: name?.trim() || "WhatsApp guest",
        phone: `+${phone.replace(/\D/g, "")}`,
        message: `New WhatsApp message\n\n${firstLine(message)}`,
        page: "WhatsApp",
        is_test: false,
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`hub ${res.status}`);
  } catch (err) {
    // Only the error's own text: no guest data, no token.
    const e = err as Error;
    await opsAlert("whatsapp-inbox-alert", `New WhatsApp message alert for ${hotelSlug} did not reach the Siteboard inbox`, `${e?.name}: ${e?.message}`);
  }
}
