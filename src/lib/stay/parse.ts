// What a staying guest's message says: a breakfast time, dietary needs, an arrival time, "same time
// every morning?", wifi or meals. Pure. Deliberately strict: every word has to be understood, else the
// whole message is null and a person reads it. A wrong guess here is a wrong breakfast.

export type Asked = "arrival" | "breakfast" | "daily" | null;

export interface Understood {
  /** "08:00" */
  breakfast?: string;
  /** The guest named the day. */
  day?: "today" | "tomorrow";
  /** The guest's own words; "" = nothing. */
  diet?: string;
  /** "5 PM" or "4 PM to 5 PM" */
  arrival?: string;
  daily?: boolean;
  wifi?: boolean;
  menu?: boolean;
  /** Something only a person can answer. */
  person?: boolean;
}

const words = (s: string) => new Set(s.split(/\s+/));

const FILLER = words(
  "am are i i'd i'll i'm we we'd we'll we're would will like want prefer have can could may should be is it it's its that that's this please pls plz " +
    "thanks thank you ok okay good fine great perfect maybe probably approximately approx roughly hi hello hey tomorrow today morning breakfast " +
    "time at around about by for the a an and or to in say let's lets just also but so then us me my our all both eat expect hope hopefully " +
    "yes yeah yep sure works there from between only instead actually rather make change noted sharp exactly kindly if possible ideally do love nice lovely cool alright everyone everybody of",
);
const ARRIVAL = words("arrive arriving arrival arrives reach reaching get getting come coming here land landing eta check checkin check-in checking are afternoon evening night tonight late early");
const DAY_PART = words("afternoon evening night tonight late");
const FOOD = words(
  "nut nuts peanut peanuts groundnut groundnuts almonds cashew cashews egg eggs milk dairy cheese butter yoghurt yogurt cream lactose gluten wheat bread flour pork bacon ham " +
    "sausage sausages beef chicken meat red goat lamb fish seafood shellfish shrimp shrimps prawns crab lobster soy soya sesame sugar salt spice spices spicy pepper chilli chili " +
    "onion onions garlic tomato tomatoes mushroom mushrooms banana bananas pineapple mango coconut honey oats rice beans avocado coffee caffeine tea alcohol oil food foods",
);
const NO_FOOD = words("no not without avoid any or nor and");
const YES = words("yes yeah yep sure ok okay same every everyday daily fine perfect good great works day days mornings");

// Who a restriction is for, and the loose words around it: "no milk in anything for my son".
const WHO = words(
  "wife husband son sons daughter daughters kid kids child children baby toddler mother mum mom father dad parents friend friends partner girlfriend boyfriend sister brother " +
    "guest guests person people one two three he she they him her his them their anything everything",
);

const NEVER = "(can't|cant|cannot|can not|don't|dont|doesn't|doesnt|do not|does not|won't|wont|shouldn't|should not|mustn't|must not)";
const DIET_WORD = /\b(allerg\w*|intoleran\w*|vegetarians?|vegans?|pescatarians?|halal|kosher|coeliac|celiac|diabetic|diabetes|gluten.?free|(dairy|lactose|nut|sugar).?free)\b/;
const NEVER_EAT = new RegExp(`\\b${NEVER} eat\\b`);
// These need a food in the sentence: "we can't have breakfast at 8" is no diet.
const NEVER_HAVE = new RegExp(`\\b((can't|cant|cannot|can not|shouldn't|should not|mustn't|must not) (have|take|do)|${NEVER} (drink|like|want|tolerate|handle|stand)|hates?|dislikes?)\\b`);
/** "there's nothing we can't eat": two negatives, so no diet at all. */
const ALL_EATEN = new RegExp(`^((there's|theres|is|are|isn't|isnt|not) )*(nothing|anything|none|no foods?)( at all| really)?( that| which)? (i|we|they|he|she|anyone|any of us) ${NEVER} (eat|have|drink)( at all| really)?$`);
/** The same with more around it ("nothing we can't eat except pork"): not for us to untangle. */
const TWO_NEGATIVES = new RegExp(`\\b(nothing|anything|none|no foods?)\\b.*\\b${NEVER} (eat|have|drink)\\b`);
/** "No breakfast please", "we don't eat breakfast": they want none. Not a diet, and no time to ask for. */
const REFUSES = new RegExp(
  `\\b(no|not|never|skip|skipping|without|nobody|none of us|nothing for|${NEVER})( (eat|eats|eating|have|having|want|wants|wanting|need|needs|needing|do|take|taking|like|require|really|usually|normally|any|the|our|to|for|be|thanks|thank you))* breakfasts?\\b(?! (before|until|till|so|that|too|as) )` +
    "|\\bbreakfast( is| will be)? ((not|isn't|isnt|won't be) (needed|necessary|required|for (us|me)))\\b",
);
const POLITE_NO = /\bno\b[\s,.!]*(thanks|thank you|thank u)\b/;
/** Greetings and thanks; they never change what the message says. */
const COURTESY = new RegExp(
  "\\b(have a (good|nice|great|lovely|blessed) (day|evening|night|afternoon|rest)|good ?(morning|evening|afternoon|night|day)|(hi|hello|hey) (there|team|dan|aracuya|abeiku|everyone|all)|" +
    "how are you( doing)?( today)?|(many )?(thank you|thanks|thank u)( (so|very) much| a lot| again| in advance)?|(much )?appreciated|god bless( you)?|god willing|by god's grace|by the grace of god|insha ?allah|cheers|regards|(best|kind|warm) regards|" +
    "see you( all)?( then| soon| tomorrow| later)?|sir|madam|madame|ma'am|maam|boss|dear)(?=$|[^\\w'])",
  "g",
);

