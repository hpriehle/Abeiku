// Who a chat is waiting for: is the bot quiet, does the guest need a person, is the guest staying or
// booked. A person's reply is read from chat_messages (sender_type admin: the Abeiku inbox, the
// WhatsApp Business app, Siteboard), so every way of replying counts. Needs docs/go-live-bot-people.sql.

import type { ConversationListItem, Hotel } from "@/lib/db";
import { loadStays, stayDates, type GuestStay } from "@/lib/lifecycle/stays";
import { opsAlert } from "@/lib/ops/alerts";
import { supabase } from "@/lib/supabase/client";
import { botOnForAll, testPhones } from "@/lib/whatsapp/inbound";

export const QUIET_MS = 12 * 3_600_000;
/** A failed alert older than this is no longer shown. */
const FAILED_MS = 14 * 86_400_000;

export interface ChatPeople {
  list: "now" | "booked" | null;
  /** "2 Rooms · Fri 8 to Sun 10 January" */
  stay: string | null;
  needsPerson: boolean;
  reason: string | null;
  /** The request the manager's WhatsApp did not get. */
  alertFailed: string | null;
  /** The bot stays quiet until then; null = it answers. */
  quietUntil: string | null;
}

export interface InboxPeople {
  /** Who the bot answers: everyone, or only these phones. */
  bot: { on: boolean; phones: string[] };
  chats: Record<string, ChatPeople>;
  /** The chats above, also when they are too old for the list's first page. */
  pinned: ConversationListItem[];
}

interface SentRow {
  conversation_id: string;
  sender_type: "admin" | "bot";
  wa_message_id: string | null;
  created_at: string;
}
interface SwitchRow {
  id: string;
  needs_person_at: string | null;
  needs_person_reason: string | null;
  bot_silenced_at: string | null;
  bot_resumed_at: string | null;
}
const SWITCHES = "id, needs_person_at, needs_person_reason, bot_silenced_at, bot_resumed_at";
const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** Per chat, when a person last wrote. Meta may echo our own sends: an echo of a bot message is no person. */
function personTimes(rows: SentRow[]): Map<string, number> {
  const bot = new Set(rows.filter((r) => r.sender_type === "bot" && r.wa_message_id).map((r) => r.wa_message_id));
  const out = new Map<string, number>();
  for (const r of rows) {
    if (r.sender_type !== "admin" || (r.wa_message_id && bot.has(r.wa_message_id))) continue;
    out.set(r.conversation_id, Math.max(out.get(r.conversation_id) ?? 0, time(r.created_at)));
  }
  return out;
}

function quietUntil(chat: Pick<SwitchRow, "bot_silenced_at" | "bot_resumed_at">, personAt = 0): string | null {
  const from = Math.max(personAt, time(chat.bot_silenced_at));
  return from > time(chat.bot_resumed_at) && from + QUIET_MS > Date.now() ? new Date(from + QUIET_MS).toISOString() : null;
}

/** Throws on a database error. */
export async function botIsQuiet(hotelId: string, conversationId: string): Promise<boolean> {
  const [chat, sent] = await Promise.all([
    supabase.from("conversations").select(SWITCHES).eq("hotel_id", hotelId).eq("id", conversationId).maybeSingle(),
    supabase
      .from("chat_messages")
      .select("conversation_id, sender_type, wa_message_id, created_at")
      .eq("hotel_id", hotelId)
      .eq("conversation_id", conversationId)
      .in("sender_type", ["admin", "bot"])
      .gte("created_at", ago(QUIET_MS))
      .order("created_at", { ascending: false })
      .limit(1000),
  ]);
  const error = chat.error ?? sent.error;
  if (error) throw new Error(error.message);
  return !!chat.data && quietUntil(chat.data as SwitchRow, personTimes(sent.data as SentRow[]).get(conversationId)) !== null;
}

/** False = no such chat in this hotel. */
export async function setBotQuiet(hotelId: string, conversationId: string, quiet: boolean): Promise<boolean> {
  const { data, error } = await supabase
    .from("conversations")
    .update({ [quiet ? "bot_silenced_at" : "bot_resumed_at"]: new Date().toISOString() })
    .eq("hotel_id", hotelId)
    .eq("id", conversationId)
    .select("id");
  if (error) throw error;
  return !!data?.length;
}

/** Marks the chat until a person replies. Never throws: the message itself is stored already. */
export async function markNeedsPerson(hotelId: string, phone: string, reason: string | null): Promise<void> {
  try {
    const { error } = await supabase
      .from("conversations")
      .update({ needs_person_at: new Date().toISOString(), needs_person_reason: reason?.slice(0, 500) ?? null })
      .eq("hotel_id", hotelId)
      .eq("phone", phone);
    if (error) throw new Error(error.message);
  } catch (err) {
    await opsAlert("needs-person", "A WhatsApp chat could not be marked 'Needs a person' (docs/go-live-bot-people.sql?)", err);
  }
}

/** A stay that is not over: today between check-in and checkout, or still to come. */
export const isOpen = (s: GuestStay) => s.booking.booking_status !== "checked_out";

