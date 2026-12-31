import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { MANAGER_ROLE } from "@/lib/admin/roles";
import { getConversationList, getHotelById } from "@/lib/db";
import { isBookingBotEnabled } from "@/lib/whatsapp/inbound";
import { inboxPeople } from "@/lib/guest-requests/chats";
import { InboxTab } from "./InboxTab";

export default async function InboxPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");

  const hotel = await getHotelById(session.hotelId);
  const botOn = isBookingBotEnabled(hotel);

  let conversations: Awaited<ReturnType<typeof getConversationList>>["conversations"] = [];
  let total = 0;

  try {
    const result = await getConversationList(session.hotelId, {
      limit: 30,
      offset: 0,
    });
    conversations = result.conversations;
    total = result.total;
  } catch {
    // Migration may not have been run yet — show empty inbox
  }

  const people = hotel
    ? await inboxPeople(hotel).catch((err) => {
        // docs/go-live-bot-people.sql has not run yet, or the database is down: show the plain list.
        console.error("[inbox] people view:", (err as Error)?.message ?? err);
        return null;
      })
    : null;

  return (
    <InboxTab
      initialConversations={conversations}
      initialTotal={total}
      initialPeople={people}
      botOn={botOn}
      canOpenTemplates={session.role !== MANAGER_ROLE}
    />
  );
}
