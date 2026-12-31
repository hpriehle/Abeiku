// The booking bot for a hotel that books through its own site (aracuya.com): dates, guests, option,
// name, yes, how to pay, pay link. The site holds the dates and takes the money; a guest is told they
// are booked only when the site or its paid report says so. Texts: ./texts.ts, listed in docs/bot-pay.md.

import { interpretSiteMessage } from "@/lib/ai";
import { getConversation, getHotelRooms, upsertConversation, type Hotel } from "@/lib/db";
import { addDays, nightsBetween } from "@/lib/bookings/calendar-view";
import { dayText as dayOf, greetingName, guestPhone, loadStays, stayDates as daysOf, TEMPLATES, type GuestStay } from "@/lib/lifecycle/stays";
import { opsAlert } from "@/lib/ops/alerts";
import { recordBookingReport } from "@/lib/partner/booking-report";
import { reportDeps } from "@/lib/partner/report-deps";
import { supabase } from "@/lib/supabase/client";
import { logEvent } from "@/lib/whatsapp/chat-logger";
import { isSimulatorMode } from "@/lib/whatsapp/simulator-context";
import { parseSiteMessage, SITE_ROOMS } from "@/lib/whatsapp/site-ref";
import {
  trackedSendButtons as sendButtons,
  trackedSendCtaUrlButton as sendCtaUrlButton,
  trackedSendImage as sendImage,
  trackedSendText as sendText,
} from "@/lib/whatsapp/tracked-client";
import type { ButtonAction, Conversation, ConversationContext, ConversationStep, WhatsAppMessage } from "@/lib/whatsapp/types";
import { siteAvailability, siteCancel, siteHold, siteStatus, type HoldReply, type HoldRequest, type PayMethod, type SiteStatus, type Tier } from "./api";
import { aboutExtras, asksForStay, asksMore, hasClock, isoDate, isQuestion, isSureName, partsOf, readDates, readFor, readGuests, readIntent, readMethod, readName, readNights, readPriceAsk, readRooms, readStay, readUntil, stayPart, wantsPerson, wantsStay, type Dates, type Intent } from "./read";
import { B, isDown, money, T } from "./texts";

/** Only a person can take this further. The guest has been told so. */
export interface NeedsPerson {
  kind: "needs_person";
  /** For staff: what the guest wants or what went wrong. */
  reason: string;
  /** The site's booking ref (ARC-…), when it is about one. */
  bookingId?: string;
}
type Result = NeedsPerson | void;

type Ask = "dates" | "nights" | "guests" | "option" | "name" | "confirm" | "method" | "ended";

type Hold = HoldReply & Omit<HoldRequest, "phone">;

/** What one message told us. */
interface Found {
  dates?: Dates;
  guests?: number;
  rooms?: number;
}

/** What the chat knows so far; kept in conversations.context.site. */
interface Draft {
  /** The question that is open. */
  ask?: Ask;
  checkIn?: string;
  checkOut?: string;
  guests?: number;
  rooms?: number;
  /** The options last read from the site, for these dates. */
  tiers?: Tier[];
  name?: string;
  /** May be no name: used after their Yes to "Should the booking be under …?". */
  meantName?: string;
  /** One key per attempt, plus the way to pay: `of` is what it was made for, another choice gets another key. */
  attempt?: { key: string; of: string };
  /** The unpaid hold with a live pay link. */
  hold?: Hold;
  /** Ended holds, newest first: their pay page may still take money. */
  old?: Hold[];
  /** The newest booking form message already used. */
  form?: { at: string; ref?: string; link?: string; what?: string; checkIn?: string; checkOut?: string };
  /** "We have your request for …": kept until it has been said. */
  lead?: string;
  /** Dates we only think the guest means; used after their Yes to "Do you mean …?". */
  meant?: Found;
  /** "Keep these dates or cancel them?" is open: only the tap on Cancel releases the hold. `wants`: what comes after it. */
  release?: { kind: "cancel" | "change"; wants?: Found };
  lastId?: string;
}

interface Turn {
  hotel: Hotel;
  phone: string;
  conversation: Conversation;
  d: Draft;
  text: string;
  today: string;
  stay?: GuestStay;
  /** Said once, in front of the next question. */
  lead?: string;
}

const GUESTS_PER_ROOM = 2; // the contract's limit
const MAX_GUESTS = GUESTS_PER_ROOM * SITE_ROOMS.length;

const STEPS: Record<Ask, ConversationStep> = {
  dates: "date_selection",
  nights: "date_selection",
  guests: "guest_count",
  option: "room_selection",
  name: "guest_info",
  confirm: "confirmation",
  method: "payment_choice",
  ended: "idle",
};

/** Dates nearly a year away or more carry their year. */
const withYear = (text: string, first: string, last = first) => (nightsBetween(new Date().toISOString().slice(0, 10), first) > 300 ? `${text} ${last.slice(0, 4)}` : text);
const dayText = (day: string) => withYear(dayOf(day), day);
const stayDates = (checkIn: string, checkOut: string) => withYear(daysOf(checkIn, checkOut), checkIn, checkOut);
const labelOf = (rooms: number) => SITE_ROOMS[rooms - 1];
const what = (b: { rooms: number; checkIn: string; checkOut: string }) => `${labelOf(b.rooms)}, ${stayDates(b.checkIn, b.checkOut)}`;
const stayText = ({ booking, rooms }: GuestStay) => `${rooms}, ${stayDates(booking.check_in, booking.check_out)}`;
const refOf = (stay: GuestStay) => (stay.booking as { external_ref?: string | null }).external_ref ?? undefined;
/** What a Yes or a way to pay was shown for: an old button must not agree to something newer. */
const choiceOf = (d: Draft) => `${d.checkIn}_${d.checkOut}_${d.rooms}_${d.guests}`;
const button = (id: string, title: string): ButtonAction => ({ id, title });
const pageUrl = (t: Turn) =>
  `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/booking/dates?${new URLSearchParams({ hotel: t.hotel.slug, phone: t.phone, guests: String(t.d.guests ?? 1), ...(isSimulatorMode() ? { sim: "1" } : {}) })}`;

async function save(t: Turn) {
  if (t.d.ask || t.d.hold) t.d.lead = undefined;
  const context = { ...t.conversation.context, site: t.d } as ConversationContext;
  await upsertConversation(t.hotel.id, t.phone, { step: t.d.hold ? "payment_pending" : t.d.ask ? STEPS[t.d.ask] : "idle", context });
}

/** Stores the draft first: a message that can't be sent must not lose what the guest told us. */
async function say(t: Turn, text: string, buttons?: ButtonAction[]) {
  await save(t);
  await (buttons ? sendButtons(t.phone, text, buttons) : sendText(t.phone, text));
}

async function person(t: Turn, text: string, reason: string, bookingId?: string): Promise<NeedsPerson> {
  const needs: NeedsPerson = { kind: "needs_person", reason, ...(bookingId ? { bookingId } : {}) };
  // The request must reach a person even when the guest's answer can't be sent.
  await say(t, text).catch((err) => opsAlert("site-booking", `A bot answer for ${t.hotel.name} was not sent`, err));
  return needs;
}
/** person(), and then the open question again (`next`). */
async function handOver(t: Turn, next: () => Promise<Result> = () => again(t), text: string = T.person, reason = asks(t)): Promise<Result> {
  const needs = await person(t, text, reason, t.d.hold?.bookingId ?? (t.stay && refOf(t.stay)));
  // The person comes first: a question that can't be sent must not lose them.
  return (await next().catch((err) => void console.error("[site-booking] asking again:", (err as Error)?.message))) ?? needs;
}
const asks = (t: Turn) => `Asks: "${t.text.replace(/\s+/g, " ").slice(0, 300)}"`;

const funnel = (t: Turn, funnelStep: string) =>
  logEvent({ hotelId: t.hotel.id, conversationId: t.conversation.id, phone: t.phone, eventType: "funnel_step", funnelStep });

// --- One message ---

