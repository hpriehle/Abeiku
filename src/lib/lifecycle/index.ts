// The WhatsApp messages a guest gets around a stay: booked, directions the day before, breakfast,
// checkout, thanks. Sent as approved Meta templates (free text is refused more than 24 h after the
// guest's last message). One stay_messages row per stay and message keeps it to one send
// (docs/go-live-stay.sql). Off unless LIFECYCLE_CRON_ENABLED=true and the
// hotel's bot switch is on; while BOT_TEST_PHONES is set, only those phones get them, switch on or off.

import {
  getConversation,
  getHotelById,
  insertReviewCountSnapshot,
  needsPostCheckSnapshot,
  recordTemplateSent,
  upsertConversation,
  type Hotel,
} from "@/lib/db";
import { addDays } from "@/lib/bookings/calendar-view";
import { getHotel, hotelStorage } from "@/lib/hotel-context";
import { opsAlert } from "@/lib/ops/alerts";
import { supabase } from "@/lib/supabase/client";
import { recordMessage } from "@/lib/whatsapp/chat-logger";
import { sendTemplate } from "@/lib/whatsapp/client";
import { loadStays, stayMessages, stayMessagesOn, stayMessagesPossible, type GuestStay, type StayMessage } from "./stays";

const MAX_ATTEMPTS = 3;
const SEND_TIMEOUT_MS = 10_000;
const LANGUAGE = "en";

export interface LifecycleResult {
  /** Messages sent, by template name. */
  sent: Record<string, number>;
  failed: number;
  skipped: number;
  /** No guest data in here: it ends up in the cron's log. */
  errors: string[];
}

interface MessageRow {
  id: string;
  stay_key: string;
  message: string;
  status: "sending" | "sent" | "failed" | "unconfirmed" | "skipped";
  attempts: number;
  wa_message_id: string | null;
}

const messages = () => supabase.from("stay_messages");
const now = () => new Date().toISOString();

async function snapshotGoogleReviewCount(
  hotelId: string,
  googlePlaceId: string,
  snapshotType: "pre_send" | "post_check",
): Promise<void> {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) return;

  try {
    const res = await fetch(
      `https://places.googleapis.com/v1/places/${googlePlaceId}`,
      {
        headers: {
          "X-Goog-Api-Key": apiKey,
          "X-Goog-FieldMask": "rating,userRatingCount",
        },
      },
    );
    if (!res.ok) return;
    const data = await res.json();
    await insertReviewCountSnapshot(
      hotelId,
      data.userRatingCount ?? 0,
      data.rating ?? null,
      snapshotType,
    );
  } catch (err) {
    console.error("Review count snapshot error:", err);
  }
}

/** What stay_messages has for these stays. A send Meta accepted and then failed to deliver counts as failed. */
async function loadRows(stays: GuestStay[]): Promise<Map<string, MessageRow>> {
  const rows: MessageRow[] = [];
  // In parts: the ids go in the URL.
  for (let i = 0; i < stays.length; i += 100) {
    const { data, error } = await messages().select("*").in("stay_key", stays.slice(i, i + 100).map((s) => s.key));
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as MessageRow[]));
  }

  const open = rows.filter((r) => r.status === "sent" && r.wa_message_id && r.attempts < MAX_ATTEMPTS);
  for (let i = 0; i < open.length; i += 50) {
    const part = open.slice(i, i + 50);
    const { data } = await supabase
      .from("chat_messages")
      .select("wa_message_id, wa_error")
      .in("wa_message_id", part.map((r) => r.wa_message_id))
      .eq("wa_status", "failed");
    for (const { wa_message_id, wa_error } of data ?? []) {
      const row = part.find((r) => r.wa_message_id === wa_message_id)!;
      const { error } = await messages()
        .update({ status: "failed", error: wa_error ?? "not delivered", updated_at: now() })
        .eq("id", row.id)
        .eq("status", "sent")
        .eq("attempts", row.attempts);
      if (!error) row.status = "failed";
    }
  }
  return new Map(rows.map((r) => [`${r.stay_key} ${r.message}`, r]));
}

