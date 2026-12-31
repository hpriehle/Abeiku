// What a booking report writes to and sets off, shared by the report route and the WhatsApp bot.

import { alertBookingIds } from "@/lib/alerts";
import { supabaseHotelBookingsStore } from "@/lib/db/hotel-bookings";
import { supabaseBookingReportStore } from "@/lib/db/influencers";
import { sendStayBooked } from "@/lib/lifecycle";
import type { RecordReportInput } from "./booking-report";

export const reportDeps: Pick<RecordReportInput, "store" | "hotelBookings" | "onHotelBooking"> = {
  store: supabaseBookingReportStore,
  hotelBookings: supabaseHotelBookingsStore,
  // The hotel's alert, and the guest's "you're booked" (once per stay, paid bookings only). Neither throws.
  // Side by side: the site gives the whole report 5 seconds.
  onHotelBooking: (hotelId, rowId) => Promise.all([alertBookingIds(hotelId, [rowId]), sendStayBooked(hotelId, rowId)]),
};