const LIMIT_HINT = /\b(no|not|nothing|without|avoid|never|except|apart|\w+n't|cant|cannot|dont|doesnt|hates?|dislikes?)\b/;

const LIMITS = "((food )?allerg\\w*|(food )?intoleranc\\w*|(dietary |food )?(restrictions?|requirements?|needs))";
const NO_DIET = new RegExp(`^(no )?((i|we) )?((no|don't have any|dont have any|do not have any|without any) ${LIMITS}(( or| and)( no)? ${LIMITS})*|(can )?(eat )?(everything|anything))$`);
/** "no we don't have any", said to "is there anything you can't eat?" */
const HAVE_NONE = /^(no )?((i|we) )?(don't|dont|do not) have any(thing)?$/;
const NO_WE_DONT = /^(no )?((i|we) )?(don't|dont|do not)$|^not that (i|we) know( of)?$/;
const NOTHING = /^(no|nope|nah|none|nothing|nothing at all|not really|no nothing|no thats it|no that's it)$/;

const MEAL = /\b(breakfasts?|lunch|dinner|supper|menu|meals?|food|hungry|eat|drinks?)\b/;
const REQUEST = /\?|\b(what|what's|whats|when|which|can|could|may|how|want|would|like|need|order|send|bring)\b|\b(i|we)'d\b/;
const WIFI = /\b(wi-?fi|wi fi|internet|wlan)\b/;
const WIFI_TROUBLE = /\b(no|not|isn't|isnt|doesn't|doesnt|can't|cant|cannot|won't|wont|don't|dont|slow|down|broken|problems?|issues?|weak|bad|stopped|off|lost|fix|help|again|wrong)\b/;
const WIFI_ASK = /\?|\b(password|pass|code|details|login|what|what's|whats|need|how|can|could|please)\b/;

const NUMBERS: Record<string, string> = { five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11" };

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\b([ap])\.\s?m\b\.?/g, "$1m")
    .replace(/\bo'?\s?clock\b/g, " ")
    .replace(/\b(?:12 )?(?:noon|midday)\b/g, "12pm")
    .replace(/\b(five|six|seven|eight|nine|ten|eleven)\b/g, (w) => NUMBERS[w])
    .replace(/\bhalf (?:past )?(\d{1,2})(?=$|\D)/g, "$1:30")
    .replace(/\b([01]\d|2[0-3])([0-5]\d)(?: ?(?:hrs?|hours|h))?\b/g, "$1:$2") // 0800
    .replace(/\b(\d{1,2})h([0-5]\d)\b/g, "$1:$2") // 08h00
    .replace(/(\d[:.]\d{2}) ?(?:hrs?|hours)\b/g, "$1")
    .replace(/(\d) ?-?ish\b/g, "$1")
    .replace(/[^\p{L}\p{N}\s:.,;!?'\-&/~@]/gu, " ")
    .replace(/[^\S\n]+/g, " ");
}

const tokens = (s: string) => s.split(/[\s.:!?&/~@-]+/).filter(Boolean);
const only = (s: string, ...sets: Set<string>[]) => tokens(s.replace(/\bcheck-in\b/g, "checkin")).every((t) => sets.some((set) => set.has(t)));

/** Without the small words around it: "and i'm allergic to nuts please" → "allergic to nuts". */
function core(s: string): string {
  const t = s.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
  while (t.length && FILLER.has(t[0])) t.shift();
  while (t.length && FILLER.has(t[t.length - 1])) t.pop();
  return t.join(" ");
}

const LEAD = new Set([...FILLER].filter((w) => !["my", "our", "all", "both"].includes(w)));
const TAIL = words("please pls plz thanks thank you and or at around about by for in the morning tomorrow today breakfast ok okay");

/** A restriction in the guest's own words, who it is for included; only what surrounds it goes. */
function dietWords(s: string): string {
  const t = s.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
  while (t.length && LEAD.has(t[0])) t.shift();
  while (t.length && TAIL.has(t[t.length - 1])) t.pop();
  return t.join(" ");
}

const hasFood = (s: string) => tokens(s).some((t) => FOOD.has(t) && !/^foods?$/.test(t));
/** May be about what a guest can't eat: then a person has to read it when we don't understand it. */
const maybeDiet = (s: string, asked: Asked) =>
  DIET_WORD.test(s) || NEVER_EAT.test(s) || /\b(diet\w*|restrictions?)\b/.test(s) || (asked === "breakfast" && NEVER_HAVE.test(s)) || (hasFood(s) && (asked === "breakfast" || asked === "daily" || LIMIT_HINT.test(s)));

/** "we don't eat before 9", "I don't eat that early": says when, not what. */
function eatsNothingNamed(own: string): boolean {
  if (hasFood(own) || DIET_WORD.test(own)) return false;
  const what = own.split(NEVER_EAT).pop()!;
  return only(what, FILLER, WHO, words("before after until till early late much lot very too that this then when in mornings now any more anymore")) || /\b(before|after|until|till)\b/.test(what);
}

interface Time {
  hour: number;
  minute: number;
  half?: "am" | "pm";
}

// A number alone is a time only at the start or after one of these: "we are 4" is people.
const BEFORE_BARE = /(^|\b(at|do|around|about|by|say|maybe|like|probably|approximately|approx|roughly|from|between|and|to|or|is|breakfast|time|arrive|arriving|reach|eta|tomorrow|today|morning|afternoon|evening|tonight|please|yes|ok|okay)|[-~@&/])\s*$/;

/** The times in a clause, and the clause without them. */
function takeTimes(clause: string, sentence: boolean): { times: Time[]; rest: string } {
  const times: Time[] = [];
  const rest = clause.replace(/(?<![\d:.])(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm)?\b(?![:.]?\d)/g, (all, h, m, half, at: number) => {
    const before = clause.slice(0, at);
    const after = clause.slice(at + all.length);
    const bare = !m && !half;
    if (bare && (!BEFORE_BARE.test(before) || (sentence && !before.trim()) || /^\s*(of|people|persons?|guests?|adults?|kids|children|hours?|hrs?|min)/.test(after))) return all;
    if (Number(h) > 23 || Number(m ?? 0) > 59) return all;
    times.push({ hour: Number(h), minute: Number(m ?? 0), half });
    return " ";
  });
  return { times, rest };
}

const inDay = (hour: number, half: "am" | "pm") => (half === "pm" ? (hour % 12) + 12 : hour % 12);

/** "8 AM", "8:30 AM" */
export function clockText(hour: number, minute: number): string {
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour < 12 ? "AM" : "PM"}`;
}

function breakfastTime(t: Time): string | null {
  const hour = t.half && t.hour <= 12 ? inDay(t.hour, t.half) : t.hour;
  return hour >= 5 && hour <= 11 ? `${String(hour).padStart(2, "0")}:${String(t.minute).padStart(2, "0")}` : null;
}

const MORNING = /\bmorning\b/;
const LATER = /\b(afternoon|evening|night|tonight)\b/;

function arrivalTime(times: Time[], clause: string, text: string): string | null {
  // "Morning, around 5" greets, "in the morning, around 5" does not; "evening, around 7" is PM either way.
  const greets = /^\W*morning\b/.test(text);
  if (times.some((t) => !t.half) && (greets ? MORNING.test(clause) : MORNING.test(text) && !MORNING.test(clause))) return null;
  const said = MORNING.test(clause) ? "am" : LATER.test(text) ? "pm" : undefined;
  const last = times[times.length - 1].half; // "between 4 and 5pm"
  const out: string[] = [];
  for (const t of times) {
    let hour = t.hour;
    if (hour <= 12 && hour > 0) {
      const half = t.half ?? last ?? said ?? (hour <= 7 || hour === 12 ? "pm" : undefined);
      if (!half) return null; // "around 10": morning or night?
      hour = inDay(hour, half);
    }
    out.push(clockText(hour, t.minute));
  }
  return out.join(" to ");
}

export function parseStayText(text: string, asked: Asked): Understood | null {
  // Before the courtesies go: "no thanks for breakfast".
  if (REFUSES.test(normalize(text)) || (asked === "breakfast" && /\b(no need|not hungry)\b/.test(normalize(text)))) return { person: true };
  // An allergy is never just "not understood".
  return parse(text, asked) ?? (maybeDiet(normalize(text), asked) ? { person: true } : null);
}

function parse(text: string, asked: Asked): Understood | null {
  // A long message says more than an answer.
  if (text.length > 300) return null;
  const out: Understood = {};
  const whole = normalize(text).replace(COURTESY, ",");
  const clauses = whole.split(/[,;!\n]+|\.(?!\d)|(?<=\?)/).map((c) => c.trim()).filter((c) => /[\p{L}\p{N}]/u.test(c));
  let unsure = false; // something about food we could not read
  let dietOpen = false; // "allergic to nuts, eggs and milk" goes on after the comma

  for (const [i, clause] of clauses.entries()) {
    const inDiet = dietOpen;
    dietOpen = false;
    const question = clause.includes("?");

    if (WIFI.test(clause)) {
      if (WIFI_TROUBLE.test(clause)) out.person = true;
      else if (WIFI_ASK.test(clause) || tokens(clause).length <= 2) out.wifi = true;
      else return null;
      continue;
    }

    const strong = DIET_WORD.test(clause) || NEVER_EAT.test(clause) || (NEVER_HAVE.test(clause) && hasFood(clause));
    const { times, rest } = takeTimes(clause, strong);
    const bare = core(rest);

    let diet: string | null = null;
    const own = dietWords(rest);
    const answersDiet = HAVE_NONE.test(own) ? asked === "breakfast" || asked === "daily" : (NOTHING.test(bare) || NO_WE_DONT.test(own)) && asked === "breakfast";
    if (NO_DIET.test(bare) || ALL_EATEN.test(own) || answersDiet) diet = "";
    else if (strong && !TWO_NEGATIVES.test(own) && !eatsNothingNamed(own)) diet = own;
    else if (only(rest, FILLER, FOOD, NO_FOOD, WHO) && hasFood(rest) && (inDiet || /\b(no|not|without|avoid)\b/.test(rest))) diet = own;

    if (diet !== null) {
      if (question) {
        out.person = true; // "do you have vegan food?"
        continue;
      }
      out.diet = [out.diet, diet].filter(Boolean).join(", ");
      dietOpen = diet !== "";
    }

    if (!times.length) {
      if (diet !== null) continue;
      if (NOTHING.test(bare) && asked === "daily") {
        if (out.daily === true) return null;
        out.daily = false;
      } else if (asked === "daily" && only(rest, FILLER, YES) && tokens(rest).some((t) => YES.has(t))) {
        if (out.daily === false) return null;
        out.daily = true;
      } else if (MEAL.test(clause) && REQUEST.test(clause)) {
        if (/\b(menu|what|what's|whats|which)\b/.test(clause) && !/\btime\b/.test(clause)) out.menu = true;
        else out.person = true;
      } else if (!only(rest, FILLER) && !((i === 0 || asked === "arrival") && asked && only(rest, FILLER, DAY_PART))) {
        if (!maybeDiet(clause, asked)) return null;
        out.person = unsure = true;
      }
      continue;
    }

    const isBreakfast = /\bbreakfast\b/.test(clause);
    const isArrival = /\b(arriv\w*|reach\w*|eta|land|landing|get there|be there|get in|check.?in\w*|coming|come)\b/.test(clause);
    if (isBreakfast && isArrival) return null;
    if (isBreakfast && /\bdo you\b/.test(clause)) {
      out.person = true; // "do you serve breakfast at 6?"
      continue;
    }
    const arrival = isArrival || (!isBreakfast && asked === "arrival");
    if (!arrival && !isBreakfast && asked !== "breakfast" && asked !== "daily") return null;
    if (diet === null && !only(rest, FILLER, ...(arrival ? [ARRIVAL] : []))) {
      if (!arrival && MEAL.test(clause.replace(/\bbreakfast\b/g, "")) && REQUEST.test(clause)) {
        out.person = true; // "can we have dinner at 7"
        continue;
      }
      // Keep the time; a person reads the rest. "We can't have breakfast at 8" is no time to keep.
      if (arrival || !(hasFood(clause) || DIET_WORD.test(clause))) return null;
      out.person = unsure = true;
    }

    if (arrival) {
      const at = times.length <= 2 && !out.arrival ? arrivalTime(times, clause, whole) : null;
      if (!at) return null;
      out.arrival = at;
    } else {
      const at = times.length === 1 && !out.breakfast ? breakfastTime(times[0]) : null;
      if (!at) return null;
      out.breakfast = at;
      if (/\btomorrow\b/.test(clause)) out.day = "tomorrow";
      else if (/\btoday\b/.test(clause)) out.day = "today";
    }
  }

  // "No, only pork": not the "no dietary needs" it starts with.
  if (unsure && out.diet === "") delete out.diet;
  // "No thanks" to "what time would you like breakfast?" may well mean no breakfast.
  if (asked === "breakfast" && out.diet === "" && !out.breakfast && POLITE_NO.test(normalize(text))) return { person: true };
  // "Yes, 9 AM": the same time or a new one? A person reads it.
  if (out.daily !== undefined && out.breakfast) return null;
  return Object.keys(out).length ? out : null;
}