/** Answers one guest message. Call it after the message is stored. */
export async function handleSiteBooking(hotel: Hotel, phone: string, message: WhatsAppMessage, conversation: Conversation): Promise<Result> {
  // Nothing was asked or said.
  if (["reaction", "sticker", "unsupported", "system"].includes(message.type as string)) return;

  const d: Draft = { ...(conversation.context as { site?: Draft })?.site };
  if (message.id && d.lastId === message.id) return; // Meta delivers a webhook again when we were slow
  d.lastId = message.id;

  const today = new Date().toISOString().slice(0, 10);
  const pressed = message.interactive?.button_reply ?? message.interactive?.list_reply;
  const text = (message.text?.body ?? message.button?.text ?? pressed?.title ?? "").trim();
  const mine = guestPhone(phone);
  const stay = (await loadStays(hotel.id, today)).find((s) => s.phone === mine && s.booking.booking_status !== "checked_out");
  const t: Turn = { hotel, phone, conversation, d, text, today, stay };

  if (d.hold) {
    // The paid report came: this booking is done.
    if (stay && refOf(stay) === d.hold.bookingId) t.d = finished(d);
    else if (Date.parse(d.hold.expiresAt) <= Date.now()) {
      const s = await siteStatus(d.hold.bookingId);
      if (s.ok && s.status !== "hold") {
        // Told when the report came, or the stay is over: no "your payment has arrived" now.
        const old = s.status === "confirmed" && ((await recordPaid(t, d.hold)) === "known" || d.hold.checkOut < today);
        if (!old && paidStatus(s.status)) return paidThenAsked(t, d.hold, s.status);
        if (old) t.d = finished(d);
        else endHold(t);
      }
    }
  }
  if (!t.d.hold && !t.d.ask && !stay) {
    await readForm(t);
    if (t.d.checkIn && t.d.checkIn >= today) t.lead = t.d.lead;
  }

  if (!text) return person(t, T.received, `Sent: ${message.type}`, t.d.hold?.bookingId ?? (stay && refOf(stay)));
  if (pressed?.id.startsWith("site_")) return onButton(t, pressed.id.slice(5));
  // The site's ready-made text has its own form: nothing in it to guess.
  const written = parseSiteMessage(text);
  if (written?.checkIn && written.checkOut && written.checkIn >= today) {
    const found: Found = { dates: { checkIn: written.checkIn, checkOut: written.checkOut }, guests: written.guests ?? undefined, rooms: written.room ? SITE_ROOMS.indexOf(written.room) + 1 : undefined };
    // What the guest wrote around the form's own lines.
    const added = text.replace(/^[\w-]+:.*$/gm, "").trim();
    if (wantsPerson(added)) return act(t, "person");
    return isQuestion(added) ? (t.d.hold ? readWithAI(t, added) : takeAndAnswer(t, found, added)) : take(t, found);
  }
  return onTyped(t);
}

/** The payment came just before this message: say so, and still pass on what the guest asks. */
async function paidThenAsked(t: Turn, h: Hold, status: SiteStatus): Promise<Result> {
  const told = await tellStatus(t, h, status);
  const answered = !wantsPerson(t.text) && (!isQuestion(t.text) || /\b(?:paid|payment|money|confirmed|booked|received?)\b/i.test(t.text));
  if (answered) return told;
  return person(t, T.person, [told?.reason, asks(t)].filter(Boolean).join(". "), h.bookingId);
}

/** Forget the booking in progress, keep what later questions need. */
const finished = (d: Draft): Draft => ({ lastId: d.lastId, form: d.form, old: d.old });

function endHold(t: Turn) {
  const { d } = t;
  if (d.hold) d.old = [d.hold, ...(d.old ?? [])].slice(0, 3);
  d.hold = undefined;
  d.attempt = undefined;
  d.tiers = undefined;
  d.release = undefined;
  d.ask = "ended";
}

/** Someone who filled in the site's form, or sent the site's ready-made text, is not asked again what they wrote there. */
async function readForm(t: Turn) {
  const { d, today } = t;
  const written = parseSiteMessage(t.text);
  if (written) {
    const { checkIn, checkOut } = written;
    if (checkIn && checkOut && checkIn >= today) {
      Object.assign(d, { checkIn, checkOut, tiers: undefined });
      if (written.room) d.rooms = SITE_ROOMS.indexOf(written.room) + 1;
      if (written.guests && written.guests <= MAX_GUESTS) d.guests = written.guests;
      if (written.name) d.name = written.name;
      d.lead = T.form(greetingNameOr(d.name), d.rooms ? what({ rooms: d.rooms, checkIn, checkOut }) : stayDates(checkIn, checkOut));
    }
    return;
  }

  const { data, error } = await supabase
    .from("chat_messages")
    .select("raw_payload, created_at")
    .eq("hotel_id", t.hotel.id)
    .eq("conversation_id", t.conversation.id)
    .eq("message_type", "template")
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) return console.error("[site-booking] form message lookup:", error.message);
  type Payload = { template?: { name?: string; bodyParams?: string[] }; booking_ref?: string } | null;
  const form = data?.find((m) => (m.raw_payload as Payload)?.template?.name === "booking_request_received");
  if (!form || form.created_at <= (d.form?.at ?? "")) return;

  const { template, booking_ref } = form.raw_payload as NonNullable<Payload>;
  const [name = "", rooms = "", dates = "", , link] = template?.bodyParams ?? [];
  const read = readDates(dates, String(form.created_at).slice(0, 10));
  d.form = { at: form.created_at, ref: booking_ref };
  if (!read || typeof read === "string" || !read.checkOut || read.checkIn < today) return;
  Object.assign(d, { checkIn: read.checkIn, checkOut: read.checkOut, guests: undefined, tiers: undefined });
  d.rooms = readRooms(rooms) ?? undefined;
  // The form's own word for "no usable name".
  d.name = name && name !== "there" ? name : undefined;
  const request = `${rooms}, ${stayDates(read.checkIn, read.checkOut)}`;
  Object.assign(d.form, { link, what: request, checkIn: read.checkIn, checkOut: read.checkOut });
  d.lead = T.form(d.name ?? "", request);
}

/** The site holds a form guest's dates for up to 35 minutes, and the message goes out just after that starts. */
const FORM_HOLD_MS = 40 * 60_000;
const isFormStay = (d: Draft) => !!d.form?.link && d.form.checkIn === d.checkIn && d.form.checkOut === d.checkOut;
const formHolds = (d: Draft) => isFormStay(d) && Date.now() - Date.parse(d.form!.at) < FORM_HOLD_MS;

/** The link the form guest already has: it opens their payment page, or the booking page once the hold is over. */
async function sendFormLink(t: Turn) {
  await save(t);
  await sendCtaUrlButton(t.phone, T.formLink(t.lead ?? "", t.d.form!.what!), B.pay, t.d.form!.link!);
}
const greetingNameOr = (name?: string) => (name ? greetingName(name) : "");

// --- Buttons ---

async function onButton(t: Turn, id: string): Promise<Result> {
  const { d } = t;
  const [name, ...rest] = id.split("_");
  const forThis = rest.join("_") === choiceOf(d);
  switch (name) {
    case "book":
      return act(t, "book");
    case "rooms":
      return act(t, "rooms");
    case "person":
      return act(t, "person");
    case "cancel":
      return act(t, "cancel");
    case "change":
      return act(t, "change");
    case "again":
      // Same dates after the link ended.
      return advance(t);
    case "dates":
      if (isDay(rest[0]) && isDay(rest[1]) && rest[0] >= t.today && rest[1] > rest[0]) return take(t, { dates: { checkIn: rest[0], checkOut: rest[1] } });
      return newDates(t);
    case "guests":
      return newGuests(t);
    case "meant":
      return d.meant?.dates && rest.join("_") === meantId(d.meant) ? take(t, d.meant) : again(t);
    case "name":
      if (d.ask !== "name") return again(t);
      if (rest[0] && rest.join("_") === d.meantName) return takeName(t, d.meantName);
      if (!rest[0]) d.meantName = undefined;
      return advance(t);
    case "keep":
      return d.hold ? sendLink(t) : again(t);
    case "release":
      return release(t, rest[0], rest[1] === "change" ? "change" : "cancel");
    case "option":
      return take(t, { rooms: Number(rest[0]) });
    case "yes":
      if (d.hold) return sendLink(t);
      return forThis ? agreed(t) : advance(t);
    case "momo":
    case "card":
      // No hold and no yes for exactly this: show where we are instead.
      if (!forThis || (!d.hold && d.ask !== "method")) return d.hold ? sendLink(t) : advance(t);
      return hold(t, name);
  }
  return onTyped(t);
}
const meantId = ({ dates }: Found) => `${dates!.checkIn}_${dates!.checkOut ?? ""}`;
const isDay = (v: string | undefined): v is string => /^\d{4}-\d{2}-\d{2}$/.test(v ?? "") && isoDate(...(v!.split("-").map(Number) as [number, number, number])) === v;

