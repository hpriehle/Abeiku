# The booking bot that takes the payment (aracuya)

A guest books and pays inside the WhatsApp chat. aracuya.com gives the prices, the free dates, the hold and the
payment page through four calls (contract: `docs/bot-api.md` in the aracuya repo); the bot never works any of that out.

It runs for the hotel `aracuya` when both settings below are there. Every other hotel keeps the older flow in
`src/lib/whatsapp/state-machine.ts`. Nothing here is switched on by this code.

| Env | |
|---|---|
| `ARACUYA_BOT_URL` | `https://aracuya.com` |
| `BOT_API_SECRET` | The same value as on aracuya.com |

**Set both before the hotel's bot switch goes on.** Without them aracuya gets the older flow, which says "Booking
Confirmed" before any payment. "You're booked" also needs `LIFECYCLE_CRON_ENABLED=true` and the stay messages' SQL
(`docs/go-live-stay.sql`).

## How it goes

1. Dates (typed, or picked on `/booking/dates`), guests, option (only what is free and fits), name, summary with the total, Yes, way to pay.
2. Only then the hold. The chat gets the pay link, the exact amount and currency from the hold reply, and the minutes left.
3. "You're booked" is sent by the stay messages (`stay_booked`) when aracuya.com reports the payment to
   `POST /api/public/referral/aracuya/booking`. A repeated report changes nothing. Site bookings with a phone get the same.
4. If the guest says "I paid" first, the bot asks the site. `confirmed` is recorded exactly like the report.

State is in `conversations.context.site`. Each attempt has one idempotency key, stored with the question how to pay; the same
details and way to pay use the same key again, so a double tap gets one hold and one link. Other details or `key_used` get a new one.
Another way to pay (button, or plain words like "card") replaces the hold and says not to use the old link; a question ("can I pay by card?") only gets the choice as buttons. 
**With a pay link open, nothing the guest types releases the hold.** A clear wish to change or cancel gets a question with two buttons, and only the
tap on "Cancel them" releases it; other dates the guest named are used after that tap. "I will pay tomorrow" gets the link again with the minutes left.
Ended holds are remembered (the last 3): their Mobile Money page may still take money, and "I paid" then finds it.

The report's `source` (`whatsapp_bot` or null) is kept in `referral_booking_events.payload`. `bookings.source` stays
`aracuya_web`: the calendar sync finds the row by that value.

