// What a staying guest's message says: a breakfast time, dietary needs, an arrival time, "same time
// every morning?", wifi or meals. Pure. Deliberately strict: every word has to be understood, else the
// whole message is null and a person reads it. A wrong guess here is a wrong breakfast.

/** "morning": a later evening's breakfast question, which asks for a time only. */
export type Asked = "arrival" | "breakfast" | "morning" | "daily" | null;

export interface Understood {
  /** "08:00" */
  breakfast?: string;
  /** The guest named the day. */
  day?: "today" | "tomorrow";
  /** The guest's own words, only a time and greetings left out; "" = nothing. With `person`: not sure what they mean. */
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
    "guest guests person people one two three he she they him her his them their anything everything either too",
);

const NEVER = "(can't|cant|cannot|can not|don't|dont|doesn't|doesnt|do not|does not|won't|wont|shouldn't|should not|mustn't|must not)";
const DIET_WORD = /\b(al+erg\w*|intoleran\w*|veg[ei]t[ae]ri[ae]ns?|vegans?|pesc[ae]tarians?|halal|kosher|coeliac|celiac|diabetic|diabetes|gluten.?free|(dairy|lactose|nut|sugar).?free)\b/;
const NEVER_EAT = new RegExp(`\\b${NEVER} eat\\b`);
// These need a food in the sentence: "we can't have breakfast at 8" is no diet.
const NEVER_HAVE = new RegExp(`\\b((can't|cant|cannot|can not|shouldn't|should not|mustn't|must not) (have|take|do)|${NEVER} (drink|like|want|tolerate|handle|stand)|hates?|dislikes?)\\b`);
const CANT_HAVE = /\b(can't|cant|cannot|can not|shouldn't|should not|mustn't|must not) (have|take|tolerate)\b/;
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
  "gi",
);