// --- Typed messages ---

/** The one gate in front of every step: a question is answered and changes nothing, only plain words fill in or change a booking. */
const onTyped = (t: Turn) => (isQuestion(t.text) || readIntent(t.text) === "price" ? onQuestion(t) : onText(t));

/**
 * Answers what is certain, hands the rest to a person, then asks the open question again. The name, dates, guests, option,
 * way to pay and hold stay as they are; days named before any are chosen are shown back, and used only after a Yes.
 */
async function onQuestion(t: Turn): Promise<Result> {
  const { d, text, today } = t;
  let intent = readIntent(text);
  if (intent === "person") return act(t, intent);
  // With a later step open these would only repeat it.
  if ((intent === "greeting" && (d.ask || d.hold)) || (intent === "book" && (d.hold || (d.ask && !["dates", "ended"].includes(d.ask))))) intent = null;

  const method = d.ask === "method" || d.hold || !t.stay ? readMethod(text) : null;
  // "Can I pay by card?": the link changes on the tap, or on plain words like "card".
  if (method && d.hold && d.hold.method !== method) return say(t, T.otherMethod(method), [button("site_keep", B.keepLink), button(`site_${method}_${choiceOf(d)}`, B[method])]);
  if (method) return sayMethods(t);
  if (intent === "link") return act(t, intent);

  // "Is there a second room?", "can we be 6 with a baby?": about more than the stay; only plain dates in it are read.
  const plain = stayPart(text);
  const more = !intent && plain !== text.replace(/\s+/g, " ");
  if (more && (d.hold || (t.stay && !d.ask))) return readWithAI(t);
  const standing = onStanding(t, intent);
  if (standing) return standing;

  const inPlain = more ? readStay(plain, today).dates : null;
  const read: Details = !more ? readDetails(t, text, intent) : inPlain && typeof inPlain === "object" ? readDetails(t, plain, null) : {};
  let named: Found | undefined = read.dates ? read : read.unsure;
  if (more && named) named = { dates: named.dates };
  let question = more || asksMore(text, today) ? text : undefined;
  // Part of it is a booking, the rest a question: "8 to 10 January for 2. Is breakfast included?"
  const parts = partsOf(text);
  if (!more && !read.dates && parts.length > 1 && !readStay(text, today, d.ask === "dates").clear) {
    const clear = parts.filter((part) => readStay(part, today).clear);
    const rest = parts.filter((part) => !clear.includes(part));
    const booking = clear.length && rest.some(isQuestion) ? readDetails(t, clear.join(" "), intent) : {};
    // Another day in the rest may change the first.
    if ((booking.dates || booking.unsure) && !rest.some((part) => !isQuestion(part) && readStay(part, today).dates)) {
      named = booking.dates ? booking : booking.unsure;
      question = rest.join(" ");
    }
  }

  if (named?.guests && named.guests > MAX_GUESTS) return handOver(t, undefined, T.tooMany(named.guests), `A group of ${named.guests}. ${asks(t)}`);
  const offer = named && !d.checkOut ? () => askMeant(t, named) : undefined;
  if (question && (named || !intent)) return readWithAI(t, question, offer);
  if (named) {
    if (offer && intent !== "price") return offer();
    return quote(t, named, offer);
  }
  if (read.again) {
    if (d.checkIn) return handOver(t);
    const askAgain = () => {
      Object.assign(d, { ask: "dates", meant: undefined } satisfies Draft);
      return askDates(t, read.again!);
    };
    // A day that has passed is a certain answer; "for Christmas" has none.
    return read.again === T.datesExact ? handOver(t, askAgain) : askAgain();
  }

  switch (intent) {
    case "price": {
      const { plain: known, guests } = readPriceAsk(text);
      // "What does a week cost?" before the dates: no price we know.
      return known || d.checkOut || (guests && guests > MAX_GUESTS) ? act(t, intent) : handOver(t);
    }
    case "cancel":
      return handOver(t);
    case "change":
      return d.ask && d.checkIn && d.ask !== "ended" ? act(t, intent) : handOver(t);
    case "book":
      return d.ask ? again(t) : act(t, intent);
    default:
      return intent ? act(t, intent) : readWithAI(t);
  }
}

/** The price of a stay that is only asked about; the booking in progress stays as it is. */
async function quote(t: Turn, { dates, guests, rooms }: Found, next: () => Promise<Result> = () => (t.d.ask || !t.lead ? again(t) : advance(t))): Promise<Result> {
  const { checkIn, checkOut } = dates!;
  const free = checkOut ? await siteAvailability(checkIn, checkOut) : undefined;
  const fitting = free?.ok ? free.tiers.filter((tier) => tier.rooms * GUESTS_PER_ROOM >= (guests ?? t.d.guests ?? 1)) : [];
  const chosen = fitting.filter((tier) => tier.rooms === (rooms ?? t.d.rooms));
  if (!fitting.length || (rooms && !chosen.length)) return handOver(t, next);
  await say(t, T.prices(stayDates(checkIn, checkOut!), chosen.length ? chosen : fitting));
  return next();
}

async function onText(t: Turn): Promise<Result> {
  const { d, text } = t;
  const intent = readIntent(text);
  // Before anything reads a number or a name.
  if (intent === "person") return act(t, intent);

  // Before the rest: "I want to pay by card" also asks for the link.
  const method = d.ask === "method" || d.hold ? readMethod(text) : null;
  if (method) return hold(t, method);
  // These mean the same whatever we asked.
  if (intent && ["paid", "cancel", "link"].includes(intent)) return act(t, intent);

  if (d.ask === "name" && d.meantName && intent === "yes") return takeName(t, d.meantName);
  if (d.ask === "name" && intent === "no") d.meantName = undefined;
  if (d.ask === "name" && !intent) {
    const name = readName(text);
    // The same once more is a yes.
    if (name && (name === d.meantName || isSureName(text, name, t.conversation.guest_name ?? undefined))) return takeName(t, name);
    if (name) {
      d.meantName = name;
      return advance(t);
    }
  }
  if (d.ask === "confirm" && intent === "yes") return agreed(t);
  if (d.ask === "confirm" && intent === "no") return act(t, "change");
  if (d.ask === "ended" && intent === "yes") return advance(t);
  if (d.meant && (d.ask === "dates" || d.ask === "nights")) {
    if (intent === "yes") return take(t, d.meant);
    if (intent === "no" && d.ask === "dates") return newDates(t);
    // The arrival day stands: only the nights are open.
    if (intent === "no") {
      d.meant = undefined;
      return advance(t);
    }
  }
  if ((d.ask === "ended" || d.ask === "dates") && intent === "no") return act(t, "cancel");

  const standing = onStanding(t, intent);
  if (standing) return standing;

  const read = readDetails(t, text, intent);
  if (read.dates || read.guests || read.rooms) return take(t, read);
  if (read.unsure) return askMeant(t, read.unsure);
  if (read.again) {
    d.ask = "dates";
    d.meant = undefined;
    return askDates(t, read.again);
  }

  // Which card decides the currency.
  if (d.ask === "method" && (intent === "momo" || intent === "card" || /\bcard\b/i.test(text))) return askMethod(t);
  if (intent) return act(t, intent);
  return readWithAI(t);
}

