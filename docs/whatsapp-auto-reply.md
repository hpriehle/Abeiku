# Automatic first WhatsApp reply

A guest who writes to Aracuya's WhatsApp for the first time ever gets one automatic text at once. A person still has to answer: the chat stays unread and the inbox list keeps showing the guest's own message. **It is off until the switch below is set.**

## Switch

`WHATSAPP_AUTOREPLY_HOTELS` = comma list of hotel slugs. Unset or empty = off, silently. The text names Aracuya, so `aracuya` is the only slug that does anything.

- **On:** Netlify → the Abeiku site → Environment variables → `WHATSAPP_AUTOREPLY_HOTELS=aracuya`, then redeploy.
- **Off:** delete the variable (or empty it), then redeploy.

Before turning it on, put every staff number that might write to the hotel in Settings → WhatsApp booking alerts (those numbers also get the booking alerts) or in the hotel's contact phone. Needs `docs/go-live-whatsapp.sql` and `supabase-migration-partner-bookings.sql`; without them nothing is sent and an ops alert says so.

## What it says

| The guest's message has | Reply |
|---|---|
| no dates | Hi, thanks for writing to Aracuya! Which dates are you looking at, and how many guests? You can see open dates here: https://aracuya.com/reserve |
| dates, no guests | Hi, thanks for writing to Aracuya! We have your dates and will confirm them with you shortly. How many guests will you be? |
| dates and guests | Hi, thanks for writing to Aracuya! We have your dates and will confirm them with you shortly. |

Dates are only recognised in aracuya.com's prefilled messages: "from Jan 1, 2027 to Jan 3, 2027", a filled "My dates:" line, or the Mobile Money request's "Check-in:" and "Check-out:" lines. An empty line counts as missing. "Can I come on Friday?" counts as no dates.

## When it stays silent

- The chat already has a guest message or any message from the hotel (inbox, phone or template).
- The number is in `alert_whatsapp`, `contact_phone` or `momo_phone` of the hotel, or belongs to a partner of any hotel. Numbers are compared by their last 9 digits, so the format doesn't matter.
- Reactions, WhatsApp's own notices (a changed number), delivery statuses, hotels with the booking bot on.
- Any of these checks could not be made (database error).

Once per contact: `auto_reply_at` is written to the conversation's `context` in one conditional update before sending, so messages arriving at the same instant, or a webhook Meta delivers twice, get one reply.

## If it fails

The message is stored and the Siteboard alert is out before the reply is tried. One try, 4 second timeout, never repeated. The webhook still answers 200 and an ops alert (`whatsapp-auto-reply`) is raised without guest data. After a timeout Meta may still have delivered the text; the inbox then doesn't show it.

Code: `src/lib/whatsapp/auto-reply.ts`, called from `src/app/api/whatsapp/webhook/route.ts`. In the inbox it is labelled "Automatic reply" (`sender_type` "bot").
