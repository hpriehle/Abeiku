import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { getHotelById } from "@/lib/db";
import type { GuestInfoHotel } from "@/lib/guest-requests";
import { menuItems } from "@/lib/guest-requests/order";
import { GuestInfoForm } from "./GuestInfoForm";

export const metadata: Metadata = { title: "Guest info" };

export default async function GuestInfoPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");
  const hotel = (await getHotelById(session.hotelId)) as GuestInfoHotel | null;
  if (!hotel) redirect("/admin/login");

  return (
    <div className="admin-page-narrow">
      <Link href="/admin/settings" className="inline-flex items-center gap-1 text-sm text-gray-600 hover:text-gray-800 mb-4">
        &larr; Back to Settings
      </Link>
      <h1 className="admin-h1">Guest info</h1>
      <p className="admin-subtitle mb-6">
        What the WhatsApp bot may tell guests who have booked and paid. When something is empty, a person is asked instead.
      </p>
      <GuestInfoForm
        currency={hotel.currency}
        info={{
          wifi_name: hotel.wifi_name ?? null,
          wifi_password: hotel.wifi_password,
          breakfast_hours: hotel.breakfast_hours ?? null,
          house_notes: hotel.house_notes ?? null,
          meals: menuItems(hotel),
        }}
      />
    </div>
  );
}
