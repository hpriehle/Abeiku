// Reads a staying guest's message without interpreting sentences: a message is one bare value (a time,
// "no allergies", "yes") or it is the guest's own words, for a person to read. Pure.

export interface Time {
  hour: number;
  minute: number;
  half?: "am" | "pm";
}

const THANKS = "(?:thanks|thank you|thank u|thx)(?: (?:so|very) much| a lot)?(?: for (?:asking|everything))?";
const POLITE = `(?:please|pls|plz|${THANKS})`;
const TIME = new RegExp(`^(?:${POLITE} )*(around |about )?(?:(\\d{1,2})(?:[:.]([0-5]\\d))?|([01]\\d|2[0-3])([0-5]\\d)) ?(?:(am|pm)|o'?clock|hrs?)?(?: ${POLITE})*$`);

const LIMIT = "(?:(?:known|food|dietary|diet) )*(?:allergy|allergies|allergic|intolerances?|restrictions?|requirements?|needs)";
const LIMITS = `${LIMIT}(?: (?:or|and) ${LIMIT})*`;
const NO_LIMITS = `(?:(?:i|we) have |i've got |we've got |there are )?(?:no|zero) ${LIMITS}(?: at all)?|(?:i|we) (?:don't|dont|do not) have (?:any )?${LIMITS}(?: at all)?`;
const NO = `(?:${NO_LIMITS}|(?:i|we) (?:don't|dont|do not) have any|(?:i|we) have none|(?:none|nothing)(?: at all)?|nope|no)`;
const NONE = new RegExp(`^(?:(?:${NO}|${THANKS}) )*${NO}(?: ${THANKS})?$`);
const NAMES_LIMITS = new RegExp(LIMIT);

const YES = new RegExp(`^(?:yes|yeah|yep|sure|(?:yes )?(?:the )?same(?: time)?(?: every (?:day|morning))?|(?:yes )?every (?:day|morning)|(?:yes )?daily)(?: ${POLITE})*$`);
const ONLY_NO = new RegExp(`^(?:no|nope)(?: ${THANKS})?$`);
/** "Do you need anything before you go?" */
const NOTHING_NEEDED = new RegExp(`^(?:(?:no|nope|nothing|none|(?:we |i )?(?:don't|dont|do not) need anything|(?:not )?(?:at all|for now)|(?:it's |we're |we are |i'm |i am )?all (?:good|set|fine|ok|okay)|(?:we're|we are|i'm|i am) (?:good|fine|ok|okay)|${POLITE}) ?)+$`);
const GREETING = "(?:hi|hello|hey|good ?(?:morning|afternoon|evening|night|day))(?: there| dan)?";
const COURTESY = new RegExp(`^(?:(?:${GREETING}|${POLITE}|ok|okay|great|perfect|noted|cool|nice|lovely)(?: |$))*$`);