const LIMIT_HINT = /\b(no|none|zero|not|nothing|without|avoid|never|except|apart|\w+n't|cant|cannot|dont|doesnt|hates?|dislikes?)\b/;

// "We have no allergies or anything", "not vegetarian": every way to say there is nothing. Matched whole, so
// that anything more ("not allergic to anything but nuts") is not a "no".
const LIMIT =
  "((known|food|dietary|diet|special|specific|particular|other|real|major|eating) )*(al+erg(y|ies|ys|ic|ics)|intolerances?|restrictions?|requirements?|needs|(food|dietary|diet) (preferences?|issues?|problems?|concerns?)|diets?|limitations?)";
const LIMITS = `${LIMIT}(( or| and| nor)?( no| any)? ${LIMIT})*`;
const EATER =
  "(a |an |on (a|any) )?(al+ergic( to (anything|any foods?|any food at all))?|((lactose|gluten|dairy|food) )?intolerant( to anything)?|veg[ei]t[ae]ri[ae]ns?|vegans?|pesc[ae]tarians?|diabetics?|coeliacs?|celiacs?|(special )?diet|(picky|fussy)( eaters?)?)";
const NOT_ANY = "(don't|dont|do not|doesn't|haven't|havent|have not|not|without)( really| actually)?( have| got| follow)?( any| a)?";
const NOBODY = "(nobody|no one|no-one|none of us|neither of us)( here)?( is| are| has| have)?( any| a)?";
const LOOSE_END =
  "( at all| whatsoever| really| either| or (so|anything|such)( like that| else)?| like that| (that )?(i|we) know( of)?| that (i'm|we're|i am|we are) aware( of)?| as far as (i|we) know| here|" +
  " (for|from|with|among|in|on) (any|either|both|anyone|me|us|any of us|either of us|both of us|(my|our) (side|group|family|party)))*";
const NO_DIET = new RegExp(
  `^((no|nope|nah|none|nothing) )*((i|we|i'm|we're|am|are|have|there's|there is|there are|i've|we've|got) )*(no (${LIMITS}|vegetarians?|vegans?|(issues?|problems?) with (any )?foods?)|${NOT_ANY} ${LIMITS}|` +
    `(not|isn't|aren't|neither)( really| actually)? ${EATER}(( or| nor| and)( not)? ${EATER})*|${NOBODY} (${LIMITS}|${EATER}))${LOOSE_END}$`,
);
/** Said to "is there anything you can't eat?" only. */
const ALL_FINE = new RegExp(`^((no|it's|that's|we're|i'm|we are|i am|we|i) )*(no (issues?|problems|concerns)|all (is )?(good|fine|okay|ok)|anything( is|'s)? (fine|good|okay|ok|works|goes)|everything( is|'s) (fine|okay|ok)|not at all|nil|n ?/ ?a|(absolutely )?(none|nothing)( else)?( that)?( (i|we) can think of)?|nothing to worry about)${LOOSE_END}$`);
const EATS_ALL = /^((no|nope|nah) )?((i|we) )?(can )?(eat |like |love |with )?(everything|anything)$/;
const HEDGE = /\b(maybe|probably|perhaps|should|hope|hopefully|may|might)\b/;
/** "no we don't have any", said to "is there anything you can't eat?" */
const HAVE_NONE = /^(no )?((i|we) )?(don't|dont|do not) have any(thing)?$/;
const NO_WE_DONT = /^(no )?((i|we) )?(don't|dont|do not)$|^not that (i|we|i'm|we're|i am|we are) (know|aware)( of)?$/;
const NOTHING = /^(no|nope|nah|((no|nope) )?(none|nothing)( at all| really| special| in particular| whatsoever)?|not at all|not really|(don't|dont) think( so)?|no nothing|no thats it|no that's it)$/;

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
    .replace(/(?<![a-z])([ap])\.\s?m\b\.?/g, "$1m")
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

/** The restriction without the small words around it; only to read it, never to store or send. */
function dietWords(s: string): string {
  const t = s.trim().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
  while (t.length && LEAD.has(t[0])) t.shift();
  while (t.length && TAIL.has(t[t.length - 1])) t.pop();
  return t.join(" ");
}

const asksBreakfast = (asked: Asked) => asked === "breakfast" || asked === "morning";
const hasFood = (s: string) => tokens(s).some((t) => FOOD.has(t) && !/^foods?$/.test(t));
/** May be about what a guest can't eat: then a person has to read it when we don't understand it. */
const maybeDiet = (s: string, asked: Asked) =>
  DIET_WORD.test(s) || NEVER_EAT.test(s) || /\b(diet\w*|restrictions?)\b/.test(s) || (asksBreakfast(asked) && NEVER_HAVE.test(s)) || (hasFood(s) && (asksBreakfast(asked) || asked === "daily" || LIMIT_HINT.test(s)));

/** "we don't eat before 9", "I don't eat that early": says when, not what. */
function eatsNothingNamed(own: string): boolean {
  if (hasFood(own) || DIET_WORD.test(own)) return false;
  const what = own.slice(Math.max(...[NEVER_EAT, CANT_HAVE].map((r) => (r.exec(own) ? own.search(r) + r.exec(own)![0].length : 0))));
  return only(what, FILLER, WHO, words("lunch dinner supper meal meals before after until till early late much lot very too that this then when in mornings now any more anymore")) || /\b(before|after|until|till)\b/.test(what);
}

interface Time {
  hour: number;
  minute: number;
  half?: "am" | "pm";
}

// A number alone is a time only at the start or after one of these: "we are 4" is people.
const BEFORE_BARE = /(^|\b(at|do|so|then|but|around|about|by|say|maybe|like|probably|approximately|approx|roughly|from|between|and|to|or|is|breakfast|time|arrive|arriving|reach|eta|tomorrow|today|morning|afternoon|evening|tonight|please|yes|ok|okay)|[-~@&/])\s*$/;

/** The times in a clause, and the clause without them. */
function takeTimes(clause: string, sentence: boolean): { times: Time[]; rest: string } {
  const times: Time[] = [];
  const rest = clause.replace(/(?<![\d:.])(\d{1,2})(?:[:.](\d{2}))?\s?(am|pm)?\b(?![:.]?\d)/g, (all, h, m, half, at: number) => {
    const before = clause.slice(0, at);
    const after = clause.slice(at + all.length);
    const bare = !m && !half;
    // "9 is good and I am vegetarian", not "2 of us are vegetarian".
    const opens = sentence && !before.trim() && !(Number(h) >= 5 && Number(h) <= 11 && /^\s*(is|works|please|pls|and|would)\b/.test(after));
    if (bare && (!BEFORE_BARE.test(before) || opens || /^\s*(of|people|persons?|guests?|adults?|kids|children|hours?|hrs?|min)/.test(after))) return all;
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

const CLAUSE_END = /([,;!\n]+|(?<!(?<![a-z])[ap]\.\s?m)\.(?!\d|\s?m\b)|(?<=\?))/i;
/** Asking us, also without the question mark: "do you have vegan food". */
const asksUs = (clause: string) => /\?|^(do|does|did|is|are|what|which|how|where) (you|the|there|it|this|that)\b/.test(clause);
const NEGATED_DIET = new RegExp(`\\b(no|not|never|nobody|none|neither|without|\\w+n't|dont|doesnt|isnt|arent)\\b.*${DIET_WORD.source}`);
const PRAISE = /\b(was|were|wasn't|weren't|wasnt|werent|tasted) (so |very |really )?(not )?(great|good|nice|lovely|delicious|amazing|excellent|perfect|tasty|wonderful|bad|cold|awful)\b|\bthere (was|were)\b/;
const UNCERTAIN = /\b(was|were|used to|maybe|perhaps|sometimes|think|not sure)\b|\d\W*$/;

const POLITE = words("please pls plz thanks thank you hi hello hey ok okay good fine great perfect noted cool nice lovely tomorrow today morning breakfast for sharp");
const trimPolite = (s: string) => s.trim().replace(/^((ok|okay|hi|hello|hey|and|but)[\s,]+)+|([\s,]+(please|pls|thanks|thank you))+$/g, "");

/** "No restrictions", in so many words. */
function saysNone(rest: string, clause: string, asked: Asked): boolean {
  const bare = core(rest).replace(/\b(zero|0)\b/g, "no");
  if (asked === "breakfast" && (ALL_FINE.test(trimPolite(rest)) || /^(no )?(we're|we are|i'm|i am) (all )?(good|fine|okay|ok)$/.test(trimPolite(rest)))) return true;
  if (ALL_EATEN.test(dietWords(rest))) return true;
  if (HEDGE.test(clause)) return false;
  if (NO_DIET.test(bare)) return true;
  // "Everything is perfect" is about the stay.
  return EATS_ALL.test(bare) && (/\b(eats?|eating)\b/.test(clause) || (asksBreakfast(asked) && !/\b(is|was|it's|good|fine|great|perfect|okay?|nice|lovely)\b(?! with)/.test(clause)));
}

/** "allergic to nuts and the shower is broken" */
const saysMore = (s: string) => s.split(/\b(?:and|but)\b/).slice(1).some((part) => !DIET_WORD.test(part) && !hasFood(part) && !only(part, FILLER, WHO));

/** A clause we could not read, but that does say what somebody can't eat: worth keeping with the stay. */
function isLimit(clause: string, answersTime: boolean): boolean {
  if (asksUs(clause) || PRAISE.test(clause)) return false;
  const { rest } = takeTimes(clause, true);
  if (DIET_WORD.test(clause) || /\b(diet\w*|restrictions?)\b/.test(clause)) return true;
  if (NEVER_EAT.test(clause) || (CANT_HAVE.test(clause) && answersTime)) return !eatsNothingNamed(rest);
  return hasFood(clause) && (/\b(reactions?|react|sick|ill)\b/.test(clause) || NEVER_HAVE.test(clause) || (only(rest, FILLER, FOOD, NO_FOOD, WHO, words("except nothing none")) && /\b(no|not|only|except|nothing|without|avoid)\b/.test(clause)));
}

// Plainly about the stay, not about food. A list of these can miss one (a person then reads a stray
// remark); a list of foods that misses one loses somebody's allergy.
const ELSEWHERE =
  /https?:|\b(taxi|cab|driver|car|parking|transport|airport|room|rooms|shower|bath|bathroom|toilet|(hot|running|warm) water|towels?|keys?|door|gate|bed|beds|sheets?|pillows?|fan|ac|air ?con\w*|lights?|power|electricity|generator|noise|noisy|mosquitos?|mosquitoes|fridge|tv|laundry|iron|bill|invoice|receipt|pay|paid|payment|refund|pool|beach|tour|boat|trip|place|view|check ?-?(in|out)|checkout|leave|leaving|left|going|arriv\w*|broken|wait|excited|enjoy\w*|loved|beautiful|amazing|wonderful|comfortable|welcome|hospitality|tired|sleep|sleeping|terrace|balcony|garden|outside|upstairs|downstairs|had an? (great|good|nice|lovely) (time|stay|day|evening|night|trip))\b/;
const SMALL = words(
  "don't dont doesn't doesnt can't cant cannot won't wont not no none nothing never yep yeah yes the there there's before after until till early earlier late later latest much very too that this " +
    "then when now any more anymore skip need hungry problem problems worries see eating eats lunch dinner supper meal meals menu drink drinks minutes as with dan aracuya abeiku team",
);

/** Said to "is there anything you can't eat?", and neither a time nor about something else. */
function mayAnswerDiet(clause: string, asked: Asked): boolean {
  if (asked !== "breakfast" && !((asked === "morning" || asked === "daily") && LIMIT_HINT.test(clause))) return false;
  if (asksUs(clause) || PRAISE.test(clause) || ELSEWHERE.test(clause)) return false;
  if (/^(can|could|may|would|will|when|where|what|which|how|who|why)\b/.test(clause) && !LIMIT_HINT.test(clause)) return false;
  return !only(takeTimes(clause, true).rest.replace(/\d+/g, " "), FILLER, WHO, SMALL, DAY_PART, ARRIVAL, YES);
}

const PEOPLE = /\b(me|us|my|our|all|both|everyone|everybody)\b/;
const TIME_LEADS = /^\W*(\d|and|so|then|but|also|at|around|about|by|for|in|from|tomorrow|please|pls|thanks|ok|okay|maybe|say|probably|let's|lets|we|i|we'd|i'd|we'll|i'll|we're|i'm|can|could|&|-)(?![\w'])|^\W*\d/;
const AFTER_TIME = new RegExp(
  "^(\\s*\\b(am|pm|[ap]\\.\\s?m\\.?|o'?\\s?clock|hrs?|please|pls|plz|thanks|thank you|tomorrow|in the morning|for breakfast|(is |would be |will be |sounds )?(good|fine|great|ok|okay|perfect|lovely|works)|" +
    "for (us|me)(?= (and )?(i|we|i'm|we're)\\b))(?![\\w']))*[\\s&-]*((and|but|so|also|with)\\s+)?",
  "i",
);

/** What the guest wrote before or after the time in a clause, untouched; null when the time can't be cut off cleanly. */
function withoutTime(clause: string, count: number): string | null {
  const w = clause.split(/\s+/);
  const timeOnly = (part: string) => {
    const { times, rest } = takeTimes(part, false);
    return times.length === count && only(rest, FILLER, ARRIVAL);
  };
  for (let i = 1; i < w.length; i++) {
    const before = w.slice(0, i).join(" ");
    if (/\b(is|are|am|be|or|and|but|no|not|to|the|an?)$/i.test(before)) continue; // "cheese is | ok 8am"
    const cut = normalize(w.slice(i).join(" ")).trim();
    // "allergic to nuts breakfast at 8", but "we want a vegan breakfast at 8" keeps its breakfast.
    const leads = TIME_LEADS.test(cut) || (/^breakfast\b/.test(cut) && !/\b(an?|some|the|have|want|like|need|prefer)\b/i.test(before));
    if (leads && timeOnly(cut) && !PEOPLE.test(cut.split(/\d/)[0])) return before;
  }
  for (let i = 1; i < w.length; i++) {
    if (!timeOnly(normalize(w.slice(0, i).join(" ")).trim())) continue;
    const after = w.slice(i).join(" ").replace(AFTER_TIME, "");
    return after && !/^(am|are|is|was|have|has)\b/i.test(after) ? after : null;
  }
  return null;
}

/** The clauses as written, each with what separated it from the next. */
function split(text: string): { own: string; clause: string; end: string }[] {
  const parts = text.split(CLAUSE_END);
  const out = [];
  for (let i = 0; i < parts.length; i += 2) out.push({ own: parts[i].trim(), clause: normalize(parts[i]).trim(), end: parts[i + 1] ?? "" });
  return out.filter((c) => /[\p{L}\p{N}]/u.test(c.clause));
}

const join = (kept: { own: string; end: string }[]) =>
  kept
    .map(({ own, end }, i) => own + (i === kept.length - 1 ? "" : /^[.;!]/.test(end) ? `${end[0]} ` : ", "))
    .join("")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:!&-]+|[\s,.;:!&-]+$/g, "")
    .replace(/^(and|but|also|plus|so)[\s,]+(?=\S)/i, "");

const polite = (text: string) => text.replace(/[’‘`]/g, "'").replace(COURTESY, ",");

export function parseStayText(text: string, asked: Asked): Understood | null {
  // Before the courtesies go: "no thanks for breakfast".
  const refuses = REFUSES.test(normalize(text)) || (asksBreakfast(asked) && /\b(no need|not hungry)\b/.test(normalize(text)));
  const understood = refuses ? null : parse(text, asked);
  if (understood) return understood;
  // An allergy is never just "not understood": all of it is kept, and a person reads it.
  const clauses = split(polite(text)).filter((c) => !asksUs(c.clause));
  const answersTime = asked === "breakfast" && !refuses && clauses.some((c) => takeTimes(c.clause, true).times.length > 0);
  if (clauses.some((c) => !saysNone(c.clause, c.clause, asked) && !REFUSES.test(c.clause) && (isLimit(c.clause, answersTime) || mayAnswerDiet(c.clause, asked)))) return { person: true, diet: join(clauses) };
  return refuses || maybeDiet(normalize(text), asked) ? { person: true } : null;
}

function parse(text: string, asked: Asked): Understood | null {
  // A long message says more than an answer.
  if (text.length > 300) return null;
  const out: Understood = {};
  const clauses = split(polite(text));
  const whole = normalize(polite(text));
  const answersTime = asked === "breakfast" && clauses.some((c) => takeTimes(c.clause, true).times.length > 0);
  const kept: { own: string; end: string }[] = []; // all they say about what they eat, in their words
  let none = false; // "no allergies"
  let explicit = false; // and not just "no"
  let limited = false; // something they can't eat
  let unsure = false; // something about food we could not read
  let dietOpen = false; // "allergic to nuts, eggs and milk" goes on after the comma

  for (const [i, { own: said, clause, end }] of clauses.entries()) {
    const inDiet: boolean = dietOpen;
    dietOpen = false;
    const question = asksUs(clause);

    if (WIFI.test(clause)) {
      if (WIFI_TROUBLE.test(clause)) out.person = true;
      else if (WIFI_ASK.test(clause) || tokens(clause).length <= 2) out.wifi = true;
      else return null;
      continue;
    }

    const strong = DIET_WORD.test(clause) || NEVER_EAT.test(clause) || (NEVER_HAVE.test(clause) && hasFood(clause));
    const { times, rest } = takeTimes(clause, strong);
    const bare = core(rest);

    const own = dietWords(rest);
    const cut = times.length ? withoutTime(said, times.length) : said;
    const keep = () => kept.push({ own: cut ?? said, end });
    const bareNo = HAVE_NONE.test(own) ? asked === "breakfast" || asked === "daily" : (NOTHING.test(bare) || NO_WE_DONT.test(own)) && asked === "breakfast";
    const noDiet = saysNone(rest, clause, asked);
    const mayAnswer = mayAnswerDiet(clause, asked);
    const diet =
      noDiet ||
      bareNo ||
      (strong && !TWO_NEGATIVES.test(own) && !eatsNothingNamed(own) && !PRAISE.test(clause)) ||
      (only(rest, FILLER, FOOD, NO_FOOD, WHO) && hasFood(rest) && (inDiet || /\b(no|not|without|avoid)\b/.test(rest)));

    if (diet) {
      if (question) {
        out.person = true; // "do you have vegan food?"
        continue;
      }
      keep();
      if (noDiet || bareNo) {
        none = true;
        explicit ||= noDiet;
      } else {
        limited = dietOpen = true;
        if (cut === null || NEGATED_DIET.test(clause) || UNCERTAIN.test(cut) || saysMore(normalize(cut))) out.person = true;
      }
    }

    if (!times.length) {
      if (diet) continue;
      if (asked === "morning" && (NOTHING.test(bare) || NO_WE_DONT.test(own))) {
        out.person = true; // "No" to "what time would you like breakfast tomorrow?"
      } else if (NOTHING.test(bare) && asked === "daily") {
        if (out.daily === true) return null;
        out.daily = false;
      } else if (asked === "daily" && only(rest, FILLER, YES) && tokens(rest).some((t) => YES.has(t))) {
        if (out.daily === false) return null;
        out.daily = true;
      } else if (MEAL.test(clause) && REQUEST.test(clause) && !isLimit(clause, answersTime) && !(mayAnswer && LIMIT_HINT.test(clause))) {
        if (/\b(menu|what|what's|whats|which)\b/.test(clause) && !/\btime\b/.test(clause)) out.menu = true;
        else out.person = true;
      } else if (!only(rest, FILLER) && !((i === 0 || asked === "arrival") && asked && only(rest, FILLER, DAY_PART))) {
        if (!inDiet && !mayAnswer && !maybeDiet(clause, asked)) {
          // "Can you make it without kiwi?"
          if (!(question && asked === "breakfast" && LIMIT_HINT.test(clause) && !ELSEWHERE.test(clause))) return null;
        }
        out.person = unsure = true;
        dietOpen = inDiet;
        limited ||= mayAnswer || isLimit(clause, answersTime);
        if (!question) keep();
      } else if (asked === "breakfast" && !only(rest, POLITE)) {
        keep(); // "no restrictions, actually yes, kiwi": stored only when there is more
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
    if (!arrival && !isBreakfast && !asksBreakfast(asked) && asked !== "daily") return null;
    if (!diet && !only(rest, FILLER, arrival ? ARRIVAL : words("two three"))) {
      if (!arrival && MEAL.test(clause.replace(/\bbreakfast\b/g, "")) && REQUEST.test(clause) && !isLimit(clause, answersTime)) {
        out.person = true; // "can we have dinner at 7"
        continue;
      }
      // Keep the time; a person reads the rest. "We can't have breakfast at 8" is no time to keep.
      if (arrival || !(mayAnswer || hasFood(clause) || DIET_WORD.test(clause))) return null;
      out.person = unsure = true;
      limited ||= mayAnswer || isLimit(clause, answersTime);
      if (!question) keep();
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

  // "No thanks" to "what time would you like breakfast?" may well mean no breakfast.
  if (asked === "breakfast" && none && !explicit && !limited && !unsure && !out.breakfast && POLITE_NO.test(normalize(text))) return { person: true };
  // "No, only pork" is not the "no dietary needs" it starts with: then all of it is kept.
  if (limited || (none && unsure)) out.diet = join(kept);
  else if (none) out.diet = "";
  if (limited && explicit) out.person = true;
  // "Yes, 9 AM": the same time or a new one? A person reads it.
  if (out.daily !== undefined && out.breakfast) return null;
  return Object.keys(out).length ? out : null;
}
