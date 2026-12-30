-- WhatsApp to form guests (POST /api/public/referral/<hotel>/form-message). Additive only.
-- NOT applied; run by hand in the Supabase SQL editor BEFORE the site starts calling the endpoint
-- (without it the endpoint answers 500 and sends nothing). Safe to run twice.
-- Needs docs/go-live-whatsapp.sql (chat_messages.wa_status).

-- One row per message sent, or being sent. A send Meta refuses is deleted again.
CREATE TABLE IF NOT EXISTS whatsapp_form_sends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  booking_ref TEXT NOT NULL,
  phone TEXT NOT NULL,
  rooms TEXT NOT NULL,
  dates TEXT NOT NULL,
  wa_message_id TEXT,              -- null: being sent, or Meta's answer never came
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_form_sends_ref ON whatsapp_form_sends(hotel_id, booking_ref);
CREATE INDEX IF NOT EXISTS idx_whatsapp_form_sends_phone ON whatsapp_form_sends(hotel_id, phone, created_at);

-- Server only (service role), like chat_messages.
ALTER TABLE whatsapp_form_sends ENABLE ROW LEVEL SECURITY;

-- Claims the right to send: the new row's id, or null when this booking_ref (ever) or this
-- phone + rooms + dates (last 24 h) already has a send that did not fail. The lock makes
-- requests for one hotel take turns, so of two at the same moment only one gets an id.
CREATE OR REPLACE FUNCTION claim_whatsapp_form_send(
  p_hotel_id UUID, p_booking_ref TEXT, p_phone TEXT, p_rooms TEXT, p_dates TEXT
) RETURNS UUID LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  claimed UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('whatsapp_form_sends:' || p_hotel_id::text, 0));
  INSERT INTO whatsapp_form_sends (hotel_id, booking_ref, phone, rooms, dates)
  SELECT p_hotel_id, p_booking_ref, p_phone, p_rooms, p_dates
  WHERE NOT EXISTS (
    SELECT 1 FROM whatsapp_form_sends s
    WHERE s.hotel_id = p_hotel_id
      AND (s.booking_ref = p_booking_ref
           OR (s.phone = p_phone AND s.rooms = p_rooms AND s.dates = p_dates
               AND s.created_at > now() - interval '24 hours'))
      -- Accepted by Meta but failed later (status webhook): may be sent again.
      AND NOT EXISTS (
        SELECT 1 FROM chat_messages m
        WHERE m.wa_message_id = s.wa_message_id AND m.wa_status = 'failed')
  )
  RETURNING id INTO claimed;
  RETURN claimed;
END;
$$;

REVOKE EXECUTE ON FUNCTION claim_whatsapp_form_send(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_whatsapp_form_send(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- Make PostgREST see the new table and function straight away.
NOTIFY pgrst, 'reload schema';
