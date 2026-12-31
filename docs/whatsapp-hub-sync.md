# WhatsApp in Siteboard

A hotel's WhatsApp chat shows in Siteboard (the hub), both sides of it, and can be answered from there.

## Abeiku -> hub

`POST https://hub.clntacq.com/api/ingest/whatsapp`, `Bearer HUB_INGEST_TOKEN`, one event per call:

- `message`: every stored message with a WhatsApp id. `sent_from` is `guest`, `whatsapp_app` (typed in the WhatsApp Business app), `siteboard`, or `abeiku` (the inbox, templates, automatic replies). No reactions, no simulator messages. A photo or voice note without a caption becomes "Photo" / "Voice note"; a document without one shows its file name.
- `status`: sent / delivered / read / failed, for stored messages only.

`recordMessage` (chat-logger.ts) queues the event in `whatsapp_hub_outbox` right after the message is stored. The queue is sent after the response to Meta (`after()`), oldest first, stopping at the first failure. What is left goes with the scheduled function `whatsapp-hub-sync` every 5 minutes; if that fails too, an ops alert is raised. A message something else stored (a script that inserts into `chat_messages` itself) is queued too: before each of its delivery statuses, and by the 5-minute run, which queues every message stored in the last 15 minutes. The hub ignores the ones it has. An event the hub answers 400/422 is kept with `refused_at` and not tried again. The "New WhatsApp message" lead (whatsapp-inbox-alert.md) is separate and unchanged.

## Hub -> Abeiku

`POST /api/whatsapp/siteboard-send`, `Bearer SITEBOARD_WHATSAPP_KEY`, `{hotel, to: "+digits", body, client_id: <uuid>}`

- 200 `{ok: true, id}`, else `{ok: false, code, error}` with `window_closed` (409), `no_chat` (404), `not_connected` (403, 409, 503), `bad_request` (400, 401) or `meta_error` (409, 500, 502).
- A `client_id` never sends twice: a repeat gets the first answer's id. If Meta gave no clear answer (timeout, 5xx), a repeat gets 409 `meta_error`, because the message may have gone out; sending it anyway takes a new `client_id`. If Meta clearly refused, the same `client_id` may be tried again.
- Stored as an outbound `admin` message with `sender_name` "Siteboard".

## Env

| Name | What |
|---|---|
| `WHATSAPP_HUB_SYNC_HOTELS` | hotel slugs, comma separated (`aracuya`). Unset = both directions off |
| `SITEBOARD_WHATSAPP_KEY` | new shared key, same value on the hub. Unset = no replies from Siteboard |
| `HUB_INGEST_TOKEN`, `HUB_LEAD_SITES` | already set for the lead alert; the hotel must be in `HUB_LEAD_SITES` too |
| `CRON_SECRET` | already set |
| `HUB_WHATSAPP_URL` | only for local checks |

## Turning it on

1. Run `docs/go-live-whatsapp-hub-sync.sql`.
2. Deploy the hub with `/api/ingest/whatsapp`.
3. Set the env above in Netlify, then deploy Abeiku.
4. Older messages (stored since 2026-12-22): `node --env-file=<env> scripts/whatsapp-hub-backfill.mjs --hotel aracuya` counts them; add `--send` to post them. Safe to run again.

Off again: unset `WHATSAPP_HUB_SYNC_HOTELS` and redeploy.
