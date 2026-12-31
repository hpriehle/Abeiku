import type { ConversationListItem } from "@/lib/db";
import type { InboxPeople } from "@/lib/guest-requests/chats";

export interface ChatGroup {
  key: "now" | "booked" | "rest";
  /** Null while there is only the plain list. */
  label: string | null;
  chats: ConversationListItem[];
}

/** "Staying now", "Booked", then the rest; in each, whoever needs a person first, then the newest message. */
export function groupChats(loaded: ConversationListItem[], people: InboxPeople | null, filter: { search: string; state: string }): ChatGroup[] {
  const search = filter.search.trim().toLowerCase();
  const have = new Set(loaded.map((c) => c.id));
  // The server filtered the loaded ones; the pinned ones come without the filter.
  const extra = (people?.pinned ?? []).filter(
    (c) =>
      !have.has(c.id) &&
      (!filter.state || c.guest_state === filter.state) &&
      (!search || (c.guest_name ?? "").toLowerCase().includes(search) || c.phone.includes(search))
  );
  const info = (c: ConversationListItem) => people?.chats[c.id];
  const at = (c: ConversationListItem) => (c.last_message_at ? Date.parse(c.last_message_at) : 0);
  const all = [...loaded, ...extra].sort((a, b) => Number(info(b)?.needsPerson ?? false) - Number(info(a)?.needsPerson ?? false) || at(b) - at(a));

  const now = all.filter((c) => info(c)?.list === "now");
  const booked = all.filter((c) => info(c)?.list === "booked");
  const rest = all.filter((c) => !info(c)?.list);
  const groups: ChatGroup[] = [
    { key: "now", label: "Staying now", chats: now },
    { key: "booked", label: "Booked", chats: booked },
    { key: "rest", label: now.length || booked.length ? "Everyone else" : null, chats: rest },
  ];
  return groups.filter((g) => g.chats.length);
}
