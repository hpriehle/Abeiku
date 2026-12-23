# WhatsApp "Mark as booked": contract between Abeiku and aracuya.com

A guest writes to Aracuya's WhatsApp from the site (the prefilled message, with a `Ref:` line
when they came from an ad). The manager agrees the stay in the chat, takes the money, and taps
**Mark as booked** in the Abeiku inbox. Abeiku then calls aracuya.com **once**. The site:

1. writes the confirmed event on the Google booking calendar (this closes the night), and
2. sends the Meta **Purchase** for Aracuya's pixel.

Abeiku writes no booking itself. It imports the site's calendar event with its normal
15-minute calendar sync (see "How Abeiku picks it up"). A message alone is never a Purchase.

Abeiku side: `src/lib/whatsapp/booked.ts`, `src/app/api/admin/whatsapp-booked/route.ts`.
The endpoint below is **to be built on aracuya.com**.

## Request

`POST $ARACUYA_BOOKED_URL` (suggested: `https://aracuya.com/api/whatsapp-booked`)

```
Authorization: Bearer $ARACUYA_BOOKED_SECRET
Content-Type: application/json
```

```json
{
  "booking_ref": "WA-3F9A1C07B2",
  "guest_name": "Ama Mensah",
  "phone": "+233241234567",
  "check_in": "2027-01-08",
  "check_out": "2027-01-10",
  "room": "2 Rooms",
  "guests": 3,
  "amount": 2700,
  "currency": "GHS",
  "site_ref": "meta-siteboard-rounds",
  "booked_at": "2026-12-23T10:00:00.000Z"
}
```

