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
  /** Worked out, but the words can mean something else: ask "Do you mean …?" before using it. */
  unsure?: true;
}
/** "past" and "order" (checkout not after check-in) are dates we understood but can't use; "vague" ones we can't work out. */
export type DatesRead = Dates | "past" | "order" | "vague" | null;

export interface StayRead {
  dates: DatesRead;
  /** Every word is about a booking. Without it the message may be about anything: "is there wifi today?" */
  clear: boolean;
  /** The dates have a number in them, not only "today" or "Friday". */
  numbers: boolean;
}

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

// Words of someone who books. Any other word makes a message unclear, and then nothing is taken from it without asking.
const BOOKING_WORDS = new Set(
  ("hi hello hey good morning afternoon evening day days u please pls plz kindly thanks thank you ok okay yes yeah no sure great perfect so just actually instead rather now then also and with i i'm i'd i'll i've we we're we'd we'll us me my our a an the it it's this that these those " +
    "is am im are be been do does did can could may might should would will want wants wanted wanna need needs like love prefer look looking hoping planning thinking wondering if possible maybe probably perhaps for to at from on of in by or " +
    "book booking books reserve reserving reservation make stay staying spend come coming travel visit arrive arriving arrival checkin start starting get getting have there any anything what what's which about how much price prices rate rates cost costs total per each night nights " +
    "free available availability open vacancy vacancies space room rooms house home villa place hotel property entire whole full all single double date dates option options let let's change move switch take different other another new still sir madam boss dear abeg chale aracuya there's trip here").split(" ")
);
/** A time of day, never a date. */
const CLOCK = /\bat (?:about |around )?\d{1,2}(?:[:.]\d\d)?(?: ?[ap]\.?m\b\.?)?(?![\d/]| ?(?:st|nd|rd|th)\b| ?(?:(?:-|to|till|until|and) ?\d{1,2} ?)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))|\b(?:(?:around|about|by|from|before|after) )?\d{1,2}(?:[:.]\d\d)? ?[ap]\.?m\b\.?|\b(?:(?:at|around|about|by|before|after) )?(?:noon|midday|midnight)\b/gi;
export const hasClock = (input: string) => input.search(CLOCK) >= 0;
/** Only after a check-in: alone they name the other end of the stay. */
const LEAVING = /\b(?:check(?:ing)?[- ]?out|leav(?:e|ing)|depart(?:ing|ure)?|until|till?|through|ending)\b/g;
// They say when, but not exactly; next to a date they change it.
const VAGUE = new RegExp(
  `\\b(?:week-?ends?|weeks?|months?|fortnight|years?|easter|christmas|xmas|boxing|holidays?|valentine'?s?|ramadan|eid|independence|next|last|first|second|third|fourth|before|after|around|approximately|roughly|end|beginning|middle|mid|early|late|later|between|sometime|anytime|whenever|either|every|following|previous|except|today|tonight|tomorrow|${M}|(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:days?)?)\\b`
);
const WEEKDAY = "(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?)(?:day)?\\b";
const weekdayOf = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const PEOPLE = "(?:guests?|people|persons?|adults?|child(?:ren)?|kids?|pax|bab(?:y|ies)|infants?|of us)\\b";

/** The weekend (Friday to Sunday) that the words name, or "vague" when they leave a choice. */
function readWeekend(text: string, today: string): Dates | "vague" {
  const wd = weekdayOf(today);
  const unsure = true as const;
  const friday = (from: string) => addDays(from, (5 - weekdayOf(from) + 7) % 7);
  const of = new RegExp(`\\b(first|1st|second|2nd|third|3rd|fourth|4th|last) weekend (?:of|in) (${M})(?: (\\d{4}))?`).exec(text);
  if (of) {
    if (/\b(?:after|before)\b/.test(text)) return "vague";
    const m = MONTHS.indexOf(of[2].slice(0, 3)) + 1;
    const year = Number(of[3] ?? today.slice(0, 4));
    for (const y of of[3] ? [year] : [year, year + 1]) {
      const first = isoDate(y, m, 1)!;
      const after = m === 12 ? `${y + 1}-01-01` : isoDate(y, m + 1, 1)!;
      if (after <= today) continue;
      // A weekend across two months can be counted to either.
      const split = (day: string) => [6, 0].includes(weekdayOf(day));
      const nth = ["first", "second", "third", "fourth"].findIndex((w, i) => of[1] === w || of[1].startsWith(String(i + 1)));
      if (nth < 0 ? split(after) : split(first)) return "vague";
      const checkIn = nth < 0 ? addDays(friday(after), -7) : addDays(friday(first), 7 * nth);
      if (checkIn >= today) return { checkIn, checkOut: addDays(checkIn, 2), unsure };
    }
    return "vague";
  }
  const left = text.replace(/\b(?:(?:this|coming|next|the) )*weekend\b/, " ");
  if (VAGUE.test(left) || /\d/.test(left) || /\b(?:a|any|some|which|what|another|other|different) weekend\b/.test(text)) return "vague";
  // On a weekday "next weekend" is the coming one for some and the one after for others; on a Sunday "this weekend" is as good as over.
  if (/\bnext weekend\b/.test(text) ? wd !== 6 && wd !== 0 : wd === 0) return "vague";
  const checkIn = wd === 6 && !/\bnext\b/.test(text) ? today : friday(today);
  return { checkIn, checkOut: addDays(checkIn, wd === 6 && checkIn === today ? 1 : 2), unsure };
}

/** `asked`: we just asked for dates, so "8 to 10" is two days and not something else. */
export const readDates = (input: string, today: string, asked = false): DatesRead => readStay(input, today, asked).dates;

// "I want to find out about 15 to 17 January": it asks, and "about" is no "roughly".
const ENQUIRE = "(?:tell me(?: more)?|let me know(?: more)?|know(?: more)?|find(?:ing)? out(?: more)?|found out|ask(?:ed|ing)?|(?:en|in)quir(?:e|ed|ing|y|ies)|hear(?: more)?|check(?:ing)?|(?:more )?(?:info|information|details)|questions?|curious|wonder(?:ed|ing)?|learn(?: more)?)";
const CONCERNING = new RegExp(`\\b${ENQUIRE} (?:about|on|regarding|concerning)\\b|\\b(?:regarding|concerning)\\b`, "g");
const ENQUIRES = new RegExp(`\\b(?:(?:want|wants|wanted|wanna|like|love|need|needed|wish|wished|hoping|trying|here|writing|messaging|calling) (?:to )?|(?:am|i'm|im|we're|are|was|just|please|pls) )(?:just )?(?:some )?${ENQUIRE}\\b(?!-?\\s?(?:in|out)\\b)|\\b(?:find out|let me know|(?:en|in)quir(?:e|ing|y|ies)|(?:info|information|details|questions?) (?:about|on|regarding|concerning))\\b`);