async function takeName(t: Turn, name: string): Promise<Result> {
  Object.assign(t.d, { name, meantName: undefined } satisfies Draft);
  await funnel(t, "guest_info");
  return advance(t);
}

/** With a stay held or paid, nothing typed changes it. Answers nothing when there is no such stay. */
function onStanding(t: Turn, intent: Intent | null): Promise<Result> | undefined {
  const { d, stay, text } = t;
  const whole = readStay(text, t.today, d.ask === "dates");
  const change = intent === "change" || (whole.clear && !!whole.dates && /\b(?:instead|change|move|switch)\b/i.test(text) && !(isQuestion(text) && /\blater\b/i.test(text)));
  if (d.hold) return onTextWhileHeld(t, intent, change);
  if (!stay || d.ask || intent === "book") return;
  const { booking } = stay;
  const other = whole.clear && whole.numbers && typeof whole.dates === "object" && whole.dates?.checkOut && (whole.dates.checkIn !== booking.check_in || whole.dates.checkOut !== booking.check_out);
  if (change || other) return paidChange(t);
  return intent && intent !== "price" ? act(t, intent) : readWithAI(t);
}

/** A stay is held and the link is out: what the guest says changes nothing. A clear wish for something else gets a question. */
async function onTextWhileHeld(t: Turn, intent: Intent | null, change: boolean): Promise<Result> {
  const { d, text, today } = t;
  const h = d.hold!;
  const { dates, clear } = readStay(text, today);
  const wants: Found = {};
  if (dates && typeof dates === "object" && (clear || change) && (dates.checkOut || change)) wants.dates = { checkIn: dates.checkIn, checkOut: dates.checkOut };
  if (clear) {
    wants.guests = readGuests(text) ?? readFor(text) ?? undefined;
    wants.rooms = readRooms(text) ?? undefined;
  }
  const other =
    (wants.dates && (wants.dates.checkIn !== h.checkIn || (wants.dates.checkOut ?? h.checkOut) !== h.checkOut)) || (wants.guests ?? h.guests) !== h.guests || (wants.rooms ?? h.rooms) !== h.rooms;
  // "Is 15 to 17 January free?" asks for no change, and the link is no answer to it.
  const question = isQuestion(text);
  if (intent === "price" && (!wants.dates || other)) return act(t, intent);
  if (other && question && !change && !((wants.dates || wants.rooms) && /\b(?:(?:can|could|may) (?:i|we)|possible|want|like)\b.*\b(?:come|book|stay|be|take|move|make|get|arrive|reserve|extend|instead)\b/i.test(text))) return readWithAI(t);
  if (other) return askRelease(t, "change", wants);
  if (wants.dates || (!question && (wants.guests || wants.rooms))) return sendLink(t);
  if (change) return askRelease(t, "change");
  if (d.release && (intent === "yes" || intent === "no")) return askRelease(t, d.release.kind, d.release.wants);
  if (/^\W*(?:please )?keep\b/i.test(text)) return sendLink(t);
  // "My momo is not working" chooses nothing; only readMethod() does.
  return intent && intent !== "momo" && intent !== "card" ? act(t, intent) : readWithAI(t);
}

/** `unsure`: to be asked back first. `again`: the text that asks for the dates once more. */
type Details = Found & { unsure?: Found; again?: string };

/** The dates, guests and rooms a message clearly gives for a booking being made; nothing from a message about something else. */
function readDetails(t: Turn, text: string, intent: Intent | null): Details {
  const { d, today } = t;
  const question = isQuestion(text);
  const { dates, clear, numbers } = readStay(text, today, d.ask === "dates");
  const wants = wantsStay(text) && !aboutExtras(text);
  const range = !!dates && typeof dates === "object" && !!dates.checkOut;
  // "Are you there today?" has only words of a booking too, but asks for no room.
  const stays = d.ask === "dates" || d.ask === "nights" || numbers || range || /\b(?:rooms?|stay|book(?:ing)?|reserve|come|coming|arriv\w*|check-?in|nights?|house|available|availability|dates?|we-?ekend|weekend)\b/i.test(text);
  const day = typeof dates === "object" ? dates : null;
  // With the dates known, "we arrive Friday at 6pm" or "8 January" alone says something about them, not other ones.
  const remark = !!day && !range && (hasClock(text) || (!!d.checkOut && !numbers)) && d.ask !== "dates" && intent !== "change";
  const sure = clear ? stays && !remark && (!question || asksForStay(text)) : wantsStay(text) && !question && numbers && range;
  const found: Details = {};

  if (dates && (sure || (!question && (d.ask === "dates" || wants)))) {
    if (dates === "past") return { again: T.datesPast };
    if (dates === "order") return { again: T.datesOrder };
    if (dates === "vague") return { again: T.datesExact };
  }
  if (dates && typeof dates === "object") {
    const { unsure, ...days } = dates;
    if (sure && !unsure) found.dates = days;
    // "Can we come on Friday?", "are you open 5 to 7 March?": may be meant as dates.
    else if (sure || (question && clear && !hasClock(text) && (range ? numbers : /\bcome\b/i.test(text) && (!d.ask || d.ask === "dates"))) || (numbers && ((wants && (range || !question)) || (!question && d.ask === "dates")))) found.unsure = { dates: days };
  }

  const answers = (ask: Ask) => d.ask === ask && !question;
  if (!found.dates && !found.unsure && d.checkIn) {
    const nights = clear || answers("nights") ? readNights(text, d.ask === "nights") : null;
    // "One more night" counts from the checkout.
    const from = (/\bmore (?:nights?|weeks?)\b/i.test(text) && d.checkOut) || d.checkIn;
    if (nights && d.ask) found.dates = { checkIn: d.checkIn, checkOut: addDays(from, nights) };
  }
  // "Until the 10th" answers how many nights.
  if (d.ask === "nights" && d.checkIn && !found.dates?.checkOut) {
    const until = question && (hasClock(text) || !/\b(?:until|till?|through|leav\w*|depart\w*|check ?-?out)\b/i.test(text)) ? null : remark ? null : readUntil(text, d.checkIn);
    if (until === "order") return { again: T.datesOrder };
    if (until) found.dates = { checkIn: d.checkIn, checkOut: until };
  }
  const usable = !!found.dates || !!found.unsure || (!question && (clear || wants));
  const guests = usable || answers("guests") ? (readGuests(text, d.ask === "guests") ?? (dates || intent === "book" ? readFor(text) : null) ?? undefined) : undefined;
  const rooms = usable || answers("option") ? (readRooms(text, d.ask === "option") ?? undefined) : undefined;
  if (found.unsure) return { unsure: { ...found.unsure, guests, rooms } };
  return { ...found, guests, rooms };
}

/** Shows the dates back and uses them only after a Yes. */
async function askMeant(t: Turn, meant: Found): Promise<void> {
  const { checkIn, checkOut } = meant.dates!;
  if (t.d.ask !== "nights") t.d.ask = "dates";
  t.d.meant = meant;
  return say(t, T.datesMean(checkOut ? stayDates(checkIn, checkOut) : dayText(checkIn)), [button(`site_meant_${meantId(meant)}`, B.yes), button("site_dates", B.otherDates)]);
}

/** Uses what the message told us, then asks for what is still missing. */
async function take(t: Turn, found: Found): Promise<Result> {
  if (t.d.hold) return askRelease(t, "change", found);
  return apply(t, found) ?? advance(t);
}

function apply(t: Turn, found: Found): Promise<NeedsPerson> | undefined {
  const { d } = t;
  d.meant = undefined;
  if (found.guests && found.guests > MAX_GUESTS) {
    return person(t, T.tooMany(found.guests), `A group of ${found.guests}${d.checkIn && d.checkOut ? `, ${stayDates(d.checkIn, d.checkOut)}` : ""}`);
  }
  if (found.dates) {
    d.checkIn = found.dates.checkIn;
    d.checkOut = found.dates.checkOut;
    d.tiers = undefined;
  }
  if (found.guests) d.guests = found.guests;
  if (found.rooms) d.rooms = found.rooms;
}

