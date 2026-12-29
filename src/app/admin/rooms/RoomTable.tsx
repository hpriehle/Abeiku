"use client";

import { useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import type { HotelRoom } from "@/lib/db";
import { RoomFormModal } from "./RoomFormModal";
import { apiRequest } from "@/lib/admin/api-client";
import { useAdminAction, ErrorNotice } from "../useAdminAction";

interface RoomTableProps {
  initialRooms: HotelRoom[];
  hiddenRooms: HotelRoom[];
  currency: string;
  /** The hotel's own booking website, which keeps its own prices; null if it has none. */
  ownSite: string | null;
}

function PriceTiers({ room, currency }: { room: HotelRoom; currency: string }) {
  if (!room.pricing_tiers?.length) return <p className="text-sm text-gray-600">No price set</p>;
  return (
    <dl className="text-sm space-y-1">
      {[...room.pricing_tiers].sort((a, b) => a.rooms - b.rooms).map((t) => (
        <div key={`${t.rooms}-${t.label}`} className="flex justify-between gap-6">
          <dt className="text-gray-700">{t.label}</dt>
          <dd className="font-medium text-gray-900 whitespace-nowrap">
            {currency} {t.price.toLocaleString("en-US")} <span className="font-normal text-gray-600">/ night</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Occupancy is per room: a listing sold as up to 3 rooms sleeps 3 times as many. */
function guestsLabel(room: HotelRoom): string {
  const most = Math.max(1, ...(room.pricing_tiers ?? []).map((t) => t.rooms));
  const guests = room.occupancy * most;
  return `Up to ${guests} ${guests === 1 ? "guest" : "guests"}${most > 1 ? ` (${room.occupancy} per room)` : ""}`;
}

function RoomTypeBadge({ roomType }: { roomType: string }) {
  if (roomType === "group") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-700">
        Group
      </span>
    );
  }
  if (roomType === "individual") {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-blue-100 text-blue-700">
        Individual
      </span>
    );
  }
  return null; // standard rooms don't need a badge
}

export function RoomTable({ initialRooms, hiddenRooms, currency, ownSite }: RoomTableProps) {
  const router = useRouter();
  const [rooms, setRooms] = useState(initialRooms);
  const [showModal, setShowModal] = useState(false);
  const [editRoom, setEditRoom] = useState<HotelRoom | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);
  const { pending, busy, error, setError, run } = useAdminAction();

  // Organize rooms: groups first with their members indented below, then standalone rooms
  const organizedRooms = useMemo(() => {
    const groups = rooms.filter(r => r.room_type === "group");
    const individuals = rooms.filter(r => r.room_type === "individual");
    const standards = rooms.filter(r => r.room_type === "standard");

    const result: { room: HotelRoom; indent: boolean }[] = [];

    for (const group of groups) {
      result.push({ room: group, indent: false });
      const members = individuals
        .filter(r => r.group_id === group.id)
        .sort((a, b) => a.position - b.position);
      for (const member of members) {
        result.push({ room: member, indent: true });
      }
    }

    // Ungrouped individual rooms (shouldn't normally exist, but handle gracefully)
    const groupedIds = new Set(individuals.filter(r => r.group_id).map(r => r.id));
    for (const ind of individuals) {
      if (!groupedIds.has(ind.id)) {
        result.push({ room: ind, indent: false });
      }
    }

    for (const std of standards) {
      result.push({ room: std, indent: false });
    }

    return result;
  }, [rooms]);

  const groupRooms = useMemo(() => rooms.filter(r => r.room_type === "group"), [rooms]);

  function handleAdd() {
    setEditRoom(null);
    setShowModal(true);
  }

  function handleEdit(room: HotelRoom) {
    setEditRoom(room);
    setShowModal(true);
  }

  async function reloadRooms() {
    const r = await apiRequest<{ rooms: HotelRoom[] }>("/api/admin/rooms");
    if (r.ok) setRooms(r.data.rooms);
    else setError("The room was saved, but we couldn't reload the list. Refresh the page to see it.");
  }

  function handleSaved() {
    setShowModal(false);
    setEditRoom(null);
    router.refresh();
    void reloadRooms();
  }

  async function handleDelete(id: string) {
    const r = await run(`delete:${id}`, () =>
      apiRequest(`/api/admin/rooms/${id}`, {
        method: "DELETE",
        fallbackError: "We couldn't delete this room. It is still there. Please try again.",
      })
    );
    if (!r?.ok) return;
    setDeleteConfirm(null);
    setRooms((prev) => prev.filter((r) => r.id !== id));
    router.refresh();
  }

  async function handleMove(index: number, direction: "up" | "down") {
    const previous = rooms;
    const newRooms = [...rooms];
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= newRooms.length) return;

    [newRooms[index], newRooms[targetIndex]] = [newRooms[targetIndex], newRooms[index]];

    const r = await run("reorder", async () => {
      setRooms(newRooms);
      return apiRequest("/api/admin/rooms/reorder", {
        method: "PUT",
        json: { orderedIds: newRooms.map((r) => r.id) },
        fallbackError: "We couldn't save the new room order. The previous order is back.",
      });
    });
    // Roll back the optimistic move if the server didn't save it.
    if (r && !r.ok) setRooms(previous);
  }

  // Count stats
  const physicalRooms = rooms.filter(r => r.room_type !== "group").reduce((sum, r) => sum + r.total_rooms, 0);

  return (
    <>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="admin-h1">Rooms</h1>
          <p className="text-sm text-gray-500 mt-1">
            {rooms.length} room{rooms.length !== 1 ? "s" : ""} &middot;{" "}
            {physicalRooms} bookable unit{physicalRooms !== 1 ? "s" : ""}
          </p>
        </div>
        <button
          onClick={handleAdd}
          className="admin-btn-primary"
        >
          + Add Room
        </button>
      </div>

      <ErrorNotice message={error} onDismiss={() => setError(null)} className="mb-4" />

      {ownSite && (
        <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          These are the prices saved in Abeiku. {ownSite} keeps its own prices: changing a room or price here does not
          change what guests see or pay there.
        </p>
      )}

      {rooms.length === 0 ? (
        <div className="admin-card py-12 text-center">
          <p className="text-gray-500 text-sm">No rooms configured yet.</p>
          <button
            onClick={handleAdd}
            className="admin-btn-primary mt-4"
          >
            Add Your First Room
          </button>
        </div>
      ) : (
        <ul className="bg-white rounded-xl shadow-sm border border-gray-200 divide-y divide-gray-100">
          {organizedRooms.map(({ room, indent }) => {
            const originalIndex = rooms.findIndex(r => r.id === room.id);
            const memberCount = room.room_type === "group"
              ? rooms.filter(r => r.group_id === room.id).length
              : 0;
            const facts = [
              guestsLabel(room),
              room.room_type !== "group" && room.total_rooms > 1 && `${room.total_rooms} rooms`,
              room.bed_type && `${room.bed_type} bed`,
              room.size,
              room.amenities?.length > 0 && `${room.amenities.length} amenities`,
            ].filter(Boolean).join(" · ");

            return (
              <li
                key={room.id}
                className={`p-4 sm:p-5 flex flex-col md:flex-row gap-4 ${indent ? "bg-gray-50/50 md:pl-12" : ""}`}
              >
                {room.images?.hero ? (
                  // eslint-disable-next-line @next/next/no-img-element -- photos live on the hotel's own site or storage
                  <img
                    src={room.images.hero}
                    alt={room.name}
                    className="w-full h-44 md:w-40 md:h-28 object-cover rounded-lg bg-gray-100 shrink-0"
                  />
                ) : (
                  <div className="w-full h-20 md:w-40 md:h-28 rounded-lg bg-gray-100 text-xs text-gray-600 flex items-center justify-center shrink-0">
                    No photo
                  </div>
                )}

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-medium text-gray-900">{room.name}</h2>
                    <RoomTypeBadge roomType={room.room_type} />
                  </div>
                  {room.tagline && <p className="text-sm text-gray-600">{room.tagline}</p>}
                  <p className="text-sm text-gray-700 mt-1">{facts}</p>
                  {memberCount > 0 && (
                    <p className="text-xs text-purple-700 mt-1">
                      {memberCount} room{memberCount !== 1 ? "s" : ""} in group
                    </p>
                  )}
                </div>

                <div className="md:w-60 shrink-0">
                  <PriceTiers room={room} currency={currency} />
                </div>

                <div className="flex md:flex-col items-center md:items-end gap-4 md:gap-2 md:w-20 shrink-0">
                  <button
                    onClick={() => handleEdit(room)}
                    className="text-sm text-[#2D4A3E] hover:underline font-medium"
                  >
                    Edit
                  </button>
                  {deleteConfirm === room.id ? (
                    <>
                      <button
                        onClick={() => handleDelete(room.id)}
                        disabled={busy}
                        className="text-sm text-red-700 hover:underline font-medium disabled:text-gray-600 disabled:no-underline"
                      >
                        {pending === `delete:${room.id}` ? "Deleting..." : "Confirm"}
                      </button>
                      <button
                        onClick={() => setDeleteConfirm(null)}
                        disabled={busy}
                        className="text-sm text-gray-500 hover:underline"
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => setDeleteConfirm(room.id)}
                      className="text-sm text-red-600 hover:underline font-medium"
                    >
                      Delete
                    </button>
                  )}
                  {rooms.length > 1 && (
                    <div className="flex gap-3">
                      <button
                        onClick={() => handleMove(originalIndex, "up")}
                        disabled={originalIndex === 0 || busy}
                        aria-label={`Move ${room.name} up`}
                        className="text-gray-500 hover:text-gray-700 disabled:opacity-20 text-xs"
                        title="Move up"
                      >
                        &#x25B2;
                      </button>
                      <button
                        onClick={() => handleMove(originalIndex, "down")}
                        disabled={originalIndex === rooms.length - 1 || busy}
                        aria-label={`Move ${room.name} down`}
                        className="text-gray-500 hover:text-gray-700 disabled:opacity-20 text-xs"
                        title="Move down"
                      >
                        &#x25BC;
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {hiddenRooms.length > 0 && (
        <details className="mt-6 text-sm text-gray-700">
          <summary className="cursor-pointer font-medium py-2">Hidden rooms ({hiddenRooms.length})</summary>
          <p className="mb-2">Not for sale: guests don&apos;t see these. They are kept because old bookings may point to them.</p>
          <ul className="list-disc pl-5 space-y-1">
            {hiddenRooms.map((r) => (
              <li key={r.id}>{r.name}</li>
            ))}
          </ul>
        </details>
      )}

      {showModal && (
        <RoomFormModal
          room={editRoom}
          currency={currency}
          ownSite={ownSite}
          groups={groupRooms}
          onClose={() => { setShowModal(false); setEditRoom(null); }}
          onSaved={handleSaved}
        />
      )}
    </>
  );
}
