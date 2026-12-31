-- Guest stay messages and breakfast answers (src/lib/lifecycle, src/lib/stay). Additive only.
-- NOT applied; run by hand in the Supabase SQL editor BEFORE setting LIFECYCLE_CRON_ENABLED=true
-- (without it nothing is sent: the cron answers with an error per hotel). Safe to run twice.
-- Needs supabase-migration-booking-sources.sql and docs/go-live-whatsapp.sql (both live).

-- 1. One row per stay and message. The unique key is what stops a second send when two runs overlap.
CREATE TABLE IF NOT EXISTS stay_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  stay_key UUID NOT NULL,          -- booking_group_id for a multi-room booking, else the booking id
  message TEXT NOT NULL CHECK (message IN ('booked', 'tomorrow', 'breakfast', 'checkout', 'thanks')
    OR message ~ '^breakfast_\d{4}-\d{2}-\d{2}$'),  -- asked again for that morning
  template TEXT NOT NULL,          -- the Meta template used, e.g. stay_breakfast_checkout
  -- sending: claimed, answer not saved (never sent again); unconfirmed: WhatsApp gave no clear answer
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed', 'unconfirmed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 1,
  due_at TIMESTAMPTZ NOT NULL,
  wa_message_id TEXT,
  error TEXT,                      -- why it failed or was skipped
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (stay_key, message)
);

CREATE INDEX IF NOT EXISTS idx_stay_messages_hotel ON stay_messages(hotel_id, created_at DESC);

-- Server only (service role), like chat_messages.
ALTER TABLE stay_messages ENABLE ROW LEVEL SECURITY;

-- 2. What the guest answered. All NULL until they do.
ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS arrival_time TEXT,                     -- "5 PM" or "4 PM to 5 PM"
  ADD COLUMN IF NOT EXISTS breakfast_time TEXT,                   -- "08:00"
  ADD COLUMN IF NOT EXISTS breakfast_date DATE,                   -- the morning breakfast_time is for
  ADD COLUMN IF NOT EXISTS breakfast_daily BOOLEAN,               -- same time every morning? NULL = not answered
  ADD COLUMN IF NOT EXISTS breakfast_daily_asked_at TIMESTAMPTZ,  -- asked once
  ADD COLUMN IF NOT EXISTS breakfast_daily_time TEXT,             -- "08:00" once they said every morning; then never asked again
  ADD COLUMN IF NOT EXISTS dietary_needs TEXT;                    -- the guest's words; '' = none

-- Make PostgREST see the new table and columns straight away.
NOTIFY pgrst, 'reload schema';
