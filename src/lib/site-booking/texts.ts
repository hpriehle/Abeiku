// Every text the booking bot sends for a site-booking hotel. docs/bot-pay.md lists them: keep both the
// same. Rules (his words, msg 12332 and 12247): a question carries no instruction on how to answer, and
// the payment companies are never named.

import type { SiteFailure, Tier } from "./api";

export const money = (amount: number, currency = "GHS") =>
  `${currency === "GHS" ? "GH₵" : currency === "USD" ? "US$" : `${currency} `}${amount.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 })}`;

const people = (n: number) => `${n} guest${n === 1 ? "" : "s"}`;

export const T = {
  // Starting
  welcome: (name: string) => `Hello${name && ` ${name}`}, this is Aracuya. Would you like to book a stay?`,
  form: (name: string, what: string) => `Hello${name && ` ${name}`}, we have your request for ${what}.`,
  formLink: (lead: string, what: string) => `${lead || `This is for ${what}.`} You can pay with this link.`,
  staying: (name: string, stay: string) => `Hello ${name}, you're booked: ${stay}. How can we help?`,
  thanks: "You're welcome.",

  // Dates
  dates: "What dates would you like to stay?",
  datesForPrice: "What dates would you like to stay? We'll show you the price of each option.",
  nights: (from: string) => `Arriving ${from}. How many nights would you like to stay?`,
  datesExact: "Which exact dates would you like to stay?",
  datesMean: (dates: string) => `Do you mean ${dates}?`,
  priceNeedsDates: "The price depends on your dates.",
  datesPast: "That day has already passed. What dates would you like to stay?",
  datesOrder: "Checkout has to be after check-in. What dates would you like to stay?",
  datesRefused: "We can take bookings of up to 30 nights, up to 18 months ahead. What other dates would suit you?",
  soldOut: (dates: string) => `Sorry, ${dates} is already taken.`,
  otherDatesFree: "These dates are free. Would one of them suit you?",
  otherDates: "What other dates would suit you?",

  // Guests and options
  guests: (dates: string) => `How many guests will stay ${dates}?`,
  tooMany: (n: number) => `Aracuya sleeps up to 6 guests. A person from our team will write to you here about ${n} guests.`,
  tooFew: (guests: number) => `We have no option free for ${people(guests)} on those dates.`,
  options: (dates: string, tiers: Tier[]) =>
    `${dates} is free:\n${priceLines(tiers)}\n\nWhich would you like?`,
  prices: (dates: string, tiers: Tier[]) => `For ${dates}:\n${priceLines(tiers)}`,

  // Name, summary, payment
  name: "What name should the booking be under?",
  nameMean: (name: string) => `Should the booking be under ${name}?`,
  summary: (what: string, guests: number, name: string, total: number) => `${what}, ${people(guests)}, for ${name}. The total is ${money(total)}. Shall we go ahead?`,
  change: "What would you like to change?",
  method: "How would you like to pay? Mobile Money and Ghana cards are charged in cedis, other cards in US dollars.",
  methods: "You can pay with Mobile Money or a card, through a link we send you here. Mobile Money and Ghana cards are charged in cedis, other cards in US dollars.",
  pay: (what: string, amount: string, minutes: number) =>
    `${what} is held for you for ${minutes} minute${minutes === 1 ? "" : "s"}. The amount to pay is ${amount}. We'll write to you here once the payment arrives.`,
  otherMethod: (method: "momo" | "card") =>
    `Yes, you can pay with ${method === "card" ? "another card, in US dollars" : "Mobile Money or a Ghana card, in cedis"}. We'd send a new link in place of the one you have. Which would you like?`,
  oldLink: "Please don't use the old payment link. ",
  priceChanged: (total: number) => `The price has changed since we last checked: the total is now ${money(total)}. `,

  // After the pay link
  keepOrCancel: (what: string) => `${what} is still held for you. Would you like to keep these dates or cancel them?`,
  keepOrChange: (what: string, dates: string) => `${what} is still held for you. To change ${dates ? `to ${dates}` : "your booking"}, we cancel this first. Would you like to keep these dates or cancel them?`,
  waiting: "We're waiting for the payment. It can take a few minutes, and we'll write to you as soon as it arrives.",
  confirmed: (what: string) => `Your payment has arrived and you're booked: ${what}.`,
  ended: "That payment link has ended and the dates are free again. Would you like to start again?",
  checkingPayment: "Thank you. A person from our team is checking your payment and will write to you here.",
  released: "The dates are released and nothing is booked. Please don't use the old payment link.",
  releasedForChange: "Please don't use the old payment link, we'll make a new one.",
  dropped: "No problem, nothing is booked.",

  bye: "We look forward to seeing you.",

  // A person takes over
  person: "A person from our team will answer you here.",
  received: "Thank you. A person from our team will look at this and answer you here.",
  paidChange: "A person from our team will help you with that here. Your booking stays as it is until then.",
  siteDown: "We can't check that at the moment. A person from our team will write to you here.",
  holdDown: "We couldn't get your payment link ready. A person from our team will write to you here.",
  cancelDown: "We couldn't release the dates just now. Please don't pay with the old link. A person from our team will write to you here.",

  // Hold refusals that need no person
  justTaken: (dates: string) => `Sorry, ${dates} has just been taken.`,
  tooManyTries: "That was a lot of tries in a short time. Please wait about 10 minutes, then choose how to pay again.",
  replaced: "We're using your newest choice.",

  // Rooms
  rooms: "1 Room sleeps up to 2 guests, 2 Rooms up to 4, and the Entire House up to 6.",

  // The date page
  pageTaken: "Those dates are taken. Please choose other dates.",
  pageDown: "We couldn't check those dates just now. Please send them to us on WhatsApp.",
  pageClosed: "This page is no longer in use. Please send us your dates on WhatsApp.",
  pageBad: "Please choose a check-in day from today on, and a checkout day after it.",
};

/** What the options cost, one per line. */
export const priceLines = (tiers: Tier[]) => tiers.map((t) => `${t.label}: ${money(t.nightlyGhs)} a night, ${money(t.totalGhs)} in total`).join("\n");

/** Button titles (WhatsApp allows 20 characters). */
export const B = {
  book: "Book a stay",
  rooms: "See the rooms",
  person: "Talk to a person",
  pickDates: "Pick dates",
  otherDates: "Other dates",
  yes: "Yes",
  otherName: "Another name",
  change: "Change something",
  cancel: "Cancel",
  dates: "Dates",
  guests: "Guests",
  momo: "MoMo or Ghana card",
  card: "Other card",
  pay: "Pay now",
  again: "Same dates",
  keep: "Keep my dates",
  release: "Cancel them",
  keepLink: "Keep this link",
} as const;

/** Codes that say our side is broken, not the guest's request. */
export const isDown = (f: SiteFailure) => !["invalid", "sold_out", "already_paid", "rate_limited", "replaced"].includes(f.code);
