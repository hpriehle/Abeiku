// The manager's WhatsApp alert for what a booked guest needs (template stay_guest_request). A request
// waits in guest_requests until 2 minutes after the first one of its chat, so several messages are one
// alert; /api/cron/guest-alerts sends what is due every minute. Needs docs/go-live-bot-people.sql.

import { getHotelById } from "@/lib/db";
import { whatsAppAlertTo } from "@/lib/alerts/booking-alerts";
import { hotelStorage } from "@/lib/hotel-context";
import { opsAlert } from "@/lib/ops/alerts";
import { supabase } from "@/lib/supabase/client";
import { sendTemplate } from "@/lib/whatsapp/client";

export const TEMPLATE = "stay_guest_request";
export const WAIT_MS = 2 * 60_000;
/** Claimed this long ago and still not finished: the run died, nobody knows if it was sent. */
const STUCK_MS = 10 * 60_000;

export interface GuestRequest {
  hotelId: string;
  conversationId: string;
  guest: string;
  room: string;
  text: string;
}

interface Row {
  id: string;
  hotel_id: string;
  conversation_id: string;
  guest: string;
  room: string;
  request: string;
  created_at: string;
}

/** Never throws; the chat is marked by the caller when this answers false. */
export async function queueAlert(r: GuestRequest): Promise<boolean> {
  try {
    const { error } = await supabase
      .from("guest_requests")
      .insert({ hotel_id: r.hotelId, conversation_id: r.conversationId, guest: r.guest, room: r.room, request: r.text, status: "pending" });
    if (error) throw new Error(error.message);
    return true;
  } catch (err) {
    await opsAlert("guest-request", "A booked guest's request was not queued for the manager's WhatsApp", err);
    return false;
  }
}

/** Meta refuses line breaks and runs of spaces in a template value, and an empty one. */
const value = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max) || "-";

/** Sends every alert that is due, each once: a failed one is shown in the inbox, not sent again. Throws on a database error. */
export async function sendDueAlerts(): Promise<{ sent: number; failed: number }> {
  const now = Date.now();
  const result = { sent: 0, failed: 0 };
  const open = await supabase
    .from("guest_requests")
    .select("*")
    .in("status", ["pending", "sending"])
    .order("created_at", { ascending: true })
    .limit(500);
  if (open.error) throw new Error(open.error.message);
  const rows = (open.data ?? []) as (Row & { status: string; claimed_at: string | null })[];

  const stuck = rows.filter((r) => r.status === "sending" && now - Date.parse(r.claimed_at ?? r.created_at) > STUCK_MS);
  if (stuck.length) {
    await finish(stuck, { status: "failed", error: "No answer from WhatsApp" });
    result.failed++;
    await opsAlert("guest-request-send", "A WhatsApp alert about a booked guest may not have been sent");
  }

  const chats = new Map<string, Row[]>();
  for (const r of rows) if (r.status === "pending") chats.set(r.conversation_id, [...(chats.get(r.conversation_id) ?? []), r]);
  for (const chat of chats.values()) {
    if (now - Date.parse(chat[0].created_at) < WAIT_MS) continue;
    // Only the run that moves a row out of "pending" sends it.
    const claim = await supabase
      .from("guest_requests")
      .update({ status: "sending", claimed_at: new Date(now).toISOString() })
      .in("id", chat.map((r) => r.id))
      .eq("status", "pending")
      .select("*");
    if (claim.error) throw new Error(claim.error.message);
    const mine = ((claim.data ?? []) as Row[]).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    if (!mine.length) continue;
    const { ids, errors } = await send(mine);
    await finish(mine, { status: errors.length ? "failed" : "sent", alert_ids: ids, error: errors.join("; ").slice(0, 500) || null });
    result[errors.length ? "failed" : "sent"]++;
    // No guest data in this email.
    if (errors.length) await opsAlert("guest-request-send", "A WhatsApp alert about a booked guest was not sent to every number", errors.join("; "));
  }
  return result;
}

async function finish(rows: Row[], patch: object) {
  const { error } = await supabase.from("guest_requests").update(patch).in("id", rows.map((r) => r.id));
  if (error) throw new Error(error.message);
}

async function send(rows: Row[]): Promise<{ ids: string[]; errors: string[] }> {
  const ids: string[] = [];
  const errors: string[] = [];
  const { hotel_id: hotelId, guest, room } = rows[rows.length - 1];
  const hotel = await getHotelById(hotelId);
  const connected = Boolean(hotel?.whatsapp_access_token && hotel.whatsapp_phone_number_id);
  const numbers = hotel
    ? whatsAppAlertTo({ alert_whatsapp: (hotel as { alert_whatsapp?: string | null }).alert_whatsapp, whatsappConnected: connected })
    : [];
  if (!hotel || !numbers.length) return { ids, errors: [connected ? "No WhatsApp number for alerts in Settings" : "WhatsApp is not connected"] };

  const request = [...new Set(rows.map((r) => r.request))].join("; ");
  const bodyParams = [value(guest, 60), value(room, 60), value(request, 700)];
  // Lets the webhook report a failure that comes later. Losing this row must not send the alert again.
  const log = async (row: object) => {
    const { error } = await supabase.from("alert_deliveries").insert(row);
    if (error) console.error("[guest-requests] alert_deliveries:", error.message);
  };
  for (const to of numbers) {
    const row = { hotel_id: hotelId, kind: "guest_request", channel: "whatsapp", recipient: to };
    try {
      const id = await hotelStorage.run({ hotelId, hotel }, () => sendTemplate(to, { name: TEMPLATE, language: "en", bodyParams }));
      if (id) ids.push(id);
      await log({ ...row, provider_message_id: id ?? null, status: "sent" });
    } catch (err) {
      const text = String((err as Error)?.message ?? err);
      const reason = /"message":\s*"([^"]+)"/.exec(text)?.[1] ?? text.slice(0, 150);
      errors.push(reason);
      await log({ ...row, provider_message_id: null, status: "failed", error: reason });
    }
  }
  return { ids, errors };
}
