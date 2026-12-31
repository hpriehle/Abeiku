-- People and the WhatsApp bot (src/lib/guest-requests, src/lib/whatsapp/inbound.ts, the inbox,
-- Settings > Guest info). Additive only. NOT applied; run by hand in the Supabase SQL editor BEFORE
-- deploying this code (without it the inbox is today's plain list, and the bot stays quiet everywhere).
-- Safe to run twice. Run docs/go-live-stay.sql and docs/go-live-alert-deliveries.sql first.

-- 1. A chat waiting for a person, and the inbox's bot buttons. A person's reply itself is read from
--    chat_messages (sender_type 'admin'), so it is not stored here.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS needs_person_at TIMESTAMPTZ,      -- NULL = not waiting
  ADD COLUMN IF NOT EXISTS needs_person_reason TEXT,         -- for staff
  ADD COLUMN IF NOT EXISTS bot_silenced_at TIMESTAMPTZ,      -- "Silence the bot": quiet for 12 hours
  ADD COLUMN IF NOT EXISTS bot_resumed_at TIMESTAMPTZ;       -- "Let the bot answer": replies before this don't count

CREATE INDEX IF NOT EXISTS idx_conversations_needs_person ON conversations(hotel_id, needs_person_at) WHERE needs_person_at IS NOT NULL;

-- 2. What booked guests need, for the manager's WhatsApp alert (template stay_guest_request).
CREATE TABLE IF NOT EXISTS guest_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  guest TEXT NOT NULL,
  room TEXT NOT NULL,
  request TEXT NOT NULL,
  -- sending: claimed by a run; failed: at least one number did not get it (shown in the inbox, not sent again)
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  alert_ids TEXT[],                -- WhatsApp message ids of the alert
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_guest_requests_open ON guest_requests(created_at) WHERE status IN ('pending', 'sending');
CREATE INDEX IF NOT EXISTS idx_guest_requests_hotel ON guest_requests(hotel_id, created_at);

-- Server only (service role), like chat_messages.
ALTER TABLE guest_requests ENABLE ROW LEVEL SECURITY;

-- 3. The delivery log also takes these alerts, so a failure Meta reports later is seen. One more allowed
--    value in the CHECK; no row changes.
ALTER TABLE alert_deliveries DROP CONSTRAINT IF EXISTS alert_deliveries_kind_check;
ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_kind_check CHECK (kind IN ('new', 'cancel', 'digest', 'guest_request'));

-- 4. Settings > Guest info. All empty; wifi_password and room_service_menu (the meals) exist already.
ALTER TABLE hotels
  ADD COLUMN IF NOT EXISTS wifi_name TEXT,
  ADD COLUMN IF NOT EXISTS breakfast_hours TEXT,             -- "from 7 to 10 AM"
  ADD COLUMN IF NOT EXISTS house_notes TEXT;

-- Make PostgREST see the new table and columns straight away.
NOTIFY pgrst, 'reload schema';