/** Small letters without punctuation. Any sign not listed stays, so "No 🥜" is not "no". */
function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\b([ap])\.\s?m\b\.?/g, "$1m")
    .replace(/[🙏😊🙂😀😄👍]|[\u{1F3FB}-\u{1F3FF}]|\uFE0F|[,;!]|\.(?!\d)/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The time when the message is nothing but a time; `around` when it says "around 5". */
export function bareTime(text: string): (Time & { around: boolean }) | null {
  const m = TIME.exec(plain(text));
  if (!m || Number(m[2] ?? m[4]) > 23) return null;
  return { hour: Number(m[2] ?? m[4]), minute: Number(m[3] ?? m[5] ?? 0), half: m[6] as Time["half"], around: !!m[1] };
}

/** "no", "we have no allergies": nothing but that. `named`: it says what there is none of. */
export function bareNone(text: string): { named: boolean } | null {
  const s = plain(text);
  return s.length <= 120 && NONE.test(s) ? { named: NAMES_LIMITS.test(s) } : null;
}

/** An answer to "Same time every morning?". */
export function bareYesNo(text: string): boolean | null {
  const s = plain(text);
  return YES.test(s) ? true : ONLY_NO.test(s) ? false : null;
}

/** They need nothing: "no thank you", "no, all good". */
export const needsNothing = (text: string) => NOTHING_NEEDED.test(plain(text)) && !isCourtesy(text);

/** Only a greeting, thanks or ok. */
export const isCourtesy = (text: string) => COURTESY.test(plain(text));

const inDay = (hour: number, half: "am" | "pm") => (half === "pm" ? (hour % 12) + 12 : hour % 12);

/** "8 AM", "8:30 AM" */
export function clockText(hour: number, minute: number): string {
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour < 12 ? "AM" : "PM"}`;
}

/** "08:00"; null when it is no time for breakfast. */
export function breakfastTime(t: Time): string | null {
  const hour = t.half && t.hour <= 12 ? inDay(t.hour, t.half) : t.hour;
  return hour >= 5 && hour <= 11 ? `${String(hour).padStart(2, "0")}:${String(t.minute).padStart(2, "0")}` : null;
}

/** "5 PM"; null for "around 10": morning or night? */
export function arrivalTime(t: Time): string | null {
  if (t.hour > 12 || t.hour === 0) return clockText(t.hour, t.minute);
  const half = t.half ?? (t.hour <= 7 || t.hour === 12 ? "pm" : undefined);
  return half ? clockText(inDay(t.hour, half), t.minute) : null;
}

// These only choose how a message is answered; nothing is read out of it.
const DIET = /allerg|intoleran|vegan|veget|halal|kosher|c(o?e)liac|diabet|gluten|\bdiet|(n't|nt|not|never) eat\b/;
const LIMITING = /\b(no|not|none|never|without|avoid|except)\b|n't\b|\b(cant|dont|wont|doesnt)\b/;
const WIFI = /\b(wi-?fi|wi fi|internet|wlan)\b/;
const WIFI_ASK = /\?|\b(password|pass|code|details|login|what|what's|whats|need|how|can|could|please)\b/;
const WIFI_TROUBLE =
  /\b(slow|down|broken|problems?|issues?|weak|bad|stopped|off|lost|fix|help|again|wrong)\b|(\bnot|n't|\b(cant|dont|wont|doesnt|isnt)) (\w+ )?(work|connect|get|access)|\bno (wi-?fi|wi fi|internet|signal|connection)\b/;
const MEAL = /\b(breakfasts?|lunch|dinner|supper|menu|meals?|food|hungry|eat|drinks?)\b/;
const ASKS = /\?|^(what('?s)?|which|when|where|how) (?!i\b|we\b)|^(can|could|may) (i|we|you)\b|^(do|does|is|are) (you|there|the|it)\b/;
const OPENS = /^(what|what's|whats|which|when|where|who|why|how|can|could|may|will|would|should|do|does|did|is|are)(?!['\w])/;
const AROUND_QUESTION = new RegExp(`^(?:(?:${GREETING}|${POLITE})[\\s,.!]+)+|[\\s,.!]+${POLITE}[\\s.!]*$`, "g");

// Nothing but the question, word for word: these are answered without keeping the message.
const ASK_FOR = "(?:(?:can|could|may) (?:i|we|you) (?:please )?(?:have|get|see|give (?:me|us)|send (?:me|us)|tell (?:me|us)|share)|do you have|is there|(?:i|we) need|what's|whats|what is)";
const WIFI_NAME = "(?:the |your )?(?:wi-?fi|wi fi|internet|wlan)";
const WIFI_THING = `(?:${WIFI_NAME}(?: (?:password|pass|code|details|login))?|(?:the |your |a )?(?:password|code) (?:for|to|of) ${WIFI_NAME})`;
const MEAL_NAME = "(?:breakfast|lunch|dinner|supper)";
const MENU_THING = `(?:the |your |a )?(?:${MEAL_NAME} )?menu`;
const whole = (question: string) => new RegExp(`^(?:(?:${GREETING}|${POLITE}) )*(?:${question})(?: ${POLITE})*$`);
const WIFI_ONLY = whole(`(?:(?:${ASK_FOR}|how (?:do|can) (?:i|we) (?:get|use|access|connect to)) )?${WIFI_THING}`);
const MENU_ONLY = whole(`(?:(?:${ASK_FOR}|what's on|whats on|what is on) )?${MENU_THING}|(?:what's|whats|what is) for ${MEAL_NAME}|what do you (?:have|serve)(?: for ${MEAL_NAME}| to eat)?`);

export interface Question {
  about: "wifi" | "menu" | "meal" | "other";
  /** The whole message is a wifi or menu question we know word for word, so there is nothing to keep. */
  only: boolean;
  /** It starts as a question: a person answers it. Its words are still kept, more may follow. */
  opens: boolean;
}

/** A question to us, or null. */
export function question(text: string): Question | null {
  const bare = plain(text).replace(/\s*\?+\s*$/, "").replace(/\?/g, " ").replace(/\s+/g, " ").trim();
  if (WIFI_ONLY.test(bare)) return { about: "wifi", only: true, opens: true };
  if (MENU_ONLY.test(bare)) return { about: "menu", only: true, opens: true };
  const s = text.toLowerCase().replace(/[’‘`]/g, "'").trim().replace(AROUND_QUESTION, "").trim();
  if (bareTime(s.replace(/\?/g, ""))) return null; // "8am?"
  const opens = OPENS.test(s) && !LIMITING.test(s) && !DIET.test(s) && !/[.,;!?\n][\s\S]*[\p{L}\p{N}]/u.test(s);
  if (WIFI.test(s)) return { about: WIFI_ASK.test(s) && !WIFI_TROUBLE.test(s) ? "wifi" : "other", only: false, opens };
  if (!ASKS.test(s)) return null;
  if (!MEAL.test(s)) return s.includes("?") ? { about: "other", only: false, opens } : null;
  return { about: /\b(menu|what|what's|whats|which)\b/.test(s) && !/\btime\b/.test(s) ? "menu" : "meal", only: false, opens };
}

/** Names a diet or an allergy: kept with the stay whatever we asked. */
export const namesDiet = (text: string) => DIET.test(text.toLowerCase().replace(/[’‘`]/g, "'"));

export const PROBLEM =
  /\b(broken|broke|leak\w*|flood\w*|smell\w*|dirty|noisy|noise|stuck|locked out|emergency|urgent|accident|hurt|injured|sick|ill|doctor|hospital|ambulance|fire|smoke|stolen|theft|robbed|unsafe|snake|cockroach\w*|bugs|problem|complain\w*|refund|(not|isn't|isnt|doesn't|doesnt|won't|wont|stopped) (work|working|turn|open|close|flush)\w*|no (hot )?(water|power|electricity|light|lights|wifi|internet|towels?|key|keys)|(power|light|lights|water|wifi|internet|electricity) (is|are|went|has|have) (gone )?(out|off|down)|help me|need help)\b/;
const HOUSE =
  "(?:towels?|sheets?|pillows?|blankets?|showers?|toilets?|bathroom|sink|air ?con\\w*|ac|fan|lights|electricity|keys?|doors?|windows?|mosquito\\w*|taxi|cab|car|driver|pick ?up|transfer|airport|luggage|check ?(?:in|out)|beach|pool|tour|canoe|boat|laundry|iron|hair ?dryer|charger|bill|receipt|invoice|clean\\w*|tv)";
const ABOUT_HOUSE = new RegExp(`\\b${HOUSE}\\b`);
const HOUSE_LIMIT = new RegExp(
  `(?:\\b(?:no|not|never|without|cant|dont)|n't)(?: [\\w']+){0,3} ${HOUSE}\\b|\\b${HOUSE} (?:(?:is|are|do|does|did|can|could|will|was|were|has) ?not|\\w+n'?t)\\b`,
);
const REACTS = /\bmakes? \w+( \w+)? (sick|ill)\b|\bgives? (me|us|him|her|my \w+)\b|[🥜🥚🥛🌾🦐🦞🦀🐟]/u;
const DISLIKES = /\b(hates?|dislikes?)\b/;
const WANTS = /\b(i|we) (also )?(need|want)\b|\b(would|'d) like\b|'d like\b|\b(send|bring|fix|call)\b/;
const FOR_BREAKFAST = /\d|\b(breakfast|eat|food)\b/;

const lowered = (text: string) => text.toLowerCase().replace(/[’‘`]/g, "'").replace(/\bno problems?\b/g, "");
const wrong = (s: string) => PROBLEM.test(s.replace(REACTS, " "));

/** Something is wrong: a person has to answer. */
export const isProblem = (text: string) => wrong(lowered(text));

/** A part of the message says what they don't eat, whatever else is in it. In doubt yes: an allergy must not get lost. */
export const saysLimit = (text: string) =>
  lowered(text)
    .split(/[.,;!?\n]|\b(?:and|but)\b/)
    .some((s) => DIET.test(s) || REACTS.test(s) || ((LIMITING.test(s) || DISLIKES.test(s)) && !wrong(s) && !HOUSE_LIMIT.test(s)));

/** They want something from us that is no breakfast time and no food they can't eat. */
export const isRequest = (text: string) => {
  const s = lowered(text);
  return ABOUT_HOUSE.test(s) || (WANTS.test(s) && !FOR_BREAKFAST.test(s));
};