async function takeAndAnswer(t: Turn, found: Details, question: string): Promise<Result> {
  return apply(t, found) ?? readWithAI(t, question, () => advance(t));
}

/** Asks the open question once more, after something else was answered. */
async function again(t: Turn): Promise<Result> {
  const { d } = t;
  if (d.hold) {
    const s = await siteStatus(d.hold.bookingId);
    // The guest has had an answer already: a site that is down needs no second one.
    if (!s.ok) return;
    if (d.release && s.status === "hold") return askRelease(t, d.release.kind, d.release.wants);
    return s.status === "hold" && Date.parse(d.hold.expiresAt) > Date.now() ? payLink(t) : tellStatus(t, d.hold, s.status);
  }
  if (!d.ask) return;
  if ((d.ask === "dates" || d.ask === "nights") && d.meant) return askMeant(t, d.meant);
  if (d.ask === "ended") return ended(t);
  if (d.ask === "method") return askMethod(t);
  return advance(t);
}

/** Asks whether to keep the held dates. Nothing is released before the tap on "Cancel them". */
async function askRelease(t: Turn, kind: "cancel" | "change", wants?: Found): Promise<Result> {
  const h = t.d.hold!;
  const s = await siteStatus(h.bookingId);
  if (!s.ok) return person(t, T.siteDown, `The site did not answer (${s.code}) about ${what(h)}. ${asks(t)}`, h.bookingId);
  if (paidStatus(s.status)) return paidMeanwhile(t, h.bookingId, s.status, h);
  if (s.status !== "hold") return tellStatus(t, h, s.status);
  t.d.release = { kind, wants };
  const dates = wants?.dates?.checkOut ? stayDates(wants.dates.checkIn, wants.dates.checkOut) : "";
  return say(t, kind === "cancel" ? T.keepOrCancel(what(h)) : T.keepOrChange(what(h), dates), [button("site_keep", B.keep), button(`site_release_${h.bookingId}_${kind}`, B.release)]);
}

/** The tap on "Cancel them": the only way a hold is released for the guest. */
async function release(t: Turn, bookingId: string, kind: "cancel" | "change"): Promise<Result> {
  const { d, stay } = t;
  const wants = d.release?.wants;
  if (d.hold) {
    // An old button for another hold.
    if (d.hold.bookingId !== bookingId) return sendLink(t);
    const stopped = await cancelHold(t);
    if (stopped) return stopped;
    if (kind === "cancel") {
      t.d = finished(d);
      return say(t, T.released);
    }
    t.lead = T.releasedForChange;
    return wants ? take(t, wants) : newDates(t);
  }
  if (d.ask === "ended") return act(t, kind === "cancel" ? "cancel" : "change");
  if (d.ask) return again(t);
  return stay ? paidChange(t) : say(t, T.dropped);
}

/** Asks for the next thing we don't know; with everything known, the summary. */
async function advance(t: Turn): Promise<Result> {
  const { d } = t;
  if (d.hold) return sendLink(t);
  if (d.checkIn && d.checkIn < t.today) d.checkIn = d.checkOut = undefined;
  const lead = t.lead ? `${t.lead} ` : "";

  if (!d.checkIn) {
    d.ask = "dates";
    return askDates(t, lead + T.dates);
  }
  if (!d.checkOut) {
    d.ask = "nights";
    return say(t, lead + T.nights(dayText(d.checkIn)));
  }

  const dates = stayDates(d.checkIn, d.checkOut);
  if (!d.tiers) {
    const free = await siteAvailability(d.checkIn, d.checkOut);
    if (!free.ok) {
      if (free.code === "invalid") return noDates(t, lead + T.datesRefused);
      return person(t, T.siteDown, `The site did not answer (${free.code}). Wants ${dates}${d.guests ? `, ${d.guests} guests` : ""}`);
    }
    await funnel(t, "dates_entered");
    // Taken by the guest's own hold on the site.
    if (!free.tiers.length && formHolds(d)) return sendFormLink(t);
    if (!free.tiers.length) return soldOut(t, lead + T.soldOut(dates));
    d.tiers = free.tiers;
  }

  if (!d.guests) {
    d.ask = "guests";
    return say(t, lead + T.guests(dates));
  }

  const fitting = d.tiers.filter((tier) => tier.rooms * GUESTS_PER_ROOM >= d.guests!);
  if (!fitting.length) return noDates(t, `${lead}${T.tooFew(d.guests)} ${T.otherDates}`);
  const chosen = fitting.find((tier) => tier.rooms === d.rooms);
  if (!chosen) {
    d.rooms = undefined;
    d.ask = "option";
    return say(t, (t.lead ? `${t.lead}\n\n` : "") + T.options(dates, fitting), fitting.slice(0, 3).map((tier) => button(`site_option_${tier.rooms}`, tier.label)));
  }
  if (d.ask === "option") await funnel(t, "room_selected");

  if (!d.name) {
    d.ask = "name";
    if (d.meantName) return say(t, lead + T.nameMean(d.meantName), [button(`site_name_${d.meantName}`, B.yes), button("site_name", B.otherName)]);
    return say(t, lead + T.name);
  }

  d.ask = "confirm";
  return say(t, lead + T.summary(what(d as Hold), d.guests, d.name, chosen.totalGhs), [
    button(`site_yes_${choiceOf(d)}`, B.yes),
    button("site_change", B.change),
    button("site_cancel", B.cancel),
  ]);
}

async function askDates(t: Turn, text: string) {
  await save(t);
  await sendCtaUrlButton(t.phone, text, B.pickDates, pageUrl(t));
}

/** These dates won't do: ask for others. */
async function noDates(t: Turn, text: string) {
  Object.assign(t.d, { checkIn: undefined, checkOut: undefined, tiers: undefined, ask: "dates", meant: undefined } satisfies Draft);
  return askDates(t, text);
}

/** Says so, with the nearest free dates of the same length when there are any. */
async function soldOut(t: Turn, sorry: string): Promise<void> {
  const { checkIn, checkOut, guests = 1 } = t.d as Required<Draft>;
  const near = [1, -1, 2, -2, 3, 7].map((n) => [addDays(checkIn, n), addDays(checkOut, n)]).filter(([from]) => from >= t.today);
  const answers = await Promise.all(near.map(([from, to]) => siteAvailability(from, to)));
  const free = near.filter((_, i) => {
    const a = answers[i];
    return a.ok && a.tiers.some((tier) => tier.rooms * GUESTS_PER_ROOM >= guests);
  });
  if (!free.length) return noDates(t, `${sorry} ${T.otherDates}`);

  Object.assign(t.d, { checkIn: undefined, checkOut: undefined, tiers: undefined, ask: "dates" } satisfies Draft);
  const short = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  await say(t, `${sorry} ${T.otherDatesFree}`, [
    ...free.slice(0, 2).map(([from, to]) => button(`site_dates_${from}_${to}`, `${short(from)} to ${short(to)}`)),
    button("site_dates", B.otherDates),
  ]);
}

// --- What the guest wants ---