/** Takes the right to send this message now; null when another run has it. */
async function claim(hotelId: string, stay: GuestStay, m: StayMessage, row: MessageRow | undefined): Promise<{ id: string; attempts: number } | null> {
  const attempts = (row?.attempts ?? 0) + 1;
  const { data, error } = row
    ? await messages()
        .update({ status: "sending", attempts, template: m.template, wa_message_id: null, error: null, updated_at: now() })
        .eq("id", row.id)
        .eq("status", "failed")
        .eq("attempts", row.attempts)
        .select("id")
    : await insertRow(hotelId, stay, m, { status: "sending" });
  if (error) throw new Error(error.message);
  return data?.length ? { id: data[0].id as string, attempts } : null;
}

/** Inserts the row unless the stay already has one for this message; the answer is empty then. */
function insertRow(hotelId: string, stay: GuestStay, m: StayMessage, fields: { status: string; error?: string }) {
  return messages()
    .upsert(
      {
        hotel_id: hotelId,
        booking_id: stay.booking.id,
        stay_key: stay.key,
        message: m.slot,
        template: m.template,
        due_at: new Date(m.dueAt).toISOString(),
        created_at: now(),
        updated_at: now(),
        ...fields,
      },
      { onConflict: "stay_key,message", ignoreDuplicates: true },
    )
    .select("id");
}

/** Sends one template. `retry`: Meta said no, so the guest did not get it. No clear answer is never retried. */
async function send(to: string, m: StayMessage): Promise<{ id: string } | { error: string; retry: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const id = await Promise.race([
      sendTemplate(to, { name: m.template, language: LANGUAGE, bodyParams: m.params }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer in time")), SEND_TIMEOUT_MS);
      }),
    ]);
    return id ? { id } : { error: "WhatsApp answered without a message id", retry: false };
  } catch (err) {
    // client.ts throws "WhatsApp API error: <status> <json>".
    const text = (err as Error)?.message ?? String(err);
    const status = /^WhatsApp API error: (\d{3})/.exec(text)?.[1];
    const why = [status, /"code":\s*(\d+)/.exec(text)?.[1], /"message":\s*"([^"]+)"/.exec(text)?.[1]].filter(Boolean).join(" ");
    return { error: status ? why : text.slice(0, 200), retry: !!status && !["408", "502", "504"].includes(status) };
  } finally {
    clearTimeout(timer);
  }
}

/** The guest's chat; made when they never wrote. */
async function chatOf(hotelId: string, stay: GuestStay) {
  const { phone, booking } = stay;
  const existing = await getConversation(hotelId, phone);
  if (existing) return existing;
  return upsertConversation(hotelId, phone, { guest_state: "booking_pending", guest_name: booking.guest_name }).catch(async (err) => {
    // The guest's own message made the row in between: use that one.
    const made = await getConversation(hotelId, phone);
    if (!made) throw err;
    return made;
  });
}

