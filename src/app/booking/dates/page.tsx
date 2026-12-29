import { redirect } from "next/navigation";
import { getHotelBySlug } from "@/lib/db";
import { isBookingBotEnabled } from "@/lib/whatsapp/inbound";
import { DatePicker } from "./DatePicker";

// The WhatsApp booking bot sends guests here. With the bot off nothing can be booked on this page.
export default async function DatePickerPage({ searchParams }: { searchParams: Promise<{ hotel?: string | string[] }> }) {
  const { hotel: slug } = await searchParams;
  const hotel = typeof slug === "string" ? await getHotelBySlug(slug) : null;
  if (!hotel) redirect("/");
  if (!isBookingBotEnabled(hotel)) redirect(`/widget/${hotel.slug}`);
  return <DatePicker />;
}
