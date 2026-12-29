import { getHotelById } from "@/lib/db";
import { supabase } from "@/lib/supabase/client";
import { CLICKS_COUNTED_SINCE, summarizeClicks, type ClickSummary } from "@/lib/partner/click-stats";
import { buildAdminView, partnerSiteUrl } from "@/lib/partner/views";
import { allRows } from "./all-rows";
import { listBookingsForHotel, listInfluencersForHotel } from "./influencers";

/** Clicks by people, per partner of the hotel. */
export async function getClickSummaries(hotelId: string): Promise<Map<string, ClickSummary>> {
  // influencer_clicks has no hotel_id: the hotel comes from the partner.
  const rows = await allRows<{ influencer_id: string; clicked_at: string; user_agent: string | null }>((from, to) =>
    supabase
      .from("influencer_clicks")
      .select("influencer_id, clicked_at, user_agent, influencers!inner(hotel_id)")
      .eq("influencers.hotel_id", hotelId)
      .order("id")
      .range(from, to)
  );
  return summarizeClicks(rows);
}

/** Everything the admin Partners page shows. */
export async function loadPartnerAdminView(hotelId: string) {
  const [hotel, partners, bookings, clicks] = await Promise.all([
    getHotelById(hotelId),
    listInfluencersForHotel(hotelId),
    listBookingsForHotel(hotelId),
    getClickSummaries(hotelId),
  ]);
  return {
    ...buildAdminView(partners, bookings, hotel ? partnerSiteUrl(hotel.slug) : null, clicks),
    clicks_since: (hotel && CLICKS_COUNTED_SINCE[hotel.slug]) ?? null,
  };
}