/** Everything the inbox adds to its list of chats. Throws on a database error. */
export async function inboxPeople(hotel: Hotel): Promise<InboxPeople> {
  const readAt = new Date().toISOString();
  const today = readAt.slice(0, 10);
  const chatsOf = () => supabase.from("conversations").select(SWITCHES).eq("hotel_id", hotel.id);
  const [stays, marked, silenced, requests] = await Promise.all([
    loadStays(hotel.id, today),
    chatsOf().gte("needs_person_at", "2000-01-01").order("needs_person_at", { ascending: true }).limit(1000),
    chatsOf().gte("bot_silenced_at", ago(QUIET_MS)).limit(1000),
    supabase
      .from("guest_requests")
      .select("conversation_id, request, status, alert_ids, created_at")
      .eq("hotel_id", hotel.id)
      .in("status", ["sent", "failed"])
      .gte("created_at", ago(FAILED_MS))
      .order("created_at", { ascending: true })
      .limit(1000),
  ]);
  const failed = marked.error ?? silenced.error ?? requests.error;
  if (failed) throw failed;

  type RequestRow = { conversation_id: string; request: string; status: string; alert_ids: string[] | null; created_at: string };
  const asked = (requests.data ?? []) as RequestRow[];
  // Meta can take a message and fail it later: the webhook writes that in alert_deliveries.
  const lost = await supabase
    .from("alert_deliveries")
    .select("provider_message_id")
    .eq("hotel_id", hotel.id)
    .eq("kind", "guest_request")
    .eq("status", "failed")
    .gte("created_at", ago(FAILED_MS))
    .limit(1000);
  if (lost.error) throw lost.error;
  const lostIds = new Set((lost.data ?? []).map((r) => r.provider_message_id as string));
  const notSent = asked.filter((r) => r.status === "failed" || r.alert_ids?.some((id) => lostIds.has(id)));

  const marks = ((marked.data ?? []) as SwitchRow[]).filter((r) => r.needs_person_at);
  const since = Math.min(Date.now() - QUIET_MS, ...marks.map((m) => time(m.needs_person_at)), ...notSent.map((r) => time(r.created_at)));
  const { data: sentRows, error } = await supabase
    .from("chat_messages")
    .select("conversation_id, sender_type, wa_message_id, created_at")
    .eq("hotel_id", hotel.id)
    .in("sender_type", ["admin", "bot"])
    .gte("created_at", new Date(since).toISOString())
    .order("created_at", { ascending: false })
    // shortcut: past 1000 sent messages an old mark can stay on after a reply, page through them when a hotel gets there
    .limit(1000);
  if (error) throw error;
  const personAt = personTimes((sentRows ?? []) as SentRow[]);

  const answered = marks.filter((m) => (personAt.get(m.id) ?? 0) > time(m.needs_person_at));
  if (answered.length) {
    // Tidy up, so an old mark doesn't make every later read go further back.
    for (const m of answered) {
      await supabase.from("conversations").update({ needs_person_at: null, needs_person_reason: null }).eq("id", m.id).eq("needs_person_at", m.needs_person_at);
    }
  }
  const waiting = new Map(marks.filter((m) => !answered.includes(m)).map((m) => [m.id, m]));
  const failedText = new Map(notSent.filter((r) => (personAt.get(r.conversation_id) ?? 0) < time(r.created_at)).map((r) => [r.conversation_id, r.request]));

  const stayOf = new Map<string, GuestStay>();
  for (const s of stays.filter(isOpen)) if (!stayOf.has(s.phone)) stayOf.set(s.phone, s);

  const ids = [...new Set([...waiting.keys(), ...failedText.keys(), ...personAt.keys(), ...((silenced.data ?? []) as SwitchRow[]).map((r) => r.id)])];
  const LIST = `phone, guest_name, guest_state, step, last_message_at, last_message_preview, unread_count, created_at, ${SWITCHES}`;
  const full = async (column: "id" | "phone", values: string[]) => {
    if (!values.length) return [];
    const { data, error } = await supabase.from("conversations").select(LIST).eq("hotel_id", hotel.id).in(column, values).limit(1000);
    if (error) throw error;
    return data as unknown as (ConversationListItem & SwitchRow)[];
  };
  const rows = new Map((await Promise.all([full("id", ids), full("phone", [...stayOf.keys()])])).flat().map((r) => [r.id, r]));

  const chats: Record<string, ChatPeople> = {};
  const pinned: ConversationListItem[] = [];
  for (const row of rows.values()) {
    const stay = stayOf.get(row.phone);
    chats[row.id] = {
      list: !stay ? null : stay.booking.check_in <= today ? "now" : "booked",
      stay: stay ? `${stay.rooms} · ${stayDates(stay.booking.check_in, stay.booking.check_out)}` : null,
      needsPerson: waiting.has(row.id) || failedText.has(row.id),
      reason: waiting.get(row.id)?.needs_person_reason ?? null,
      alertFailed: failedText.get(row.id) ?? null,
      quietUntil: quietUntil(row, personAt.get(row.id)),
    };
    const { id, phone, guest_name, guest_state, step, last_message_at, last_message_preview, unread_count, created_at } = row;
    if (stay || chats[row.id].needsPerson)
      pinned.push({ id, phone, guest_name: guest_name ?? stay?.booking.guest_name ?? null, guest_state, step, last_message_at, last_message_preview, unread_count, created_at });
  }
  return { bot: { on: botOnForAll(hotel), phones: testPhones() }, chats, pinned };
}
