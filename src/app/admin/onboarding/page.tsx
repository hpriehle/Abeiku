import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { getHotelById } from "@/lib/db";
import { isBookingBotEnabled } from "@/lib/whatsapp/inbound";
import { hotelIsSetUp } from "./actions";
import { OnboardingWizard } from "./OnboardingWizard";

export default async function OnboardingPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");
  // The wizard overwrites the hotel details and adds rooms: only for a hotel without rooms.
  if (await hotelIsSetUp()) redirect("/admin/dashboard");

  const hotel = await getHotelById(session.hotelId);
  return <OnboardingWizard showServices={isBookingBotEnabled(hotel)} />;
}
