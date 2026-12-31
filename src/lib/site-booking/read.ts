// Reads dates, guests and the guest's intent out of a typed message, without AI. Ghana time = UTC.

import { addDays, nightsBetween } from "@/lib/bookings/calendar-view";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

const M = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b";
const D = "(\\d{1,2})(?!\\d)";
const TO = "\\s*(?:-|to|till|until|through|and)\\s*";
const N = `(\\d{1,2}|${NUMBERS.slice(1).join("|")}|an?)`;

const count = (word: string) => (/^an?$/.test(word) ? 1 : NUMBERS.includes(word) ? NUMBERS.indexOf(word) : Number(word));

export interface Dates {
  checkIn: string;
  /** Missing when only the arrival day was given. */
  checkOut?: string;
}
/** "past" and "order" (checkout not after check-in) are dates we understood but can't use. */
export type DatesRead = Dates | "past" | "order" | null;

/** YYYY-MM-DD, or null when there is no such day. */
export function isoDate(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
}

/** The first such day on or after `from`. */
function comingDay(m: number, d: number, from: string): string | null {
  const year = Number(from.slice(0, 4));
  // Up to 8 years on for 29 February.
  for (let y = year; y <= year + 8; y++) {
    const date = isoDate(y, m, d);
    if (date && date >= from) return date;
  }
  return null;
}

/** The first day after `date` with this day of the month. */
function nextDay(date: string, day: number): string | null {
  for (let i = 1; i <= 62; i++) if (Number(addDays(date, i).slice(8)) === day) return addDays(date, i);
  return null;
}

/**
 * The days are the wrong way round: "10 to 8 January". Only one month named: a stay goes on into the next month
 * only when it is short ("30 to 2 February"). Both named: nearly a year apart means the same.
 */
function swapped(checkIn: string, checkOut: string, oneMonth: boolean): boolean {
  const wraps = oneMonth && checkOut.slice(8) <= checkIn.slice(8);
  return nightsBetween(checkIn, checkOut) > (wraps ? 10 : 300);
}

/** Days without a month: "15th to 18th", "from the 15th"; and "8 to 10" or "8" when we just asked. */
function readDaysOnly(input: string, asked: boolean): number[] {
  const text = input.toLowerCase().replace(/[–—]/g, "-").replace(/\bthe\b/g, " ");
  const nth = "(\\d{1,2})(?:st|nd|rd|th)\\b(?!\\s*(?:floor|birthday|time|year|anniversary|room|night|person|guest))";
  const range = new RegExp(`${nth}${TO}\\D{0,12}?(\\d{1,2})(?:st|nd|rd|th)?(?![\\d/]|\\s*(?:people|guests?|persons?|adults?|child|kids?|rooms?|nights?))`).exec(text) ?? (asked ? new RegExp(`^\\D*${D}${TO}${D}\\D*$`).exec(text) : null);
  if (range) return [Number(range[1]), Number(range[2])];
  const one =
    new RegExp(`${asked ? "" : "\\b(?:from|on|arriv\\w*|start\\w*|check(?:ing)?[- ]?in)\\s+(?:on |from )?(?:\\w+day )?\\s*"}${nth}`).exec(text) ??
    (asked ? /^\W*(?:(?:from|on|arriving|day)\s+)*(\d{1,2})\W*$/.exec(text) : null);
  return one ? [Number(one[1])] : [];
}

