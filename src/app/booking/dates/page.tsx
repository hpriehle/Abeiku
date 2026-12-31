import { redirect } from "next/navigation";
import { getHotelBySlug } from "@/lib/db";
import { botAnswers, isBookingBotEnabled } from "@/lib/whatsapp/inbound";
import { DatePicker } from "./DatePicker";

// The WhatsApp booking bot sends guests here. With the bot off nothing can be booked on this page.
export default async function DatePickerPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { hotel: slug, phone, sim } = await searchParams;
  const hotel = typeof slug === "string" ? await getHotelBySlug(slug) : null;
  if (!hotel) redirect("/");
  // The admin simulator (sim=1) sends nothing to a phone.
  if (sim === "1" ? !isBookingBotEnabled(hotel) : !botAnswers(hotel, String(phone ?? ""))) redirect(`/widget/${hotel.slug}`);
  return <DatePicker />;
}