async function act(t: Turn, intent: Intent): Promise<Result> {
  const { d, stay } = t;
  switch (intent) {
    case "person":
      return person(t, T.person, asks(t), d.hold?.bookingId ?? (stay && refOf(stay)));
    case "paid":
      return claimsPaid(t);
    case "thanks":
      return say(t, d.hold ? T.waiting : T.thanks);
    case "bye":
      if (d.hold || d.ask) return again(t);
      return say(t, stay ? T.bye : T.thanks);
    case "rooms":
      await showRooms(t);
      return again(t);

    case "cancel": {
      if (d.hold) return askRelease(t, "cancel");
      if (d.ask) {
        t.d = finished(d);
        return say(t, T.dropped);
      }
      return stay ? paidChange(t) : person(t, T.person, asks(t), d.form?.ref);
    }

    case "change":
      if (d.hold) return askRelease(t, "change");
      if (d.ask && d.checkIn && d.ask !== "ended") {
        return say(t, T.change, [button("site_dates", B.dates), ...(d.guests ? [button("site_guests", B.guests)] : []), ...(d.rooms ? [button("site_cancel", B.cancel)] : [])]);
      }
      return stay ? paidChange(t) : d.ask || t.lead ? newDates(t) : person(t, T.person, asks(t), d.form?.ref);

    case "link":
      if (d.hold) return sendLink(t);
      if (isFormStay(d)) return sendFormLink(t);
      if (!d.ask && !t.lead) return person(t, T.person, asks(t), (stay && refOf(stay)) ?? d.form?.ref);
      if (isQuestion(t.text)) return d.ask === "ended" ? ended(t) : sayMethods(t);
      return advance(t);

    case "price": {
      const about = readPriceAsk(t.text);
      if (about.guests && about.guests > MAX_GUESTS) return handOver(t, undefined, T.tooMany(about.guests), `The price for a group of ${about.guests}. ${asks(t)}`);
      // What we know is the price of what is chosen; another length, day, group or room is another question.
      const chosenStay = d.hold ?? (d.checkIn && d.checkOut ? d : undefined);
      if (chosenStay && (!about.plain || (about.guests && chosenStay.guests && about.guests !== chosenStay.guests) || (about.rooms && chosenStay.rooms && about.rooms !== chosenStay.rooms))) return handOver(t);
      if (d.hold) {
        // The link has the whole amount, not the price of a night.
        const held = /\bnights?\b/i.test(t.text) && d.tiers?.filter((tier) => tier.rooms === d.hold!.rooms);
        if (held && held.length) await say(t, T.prices(stayDates(d.hold.checkIn, d.hold.checkOut), held));
        return advance(t);
      }
      if (d.ask === "ended" && d.checkIn && d.checkOut) return quote(t, { dates: { checkIn: d.checkIn, checkOut: d.checkOut } });
      if (d.checkIn && !d.checkOut) t.lead = T.priceNeedsDates;
      if (d.checkIn && d.checkOut && d.tiers && d.ask && d.ask !== "option") {
        const fitting = d.tiers.filter((tier) => tier.rooms * GUESTS_PER_ROOM >= (d.guests ?? about.guests ?? 1));
        const chosen = fitting.filter((tier) => tier.rooms === (d.rooms ?? about.rooms));
        if (!fitting.length || (about.rooms && !chosen.length)) return handOver(t);
        await say(t, T.prices(stayDates(d.checkIn, d.checkOut), chosen.length ? chosen : fitting));
        return again(t);
      }
      if (d.checkIn) return advance(t);
      d.ask = "dates";
      return askDates(t, T.datesForPrice);
    }

    case "greeting":
      if (d.ask === "ended") return ended(t);
      if (d.hold || d.ask || t.lead) return advance(t);
      if (stay) return say(t, T.staying(greetingName(stay.booking.guest_name), stayText(stay)));
      return say(t, T.welcome(greetingNameOr(t.conversation.guest_name ?? undefined)), [button("site_book", B.book), button("site_rooms", B.rooms), button("site_person", B.person)]);

    case "book":
    case "momo":
    case "card":
      return advance(t);

    case "yes":
    case "no":
      if (d.hold) return say(t, T.waiting);
      if (d.ask || t.lead) return advance(t);
      return readWithAI(t);
  }
}

/** How a guest can pay, then the open question. */
async function sayMethods(t: Turn): Promise<Result> {
  // That question says it all itself.
  if (t.d.ask === "method") return askMethod(t);
  const { lead } = t;
  await say(t, T.methods);
  return t.d.ask || t.d.hold ? again(t) : lead ? advance(t) : undefined;
}

const paidChange = (t: Turn) => person(t, T.paidChange, `Paid guest, ${stayText(t.stay!)}. ${asks(t)}`, refOf(t.stay!));

/** Asks for other dates. */
async function newDates(t: Turn): Promise<Result> {
  if (t.d.hold) return askRelease(t, "change");
  return noDates(t, `${t.lead ? `${t.lead} ` : ""}${T.dates}`);
}

/** Asks for the guests again; the options follow from the answer. */
async function newGuests(t: Turn): Promise<Result> {
  if (t.d.hold) return sendLink(t);
  t.d.guests = t.d.rooms = undefined;
  return advance(t);
}

async function showRooms(t: Turn): Promise<Result> {
  const rooms = (await getHotelRooms(t.hotel.id)).slice(0, 3);
  await save(t);
  for (const room of rooms) {
    // A picture that can't be sent must not stop the text.
    if (room.images?.hero) await sendImage(t.phone, room.images.hero, room.name).catch((err) => console.error("[site-booking] room picture:", (err as Error)?.message));
  }
  // The rooms' own prices are left out: the site's calls are the only source of prices.
  const about = rooms.map((r) => [r.description ?? r.tagline, r.amenities?.length ? `${r.amenities.join(", ")}.` : null].filter(Boolean).join("\n\n"));
  await sendButtons(t.phone, [...about, T.rooms].filter(Boolean).join("\n\n").slice(0, 1024), [button("site_book", B.book), button("site_person", B.person)]);
}

// --- Free text ---

const factsOf = async (hotel: Hotel) =>
  [
    `Name: ${hotel.name}. ${T.rooms}`,
    ...(await getHotelRooms(hotel.id)).map((r) => [r.name, r.tagline, r.description, r.size, r.bed_type && `${r.bed_type} bed`, r.amenities?.join(", ")].filter(Boolean).join(". ")),
    // The approved texts carry the site's own check-in and checkout times and the way there.
    ...Object.entries({ "Breakfast is": "breakfast_hours", "House notes:": "house_notes" }).flatMap(([label, column]) => {
      // The columns come with docs/go-live-bot-people.sql; before that they are just missing.
      const value = (hotel as unknown as Record<string, unknown>)[column];
      return typeof value === "string" && value.trim() ? [`${label} ${value.trim()}`] : [];
    }),
    `What we send before arrival: ${TEMPLATES.stay_tomorrow.replace(/^.*?\. /, "")}`,
    TEMPLATES.stay_checkout.replace(/^.*?, /, ""),
  ].join("\n");

// Words that claim nothing by themselves.
const PLAIN = new Set(
  ("a an the and or but so if then is are was were be been being am it its this that these those there here we our ours us you your yours i my me they them their of in on at to from for with by up as about also " +
    "has have had do does did not no yes can could will would may might should s re ll ve t d m please thanks thank hello hi all each every both some any other than when where what which who how why " +
    "isn aren don doesn includes offers very more most just only too well around usually time times include offer located location called near find get take between after before during per").split(" ")
);
const stem = (word: string) => (word.length > 4 ? word.replace(/(?:ies|ing|ed|es|e|s|y)$/, "") : word.replace(/s$/, ""));
const words = (text: string) => text.toLowerCase().match(/\p{L}+/gu) ?? [];

/** Things guests ask about that need a fact of their own. */
const TOPICS = [
  /wi-?fi|internet/, /breakfast|petit[- ]déjeuner/, /\bmeals?\b|\blunch\b|\bdinner\b|\bfood\b|\beat\b|\bmenu\b|restaurant|\bcook/, /\bpools?\b/, /\bswim/, /\bbeach/, /\bpark(?:ing)?\b/,
  /\bpets?\b|\bdogs?\b|\bcats?\b/, /\bchild|\bkids?\b|\bbab(?:y|ies)\b|\btoddler|\binfant/, /transfer|airport|shuttle|pick(?:ed)?[- ]?up|\btaxi\b/, /\bsmok/, /\bpart(?:y|ies)\b|\bevents?\b|\bwedding/, /\bsafe/, /\bvisitors?\b/,
  /\bpay(?:ing|ments?)?\b|\bcash\b/, /\bbalcon/,
];

/**
 * The AI's own words go out only when they stay inside the facts: every number, link and telling word must be in
 * them, and the question may not be about something the facts don't mention. Anything else goes to a person.
 * shortcut: the word check knows English only, so an answer in another language goes to a person too.
 */
