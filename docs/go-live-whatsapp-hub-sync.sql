-- WhatsApp <-> Siteboard (docs/whatsapp-hub-sync.md). Additive only. NOT applied; run by hand in
-- the Supabase SQL editor BEFORE setting WHATSAPP_HUB_SYNC_HOTELS. Safe to run twice.

-- 1. Events waiting for the hub. A row is deleted when the hub has it.
CREATE TABLE IF NOT EXISTS whatsapp_hub_outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  payload JSONB NOT NULL,
  refused_at TIMESTAMPTZ,          -- the hub answered 400/422: kept, not tried again
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. One row per reply sent from Siteboard. The primary key is what stops a second send.
CREATE TABLE IF NOT EXISTS whatsapp_siteboard_sends (
  client_id UUID PRIMARY KEY,
  hotel_id UUID NOT NULL REFERENCES hotels(id) ON DELETE CASCADE,
  wa_message_id TEXT,              -- null: being sent, or Meta's answer never came
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Server only (service role), like chat_messages.
ALTER TABLE whatsapp_hub_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_siteboard_sends ENABLE ROW LEVEL SECURITY;
