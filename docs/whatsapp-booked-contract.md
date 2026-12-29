# WhatsApp "Mark as booked": what Abeiku sends to aracuya.com

**The contract is aracuya.com's**: `docs/booked-endpoint.md` in the aracuya repo
(`POST https://aracuya.com/api/booked`). When this page and that one disagree, that one is
right. This page only says how Abeiku uses it.

A guest writes to Aracuya's WhatsApp from the site (the prefilled message, with a `Ref:` line
that says where they came from). The manager agrees the stay in the chat, takes the money, and
taps **Mark as booked** in the Abeiku inbox. Abeiku then calls the endpoint **once**; the site
closes the nights on the calendar and sends the Meta Purchase. A message alone is never a
Purchase. Abeiku writes no booking itself.

Code: `src/lib/whatsapp/booked.ts`, `src/app/api/admin/whatsapp-booked/route.ts`.

## Environment (Abeiku, Netlify)

| Variable | Value |
|---|---|
| `ARACUYA_BOOKED_URL` | `https://aracuya.com/api/booked` |
| `ARACUYA_BOOKED_SECRET` | The same value as `BOOKED_API_SECRET` on aracuya.com (sent as `Authorization: Bearer …`). |

While either is unset the button reads "Mark as booked: not switched on yet" and nothing is
sent. Only sessions of the Aracuya hotel can use it; no other hotel's guests are ever sent.

## What Abeiku sends

```json
{
  "booking_ref": "WA-3F9A1C07B2",
  "guest_name": "Ama Mensah",
  "phone": "+233241234567",
  "check_in": "2027-01-08",
  "check_out": "2027-01-10",
  "room": 2,
  "guests": 3,
  "amount": 2700,
  "currency": "GHS",
  "site_ref": "101800",
  "booked_at": "2026-12-23T10:00:00.000Z"
}
```

- `booking_ref`: `WA-` + 10 hex characters, derived from the WhatsApp thread and the two
  dates. The same thread and dates always send the same ref, so a retry after a timeout, a
  double tap or a second manager can never ask for a second booking.
- `guest_name`: the `Name:` line of the site message, else the WhatsApp profile name; cut to
  100 characters, and `"WhatsApp guest"` when shorter than 2.
- `phone`: the guest's WhatsApp number as `+` and digits.
- `room`: `1`, `2` or `3` (the form shows "1 Room", "2 Rooms", "Entire House").
- `guests`: 1 to 20, always sent. `amount`: always sent, above 0, a number.
- `currency`: always `"GHS"` for now (the inbox offers cedis only).
- `site_ref`: the message's `Ref:` line exactly as written (the code, never its meaning), or
  `null` when the thread has no site message or the message has no `Ref:` line.
  The manager can mark any thread of the hotel.
- `booked_at`: when the manager confirmed. New on every attempt.
- Not sent: `paid_by`, `test`.

Abeiku checks the site's limits before sending (check-in today or later, 30 nights at most,
guests 1 to 20, amount above 0) and shows its own sentence. Abeiku never retries by itself:
only the manager's **Try again** sends the request again, with the same `booking_ref`.

## What the `Ref:` code means

Digits only, for example `101800` = "Meta ad, Siteboard rounds, saw GHS 800":

| Digits | Meaning |
|---|---|
| 1st | Source: `0` none, `1` Meta, `2` Instagram, `3` Google, `4` TikTok, `5` ChatGPT, `9` any other |
| 2nd and 3rd | Campaign: `00` none, `01` Siteboard rounds, `02` Siteboard loop, `99` not in the list |
| then 3 or 4, optional | The 1 Room price the guest was shown, in cedis |

The inbox shows the meaning under every guest message with a `Ref:` line and in the Mark as
booked strip (`refMeaning` in `src/lib/whatsapp/site-ref.ts`). Older texts such as
`meta-siteboard-rounds` and `meta-jan.p800` are read too; anything else is shown as written.

**To add a campaign:** one line in `REF_CAMPAIGNS` there and one in aracuya.com's own table
(its `src/lib/booking/ref-code.ts`). Until both have it, the inbox says "unknown campaign 03".

## What Abeiku reads of the answer

| Answer | The thread shows |
|---|---|
| `200` | "Booked · amount · dates · room", from the answer's `amount`, `currency`, `check_in`, `check_out`, `room_label`: the booking as the site holds it, never what was typed. |
| `200` with `repeat: true` and a `room`, `amount` or `currency` other than sent | The same, plus "already booked from this chat as …, nothing was changed, edit the booking on the calendar". |
| `400` | The site's `error` sentence, with the form open again. |
| `409` `dates_taken` | "Those dates are already taken". Nothing was booked. |
| `409` `ref_undone` | "Made before, then undone on aracuya.com's Booked page", with **Book it again**. That sends a new ref (the thread, the dates and a counter), stable in the same way. |
| `401`, `5xx`, timeout (15 s), network error, a `200` without `room_label`, `amount`, `currency` | "Couldn't reach aracuya.com", with **Try again** (same ref). |

## How Abeiku picks the booking up (no double row, no double alert)

Checked in `src/lib/bookings/calendar-sync.ts` (`googleEventToBooking`, `syncHotelBookings`):

- The site's event has the private properties `source=aracuya-site` and
  `bookingId=<booking_ref>`, so it becomes the bookings row `source = aracuya_web`,
  `external_ref = <booking_ref>`. `(hotel_id, source, external_ref)` is unique, so every
  later sync finds the same row.
- "Mark as booked" inserts **no** bookings row and the site sends no booking report for
  these, so the sync is the only writer: one row.
- Booking alerts are claimed per bookings row (`alert_new_sent_at`): one row, one "new
  booking" alert, after the sync that inserts it (within 15 minutes).
- The row's total comes from the event's `totalGhs` property, which the site writes when the
  currency is `GHS`.
- The thread's "Booked" note is a `conversation_events` row (`event_type = 'wa_booked'`),
  not a booking.

## Schema

None. No SQL to run for this.