export function safeReply(reply: string, facts: string, question = ""): string | null {
  // Digits and words inside a link are no facts.
  const LINK = /https?:\/\/\S+|www\.\S+/gi;
  const told = facts.replace(LINK, " ");
  const text = reply.replace(/\p{Extended_Pictographic}|\uFE0F|\u200D/gu, "").replace(/[ \t]+/g, " ").trim();
  const known = facts.toLowerCase();
  const lower = text.toLowerCase();
  if (!text || text.length > 700) return null;
  if ([...text.replace(LINK, " ").matchAll(/\d+/g)].some(([n]) => !new RegExp(`(?<!\\d)${n}(?!\\d)`).test(told))) return null;
  if ([...lower.matchAll(LINK)].some(([url]) => !known.includes(url.replace(/[).,]+$/, "")))) return null;
  if (/ghs|gh₵|₵|[$€£]|\bcedis?\b|\bdollars?\b|discount|refund|\bavailab|\bvacan|\bsold out\b|\btaken\b|\bbooked\b|\breserved\b|\bconfirmed\b|\bfree\b|\bopen\b|disponib|réserv|\bpassword\b|mot de passe|stripe|paystack|just reply|reply here|tell me here/.test(lower)) return null;
  const asked = `${question.toLowerCase()} ${lower}`;
  if (TOPICS.some((topic) => topic.test(asked) && !topic.test(told.toLowerCase()))) return null;
  const given = new Set(words(told).map(stem));
  const telling = words(text.replace(LINK, " ")).filter((word) => !PLAIN.has(word));
  // "Yes, you can." says nothing we can check.
  return telling.length && telling.every((word) => given.has(stem(word))) ? text : null;
}

/** Answers a question, or hands it to a person, and then asks the open question again (`next`). */
async function readWithAI(t: Turn, question = t.text, next: () => Promise<Result> = () => again(t)): Promise<Result> {
  const { d, stay } = t;
  const unknown = (then = next) => handOver(t, then);
  if (!process.env.ANTHROPIC_API_KEY) return unknown();

  const situation = d.hold
    ? `The guest has a payment link for ${what(d.hold)} and has not paid yet.`
    : stay
      ? `The guest has a paid stay: ${stayText(stay)}.`
      : d.checkIn
        ? `The guest is asking about ${d.checkOut ? stayDates(d.checkIn, d.checkOut) : dayText(d.checkIn)}. Open question: ${d.ask ?? "none"}.`
        : `Nothing is booked. Open question: ${d.ask ?? "none"}.`;
  let ai, facts: string;
  const started = Date.now();
  try {
    facts = await factsOf(t.hotel);
    ai = await interpretSiteMessage(question, facts, situation);
  } catch (err) {
    console.error("[site-booking] AI:", (err as Error)?.message);
    return unknown();
  }
  await logEvent({
    hotelId: t.hotel.id, conversationId: t.conversation.id, phone: t.phone, eventType: "ai_parse",
    aiIntent: ai.intent, aiConfidence: "parsed", aiInputText: question.slice(0, 500), aiResponseTimeMs: Date.now() - started,
  });

  if (ai.intent === "answer") {
    const reply = safeReply(ai.reply, facts, question);
    if (!reply) return unknown();
    await say(t, reply);
    return next();
  }
  // A wish the AI read between the lines changes nothing that is held or paid.
  if (ai.intent === "unknown" || ai.intent === "person" || ((d.hold || (stay && !d.ask)) && !["rooms", "link", "greeting"].includes(ai.intent))) return unknown();

  // Days only the AI could read are shown to the guest before they are used, and none at all from a question about something else.
  const { check_in, check_out, guests, rooms } = ai.extracted ?? {};
  const found: Found = {};
  if (!d.hold && !aboutExtras(question) && ["book", "price", "change"].includes(ai.intent)) {
    if (isDay(check_in) && check_in >= t.today) found.dates = { checkIn: check_in, ...(isDay(check_out) && check_out > check_in ? { checkOut: check_out } : {}) };
    if (Number.isInteger(guests) && guests! > 0) found.guests = guests;
    if (Number.isInteger(rooms) && rooms! >= 1 && rooms! <= 3) found.rooms = rooms;
  }
  // What the AI makes of a question is a guess: a person answers it, and the booking goes on.
  if (isQuestion(question)) {
    const { intent } = ai;
    if (found.dates && !d.checkOut) return unknown(() => askMeant(t, found));
    // With the dates known, the price shown would be of those.
    return ["rooms", "greeting"].includes(intent) || (intent === "price" && !d.checkIn) ? unknown(() => act(t, intent as Intent)) : unknown();
  }
  if (found.dates) return askMeant(t, found);
  if (Object.keys(found).length) return take(t, found);
  return act(t, ai.intent);
}

// --- Hold, link, cancel, status ---

/** The guest said yes to the summary. */
async function agreed(t: Turn): Promise<Result> {
  const { d } = t;
  if (d.ask !== "confirm" && d.ask !== "method") return advance(t);
  await funnel(t, "confirmed");
  return askMethod(t);
}

async function askMethod(t: Turn) {
  t.d.ask = "method";
  // Made with the question, so that two taps on its button send the same key and get the same hold.
  if (t.d.attempt?.of !== detailsOf(t)) t.d.attempt = { key: crypto.randomUUID(), of: detailsOf(t) };
  return say(t, T.method, [button(`site_momo_${choiceOf(t.d)}`, B.momo), button(`site_card_${choiceOf(t.d)}`, B.card)]);
}

const detailsOf = ({ d, phone }: Turn) => JSON.stringify([d.rooms, d.checkIn, d.checkOut, d.name, d.guests, phone]);

async function hold(t: Turn, method: PayMethod): Promise<Result> {
  const { d } = t;
  if (d.hold?.method === method) return sendLink(t);
  if (isSimulatorMode()) return say(t, "[Simulator] A guest gets the pay link here. No dates were held.");

  const { rooms, checkIn, checkOut, name, guests } = d as Required<Draft>;
  const request: HoldRequest = { rooms, checkIn, checkOut, name, phone: t.phone, guests, method };
  let before = d.hold;
  const agreedTotal = d.tiers?.find((tier) => tier.rooms === rooms)?.totalGhs;

  if (d.attempt?.of !== detailsOf(t)) {
    d.attempt = { key: crypto.randomUUID(), of: detailsOf(t) };
    // Stored before the call: after a crash or a timeout the next try sends the same key.
    await save(t);
  }
  const attempt = d.attempt;
  const send = () => siteHold(`${attempt.key}-${method}`, request);
  await funnel(t, "payment_initiated");
  let res = await send();
  if (!res.ok && (res.code === "key_conflict" || (res.code === "key_used" && !paidStatus(res.status)))) {
    // Not a random one: a second tap, or a try after a crash, must come to the same new key.
    attempt.key += "n";
    res = await send();
  }

  // Another tap may have got its link while the site was busy with this one.
  const stored = ((await getConversation(t.hotel.id, t.phone))?.context as { site?: Draft } | undefined)?.site?.hold;
  if (stored && stored.bookingId !== before?.bookingId) {
    if (!res.ok) return;
    before = stored;
  }

  if (res.ok) {
    if (before && before.bookingId !== res.hold.bookingId) d.old = [before, ...(d.old ?? [])].slice(0, 3);
    const { bookingId, totalGhs, payUrl, currency, amount, expiresAt } = res.hold;
    d.hold = { bookingId, totalGhs, payUrl, currency, amount, expiresAt, rooms, checkIn, checkOut, name, guests, method };
    d.ask = undefined;
    if (!(await claimLink(t))) return;
    // A Mobile Money page can still take money after its hold is gone.
    const replaced = before && before.bookingId !== bookingId ? T.oldLink : "";
    return payLink(t, replaced + (agreedTotal && totalGhs && agreedTotal !== totalGhs ? T.priceChanged(totalGhs) : ""));
  }

  if ((res.code === "already_paid" || res.code === "key_used") && res.bookingId) {
    const paid = [before, ...(d.old ?? [])].find((h) => h?.bookingId === res.bookingId);
    return paidMeanwhile(t, res.bookingId, res.status, paid);
  }
  if (res.code === "sold_out") {
    // The site keeps the guest's old hold then, so its link still works.
    if (before) return sendLink(t);
    d.attempt = undefined;
    return soldOut(t, T.justTaken(stayDates(checkIn, checkOut)));
  }
  if (res.code === "rate_limited") return say(t, T.tooManyTries);
  if (res.code === "replaced") return void (await sendText(t.phone, T.replaced)); // the newer request owns the draft
  return person(t, T.holdDown, `No payment link (${isDown(res) ? "the site did not answer" : "the site refused the details"}: ${res.code}). ${what(request)}, ${guests} guests, ${name}`);
}