/** `asked`: we just asked for dates, so "8 to 10" is two days and not something else. */
export function readDates(input: string, today: string, asked = false): DatesRead {
  const text = input
    .toLowerCase()
    .replace(/[–—]/g, "-")
    .replace(/(\d)(?:st|nd|rd|th)\b/g, "$1")
    .replace(/,/g, " ")
    .replace(/\b(?:of|the)\b/g, " ")
    .replace(/\s+/g, " ");

  // A weekday next to a date only repeats it.
  const plain = text.replace(/\b(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?\b/g, " ").replace(/\s+/g, " ");
  const month = (word: string) => MONTHS.indexOf(word.slice(0, 3)) + 1;
  /** Without a month: the first such day after the one before it. */
  type Found = { y?: number; m?: number; d: number };
  const found: Found[] = [];
  let oneMonth = false;
  const year = (y?: string) => (y ? Number(y.length === 2 ? `20${y}` : y) : undefined);

  const pattern = new RegExp(
    [
      "(\\d{4})-(\\d{1,2})-(\\d{1,2})", // 1-3: 2027-01-08
      "(\\d{1,2})([/.-])(\\d{1,2})\\5(\\d{4}|\\d{2})(?!\\d)", // 4-7: 08/01/2027
      "(\\d{1,2})/(\\d{1,2})(?![\\d/])", // 8-9: 08/01
      `${D}${TO}${D} (${M})(?: (\\d{4}))?`, // 10-13: 8 to 10 january
      `(${M}) ${D}${TO}${D}(?! ?(?:${M}|[/\\d]))(?: (\\d{4}))?`, // 14-17: january 8 to 10
      `${D} ?(${M})(?: (\\d{4}))?(?:\\s*(?:-|to|till|until|through)\\s*${D}(?! ?(?:${M}|[/.\\d]|people|guests?|persons?|adults?|child|kids?|rooms?|nights?)))?`, // 18-21: 8 january (to 10)
      `(${M}) ${D}(?: (\\d{4}))?`, // 22-24: january 8
    ].join("|"),
    "g"
  );
  for (const g of plain.matchAll(pattern)) {
    if (g[1]) found.push({ y: Number(g[1]), m: Number(g[2]), d: Number(g[3]) });
    else if (g[4]) found.push({ y: year(g[7]), m: Number(g[6]), d: Number(g[4]) });
    else if (g[8]) found.push({ m: Number(g[9]), d: Number(g[8]) });
    else if (g[10]) {
      const end = month(g[12]);
      oneMonth = true;
      // "30 to 2 February" starts the month before.
      const start = Number(g[10]) <= Number(g[11]) ? end : end === 1 ? 12 : end - 1;
      found.push({ y: year(g[13]) && year(g[13])! - (start > end ? 1 : 0), m: start, d: Number(g[10]) }, { y: year(g[13]), m: end, d: Number(g[11]) });
    } else if (g[14]) found.push({ y: year(g[17]), m: month(g[14]), d: Number(g[15]) }, { d: Number(g[16]) });
    else if (g[18]) found.push({ y: year(g[20]), m: month(g[19]), d: Number(g[18]) }, ...(g[21] ? [{ d: Number(g[21]) }] : []));
    else if (g[22]) found.push({ y: year(g[24]), m: month(g[22]), d: Number(g[23]) });
  }

  let checkIn: string | null = null;
  let checkOut: string | null = null;
  const days = found.length ? [] : readDaysOnly(input, asked);
  if (found.length) {
    const [a, b] = found as [Required<Found>, Found | undefined];
    // "8 January to 10 January 2027": the year belongs to both, one earlier when the stay crosses New Year.
    if (b?.y && !a.y) a.y = a.m > b.m! ? b.y - 1 : b.y;
    checkIn = a.y ? isoDate(a.y, a.m, a.d) : comingDay(a.m, a.d, today);
    // "31 to 30 March": there is no 31 February to start on.
    if (!checkIn) return oneMonth && a.d > b!.d ? "order" : null;
    if (b) {
      oneMonth ||= !b.m;
      checkOut = !b.m ? nextDay(checkIn, b.d) : b.y ? isoDate(b.y, b.m, b.d) : comingDay(b.m, b.d, checkIn);
      if (!checkOut) return null;
    }
  } else if (days.length) {
    checkIn = nextDay(addDays(today, -1), days[0]);
    if (checkIn && days[1]) checkOut = nextDay(checkIn, days[1]);
    oneMonth = true;
  } else {
    const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
    const coming = (day: number, from: string) => addDays(from, (day - weekday(from) + 7) % 7);
    const weekend = /\b(this|next|coming|the)?\s*weekend\b/.exec(text);
    if (weekend) {
      const saturday = weekday(today) === 6;
      checkIn = saturday && weekend[1] !== "next" ? today : coming(5, today);
      if (weekend[1] === "next" && !saturday) checkIn = addDays(checkIn, 7);
      checkOut = coming(0, checkIn);
    } else {
      const words = [...text.matchAll(/\b(today|tonight|tomorrow|(sun|mon|tue|wed|thu|fri|sat)(?:s|nes|rs|ur)?(?:day)?)\b/g)];
      const day = (g: RegExpMatchArray, from: string) => (g[2] ? coming(DAYS.indexOf(g[2]), from) : g[1] === "tomorrow" ? addDays(today, 1) : today);
      if (words[0]) checkIn = day(words[0], today);
      if (checkIn && words[1]) checkOut = day(words[1], addDays(checkIn, 1));
    }
  }
  if (!checkIn) return null;
  if (checkOut && swapped(checkIn, checkOut, oneMonth)) return "order";
  if (checkIn < today) return "past";
  const nights = checkOut ? null : readNights(text);
  if (nights) checkOut = addDays(checkIn, nights);
  if (checkOut && checkOut <= checkIn) return "order";
  return checkOut ? { checkIn, checkOut } : { checkIn };
}

/** "Until the 10th", when the check-in is known. */
export function readUntil(input: string, checkIn: string): string | null {
  if (/\b(?:from|arriv\w*)\b/i.test(input)) return null;
  const read = readDates(input, addDays(checkIn, 1), true);
  if (!read || typeof read === "string" || read.checkOut) return read === "order" ? read : null;
  const oneMonth = !new RegExp(`\\b${M}|\\d[/.-]\\d`, "i").test(input);
  return swapped(checkIn, read.checkIn, oneMonth) ? "order" : read.checkIn;
}

/** "2 nights", "a week"; a bare number only when we asked. */
export function readNights(input: string, asked = false): number | null {
  const text = input.toLowerCase();
  const m = new RegExp(`\\b${N} (?:more )?(night|week)`).exec(text) ?? (asked ? new RegExp(`^\\W*(?:for )?${N}\\W*$`).exec(text) : null);
  const n = m ? count(m[1]) * (m[2] === "week" ? 7 : 1) : 0;
  return n > 0 ? n : null;
}

/** "2 adults and 1 child" = 3, "just me" = 1; a bare number only when we asked. */
export function readGuests(input: string, asked = false): number | null {
  const text = input.toLowerCase().replace(/[’`]/g, "'");
  const people = "(?:guests?|people|persons?|adults?|child(?:ren)?|kids?|pax|bab(?:y|ies)|infants?|of us)\\b";
  const groups = [...text.matchAll(new RegExp(`\\b${N} ${people}`, "g"))];
  if (groups.length) return groups.reduce((sum, g) => sum + count(g[1]), 0) || null;
  const family = new RegExp(`\\b(?:family|group|party) of ${N}\\b|\\bwe(?:'re| are) ${N}$`).exec(text);
  if (family) return count(family[1] ?? family[2]) || null;
  if (/\b(?:just|only) me\b|\bmyself\b|\balone\b/.test(text)) return 1;
  if (/\bcouple\b|\bme and my (?:wife|husband|partner|girlfriend|boyfriend|friend)\b|\bmy (?:wife|husband|partner|girlfriend|boyfriend) and (?:i|me)\b/.test(text)) return 2;
  const bare = asked ? new RegExp(`^\\W*(?:we(?:'re| are) |for |about |around )?${N}\\W*$`).exec(text) : null;
  return bare ? count(bare[1]) || null : null;
}

/** "8 to 10 January for 2": only next to dates or a wish to book, "dinner for 2" says nothing about the stay. */
export function readFor(input: string): number | null {
  const m = new RegExp(`\\bfor (\\d{1,2}|${NUMBERS.slice(1).join("|")})(?=\\s*$|\\s*[.,!?;](?!\\s*\\d)|\\s+(?:please|pls|thanks|thank|from|on|arriving)\\b)`).exec(input.toLowerCase());
  return m ? count(m[1]) || null : null;
}

/** 1, 2 or 3 (3 = Entire House); a bare number only when we just showed the options. */
export function readRooms(input: string, asked = false): number | null {
  const text = input.toLowerCase();
  if (/\b(?:entire|whole|full) (?:house|place|villa|property)\b|\ball (?:three|3) rooms\b/.test(text)) return 3;
  const m = /\b(\d|one|two|three|a|single) (?:bed)?rooms?\b/.exec(text) ?? (asked ? /^\W*([123]|one|two|three)\W*$/.exec(text) : null);
  const n = m ? (m[1] === "single" ? 1 : count(m[1])) : 0;
  return n >= 1 && n <= 3 ? n : null;
}

/** A person's name, or null when the text looks like something else. */
export function readName(input: string): string | null {
  const name = input.trim().replace(/^(?:my name is|name is|name:|i am|i'm|it's|it is|under)\s+/i, "").replace(/\s+/g, " ").replace(/[.!,]+$/, "");
  return name.length >= 2 && name.length <= 80 && /^[\p{L}\p{M}'’.\- ]+$/u.test(name) && name.split(" ").length <= 6 ? name : null;
}

export type Intent = "paid" | "cancel" | "change" | "link" | "momo" | "card" | "person" | "rooms" | "price" | "book" | "greeting" | "thanks" | "yes" | "no";

// Around the way to pay these change nothing: "can I pay by card instead?".
const AROUND_METHOD = new Set(
  "hi hello please pls ok okay yes sorry actually can could may i i'd i'll we we'd we'll would will want like prefer need to pay payment paying by with via using use through on the a my instead rather now it let me change switch method send link new do".split(" ")
);

/** The way to pay when the message says nothing else; only while a payment is being made. */
export function readMethod(input: string): "momo" | "card" | null {
  const left = (input.toLowerCase().replace(/[’`]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? []).filter((word) => !AROUND_METHOD.has(word)).join(" ");
  if (/^(?:momo|mobile money|ghana(?:ian)? card)$/.test(left)) return "momo";
  return /^(?:(?:visa|master|mastercard|amex|credit|debit|bank|other|another|foreign|international) )?cards?$|^(?:visa|mastercard|amex)$/.test(left) ? "card" : null;
}

/** The guest's intent when the words leave no doubt; null = let the AI read it. */
export function readIntent(input: string): Intent | null {
  const text = input.toLowerCase().replace(/[’`]/g, "'").trim();
  const question = text.includes("?") || /^(?:can|could|do|does|is|are|what|when|how|where|if|will|may)\b/.test(text);
  const negated = /\b(?:not|never|if|once|when|before|after|later|unless|will)\b|n't\b/.test(text);
  if (!negated && !question && /\b(?:paid|payed)\b|\bpayment (?:is |was |has been )?(?:done|made|sent|complete|completed|successful|gone through)\b|\bi(?:'ve| have)? (?:just |already )?(?:sent|transferred|made) (?:the |my )?(?:money|payment)\b/.test(text)) return "paid";
  if (!negated && !/polic|refund|free cancel/.test(text) && /\bcancel\b/.test(text)) return "cancel";
  if (/^(?:never ?mind|forget it|stop)\W*$/.test(text)) return "cancel";
  if (/\b(?:speak|talk|chat) (?:to|with) (?:a |an |the |some)?(?:person|human|someone|somebody|one|manager|owner|agent|staff)|\bcall me\b|\breal person\b/.test(text)) return "person";
  if (/\b(?:change|move|switch|different|other|new|postpone|reschedule)\b.*\b(?:dates?|days?|booking|reservation|rooms?|option|stay)\b|\breschedule\b|\bpostpone\b/.test(text)) return "change";
  if (/^(?:(?:hi|hello|hey|please|ok(?:ay)?)\W+)*(?:how (?:do|can|should) i|where (?:do|can) i|can i|i(?:'d| would)? (?:want|like|need|am ready)(?: to)?|i'm ready to|ready to|let me)\s+(?:make (?:the |a |my )?payment|pay)\b/.test(text) && !/\b(?:when|arriv\w*|later|cash|there|after|before|until|half|part|deposit|instal\w*)\b/.test(text)) return "link";
  if (/\b(?:send|resend|share|need|where|lost|open|new|another)\b.*\blink\b|\blink\b.*\b(?:again|not work|doesn't work|expired|broken)/.test(text)) return "link";
  // "I don't have momo", "momo or card" choose nothing.
  const refused = /\b(?:not|never|or)\b|n't\b/.test(text);
  if (!question && !refused && /\bmomo\b|\bmobile money\b|\bghana(?:ian)? card\b/.test(text)) return "momo";
  if (!question && !refused && /\b(?:visa|mastercard|amex|credit card|debit card|other card|another card|foreign card|international card)\b/.test(text)) return "card";
  if (/\bhow much\b|\bprices?\b|\brates?\b|\bcost\b/.test(text)) return "price";
  if (/^(?:show me |see |view |i want to see )?(?:the |your )?(?:rooms?|photos?|pictures?)\W*$|\b(?:photos?|pictures?) of\b/.test(text)) return "rooms";
  if (!negated && /^(?:i(?:'d| would) (?:like|love) to |i want to |i wanna |can i |could i |please |let's )?(?:book|reserve|make a (?:booking|reservation))\b|\b(?:want|like|love) to (?:book|reserve|make a (?:booking|reservation))\b/.test(text)) return "book";
  if (/^(?:hi+|hello+|hey+|good (?:morning|afternoon|evening|day)|akwaaba|greetings|menu|start)(?: (?:there|aracuya|sir|madam|please))?\W*$/.test(text)) return "greeting";
  if (/^(?:ok(?:ay)? )?(?:thanks?(?: you)?(?: so much| very much| a lot)?|thx|great|perfect|cool|noted|alright|all good|medaase)\W*$/.test(text)) return "thanks";
  if (/^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|correct|right|go ahead|please do|confirm|confirmed|y|that's right|looks good|sounds good|fine)(?:,? (?:please|go ahead|thanks|thank you|that's right|correct|book it))?\W*$/.test(text)) return "yes";
  if (/^(?:no|nope|nah|not yet|wrong|n)(?:,? (?:thanks|thank you|not yet))?\W*$/.test(text)) return "no";
  return null;
}