async function runStays(hotel: Hotel, stays: GuestStay[]): Promise<LifecycleResult> {
  const result: LifecycleResult = { sent: {}, failed: 0, skipped: 0, errors: [] };
  if (!stays.length) return result;
  const rows = await loadRows(stays);
  let snapshotTaken = false;

  for (const stay of stays) {
    const { booking } = stay;
    try {
      for (const m of stayMessages(stay)) {
        const row = rows.get(`${stay.key} ${m.slot}`);
        if (m.dueAt > Date.now()) continue;
        if (row && !(row.status === "failed" && row.attempts < MAX_ATTEMPTS)) continue;
        // Checked out early: only the thanks still make sense.
        if (booking.booking_status === "checked_out" && m.slot !== "thanks") continue;

        if (Date.now() > m.until) {
          if (row) continue; // failed until it was too late: the row says why
          const { data, error } = await insertRow(hotel.id, stay, m, {
            status: "skipped",
            error: `too late: due ${new Date(m.dueAt).toISOString()}, first seen ${now()}`,
          });
          if (error) throw new Error(error.message);
          result.skipped += data?.length ?? 0;
          continue;
        }

        // The list may be a minute old by now: a booking cancelled since then gets nothing.
        const { data: still, error: gone } = await supabase
          .from("bookings")
          .select("id")
          .eq("id", booking.id)
          .eq("payment_status", "paid")
          .neq("booking_status", "cancelled");
        if (gone) throw new Error(gone.message);
        if (!still?.length) break;

        const chat = await chatOf(hotel.id, stay);
        if (m.slot === "thanks" && hotel.google_place_id && !snapshotTaken) {
          await snapshotGoogleReviewCount(hotel.id, hotel.google_place_id, "pre_send");
          snapshotTaken = true;
        }
        const claimed = await claim(hotel.id, stay, m, row);
        if (!claimed) continue;

        const answer = await send(stay.phone, m);
        const { error: unsaved } = await messages()
          .update({
            ...("id" in answer
              ? { status: "sent", wa_message_id: answer.id }
              : { status: answer.retry ? "failed" : "unconfirmed", error: answer.error }),
            updated_at: now(),
          })
          .eq("id", claimed.id);
        if (unsaved) result.errors.push(`${m.template} booking ${booking.id}: result not saved: ${unsaved.message}`);

        if ("error" in answer) {
          result.failed++;
          result.errors.push(`${m.template} booking ${booking.id}: ${answer.error}`);
          if (!answer.retry || claimed.attempts >= MAX_ATTEMPTS) {
            await opsAlert("stay-messages", `A guest message (${m.template}) for ${hotel.name} was not delivered`, new Error(answer.error));
          }
          // Keep the order: the next message waits until this one is sent or given up.
          if (answer.retry && claimed.attempts < MAX_ATTEMPTS) break;
          continue;
        }

        result.sent[m.template] = (result.sent[m.template] ?? 0) + 1;
        const logged = await recordMessage({
          hotelId: hotel.id,
          conversationId: chat.id,
          phone: stay.phone,
          direction: "outbound",
          messageType: "template",
          body: m.text,
          rawPayload: { template: { name: m.template, language: LANGUAGE, bodyParams: m.params }, booking_id: booking.id },
          waMessageId: answer.id,
          senderType: "bot",
          guestState: chat.guest_state,
          step: chat.step,
        });
        if (!logged) result.errors.push(`${m.template} booking ${booking.id}: sent, but not saved in the chat`);
        // The dashboard's review numbers count these.
        if (m.slot === "thanks") await recordTemplateSent(hotel.id, booking.id, stay.phone, "review_request");
      }
    } catch (err) {
      result.errors.push(`booking ${booking.id}: ${(err as Error)?.message ?? err}`);
    }
  }
  return result;
}

/** Every message due now for the hotel in context. Called by the cron route inside hotelStorage.run(). */
export async function runLifecycleChecks(): Promise<LifecycleResult> {
  const hotel = getHotel();
  if (!stayMessagesPossible(hotel)) return { sent: {}, failed: 0, skipped: 0, errors: [] };

  // Once, the morning after: what the review requests brought.
  if (hotel.google_place_id && new Date().getUTCHours() === 9 && (await needsPostCheckSnapshot(hotel.id))) {
    await snapshotGoogleReviewCount(hotel.id, hotel.google_place_id, "post_check");
  }
  const stays = await loadStays(hotel.id, addDays(now().slice(0, 10), -2));
  return runStays(hotel, stays.filter((s) => stayMessagesOn(hotel, s.phone)));
}

/**
 * Call this when a booking has just been paid (await it: serverless): sends stay_booked at once, and the
 * directions right after when they are already due. Safe to repeat; the cron catches what this missed.
 * Never throws. null = switched off, or not a booking that gets messages.
 */
export async function sendStayBooked(hotelId: string, bookingId: string): Promise<LifecycleResult | null> {
  try {
    const hotel = await getHotelById(hotelId);
    if (!hotel || !stayMessagesPossible(hotel)) return null;
    const { data, error } = await supabase.from("bookings").select("id, booking_group_id").eq("hotel_id", hotelId).eq("id", bookingId).maybeSingle();
    if (error) throw new Error(error.message);
    const key = data?.booking_group_id ?? data?.id;
    const stay = (await loadStays(hotelId, now().slice(0, 10))).find((s) => s.key === key);
    if (!stay || !stayMessagesOn(hotel, stay.phone)) return null;
    // Paid just now, whatever the row says when no payment time came with the report.
    stay.booking.paid_at ??= now();
    return await hotelStorage.run({ hotelId, hotel }, () => runStays(hotel, [stay]));
  } catch (err) {
    await opsAlert("stay-messages", "The booked message to a guest could not be sent", err);
    return null;
  }
}
