// Copies a hotel's WhatsApp messages and delivery statuses to Siteboard (the hub).
// Every event goes into whatsapp_hub_outbox first and leaves it when the hub has it:
// right after the response (after()), else from the 5-minute cron. See docs/whatsapp-hub-sync.md.

import { after } from "next/server";
import { getHotelById, getHotelBySlug } from "@/lib/db";
import { allRows } from "@/lib/db/all-rows";
import { opsAlert } from "@/lib/ops/alerts";
import { supabase } from "@/lib/supabase/client";
import { hubSite, KIND_WORDS } from "./inbox-alert";

/** sender_name of a message sent from Siteboard, and of one typed in the WhatsApp Business app. */
export const SITEBOARD_SENDER = "Siteboard";
export const BUSINESS_APP_SENDER = "WhatsApp Business app";

/** Is this hotel in WHATSAPP_HUB_SYNC_HOTELS ("slug,slug")? Unset = off for all. */
export function hubSyncOn(slug: string): boolean {
  return (process.env.WHATSAPP_HUB_SYNC_HOTELS ?? "").split(",").some((s) => s.trim() === slug && slug !== "");
}

export interface StoredMessage {
  phone: string;
  direction: "inbound" | "outbound";
  message_type: string;
  body: string | null;
  raw_payload?: object | null;
  wa_message_id?: string | null;
  sender_name?: string | null;
  created_at: string;
  wa_status?: string | null;
  wa_error?: string | null;
}

/** The chat_messages columns of a StoredMessage, and its conversation. */
export const STORED_COLUMNS = "conversation_id, phone, direction, message_type, body, raw_payload, wa_message_id, sender_name, created_at";

/** The hub's "message" event for a chat_messages row; null for what the hub doesn't get. */
export function messageEvent(row: StoredMessage, site: string, guestName: string | null | undefined) {
  // Reactions are not sent. An id that is neither Meta's nor a refused message's (none, or the simulator's) is not a real message.
  if (row.message_type === "reaction" || !row.wa_message_id || !/^(wamid|unsent)\./.test(row.wa_message_id)) return null;
  const seconds = Number((row.raw_payload as { timestamp?: string } | null)?.timestamp);
  const inbound = row.direction === "inbound";
  // Stored as "[image]" when there is no caption.
  const bare = !row.body || row.body === `[${row.message_type}]`;
  return {
    event: "message",
    site,
    id: row.wa_message_id,
    direction: inbound ? "in" : "out",
    phone: `+${row.phone.replace(/\D/g, "")}`,
    name: guestName?.trim() || null,
    type: row.message_type === "admin_reply" ? "text" : row.message_type,
    body: bare ? (KIND_WORDS[row.message_type] ?? "Message") : row.body,
    sent_at: new Date(seconds > 0 ? seconds * 1000 : row.created_at).toISOString(),
    sent_from: inbound
      ? "guest"
      : row.sender_name === BUSINESS_APP_SENDER
        ? "whatsapp_app"
        : row.sender_name === SITEBOARD_SENDER
          ? "siteboard"
          : "abeiku",
  };
}

export function statusEvent(site: string, id: string, status: string, error: string | null) {
  return { event: "status", site, id, status, error };
}

type HubEvent = NonNullable<ReturnType<typeof messageEvent>> | ReturnType<typeof statusEvent>;

async function enqueue(hotelId: string, payload: HubEvent) {
  const { error } = await supabase.from("whatsapp_hub_outbox").insert({ hotel_id: hotelId, payload });
  if (error) throw new Error(error.message);
  try {
    after(() => drainHubOutbox());
  } catch {
    // Not inside a request: the cron sends it.
  }
}

const notQueued = (err: unknown) =>
  opsAlert("whatsapp-hub-sync-queue", "A WhatsApp message or status was not queued for Siteboard; run scripts/whatsapp-hub-backfill.mjs", err);

/** Queue a message that was just stored. Never throws. */
export async function queueMessage(hotelId: string, conversationId: string, row: StoredMessage): Promise<void> {
  if (!process.env.WHATSAPP_HUB_SYNC_HOTELS) return;
  try {
    const slug = (await getHotelById(hotelId))?.slug ?? "";
    const site = hubSyncOn(slug) && hubSite(slug);
    if (!site) return;
    const { data } = await supabase.from("conversations").select("guest_name").eq("id", conversationId).maybeSingle();
    const event = messageEvent(row, site, data?.guest_name ?? (row.direction === "inbound" ? row.sender_name : null));
    if (!event) return;
    await enqueue(hotelId, event);
    // Refused by Meta: no status webhook will follow, so its status goes along.
    if (row.wa_status) await enqueue(hotelId, statusEvent(site, event.id, row.wa_status, row.wa_error ?? null));
  } catch (err) {
    await notQueued(err);
  }
}

/**
 * Queue the messages stored in the last 15 minutes, for rows that never went through recordMessage
 * (scripts that insert into chat_messages themselves). The hub ignores the ones it has. Never throws.
 */