**Dates are never guessed** (`readStay()` in `read.ts`). A message gives dates only when every word in it is about a booking, or it says the guest
wants to stay and names the days. Then: exact days are used and shown in the next question; days that could mean something else ("this weekend",
"first weekend of March", "8/1", a day almost a year away, or days only the AI could read) are asked back first ("Do you mean …?"); and words
that leave a choice ("Easter weekend", "a weekend in March", "next Friday", a weekday that doesn't fit its date) get "Which exact dates…?" with the date page.

**A request for a person comes before everything else** (`wantsPerson()` in `read.ts`): "I want a person", "can someone call me", "manager", at any step. "A person" is never a
guest count; "1 person" and "one person" are.

**A question changes nothing** (`onTyped()` in `bot.ts`, the one gate in front of every step). A message that reads as a question (`isQuestion()`: a question mark, a question
word, or a verb whose subject does not come before it, whatever greeting stands in front) or asks a price never changes the name, dates, nights, guests, option, way to pay or hold. It gets the certain answer, else a person; then the open question comes again.
- Days in it, with no full dates chosen yet, are shown back ("Do you mean …?") and used, with the guests and option named, only after a Yes. "8 to 10 January for 2. Is breakfast included?" too: the person first, then the dates.
- With dates chosen, other days or nights get their price from the availability reply, if free ("is one night possible?", "is 15 to 17 January free?"); else a person. The guest changes the stay in plain words ("15 to 17 January") or with "Change something".
- A price is given only for days and guests we can work out (`readPriceAsk()`): "how much for a week?" or "for Christmas" goes to a person, and a group over 6 gets its own text.
- "Can I pay?" gets the link, "can I pay at the hotel?" a person (`answersQuestion()`). What the AI makes of a question, other than an answer from the facts, goes to a person too.
- The site's ready-made text keeps its own lines; only what the guest typed under it counts as the question.

A word like "second", "next" or "after" is a date only beside a day, month, week or holiday (`stayPart()`). Dates about a year away or more show their year.

**A name** has 1 to 4 words, none of them a question word, a greeting, a reply, a common verb or a thing guests ask about (`readName()`); anything else gets a person and the question for the name again.
An obvious one is taken and shown in the summary (`isSureName()`): "my name is …", a part of the WhatsApp profile's name, or two words and more with capitals. Any other ("Kofi", "sea breeze") is asked back first.

**A guest who filled in the site's form** is known from the `booking_request_received` message. The site holds their dates for up to
35 minutes, so those look taken: for 40 minutes after that message the bot points to the link in it instead of saying "taken". Asked
for the link, it sends that same link at any time.

## "Needs a person"

`handleMessage()` in `src/lib/whatsapp/state-machine.ts` returns `{ kind: "needs_person", reason, bookingId? }` (type `NeedsPerson`) or nothing.
The guest has been told a person will answer. `reason` is for staff and can hold the guest's words. It is returned when:

- the guest asks for a person, or asks something the facts don't answer (wifi password, meals, discounts, refunds…), or sends a photo, voice note or file
- a paid guest wants to change or cancel (the bot changes nothing)
- a payment was taken but not confirmed, or a guest says they paid and the bot knows no booking
- the site does not answer or refuses the details
- a group is larger than 6
- a payment is confirmed on the site but could not be saved here

## Error codes of the site

| Code | The guest | Person |
|---|---|---|
| no answer, `upstream`, `in_progress` | the same key is sent once more (up to 5 times while `in_progress`); then "couldn't get your payment link ready" | yes |
| `unauthorized`, `not_configured`, `invalid` (hold) | "couldn't get your payment link ready" | yes |
| `invalid` (dates) | up to 30 nights, up to 18 months ahead | |
| `sold_out` | just taken, other dates offered | |
| `key_used`, `key_conflict` | nothing, a new key is sent | |
| `already_paid` | a person helps with the change, or checks the payment | yes |
| `replaced` | using your newest choice | |
| `rate_limited` | wait about 10 minutes | |
| `not_found` (status, cancel) | treated as ended | |

## Every guest text

`{…}` is filled in. Buttons are in [brackets]. The source is `src/lib/site-booking/texts.ts`; a test checks that this list is complete.

**Starting**
- Hello {name}, this is Aracuya. Would you like to book a stay? [Book a stay] [See the rooms] [Talk to a person]
- Hello {name}, we have your request for {Entire House, Fri 8 to Sun 10 January}. *(then the next question)*
- Hello {name}, we have your request for {the Entire House, Fri 8 to Sun 10 January}. You can pay with this link. [Pay now] *(their own link from the form message)*
- This is for {the Entire House, Fri 8 to Sun 10 January}. You can pay with this link. [Pay now] *(the same, once we have greeted them)*
- Hello {name}, you're booked: {stay}. How can we help?
- You're welcome.

**Dates**
- What dates would you like to stay? [Pick dates]
- What dates would you like to stay? We'll show you the price of each option. [Pick dates]
- The price depends on your dates. *(in front of the question how many nights)*
- Which exact dates would you like to stay? [Pick dates]
- Do you mean {Fri 5 to Sun 7 March}? [Yes] [Other dates]
- Arriving {Fri 8 January}. How many nights would you like to stay?
- That day has already passed. What dates would you like to stay?
- Checkout has to be after check-in. What dates would you like to stay?
- We can take bookings of up to 30 nights, up to 18 months ahead. What other dates would suit you?
- Sorry, {dates} is already taken. These dates are free. Would one of them suit you? [9 Jan to 11 Jan] [10 Jan to 12 Jan] [Other dates]
- Sorry, {dates} is already taken. What other dates would suit you? [Pick dates]

**Guests and options**
- How many guests will stay {Fri 8 to Sun 10 January}?
- Aracuya sleeps up to 6 guests. A person from our team will write to you here about {8} guests.
- We have no option free for {4 guests} on those dates. What other dates would suit you? [Pick dates]
- {dates} is free: / {Entire House}: {GH₵2,000} a night, {GH₵4,000} in total / Which would you like? [1 Room] [2 Rooms] [Entire House]

**Name, summary, payment**
- For {Fri 8 to Sun 10 January}: / {Entire House}: {GH₵2,000} a night, {GH₵4,000} in total *(asked for a price, or if other days are possible, in the middle of a booking; then the open question)*
- What name should the booking be under?
- Should the booking be under {Kofi}? [Yes] [Another name]
- {Entire House, Fri 8 to Sun 10 January}, {2 guests}, for {name}. The total is {GH₵4,000}. Shall we go ahead? [Yes] [Change something] [Cancel]
- What would you like to change? [Dates] [Guests] [Cancel]
- How would you like to pay? Mobile Money and Ghana cards are charged in cedis, other cards in US dollars. [MoMo or Ghana card] [Other card]
- You can pay with Mobile Money or a card, through a link we send you here. Mobile Money and Ghana cards are charged in cedis, other cards in US dollars. *("can I pay by card?" or "how do I pay?" before the link; then the open question)*
- {Entire House, Fri 8 to Sun 10 January} is held for you for {30} minutes. The amount to pay is {GH₵4,000}. We'll write to you here once the payment arrives. [Pay now]
- Yes, you can pay with {another card, in US dollars}. We'd send a new link in place of the one you have. Which would you like? [Keep this link] [Other card]
- Yes, you can pay with {Mobile Money or a Ghana card, in cedis}. *(the same the other way round)* [Keep this link] [MoMo or Ghana card]
- Please don't use the old payment link. *(in front of the text above, when another way to pay replaces a link)*
- The price has changed since we last checked: the total is now {GH₵4,200}. *(in front of the text above)*

**After the pay link**
- {Entire House, Fri 8 to Sun 10 January} is still held for you. Would you like to keep these dates or cancel them? [Keep my dates] [Cancel them]
- {Entire House, Fri 8 to Sun 10 January} is still held for you. To change {to Fri 15 to Sun 17 January / your booking}, we cancel this first. Would you like to keep these dates or cancel them? [Keep my dates] [Cancel them]
- We're waiting for the payment. It can take a few minutes, and we'll write to you as soon as it arrives.
- Your payment has arrived and you're booked: {stay}.
- That payment link has ended and the dates are free again. Would you like to start again? [Same dates] [Other dates] [Cancel]
- Thank you. A person from our team is checking your payment and will write to you here.
- The dates are released and nothing is booked. Please don't use the old payment link.
- Please don't use the old payment link, we'll make a new one. *(then the next question)*
- No problem, nothing is booked.
- Sorry, {dates} has just been taken. *(then other dates, as above)*
- That was a lot of tries in a short time. Please wait about 10 minutes, then choose how to pay again.
- We're using your newest choice.
- We look forward to seeing you. *(a paid guest says "see you Friday")*

**A person takes over**
- A person from our team will answer you here.
- Thank you. A person from our team will look at this and answer you here.
- A person from our team will help you with that here. Your booking stays as it is until then.
- We can't check that at the moment. A person from our team will write to you here.
- We couldn't get your payment link ready. A person from our team will write to you here.
- We couldn't release the dates just now. Please don't pay with the old link. A person from our team will write to you here.

**Rooms**: the room's picture, its description and amenities from Abeiku (never its price), then
- 1 Room sleeps up to 2 guests, 2 Rooms up to 4, and the Entire House up to 6. [Book a stay] [Talk to a person]

**On the date page**
- Those dates are taken. Please choose other dates.
- We couldn't check those dates just now. Please send them to us on WhatsApp.
- This page is no longer in use. Please send us your dates on WhatsApp.
- Please choose a check-in day from today on, and a checkout day after it.

**The AI's own words** go out only for a question the facts answer (rooms, description, amenities, way there, check-in and
checkout times, and `breakfast_hours` and `house_notes` of the hotel once filled in; never the wifi password). `safeReply()` checks each
answer: every number, link and telling word must be in those facts, and it never mentions prices, free or open dates, "free", discounts,
refunds or passwords. A question about something the facts don't mention (children, pets, swimming, transfers, meals…) goes to a person,
whatever the AI answered. The check knows English only: an answer in another language goes to a person.

## Try it locally

`node src/lib/site-booking/dev-server.test-helper.mjs` starts `next dev` with an in-memory database, a fake Meta and a stand-in for the
four calls. Any other host is refused, so no real call leaves the computer. It prints "dev-server: ready" once everything is compiled.
The AI is off; `AI=1` in front turns on a stand-in that answers what `/_ai` tells it (the real model is never called).

```
curl -s localhost:4010/_say -d '{"text":"8 to 10 January"}'      # a signed webhook; shows what the guest got
curl -s localhost:4010/_say -d '{"button":"Entire House"}'
curl -s localhost:4010/_pay -d '{"bookingId":"ARC-…","times":2}' # pays, and reports it twice
curl -s localhost:4010/_site -d '{"taken":["2027-01-08"]}'       # also "next":["timeout"], "down":true
curl -s localhost:4010/_ai -d '{"intent":"answer","reply":"Yes, there is Wi-Fi."}'  # with AI=1; "fail":true = down
curl -s localhost:4010/_clock -d '{"now":"2027-01-07T10:05:00Z"}' # moves the time; '{}' = the real time
curl -s localhost:4010/_cron -d '{}'                             # sends the stay messages that are due at that time
curl -s localhost:4010/_sent                                     # every message Meta received
```
