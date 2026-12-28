import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { getHotelRooms } from "@/lib/db";
import { MANAGER_ROLE } from "@/lib/admin/roles";
import { loadAdminFeatures } from "@/lib/admin/features";

export default async function AdminPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");

  // A manager only has the inbox, calendar and bookings (src/lib/admin/roles.ts).
  if (session.role === MANAGER_ROLE) {
    redirect((await loadAdminFeatures(session)).communication ? "/admin/communication/inbox" : "/admin/calendar");
  }

  const rooms = await getHotelRooms(session.hotelId);
  if (rooms.length === 0) {
    redirect("/admin/onboarding");
  }

  redirect("/admin/dashboard");
}
