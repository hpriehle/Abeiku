import type { HotelRoom } from "@/lib/db";
import { addDays } from "@/lib/bookings/calendar-view";

export interface BookedStay {
  room_slug: string;
  rooms_count: number | null;
  check_in: string;
  check_out: string;
}

type Room = Pick<HotelRoom, "id" | "slug" | "room_type" | "group_id" | "total_rooms">;

/** room_slug of a booking that takes the whole property (src/lib/bookings/feed-sync.ts). */
const WHOLE_PROPERTY = "main";

/**
 * Nights on which `roomSlug` has fewer than `roomsWanted` rooms free. Without a roomSlug: nights on which
 * every room of the hotel is taken. Same rules as getRoomAvailability: standard rooms are counted, a group
 * and its member rooms block each other.
 */
export function fullDates(rooms: Room[], stays: BookedStay[], roomSlug?: string | null, roomsWanted = 1): string[] {
  const takenByNight = new Map<string, Map<string, number>>();
  for (const s of stays) {
    for (let night = s.check_in; night < s.check_out; night = addDays(night, 1)) {
      const taken = takenByNight.get(night) ?? new Map<string, number>();
      taken.set(s.room_slug, (taken.get(s.room_slug) ?? 0) + (s.rooms_count || 1));
      takenByNight.set(night, taken);
    }
  }

  const isFull = (room: Room, taken: Map<string, number>): boolean => {
    const booked = (slug: string) => taken.get(slug) ?? 0;
    const own = booked(room.slug) + (room.slug === WHOLE_PROPERTY ? 0 : booked(WHOLE_PROPERTY));
    if (room.room_type === "standard") {
      const total = room.total_rooms || 1;
      return total - own < Math.min(roomsWanted, total);
    }
    const related = rooms.filter((r) => (room.room_type === "group" ? r.group_id === room.id : r.id === room.group_id));
    return own > 0 || related.some((r) => booked(r.slug) > 0);
  };

  const asked = roomSlug ? rooms.filter((r) => r.slug === roomSlug) : rooms;
  if (asked.length === 0) return [];
  return [...takenByNight].filter(([, taken]) => asked.every((r) => isFull(r, taken))).map(([night]) => night).sort();
}