/** The dates of a stay, only when the whole date part is understood: a word or number left over makes them "vague". */
export function readStay(input: string, today: string, asked = false): StayRead {
  let text = ` ${input.toLowerCase()} `
    .replace(/[’`]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/\bcheck(?:ing)?[- ]in\b/g, "checkin")
    .replace(CLOCK, " ")
    .replace(CONCERNING, " ")
    .replace(/\b(?:how|what) about\b/g, " ")
    .replace(new RegExp(`\\b(?:family|group|party) of ${N}\\b|\\b${N} ${PEOPLE}|\\b(?:we are|we're) ${N}(?= ?[ .,;!?]*$| ?[,.;] )|\\b(?:just|only) me\\b|\\b(?:me and )?my (?:wife|husband|partner|girlfriend|boyfriend|friend)(?: and (?:i|me))?\\b|\\bcouple\\b`, "g"), " ¤ ");
  const many = readFor(text);
  if (many) text = text.replace(new RegExp(`\\bfor (?:${many}|${NUMBERS[many] ?? many})(?=\\s*$|\\s*[.,!?;]|\\s+[a-z])`), " ¤ ");
  text = text.replace(/\b(?:\d|one|two|three|a|single) (?:bed)?rooms?\b/g, " ¤ ").replace(/\s+/g, " ");

  const unknown = (rest: string) => (rest.match(/[\p{L}'-]+/gu) ?? []).some((word) => !BOOKING_WORDS.has(word.replace(/^['-]+|['-]+$/g, "")) && /\p{L}/u.test(word));
  // "What is there to do at the weekend?" has only booking words too.
  const activity = /\bto do\b|\bwhat (?:can|could) (?:i|we|you) do\b/.test(text);
  const clearOf = (rest: string) => !activity && !unknown(rest.replace(LEAVING, " ").replace(new RegExp(VAGUE, "g"), " ").replace(/\b(?:\d+(?:st|nd|rd|th)?|weekend)\b/g, " "));
  const result = (dates: DatesRead, rest: string, numbers = false): StayRead => ({ dates, clear: clearOf(rest), numbers });

  // "In 2 weeks", "a week from Friday" are no length.
  if (new RegExp(`\\b(?:in|within) ${N} (?:days?|nights?|weeks?|months?)\\b|\\bweeks? from\\b`).test(text)) return result("vague", text);
  if (/\bweek-?end\b/.test(text)) return result(readWeekend(text, today), text);

  const nights = readNights(text);
  if (nights) text = text.replace(new RegExp(`\\b(?:for )?${N} (?:more )?(?:nights?|weeks?)\\b`), " ¤ ");
  text = text.replace(new RegExp(`\\b(?:for )?${N} days\\b`), " ¤ ");

  const found = readDays(text, today, asked);
  if (!found) {
    const rest = text.replace(/\b(?:may|march) (?=i\b|we\b|you\b)/g, " ");
    // Alone "may" is mostly no month.
    const vague = VAGUE.test(rest.replace(/(?<!\b(?:in|of|early|late|mid|next|this|for|during) )\bmay\b/g, " "));
    return result(vague ? "vague" : null, rest);
  }
  let { rest } = found;
  const { checkIn, checkOut, numbers } = found;
  // A weekday next to a date only repeats it, if it is that day.
  if (numbers) {
    const named = [...rest.matchAll(new RegExp(`\\b${WEEKDAY}`, "g"))].map(([w]) => DAYS.indexOf(w.slice(0, 3)));
    const days = [checkIn, checkOut].filter((d): d is string => !!d && !!isoOrNull(d)).map(weekdayOf);
    if (named.length > days.length || (named.length === days.length ? named.some((n, i) => n !== days[i]) : named.some((n) => !days.includes(n)))) return result("vague", rest, true);
    rest = rest.replace(new RegExp(`\\b${WEEKDAY}`, "g"), " ");
  }
  if (found.bad) return result(found.bad, rest, numbers);
  rest = checkOut ? rest.replace(LEAVING, " ") : rest;
  if (VAGUE.test(rest) || rest.search(LEAVING) >= 0 || /\d/.test(rest) || new RegExp(`§ or\\b|\\bor §|\\b(?:${checkOut ? "" : "about|"}by|like) §`).test(rest.replace(/\s+/g, " "))) return result("vague", rest, numbers);
  if (checkIn < today) return result("past", rest, numbers);
  if (checkOut && nights && nightsBetween(checkIn, checkOut) !== nights) return result("vague", rest, numbers);
  const end = checkOut ?? (nights ? addDays(checkIn, nights) : undefined);
  if (end && end <= checkIn) return result("order", rest, numbers);
  return result({ checkIn, ...(end ? { checkOut: end } : {}), ...(found.unsure || /\babout +§/.test(rest) ? { unsure: true } : {}) }, rest, numbers);
}
const isoOrNull = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) || null;

/** The days themselves; `rest` is the text with "§" where they were. */
interface Days {
  checkIn: string;
  checkOut?: string;
  numbers: boolean;
  unsure?: boolean;
  bad?: "order" | "vague";
  rest: string;
}

function readDays(input: string, today: string, asked: boolean): Days | null {
  const month = (word: string) => MONTHS.indexOf(word.slice(0, 3)) + 1;
  /** Without a month: the first such day after the one before it. */
  type Found = { y?: number; m?: number; d: number };
  const found: Found[] = [];
  let oneMonth = false;
  let unsure = false;
  const year = (y?: string) => (y ? Number(y.length === 2 ? `20${y}` : y) : undefined);
  const either = (a: string, b: string) => a !== b && Number(a) <= 12 && Number(b) <= 12;

  // Weekdays are set aside, so that "Fri 8 to Sun 10 January" is one range; readStay() checks them.
  const weekdays = input.match(new RegExp(`\\b${WEEKDAY}`, "g")) ?? [];
  const plain = input
    .replace(/(\d)(?:st|nd|rd|th)\b/g, "$1")
    .replace(/[,.](?=\s|$)/g, " ")
    .replace(/\b(?:of|the)\b/g, " ")
    .replace(new RegExp(`\\b${WEEKDAY}`, "g"), " ")
    .replace(/\s+/g, " ");
  const pattern = new RegExp(
    [
      "(\\d{4})-(\\d{1,2})-(\\d{1,2})", // 1-3: 2027-01-08
      "(\\d{1,2})([/.-])(\\d{1,2})\\5(\\d{4}|\\d{2})(?!\\d)", // 4-7: 08/01/2027
      "(\\d{1,2})/(\\d{1,2})(?![\\d/])", // 8-9: 08/01
      `${D}${TO}${D} (${M})(?: (\\d{4}))?`, // 10-13: 8 to 10 january
      `(${M}) ${D}${TO}${D}(?! ?(?:${M}|[/\\d]))(?: (\\d{4}))?`, // 14-17: january 8 to 10
      `${D} ?(${M})(?: (\\d{4}))?(?:\\s*(?:-|to|till|until|through)\\s*${D}(?! ?(?:${M}|[/.\\d])))?`, // 18-21: 8 january (to 10)
      `(${M}) ${D}(?: (\\d{4}))?`, // 22-24: january 8
    ].map((p) => `(?<![\\d/])(?:${p})`).join("|"),
    "g"
  );
  const matches = [...plain.matchAll(pattern)];
  for (const g of matches) {
    if (/ and /.test(g[0])) unsure = true; // "8 and 10 January": from one to the other, or those two nights
    if (g[1]) found.push({ y: Number(g[1]), m: Number(g[2]), d: Number(g[3]) });
    else if (g[4]) {
      unsure ||= either(g[4], g[6]);
      found.push({ y: year(g[7]), m: Number(g[6]), d: Number(g[4]) });
    } else if (g[8]) {
      unsure ||= either(g[8], g[9]);
      found.push({ m: Number(g[9]), d: Number(g[8]) });
    } else if (g[10]) {
      const end = month(g[12]);
      oneMonth = true;
      // "30 to 2 February" starts the month before.
      const start = Number(g[10]) <= Number(g[11]) ? end : end === 1 ? 12 : end - 1;
      found.push({ y: year(g[13]) && year(g[13])! - (start > end ? 1 : 0), m: start, d: Number(g[10]) }, { y: year(g[13]), m: end, d: Number(g[11]) });
    } else if (g[14]) found.push({ y: year(g[17]), m: month(g[14]), d: Number(g[15]) }, { d: Number(g[16]) });
    else if (g[18]) found.push({ y: year(g[20]), m: month(g[19]), d: Number(g[18]) }, ...(g[21] ? [{ d: Number(g[21]) }] : []));
    else if (g[22]) found.push({ y: year(g[24]), m: month(g[22]), d: Number(g[23]) });
  }
  const weekdaysBack = weekdays.length ? ` ${weekdays.join(" ")} ` : "";
  const rest = plain.replace(pattern, " § ").replace(/\s+/g, " ") + weekdaysBack;

  if (found.length) {
    // "from 8 January to the 10th": the end stands apart from its month.
    const tail = found.length === 1 && matches.length === 1 ? new RegExp(`§${TO}${D}`).exec(rest) : null;
    const left = tail ? rest.replace(tail[0], "§ § ") : rest;
    if (tail) found.push({ d: Number(tail[1]) });
    const [a, b] = found as [Required<Found>, Found | undefined];
    const bad = (why: "order" | "vague"): Days => ({ checkIn: "", numbers: true, bad: why, rest: left });
    if (found.length > 2) return bad("vague");
    // "8 January to 10 January 2027": the year belongs to both, one earlier when the stay crosses New Year.
    if (b?.y && !a.y) a.y = a.m > b.m! ? b.y - 1 : b.y;
    const checkIn = a.y ? isoDate(a.y, a.m, a.d) : comingDay(a.m, a.d, today);
    // "31 to 30 March": there is no 31 February to start on.
    if (!checkIn) return bad(oneMonth && a.d > b!.d ? "order" : "vague");
    // Without a year and nearly a year away: more likely a slip, or just gone.
    if (!a.y && nightsBetween(today, checkIn) > 300) unsure = true;
    if (!b) return { checkIn, numbers: true, unsure, rest: left };
    // Two dates with nothing that joins them.
    if (matches.length === 2 && !new RegExp(`§${TO}(?:[a-z-]+ ){0,3}§|§[^§]*(?:${LEAVING.source})[^§]*§`).test(left)) unsure = true;
    if (/§ and (?:[a-z-]+ ){0,3}§/.test(left) && left.search(LEAVING) < 0) unsure = true;
    oneMonth ||= !b.m;
    const checkOut = !b.m ? nextDay(checkIn, b.d) : b.y ? isoDate(b.y, b.m, b.d) : comingDay(b.m, b.d, checkIn);
    if (!checkOut) return bad("vague");
    return { checkIn, checkOut, numbers: true, unsure, rest: left.replace(/§ to |§ ?- /g, "§ "), ...(swapped(checkIn, checkOut, oneMonth) || checkOut <= checkIn ? { bad: "order" as const } : {}) };
  }

  const [first, last] = readDaysOnly(input, asked);
  if (first) {
    const checkIn = nextDay(addDays(today, -1), first);
    const checkOut = checkIn && last ? nextDay(checkIn, last) : undefined;
    const left = [first, last].reduce<string>((text, n) => (n ? text.replace(new RegExp(`(?<!\\d)0?${n}(?:st|nd|rd|th)?(?!\\d)`), " § ") : text), input.replace(/,/g, " "));
    if (!checkIn || checkOut === null) return { checkIn: "", numbers: true, bad: "vague", rest: left };
    return { checkIn, checkOut, numbers: true, unsure: /§ +and/.test(left), rest: left, ...(checkOut && swapped(checkIn, checkOut, true) ? { bad: "order" as const } : {}) };
  }

  const DAY = new RegExp(`\\b(today|tonight|tomorrow|${WEEKDAY})`, "g");
  const names = [...input.matchAll(DAY)].map(([w]) => w);
  if (!names.length || names.length > 2) return null;
  const left = input.replace(DAY, " § ").replace(/\s+/g, " ");
  const isWeekday = (w: string) => !/^to/.test(w);
  const dayAfter = (w: string, from: string) => (isWeekday(w) ? addDays(from, (DAYS.indexOf(w.slice(0, 3)) - weekdayOf(from) + 7) % 7) : w === "tomorrow" ? addDays(today, 1) : today);
  const checkIn = dayAfter(names[0], today);
  const checkOut = names[1] && dayAfter(names[1], addDays(checkIn, 1));
  // "Friday" said on a Friday, "Friday and Saturday", or two days that nothing joins.
  const bad = (isWeekday(names[0]) && checkIn === today) || (names[1] && !/§ ?(?:-|to|till?|until|through) (?:[a-z]+ )?§/.test(left)) ? { bad: "vague" as const } : {};
  return { checkIn, checkOut, numbers: false, rest: left, ...bad };
}

/** "Until the 10th", when the check-in is known. */
export function readUntil(input: string, checkIn: string): string | null {
  if (/\b(?:from|arriv\w*)\b/i.test(input)) return null;
  const { dates: read, clear } = readStay(input.replace(LEAVING, " ").replace(/^\W*(?:to|on)\b/i, " "), addDays(checkIn, 1), true);
  // "Is there wifi on Sunday?" names no end.
  if (!clear) return null;
  if (!read || typeof read === "string" || read.checkOut) return read === "order" ? read : null;
  const oneMonth = !new RegExp(`\\b${M}|\\d[/.-]\\d`, "i").test(input);
  return swapped(checkIn, read.checkIn, oneMonth) ? "order" : read.checkIn;
}

/** "2 nights", "a week"; a bare number only when we asked. */
export function readNights(input: string, asked = false): number | null {
  const text = input.toLowerCase();
  const m = new RegExp(`\\b${N} (?:more )?(night|week)`).exec(text) ?? (asked ? new RegExp(`^\\W*(?:for )?${N}\\W*$`).exec(text) : null);
  // "How much is a night?" asks for a price.
  if (m && /^an?$/.test(m[1]) && /\b(?:much|price|cost|rate)/.test(text)) return null;
  const n = m ? count(m[1]) * (m[2] === "week" ? 7 : 1) : 0;
  return n > 0 ? n : null;
}

/** "2 adults and 1 child" = 3, "just me" = 1; a bare number only when we asked. */
export function readGuests(input: string, asked = false): number | null {
  const text = input.toLowerCase().replace(/[’`]/g, "'");
  const people = "(?:guests?|people|persons?|adults?|child(?:ren)?|kids?|pax|bab(?:y|ies)|infants?|of us)\\b";
  // "A person" is someone to talk to, never a count.
  if (/\ban? persons?\b/.test(text)) return null;
  // "6 with a baby": six or seven.
  if (new RegExp(`\\b${N} (?:with|plus|including|incl\\.?) ${N} ${people}`).test(text)) return null;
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

// No name has these words; "do you have wifi" has three of them. Names like Will, May, Grace or Sunday stay possible.
const NOT_A_NAME = new Set(
  ("you your yours we we're us our i i'm i'll me my he she they them it its it's is are was were am be been has have had having does did can could would should the a this that these those there here what when where which who why how " +
    "want need like know see tell give send get got come coming arrive arriving stay staying pay paid paying book booking booked reserve cancel change check checking wait waiting let ask asking think thinking " +
    "in to from of on at by end mid early sometime not yes no ok okay yet still later soon now today tonight tomorrow yesterday until till before after next last weekend week month night nights date dates day days for with without about any some one two three four five six seven eight nine ten " +
    "wifi wi-fi internet breakfast lunch dinner food meal meals menu drinks pool beach parking taxi transfer airport pickup shuttle room rooms house price prices cost discount refund photo photos picture pictures location address directions " +
    "hello hi hey please pls sorry thanks thank sure maybe same moment minute hold name names " +
    "u ur r allow allows allowed accept accepts accepted bother bothers smoke smoking cooking swimming bring bringing use using work works rain eat eating drink drinking sleep sleeping speak happen happens possible dog dogs cat cats pet pets men women " +
    // Greetings, forms of address and replies.
    "morning afternoon evening dear boss sir madam bro chale abeg helo noted received continue proceed proceeding welcome greetings conditioning cot cots nets generator electricity towel towels balcony " +
    // Remarks and chat words.
    "brb dunno gimme sec deciding lol omg hmm hm um uh oh wow nah nope yep yeah yup idk btw asap afk ttyl haha much many very so really quite more less worse expensive cheap cheaper costly pricey affordable pay amount total deposit fee fees money card momo " +
    "sounds looks seems feels free cancellation policy available availability included include offer busy tired hungry driving working talking back again anyway whatever nothing something anything everything nobody someone somebody nevermind help problem issue error correct understood " +
    "interested interesting amazing awesome depends undecided unsure confused if because but or with than then else other another different same quickly just only also already almost must will've i've i'd we'll we've name names guest guests people person adults children kids vegetarian vegan any shall").split(" ")
);

// These are surnames too ("Patience Best"): no name only when nothing else is one.
const HARDLY_A_NAME = new Set("nice lovely best better right wrong good great fine cash new old first second away too cool deal quick perfect beautiful stop bad slow god bless hot cold warm water sea ocean view air extra baby bed beds quiet place power light lights stable mosquito net fan friend day big small happy merry christmas year job done well tub condition".split(" "));

/** A person's name, or null when the text looks like something else. */
export function readName(input: string): string | null {
  const text = input.trim().replace(/\s+/g, " ");
  const name = text.replace(/^(?:my name is|(?:the )?name is|name:|under)\s+/i, "").replace(/^(?:i am|i'm|it's|it is)\s+/i, "").replace(/(?:,? (?:please|pls|thanks|thank you))?[.!,]*$/i, "");
  const said = name.toLowerCase().replace(/[’`]/g, "'").split(" ");
  if (said.some((word) => NOT_A_NAME.has(word.replace(/\.$/, "")))) return null;
  if (said.every((word) => HARDLY_A_NAME.has(word))) return null;
  // "Will Smith" and "May Ansah" are names, "will dogs bother" is none.
  if (/^(?:will|may) \p{Ll}\S* \S/iu.test(name) && !/^\S+ \p{Lu}/u.test(name)) return null;
  // "I'm late" and "Friday" are answers to something else.
  if (/^(?:i am|i['’`]m|it['’`]s|it is) /i.test(text) && !/^\p{Lu}/u.test(name)) return null;
  const when = readStay(name, "2027-01-02");
  if (when.clear && when.dates && !/^(?:april|may|june|august)$/i.test(name)) return null;
  return name.length >= 2 && name.length <= 80 && /^[\p{L}\p{M}'’.\- ]+$/u.test(name) && said.length <= 4 ? name : null;
}

/**
 * A name nobody would doubt: given as one ("my name is …"), part of the WhatsApp profile's name, or two words and more
 * that each start with a capital. Any other ("Kofi", "sea breeze") is asked back before it is used.
 */
export function isSureName(input: string, name: string, profile = ""): boolean {
  const words = (text: string) => text.toLowerCase().split(/\s+/).filter((word) => word.length > 2);
  return /^\W*(?:my name is|(?:the )?name is|name:|under)\s/i.test(input) || words(name).some((word) => words(profile).includes(word)) || /^\p{Lu}[\p{Ll}'’-][\p{L}'’-]*(?: \p{Lu}[\p{L}'’.-]*)+$/u.test(name) && name !== name.toUpperCase();
}

const LEAD_IN = "(?:(?:hi|hello|hey|please|pls|ok|okay|yes|yeah|no|plz|kindly|sir|madam|and|but|so|also|then|well|oh|thanks|thank you|great|cool|sorry|excuse me|actually|btw|by the way|good (?:morning|afternoon|evening))\\W+)*";
// "May 5 to 7" is a date.
const ASKS = new RegExp(
  `^\\W*${LEAD_IN}(?:(?:u|ur|r|du|cn|wat|wats|wen|hw|possible|y(?= (?:is|are|r|do|does|no|not|can|cant|u)\\b)|can|could|do|does|did|is|are|am|was|were|have|has|what|whats|when|which|who|whos|whose|how|hows|where|wheres|why|if|will|would|shall|any|should|must|may(?!\\W*(?:\\d|$|(?:or|to|for|until|till|and|please)\\b)))\\b(?! (?:be |is )?fine\\b)|(?:isn|aren|don|doesn|didn|won|can|wouldn|couldn|shouldn|haven|hasn)'?t (?:i|we|you|u|they|it|he|she|there|the|this|that)\\b)`
);

const set = (words: string) => new Set(words.split(" "));
const ASK_WORDS = set("what whats what's wat wats how hw hows how's when wen where wheres where's why who which whose if does did cn possible possibly allowed permitted acceptable available");
const VERBS = set("is are am was were can could will would shall should must may might do have has had r isn't isnt aren't arent don't dont can't cant won't wont couldn't couldnt wouldn't wouldnt haven't havent");
const PRONOUNS = set("i we you u it they he she this that there");
const COUNTS = set(NUMBERS.join(" "));
const isCount = (word: string) => /^\d/.test(word) || COUNTS.has(word);
/** "The name is", "arrival is", "payment has been made": what follows is told, not asked. */
const TOLD = set("name arrival check-in checkin check-out checkout departure date dates total number family group party payment money transaction transfer");
const PEOPLE_WORDS = set("guests people persons adults kids children us both all wife husband partner friend friends sister brother mother father parents");
const BETWEEN = set("also both all still just now then only really actually already");

/**
 * Asks in the middle of a sentence, whatever stands in front: "good day is one night possible", "boss can it be 4", "and 4 people can stay".
 * A verb asks when its subject does not come before it. Taking a statement for a question costs the guest a tap, the reverse changes a booking.
 */
function asksInside(input: string): boolean {
  const words = input.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [];
  return words.some((word, i) => {
    const next = words[i + 1] ?? "";
    let at = i - 1;
    while (at > 0 && BETWEEN.has(words[at])) at--;
    const before = words[at] ?? "";
    if (ASK_WORDS.has(word)) return before !== "as";
    if (i === words.length - 1) return (word === "free" && i > 0) || (/^(?:ok|okay|alright)$/.test(word) && (isCount(before) || /^(?:nights?|rooms?|house|weeks?)$/.test(before) || PEOPLE_WORDS.has(before)));
    if (word === "any") return /^(?:rooms?|space|chance|discount|way)$/.test(next);
    if (/^(?:you|u)$/.test(word)) return /^(?:have|get|got|allow|accept|take|offer|provide|serve)$/.test(next) && !/^(?:thanks?|when|if)$/.test(before);
    // ASKS reads the first word.
    if (i === 0 || !VERBS.has(word)) return false;
    // "8 to 10 May we are 4"
    if (word === "may" && (/^\d/.test(before) || /^(?:of|in|early|mid|late|to)$/.test(before) || !(PRONOUNS.has(next) || isCount(next) || /^(?:my|our|the)$/.test(next)))) return false;
    // "Hi there can it be 4": "there" is no subject.
    if (PRONOUNS.has(before) && !(before === "there" && /^(?:hi+|hey+|hell?o|morning|afternoon|evening|day)$/.test(words[at - 1] ?? "")) && !(before === "u" && /^(?:thank|thanks)$/.test(words[at - 1] ?? ""))) return false;
    if (TOLD.has(before)) return false;
    if (/^(?:have|has|had|don't|dont|can't|cant|won't|wont|isn't|isnt|aren't|arent|couldn't|couldnt|wouldn't|wouldnt|haven't|havent)$/.test(word)) return PRONOUNS.has(next);
    if (word === "do") return !/^(?:let's|lets|to|will|can|could|please|pls|just|not)$/.test(before);
    // "Two is fine", "8 to 10 January would be great", "my wife is coming"
    if (/^(?:be )?(?:fine|good|great|perfect|ok|okay|best|better|enough|correct|right|\p{L}+ing)\b/u.test(words.slice(i + 1, i + 3).join(" "))) return false;
    // "2 people will stay", "guests are 2"; but "people can stay" and "my friend are 4 people ok".
    if (/^(?:will|would|are|were)$/.test(word) && (PEOPLE_WORDS.has(before) || isCount(before))) {
      const bareCount = /^(?:guests|people|persons)$/.test(before) && !isCount(words[at - 1] ?? "");
      return !bareCount && (PRONOUNS.has(next) || isCount(next) || /^(?:the|a|an|any|my|our)$/.test(next));
    }
    return true;
  });
}

/** Asks something, with or without a question mark. */
export function isQuestion(input: string): boolean {
  const text = input.toLowerCase().replace(/[’`]/g, "'").trim();
  return (
    /[?？]/.test(text) ||
    // "Will Smith" is a name.
    partsOf(input.replace(/[’`]/g, "'").trim()).some((part) => (ASKS.test(part.toLowerCase()) || asksInside(part)) && !/^(?=.*\b(?:Will|May)\b)(?!.*\b(?:Is|Are|Can|Could|Do|Does|It|You|We|I)\b)\p{Lu}[\p{Ll}'-]+(?: \p{Lu}[\p{Ll}'-]+){1,3}\W*$/u.test(part)) ||
    ENQUIRES.test(text) ||
    /\b(?:(?:do|are|r) (?:you|u)|is there|are there|can (?:i|we|you|u)|could (?:i|we|you|u)|how (?:do|does|much|many|far|long|is|are)|what (?:is|are|time|about)|want(?:ed)? to (?:know|ask)|wondering|tell me)\b/.test(text)
  );
}

/** A question that asks for a stay, its price or free days; any other question with a day in it is about something else. */
export const asksForStay = (input: string) =>
  !hasClock(input) && !new RegExp(`\\b(?:early|late)\\b(?! (?:in )?${M})|\\blater\\b|\\bat night\\b|\\blook\\b`, "i").test(input) && /\b(?:book|booking|reserve|reservation|stay|spend|available|availability|vacancy|vacancies|free|rooms?|space|house|villa|nights?|how much|prices?|rates?|cost)\b|\b(?:how|what) about\b/i.test(input);

// "Second", "next" or "after" say when only beside a day, month, week or holiday; "a second room" and "after checkout" name no date.
const ORDER = "(?:first|second|third|fourth|last|next|before|after|around|between|following|previous|every|either|except|end|beginning|middle|early|late|later)\\b";
const DAY_NO = "\\d{1,2}(?:st|nd|rd|th)?";
const TIME = `(?:${DAY_NO}(?: ?(?:-|to|and|or|until|till) ?${DAY_NO})? (?:of )?${M}|\\d{1,2}(?:st|nd|rd|th)\\b(?! (?:room|floor|house|night))|\\d+[/.-]\\d+|(?!may (?:i|we|you)\\b)${M}|${WEEKDAY}|(?:week-?ends?|weeks?|days?|months?|years?|today|tonight|tomorrow|easter|christmas|xmas|boxing|holidays?|valentine'?s?|ramadan|eid|independence)\\b)`;
const FILLER = `(?:(?:the|of|in|on|for|this|to|a|and|or|\\d|${ORDER}) )*`;
const ORDER_WORDS = new RegExp(`\\b(?!next to\\b)${ORDER} ${FILLER}${TIME}|\\b${TIME},? (?:(?:the|or|and) )?(?!next to\\b)${ORDER}|\\b(${ORDER})`, "gi");
/** "Can we come with a baby?" asks if that is all right. */
const WITH_CHILD = new RegExp(`\\b(?:with|bring|including|plus) (?:(?:${N}|my|our|the|small|little|young) )*(?:child(?:ren)?|kids?|bab(?:y|ies)|infants?|toddlers?|newborn)\\b`, "gi");
/** The question without what is neither a date nor a booking detail in it; the same text when all of it is. */
export const stayPart = (input: string) =>
  input.replace(/\s+/g, " ").replace(ORDER_WORDS, (all, loose?: string) => (loose ? " " : all)).replace(WITH_CHILD, " ").replace(/\s+/g, " ").trim();
const asksOther = (input: string) => stayPart(input) !== input.replace(/\s+/g, " ").trim();

/** Who comes and why: next to dates these ask for nothing. */
const COMPANY = /\b(?:wife|husband|partner|girlfriend|boyfriend|mother|mum|mom|father|dad|parents|sister|brother|friends?|family|birthday|anniversary|honeymoon|vacation)(?:['’]s)?\b/gi;
/** The question has more in it than the stay: "can we book 8 to 10 January with our dog?" */
export const asksMore = (input: string, today: string) => isQuestion(input) && !readStay(input.replace(COMPANY, " "), today).clear;

/** The parts of a message that can be read on their own: "8 to 10 January, is breakfast included?" */
export const partsOf = (input: string) =>
  input
    .split(/(?<=[?!])\s+|\n+|(?<=[a-z0-9]\.)(?<!\b(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|mon|tues?|wed|thurs?|fri|sat|sun)\.)\s+(?=\D)(?!(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))|\s*,?\s+(?:and|but|also)\s+(?=(?:can|could|do|does|is|are|what|when|how|where|who|why|will)\b)|\s*,\s*(?=(?:can|could|do|does|is|are|what|when|how|where|who|why|will)\b)/i)
    .map((part) => part.trim())
    .filter(Boolean);

/** The guest says they want to stay, book or come. */
export const wantsStay = (input: string) =>
  /\b(?:want|like|love|need|looking|hoping|planning|can|could|may|let's|we'll|i'll|please|we're|i'm)\b[^.?!]*\b(?:book|reserve|stay|come)\b|^(?:please )?(?:book|reserve|booking|reservation)\b|\b(?:booking|reservation|room|house|stay) (?:for|from)\b/i.test(input) &&
  !/\b(?:not|never|no longer|cannot|except|unless)\b|n['’`]t\b/i.test(input);

/** Things around a stay that are not the stay: "book a taxi", "how much is breakfast". */
const EXTRAS = /\b(?:wi-?fi|internet|breakfast|lunch|dinner|meals?|food|menu|drinks?|pool|beach|parking|taxi|transfer|airport|pick-?up|shuttle|tours?|massage|boat|canoe|laundry|towels?|sheets|cake|table)\b/i;
export const aboutExtras = (input: string) => EXTRAS.test(input);

export type Intent = "paid" | "cancel" | "change" | "link" | "momo" | "card" | "person" | "rooms" | "price" | "book" | "greeting" | "thanks" | "bye" | "yes" | "no";

// Around the way to pay these change nothing: "can I pay by card instead?".
const AROUND_METHOD = new Set(
  "hi hello please pls ok okay yes sorry actually can could may i i'd i'll we we'd we'll would will want like prefer need to pay payment paying by with via using use through on the a my instead rather now it let me change switch method send link new do is are fine good best then ok great me us".split(" ")
);

/** The way to pay when the message says nothing else; only while a payment is being made. */
export function readMethod(input: string): "momo" | "card" | null {
  const asked = isQuestion(input) ? /^(?:you|accept|accepted|take|possible|allowed|work|works|does|also|too)$/ : null;
  const left = (input.toLowerCase().replace(/[’`]/g, "'").match(/[\p{L}\p{N}']+/gu) ?? []).filter((word) => !AROUND_METHOD.has(word) && !asked?.test(word)).join(" ");
  if (/^(?:momo|mobile money|ghana(?:ian)? card)$/.test(left)) return "momo";
  return /^(?:(?:visa|master|mastercard|amex|credit|debit|bank|other|another|foreign|international) )?cards?$|^(?:visa|mastercard|amex)$/.test(left) ? "card" : null;
}

const STAFF =
  "(?:(?:a|an|the|your|some|any|real|live|actual|human|another|proper|customer|hotel) )*(?:persons?|humans?(?: being)?|someone|somebody|some one|anyone|anybody|agents?|staff|managers?|manageress|management|owners?|operators?|representatives?|reps?|receptionists?|reception|front desk|hosts?|attendants?|team|support|customer (?:care|service))(?!['-])\\b";
const PERSON = [
  // "Human", "a person please", "manager?"
  `^(?:(?:hi|hello|hey|please|pls|ok|okay|no|just|sorry|yes)\\W+)*${STAFF}(?:\\W+(?:please|pls|now|thanks|thank you|here|there|available|around))*\\W*$`,
  // "I want a person", "can I get an agent", "connect me to the manager"
  `\\b(?:want|wants|need|needs|prefer|require|request|would like|'d like|looking for|waiting for|(?:give|get|find|send|bring) (?:me|us)|(?:can|could|may) (?:i|we) (?:please )?(?:have|get|see|meet|reach)|(?:connect|transfer|put|pass|hand|refer|direct|link) (?:me|us|this)(?: (?:on|over|through))?(?: (?:to|with))?|get (?:hold of|in touch with|through to)|contact|reach|call|phone|ask|ask for|involve) ${STAFF}`,
  // Anyone they want to talk to, but not "I need to talk to my wife".
  "\\b(?:speak|talk|chat|speaking|talking|chatting) (?:to|with) (?!(?:my|our|his|her|him|them|their|each|god|you (?:later|soon|tomorrow|then))\\b)(?!(?:a |the |this |some )*(?:ro)?bots?\\b|(?:a |the )?(?:machine|computer|ai)\\b)",
  // "Can someone call me", "is there anybody I can talk to"
  `\\b${STAFF} (?:(?:to|who|that|can|could|will|would|should|must|please|there|i|we|just|kindly|from your side) )*(?:calls?|phone|ring|contact|help|assist|answer|reply|respond|write|text|message|talk|speak|chat|explain|get back|reach out|attend)\\b`,
  `^\\W*(?:is |are )?(?:there )?${STAFF} (?:there|here|available|around|online)\\W*$`,
  // A call
  "\\b(?:call|phone|ring) (?:me|us)\\b(?! an? )|\\b(?:give|gimme) (?:me |us )?a (?:call|ring)\\b|\\b(?:want|need|like|get|have|request) (?:a )?(?:phone |voice |video )?(?:call|call-?back)\\b(?! an? )|\\bcall-?back\\b",
  `\\breal (?:person|human)\\b|\\b(?:not|no|stop|hate|than|don't (?:want|like|need)(?: to (?:talk|speak|chat) (?:to|with))?) (?:(?:a|the|this|your|with|talking|speaking|chatting|to|stupid) )*(?:ro)?bots?\\b`,
].map((p) => new RegExp(p));

/** Asks for a human being. "I don't need a person" does not. */
export function wantsPerson(input: string): boolean {
  const text = input.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
  // Each on its own: "I don't want a bot, I want a person".
  return text.split(/[.,;:!?\n]+|\bbut\b/).some((part) => {
    const refused = /\b(?:don't|dont|do not|didn't|no) (?:really |actually )?(?:want|need|have to|like|call)\b|\bno need\b|\bnot need\b/.test(part);
    return PERSON.slice(refused ? -1 : 0).some((p) => p.test(part.trim()));
  });
}

const POLITE = "boss dear sir madam abeg chale there good morning afternoon evening hi hello hey please pls kindly ok okay yes sorry actually so then and just now today thanks thank you i i'd we we'd me us my our the a an this that it is can could would may do how what want like need to for possible";
const only = (words: string) => {
  const known = new Set(`${POLITE} ${words}`.split(" "));
  return (text: string) => (text.match(/[\p{L}\p{N}'-]+/gu) ?? []).every((word) => known.has(word));
};
const asksCancel = only("cancel booking reservation stay room dates date link");
const asksLink = only("pay payment link make send resend share get have where open lost again here new another where's one doesn't not work works working expired broken");
const asksPrice = only("much price prices cost costs rate rates total amount per each night nights for of in all everything together again tell know see get have give show your you are be will what's it's that's was does about if group family party us with room rooms option house place entire whole full property stay booking at there");
/** What a price question is about. `plain`: nothing but the guests and rooms below and what is chosen already; "for a week", "for Christmas" or "a day visit" is not. */
export function readPriceAsk(input: string) {
  const text = input.toLowerCase().replace(/[’`]/g, "'").trim();
  const rest = text.replace(new RegExp(`\\b${N} ${PEOPLE}|\\bfor ${N}(?=\\W*$)|\\b(?:\\d|one|two|three|single) (?:bed)?rooms?\\b`, "g"), " ");
  return { guests: readGuests(text) ?? readFor(text) ?? undefined, rooms: readRooms(text) ?? undefined, plain: asksPrice(rest) };
}
/** Only words about a booking, and not about its terms or the time after the arrival. */
const asksBooking = (text: string, more: RegExp) =>
  !/\b(?:free|fees?|charged?|early|late|later)\b|\b(?:on|at|upon) (?:arrival|check-?in|the)\b/.test(text) && !asksOther(text) && readStay(text.replace(more, " "), "2027-01-02").clear;

/** The intent of a question answers it only when nothing else is asked: "can I pay?", not "can I pay at the hotel?". */
function answersQuestion(intent: Intent, text: string): boolean {
  switch (intent) {
    case "person":
      return true;
    case "greeting":
      return !/\bmenu\b/.test(text);
    case "cancel":
      return asksCancel(text);
    case "link":
      return asksLink(text);
    case "change":
      return asksBooking(text, /\b(?:reschedule|postpone|extend|shorten|number|guests?|people|persons?|add|cancel)\b/g);
    case "book":
      return asksBooking(text, /\b(?:help|assist|again)\b/g);
    case "rooms":
      return !/\btake\b/.test(text) && asksBooking(text, /\b(?:see|show|view|photos?|pictures?|suite|more|your|some)\b/g);
    case "price":
      // "Is the price per person?" is not answered by the prices.
      if (/\bget for\b|\bvisit/.test(text) || asksOther(text)) return false;
      return !/^\W*(?:is|are|does|do|will|would|can|could|may|why)\b/.test(text) || /\b(?:know|get|have|see|send|give|tell)(?: me| us)? (?:the|your) (?:prices?|rates?|cost)\b/.test(text);
    default:
      return false;
  }
}

/** The guest's intent when the words leave no doubt; null = let the AI read it, or a person. */
export function readIntent(input: string): Intent | null {
  if (wantsPerson(input)) return "person";
  const intent = intentOf(input);
  return intent && isQuestion(input) && !answersQuestion(intent, input.toLowerCase().replace(/[’`]/g, "'").trim()) ? null : intent;
}

function intentOf(input: string): Intent | null {
  const text = input.toLowerCase().replace(/[’`]/g, "'").trim();
  const question = text.includes("?") || /^(?:can|could|do|does|is|are|what|when|how|where|if|will|may)\b/.test(text);
  const negated = /\b(?:not|never|if|once|when|before|after|later|unless|will)\b|n't\b/.test(text);
  const extras = aboutExtras(text);
  if (!negated && !question && !extras && /\b(?:paid|payed)\b|\bpayment (?:is |was |has been )?(?:done|made|sent|complete|completed|successful|gone through)\b|\bi(?:'ve| have)? (?:just |already )?(?:sent|transferred|made) (?:the |my )?(?:money|payment)\b/.test(text)) return "paid";
  // A question about cancelling ("is there a fee to cancel") asks for nothing to be cancelled.
  if (!negated && !extras && !/polic|refund|\bfree\b|\bfees?\b|charge|cost|penalt/.test(text) && /\bcancel\b/.test(text) && (!(question || isQuestion(input)) || /\b(?:can|could|would|will) (?:i|we|you) (?:please |just )?cancel\b|\b(?:want|like|need) to cancel\b/.test(text))) return "cancel";
  if (/^(?:never ?mind|forget it|stop)\W*$/.test(text)) return "cancel";
  const MINE = "(?:(?:my|the|our|it|this|these|those|to|a|an|another|other|different|new|booking|stay|reservation|number|of) )*";
  if (
    !negated && !extras &&
    (!question || /\b(?:can|could|may|is it possible|want|like|need)\b/.test(text)) &&
    (new RegExp(`\\b(?:change|move|switch|postpone|reschedule|extend|shorten) ${MINE}(?:dates?|days?|booking|reservation|rooms?|option|stay|guests|people|check-?in|check-?out|arrival)\\b|\\b(?:change|move|switch|postpone|reschedule) (?:it |this |that )?to (?:the )?\\d|\\b(?:reschedule|postpone)\\b`).test(text) ||
      /\b(?:want|like|need|prefer|choose|pick|take|try|have|get|do) (?:to \w+ )?(?:(?:a|an|some) )?(?:different|other|another|new) (?:dates?|days|rooms?|option)\b|^(?:different|other|another|new) (?:dates?|days|option)\W*$/.test(text))
  )
    return "change";
  if (!extras && /^(?:(?:hi|hello|hey|please|ok(?:ay)?)\W+)*(?:how (?:do|can|should) i|where (?:do|can) i|can i|i(?:'d| would)? (?:want|like|need|am ready)(?: to)?|i'm ready to|ready to|let me)\s+(?:make (?:the |a |my )?payment|pay)\b/.test(text) && !/\b(?:when|arriv\w*|later|cash|there|after|before|until|half|part|deposit|instal\w*)\b/.test(text)) return "link";
  // "I will pay tomorrow", "ok I'll send it today": the link says until when it works.
  if (
    !question && !extras && !/\b(?:when|arriv\w*|cash|there|after|until|half|part|deposit|instal\w*|not|or)\b|n't\b/.test(text) &&
    /^(?:(?:ok|okay|yes|sure|thanks|thank you|hi|hello|please|alright|great|fine|good|perfect|no problem)\b\W*)*(?:i|we)(?:'ll| will|'m going to| am going to|'re going to| are going to|'m gonna| can| shall|'m| am)(?: \w+)? (?:(?:pay|paying)\b|(?:send|sending|transfer|do|make|complete|finish|settle) (?:it|this|that|the money|the payment|payment|now|today|tomorrow|tonight)\b)/.test(text)
  )
    return "link";
  if (/\b(?:send|resend|share|need|where|lost|open|new|another)\b.*\blink\b|\blink\b.*\b(?:again|not work|doesn't work|expired|broken)/.test(text)) return "link";
  // "I don't have momo", "momo or card" choose nothing.
  const refused = /\b(?:not|never|or)\b|n't\b/.test(text);
  if (!question && !refused && /\bmomo\b|\bmobile money\b|\bghana(?:ian)? card\b/.test(text)) return "momo";
  if (!question && !refused && /\b(?:visa|mastercard|amex|credit card|debit card|other card|another card|foreign card|international card)\b/.test(text)) return "card";
  if (!extras && /\bhow much\b|\bprices?\b|\brates?\b|\bcost\b/.test(text) && readStay(text, "2027-01-02").clear) return "price";
  if (/^(?:show me |see |view |i want to see )?(?:the |your )?(?:rooms?|photos?|pictures?)\W*$|\b(?:photos?|pictures?) of (?:the |your )?(?:rooms?|house|place|villa|property|hotel|suite)\b/.test(text)) return "rooms";
  // "Book a table", "book for dinner" are no stay.
  if (!negated && !/\bbook (?:a|an|the|some|for) (?:table|taxi|tour|massage|trip|boat|car|driver|ride|meal|breakfast|lunch|dinner|transfer|pick-?up)/.test(text) && (!question || !extras) && /^(?:i(?:'d| would) (?:like|love) to |i want to |i wanna |can i |could i |please |let's )?(?:book|reserve|make a (?:booking|reservation))\b|\b(?:want|like|love) to (?:book|reserve|make a (?:booking|reservation))\b/.test(text)) return "book";
  if (/^(?:(?:ok|okay|great|perfect|thanks|thank you|good)\W+)*(?:see you|see ya|looking forward|can't wait)(?: (?:all|guys|then|there|soon|to|it|the|seeing|meeting|you|stay|visit|on|in|at|this|next|tomorrow|today|tonight|weekend|week|morning|afternoon|evening|(?:sun|mon|tues|wednes|thurs|fri|satur)day))*\W*$/.test(text)) return "bye";
  if (/^(?:hi+|hello+|hey+|good (?:morning|afternoon|evening|day)|akwaaba|greetings|menu|start)(?: (?:there|aracuya|sir|madam|please))?\W*$/.test(text)) return "greeting";
  if (/^(?:ok(?:ay)? )?(?:thanks?(?: you)?(?: so much| very much| a lot)?|thx|great|perfect|cool|noted|alright|all good|medaase)\W*$/.test(text)) return "thanks";
  if (/^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|correct|right|go ahead|please do|confirm|confirmed|y|that's right|looks good|sounds good|fine)(?:,? (?:please|go ahead|thanks|thank you|that's right|correct|book it))?\W*$/.test(text)) return "yes";
  if (/^(?:no|nope|nah|not yet|wrong|n)(?:,? (?:thanks|thank you|not yet))?\W*$/.test(text)) return "no";
  return null;
}
