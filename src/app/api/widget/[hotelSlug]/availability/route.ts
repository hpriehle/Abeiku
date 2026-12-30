import { NextRequest, NextResponse } from "next/server";
import { getHotelBySlug, getHotelRooms } from "@/lib/db";
import { supabase } from "@/lib/supabase/client";
import { fullDates } from "./full-dates";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ hotelSlug: string }> }
) {
  const { hotelSlug } = await params;
  const { searchParams } = request.nextUrl;
  const start = searchParams.get("start");
  const end = searchParams.get("end");
  const roomSlug = searchParams.get("roomSlug");
  // How many rooms the guest wants (default 1)
  const roomsWanted = Math.max(1, Number.parseInt(searchParams.get("rooms") ?? "", 10) || 1);

  if (!start || !end) {
    return NextResponse.json(
      { error: "start and end query params required" },
      { status: 400 }
    );
  }

  const hotel = await getHotelBySlug(hotelSlug);
  if (!hotel) {
    return NextResponse.json({ error: "Hotel not found" }, { status: 404 });
  }

  // Find bookings that overlap with the requested range
  const [rooms, { data: bookings, error }] = await Promise.all([
    getHotelRooms(hotel.id),
    supabase
      .from("bookings")
      .select("room_slug, rooms_count, check_in, check_out")
      .eq("hotel_id", hotel.id)
      .in("booking_status", ["confirmed", "checked_in"])
      .lt("check_in", end)
      .gt("check_out", start),
  ]);
  if (error) {
    return NextResponse.json({ error: "Failed to fetch availability" }, { status: 500 });
  }

  const response = NextResponse.json({ bookedDates: fullDates(rooms, bookings ?? [], roomSlug, roomsWanted) });
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Cache-Control", "public, max-age=60");
  return response;
}