| Field | Type | Notes |
|---|---|---|
| `booking_ref` | string | Made by Abeiku: `WA-` + 10 hex characters (upper case). The idempotency key. |
| `guest_name` | string | The `Name:` line of the site message, else the WhatsApp profile name, else `"WhatsApp guest"`. At most 200 characters. |
| `phone` | string | The guest's WhatsApp number, `+` and digits (E.164). |
| `check_in`, `check_out` | `YYYY-MM-DD` | Check-out is after check-in. Check-out is the morning the guest leaves (the calendar event's exclusive end date). |
| `room` | string | Exactly one of `"1 Room"`, `"2 Rooms"`, `"Entire House"` (the site's tier labels). |
| `guests` | integer | 1 to 50. |
| `amount` | number | What the guest paid in total, greater than 0, at most 2 decimals. Always present. |
| `currency` | string | Always `"GHS"` for now (the inbox offers cedis only: Abeiku's bookings row reads the amount from `totalGhs`). The Purchase `value`/`currency`. |
| `site_ref` | string or `null` | The message's `Ref:` line (`whatsappAdRef`, e.g. `meta-siteboard-rounds`), at most 100 characters. `null` when the thread has no site message or the guest came without an ad. |
| `booked_at` | ISO 8601 UTC | When the manager confirmed. Use as the Purchase `event_time`. |

The manager can mark any thread of the hotel as booked, also one that didn't start from the
site (`site_ref: null`). Whether a booking without a `site_ref` gets a Purchase is the site's
choice; the calendar event is written either way.

## Responses

| Status | Body | Abeiku shows |
|---|---|---|
| `200` (or any 2xx) | `{"ok": true, "booking_ref": "WA-…", "created": true, "booking": {"room": "2 Rooms", "guests": 3, "amount": 2700, "currency": "GHS"}}` | Booked, with the amount **from `booking`** |
| `409` | `{"error": "dates_taken"}` | "Those dates are already taken". Nothing was booked |
| `401` | wrong or missing Bearer secret | "Couldn't reach aracuya.com", with Try again |
| `400` / `422` | invalid body | same as above |
| `5xx`, timeout (15 s), network error | | same as above |

`booking` is required in a 2xx answer: it is the booking **as the site holds it** (read from
the calendar event), not an echo of the request. Abeiku shows and stores those values only. A
2xx without `booking.room`, `booking.guests`, `booking.amount` and `booking.currency` is
treated as "couldn't reach". `created` (`true` for a new event, `false` for a known ref) is
informative; Abeiku doesn't depend on it.

Abeiku never retries by itself: only the manager's **Try again** sends the request again,
with the same `booking_ref` and values. Only `booked_at` is new on every attempt, so don't
compare whole bodies.

## Idempotency (the site must do this)

`booking_ref` is derived from the WhatsApp thread and the two dates, so the same thread and
dates always send the same `booking_ref`: a retry after a timeout, a double tap or a second
manager can never ask for a second booking.

- **Look up `booking_ref` first, before the availability check.** If an event with that
  `bookingId` already exists (a live event: not deleted or cancelled), answer `200` with
  `created: false` and that event's values in `booking`, and do nothing else: no second event, no second
  Purchase. (Checking availability first would answer `409` to a retry of a booking that did
  go through, because its own event holds the dates.)
- Otherwise check the nights. Aracuya takes one party a night: any event on a night means
  `409`. Unpaid website holds that have expired don't count.
- Then write the event and send the Purchase with `event_id = booking_ref`, so Meta also
  counts a repeat once.
- If the calendar write fails, answer `5xx` and send no Purchase.

**A known ref with different values** (the manager marks the same dates again with another
amount, room or guest count, or edits the form before retrying after a timeout): the site
changes nothing and answers `200` with the values it holds. Abeiku then tells the manager
"already booked as …, nothing was changed, edit the booking on the calendar" and shows the
site's values, never the ones typed.

**Deleted, then booked again**: once the event is deleted from the calendar the ref is unknown
again, so the same request creates a new event (`created: true`) and sends a Purchase with the
same `event_id` (Meta counts a repeat `event_id` once within its deduplication window).

Different dates in the same thread give a different `booking_ref` (a second stay). The site
has no "change" or "cancel" call: to move or cancel a booking, edit or delete the calendar
event; Abeiku's sync follows.

## The calendar event (so Abeiku shows it once)

Write it the way `confirmBooking` leaves a paid website booking:

- all-day, `start.date = check_in`, `end.date = check_out`
- summary `Aracuya · <room> · <guest_name> (paid <amount> by WhatsApp)`; it must **not**
  start with `HOLD`
- `extendedProperties.private`:

| Property | Value |
|---|---|
| `source` | `aracuya-site` |
| `bookingId` | the `booking_ref` |
| `status` | `confirmed` |
| `rooms` | `1`, `2` or `3` (Entire House) |
| `guestName`, `guestPhone`, `guests` | from the body |
| `totalGhs` | the `amount` (always cedis for now). Abeiku's sync reads the row's total from it. |
| `provider` | `whatsapp` |
| `checkIn`, `checkOut` | from the body |

## How Abeiku picks it up (no double row, no double alert)

Checked in `src/lib/bookings/calendar-sync.ts` (`googleEventToBooking`, `syncHotelBookings`):

- An event with `source=aracuya-site` and `bookingId` becomes the bookings row
  `source = aracuya_web`, `external_ref = <booking_ref>`. `(hotel_id, source, external_ref)`
  is unique, so every later sync finds the same row and updates it.
- "Mark as booked" inserts **no** bookings row and the site sends **no** booking report
  (`/api/public/referral/aracuya/booking`) for these, so the sync is the only writer: one row.
  If the site did send a `paid` report with the same `booking_ref`, it would land on the same
  row (same key), still one.
- Booking alerts are claimed per bookings row (`alert_new_sent_at`), so one row means one
  "new booking" alert, sent after the sync that inserts it (within 15 minutes).
- Without the two properties the event would be imported as a `google_calendar` row instead:
  still one row and one alert, but without phone, guests and amount.
- In the inbox the "Booked" note of the thread is a `conversation_events` row
  (`event_type = 'wa_booked'`), not a booking.

## Auth and environment

| Variable | Where | Notes |
|---|---|---|
| `ARACUYA_BOOKED_URL` | Abeiku (Netlify) | Full URL of the endpoint. |
| `ARACUYA_BOOKED_SECRET` | Abeiku and aracuya.com | One long random value, same on both. The site compares it in constant time and answers `401` otherwise. |

While either is unset on Abeiku the button reads "Mark as booked: not switched on yet" and
nothing is sent. Only sessions of the Aracuya hotel can use it; no other hotel's guests are
ever sent to this endpoint.

## Schema

None. No SQL to run for this (the note uses the existing `conversation_events` table).