/** Stores the new hold unless another tap already did: only one of them sends the link. */
async function claimLink(t: Turn): Promise<boolean> {
  const id = "context->site->hold->>bookingId";
  const { data, error } = await supabase
    .from("conversations")
    .update({ step: "payment_pending", context: { ...t.conversation.context, site: t.d }, updated_at: new Date().toISOString() })
    .eq("hotel_id", t.hotel.id)
    .eq("phone", t.phone)
    .or(`${id}.is.null,${id}.neq.${t.d.hold!.bookingId}`)
    .select("id");
  // Twice the same link is better than none.
  if (error) console.error("[site-booking] claiming the link:", error.message);
  return !!error || data.length > 0;
}

const paidStatus = (s?: SiteStatus) => s === "confirmed" || s === "paid_not_confirmed";

async function payLink(t: Turn, lead = "") {
  const h = t.d.hold!;
  t.d.release = undefined;
  const minutes = Math.max(1, Math.round((Date.parse(h.expiresAt) - Date.now()) / 60_000));
  await save(t);
  await sendCtaUrlButton(t.phone, lead + T.pay(what(h), money(h.amount, h.currency), minutes), B.pay, h.payUrl);
}

/** The link again, unless the site has let go of the hold (a guest who leaves the pay page releases it). */
async function sendLink(t: Turn): Promise<Result> {
  const h = t.d.hold!;
  const s = await siteStatus(h.bookingId);
  if (!s.ok) return person(t, T.siteDown, `The site did not answer (${s.code}) about ${what(h)}`, h.bookingId);
  if (s.status === "hold" && Date.parse(h.expiresAt) > Date.now()) return payLink(t);
  return tellStatus(t, h, s.status);
}

const ended = (t: Turn) => say(t, T.ended, [button("site_again", B.again), button("site_dates", B.otherDates), button("site_cancel", B.cancel)]);

/** Releases the open hold; only release() calls it. Returns something only when it could not: then the guest has been answered. */
async function cancelHold(t: Turn): Promise<NeedsPerson | undefined> {
  const h = t.d.hold!;
  const res = await siteCancel(h.bookingId);
  if (res.ok) {
    endHold(t);
    return;
  }
  if (res.code === "already_paid") return paidMeanwhile(t, h.bookingId, res.status, h);
  return person(t, T.cancelDown, `Could not release the unpaid hold (${res.code}): ${what(h)}. ${asks(t)}`, h.bookingId);
}

/** The guest wanted something else, but the money is there: a person sorts it out. */
async function paidMeanwhile(t: Turn, bookingId: string, status: SiteStatus | undefined, h: Hold | undefined): Promise<NeedsPerson> {
  if (status === "confirmed") {
    if (h) await recordPaid(t, h);
    t.d = finished(t.d);
    return person(t, T.paidChange, `Already paid${h ? `: ${what(h)}` : ""}. ${asks(t)}`, bookingId);
  }
  return person(t, T.checkingPayment, `Paid, ${status === "hold" ? "being confirmed" : "but NOT confirmed"}${h ? `: ${what(h)}` : ""}. ${asks(t)}`, bookingId);
}

/** "I paid": the site knows. Ended holds count too, their page may have taken the money late. */
async function claimsPaid(t: Turn): Promise<Result> {
  const { d, stay } = t;
  const holds = [d.hold, ...(d.old ?? [])].filter((h): h is Hold => !!h);
  let newest: { h: Hold; status: SiteStatus } | undefined;
  for (const h of holds) {
    if (h.checkOut < t.today || (stay && refOf(stay) === h.bookingId)) continue;
    const s = await siteStatus(h.bookingId);
    if (!s.ok) return person(t, T.siteDown, `Says they paid, and the site did not answer (${s.code}): ${what(h)}`, h.bookingId);
    if (paidStatus(s.status)) return tellStatus(t, h, s.status);
    newest ??= { h, status: s.status };
  }
  if (stay && !d.hold) return say(t, T.confirmed(stayText(stay)));
  if (newest) return tellStatus(t, newest.h, newest.status);
  return person(t, T.checkingPayment, `Says they paid; the bot knows no booking. ${asks(t)}`, d.form?.ref);
}

async function tellStatus(t: Turn, h: Hold, status: SiteStatus): Promise<Result> {
  switch (status) {
    case "confirmed": {
      const recorded = await recordPaid(t, h);
      t.d = finished(t.d);
      if (!recorded) return person(t, T.confirmed(what(h)), "Paid and confirmed on the site, but not saved in Abeiku", h.bookingId);
      return say(t, T.confirmed(what(h)));
    }
    case "hold":
      return say(t, T.waiting);
    case "paid_not_confirmed":
      if (t.d.hold?.bookingId === h.bookingId) endHold(t);
      t.d.ask = undefined;
      return person(t, T.checkingPayment, `Paid but NOT confirmed (late, or the wrong amount): ${what(h)}`, h.bookingId);
    default:
      if (t.d.hold?.bookingId === h.bookingId) endHold(t);
      t.d.ask = "ended";
      return ended(t);
  }
}

/** The same as the site's paid report, for when the guest is faster or the report got lost. A later report is then a repeat. "known": the report came before. */
async function recordPaid(t: Turn, h: Hold): Promise<"new" | "known" | false> {
  try {
    const res = await recordBookingReport({
      ...reportDeps,
      hotelSlug: t.hotel.slug,
      body: {
        event: "paid", booking_ref: h.bookingId, ref_code: null, source: "whatsapp_bot",
        check_in: h.checkIn, check_out: h.checkOut, nights: nightsBetween(h.checkIn, h.checkOut),
        total_ghs: h.totalGhs, room_total_usd: h.currency === "USD" ? h.amount : null, amount_paid: h.amount, currency: h.currency,
        paid_at: new Date().toISOString(), guest_name: h.name, guest_phone: `+${t.phone}`, rooms_count: h.rooms, guests: h.guests,
      },
    });
    if (res.status === 200) return res.body.duplicate ? "known" : "new";
    throw new Error(`report answered ${res.status}`);
  } catch (err) {
    await opsAlert("site-booking", `Paid booking ${h.bookingId} of ${t.hotel.name} could not be saved`, err);
    return false;
  }
}

// --- The date page ---

/** Dates picked on the page (/booking/dates): the chat goes on from there. Nothing is released from here. */
export async function siteDatesPicked(hotel: Hotel, phone: string, dates: { checkIn: string; checkOut: string }): Promise<{ success: true } | { error: string; status: number }> {
  const conversation = await getConversation(hotel.id, phone);
  const d: Draft = { ...(conversation?.context as { site?: Draft } | undefined)?.site };
  // Anyone can open the page's address: it only works for a guest whose chat is choosing.
  if (!conversation || !d.ask || d.hold) return { error: T.pageClosed, status: 409 };
  const today = new Date().toISOString().slice(0, 10);
  if (!isDay(dates.checkIn) || !isDay(dates.checkOut) || dates.checkIn < today || dates.checkOut <= dates.checkIn) return { error: T.pageBad, status: 400 };

  const free = await siteAvailability(dates.checkIn, dates.checkOut);
  if (!free.ok) return free.code === "invalid" ? { error: T.datesRefused, status: 400 } : { error: T.pageDown, status: 503 };
  Object.assign(d, dates, { tiers: free.tiers.length ? free.tiers : undefined });
  if (!free.tiers.length && !formHolds(d)) return { error: T.pageTaken, status: 409 };
  await advance({ hotel, phone, conversation, d, text: "", today });
  return { success: true };
}