export async function queueRecentMessages(): Promise<void> {
  if (!process.env.WHATSAPP_HUB_SYNC_HOTELS) return;
  try {
    // shortcut: a row is seen by about three 5-minute runs; if the cron is down longer, only its next status or the backfill script sends it. Mark rows as queued if that happens.
    const since = new Date(Date.now() - 15 * 60_000).toISOString();
    const rows = await allRows<StoredMessage & { hotel_id: string; conversation_id: string }>((from, to) =>
      supabase
        .from("chat_messages")
        .select(`hotel_id, ${STORED_COLUMNS}`)
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    );
    for (const row of rows) await queueMessage(row.hotel_id, row.conversation_id, row);
  } catch (err) {
    await notQueued(err);
  }
}

/** Queue a delivery status of a stored message. Never throws. */
export async function queueStatus(hotel: { id: string; slug: string }, id: string, status: string, error: string | null): Promise<void> {
  const site = hubSyncOn(hotel.slug) && hubSite(hotel.slug);
  if (!site) return;
  try {
    await enqueue(hotel.id, statusEvent(site, id, status, error));
  } catch (err) {
    await notQueued(err);
  }
}

/** "refused" = the hub will never take this event (400/422); any other failure throws. */
async function postToHub(event: HubEvent): Promise<"ok" | "refused"> {
  const res = await fetch(process.env.HUB_WHATSAPP_URL || "https://hub.clntacq.com/api/ingest/whatsapp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.HUB_INGEST_TOKEN}` },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(5000),
  });
  if (res.ok) return "ok";
  if (res.status === 400 || res.status === 422) return "refused";
  throw new Error(`hub ${res.status}`);
}

/**
 * Send what is waiting, oldest first (so a message is never overtaken by its own status), and stop
 * at the first failure: the rest stays for the next run. Two runs at once only send twice, and the
 * hub ignores a repeat. Never throws.
 */
export async function drainHubOutbox(maxMs = 15_000): Promise<{ sent: number; refused: number; error?: string }> {
  const result: { sent: number; refused: number; error?: string } = { sent: 0, refused: 0 };
  if (!process.env.WHATSAPP_HUB_SYNC_HOTELS || !process.env.HUB_INGEST_TOKEN) return result;
  const until = Date.now() + maxMs;
  try {
    const { data, error } = await supabase
      .from("whatsapp_hub_outbox")
      .select("id, payload")
      .is("refused_at", null)
      .order("id", { ascending: true })
      .limit(200);
    if (error) throw new Error(error.message);
    for (const { id, payload } of data ?? []) {
      if (Date.now() > until) break;
      const outcome = await postToHub(payload);
      const outbox = supabase.from("whatsapp_hub_outbox");
      const done = await (outcome === "ok" ? outbox.delete() : outbox.update({ refused_at: new Date().toISOString() })).eq("id", id);
      if (done.error) throw new Error(done.error.message);
      result[outcome === "ok" ? "sent" : "refused"]++;
    }
  } catch (err) {
    result.error = `${(err as Error)?.name}: ${(err as Error)?.message}`;
    console.error("[whatsapp-hub-sync]", result.error);
  }
  if (result.refused) await opsAlert("whatsapp-hub-sync-refused", `Siteboard refused ${result.refused} WhatsApp event(s); kept in whatsapp_hub_outbox (refused_at)`);
  return result;
}

/** Post a hotel's stored messages (and their last status), oldest first. Without `send` it only counts. */
export async function backfillHub(slug: string, since: string, send: boolean) {
  const hotel = await getHotelBySlug(slug);
  if (!hotel) throw new Error(`No active hotel "${slug}"`);
  const site = hubSite(slug);
  if (!site) throw new Error(`HUB_INGEST_TOKEN and HUB_LEAD_SITES must be set for "${slug}"`);

  const names = new Map(
    (await allRows<{ id: string; guest_name: string | null }>((from, to) =>
      supabase.from("conversations").select("id, guest_name").eq("hotel_id", hotel.id).order("id").range(from, to),
    )).map((c) => [c.id, c.guest_name]),
  );
  const rows = await allRows<StoredMessage & { conversation_id: string; wa_status: string | null; wa_error: string | null }>((from, to) =>
    supabase
      .from("chat_messages")
      .select(`${STORED_COLUMNS}, wa_status, wa_error`)
      .eq("hotel_id", hotel.id)
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );

  const count = { stored: rows.length, in: 0, out: 0, statuses: 0, skipped: 0, refused: 0 };
  for (const row of rows) {
    const event = messageEvent(row, site, names.get(row.conversation_id));
    if (!event) {
      count.skipped++;
      continue;
    }
    if (send && (await postToHub(event)) === "refused") {
      count.refused++;
      continue;
    }
    count[event.direction as "in" | "out"]++;
    if (row.wa_status) {
      if (send) await postToHub(statusEvent(site, event.id, row.wa_status, row.wa_error));
      count.statuses++;
    }
  }
  return count;
}
