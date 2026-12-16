-- Cleanup: Airbnb's rolling "Airbnb (Not available)" window-end rows for Aracuya.
-- NOT RUN. Run by hand in the Supabase SQL editor after reading the count.
--
-- Since PR #17 (2026-11-18) these rows send no alerts (both alert columns are claimed silently).
-- Each night Airbnb's availability window moves one day, so the sync adds one far-out block row
-- and cancels the previous one; this removes the cancelled leftovers.
-- Kept on purpose: live (confirmed) blocks, and nearer host-closed dates (check_in less than
-- 300 days after the row was created). They still keep those dates unbookable on aracuya.com.

-- 1. Count first.
SELECT count(*)
FROM bookings
WHERE hotel_id = '75218f6b-a953-4b74-b5c8-abd040af21f1'
  AND source = 'airbnb'
  AND guest_name ILIKE '%(Not available)%'
  AND total_price = 0
  AND booking_status = 'cancelled'
  AND check_in >= (created_at + interval '300 days')::date;

-- 2. Delete the same rows.
BEGIN;
DELETE FROM bookings
WHERE hotel_id = '75218f6b-a953-4b74-b5c8-abd040af21f1'
  AND source = 'airbnb'
  AND guest_name ILIKE '%(Not available)%'
  AND total_price = 0
  AND booking_status = 'cancelled'
  AND check_in >= (created_at + interval '300 days')::date;
-- Check the DELETE count matches step 1, then:
COMMIT;
