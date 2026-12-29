import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { getHiddenRooms, getHotelRooms, getHotelById } from "@/lib/db";
import { partnerSiteUrl } from "@/lib/partner/views";
import { RoomTable } from "./RoomTable";

export default async function RoomsPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");

  const [rooms, hiddenRooms, hotel] = await Promise.all([
    getHotelRooms(session.hotelId),
    getHiddenRooms(session.hotelId),
    getHotelById(session.hotelId),
  ]);
  // A hotel with its own website (aracuya.com) sells there at prices kept in that site's code.
  const site = hotel && partnerSiteUrl(hotel.slug);

  return (
    <div className="admin-page">
      <RoomTable
        initialRooms={rooms}
        hiddenRooms={hiddenRooms}
        currency={hotel?.currency || "GHS"}
        ownSite={site ? new URL(site).hostname : null}
      />
    </div>
  );
}
