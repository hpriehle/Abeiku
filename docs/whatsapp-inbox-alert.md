# "New WhatsApp message" alert

When a guest writes to a hotel's WhatsApp number, the webhook stores the message and then sends one alert to the hotel's Siteboard inbox (the hub, `POST https://hub.clntacq.com/api/ingest/lead`, the same call aracuya.com makes for bookings).

- **When:** the guest's first message in a chat, or the first after 24 hours with no message in either direction. The 24 hours are measured from the chat's last message before the new one is recorded. A reaction neither alerts nor counts as a message here.
- **What:** guest name (or "WhatsApp guest"), number, and the first line of the message (max 200 characters; "Photo", "Voice note" etc. for media).
- **Never for:** later messages inside 24 hours, messages the hotel sent (inbox replies, echoes from the phone), reactions, status updates, a webhook Meta delivers twice (`external_id` is the WhatsApp message id), hotels that are not in the map, hotels with the booking bot on.
- **Switch (env):** `HUB_INGEST_TOKEN` plus `HUB_LEAD_SITES`, a list of `hotel-slug=hub-site` pairs. For Aracuya: `HUB_LEAD_SITES=aracuya=aracuya`. Either one unset = off, silently. Only list a hotel whose guests belong in that hub. `HUB_LEAD_URL` overrides the address for local checks.
- **If the hub fails:** one try, 3 second timeout. The message is already stored and the webhook still answers 200; an ops alert (`whatsapp-inbox-alert`) is raised. There is no email fallback, and no guest data or token is logged.

Code: `src/lib/whatsapp/inbox-alert.ts`, called from `storeInboundOnly` in `src/lib/whatsapp/inbound.ts`.

Messages that arrive at the same instant share one alert id (number + time of the chat's previous message), so the hub shows one.
