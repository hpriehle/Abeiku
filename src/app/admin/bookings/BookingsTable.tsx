"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { stayPaymentStatus, stayTotal, type Stay } from "@/lib/bookings/calendar-view";
import { BookingDrawer } from "../calendar/BookingDrawer";
import { fmtMoney, SourceBadge } from "../calendar/parts";
import { BookingDetailModal } from "./BookingDetailModal";

interface Room {
  slug: string;
  name: string;
}

interface Props {
  stays: Stay[];
  rooms: Room[];
  totalRooms: number;
  currency: string;
}

function formatDate(dateStr: string): string {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    confirmed: "bg-blue-100 text-blue-700",
    checked_in: "bg-green-100 text-green-700",
    checked_out: "bg-gray-100 text-gray-600",
    cancelled: "bg-red-100 text-red-700",
  };
  return (
    <span className={`px-2 py-1 rounded-full text-xs font-medium ${colors[status] ?? "bg-gray-100 text-gray-600"}`}>
      {status.replace("_", " ")}
    </span>
  );
}

function PaymentBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    paid: "bg-green-100 text-green-700",
    unpaid: "bg-yellow-100 text-amber-800",
    pending: "bg-orange-100 text-orange-700",
    refunded: "bg-purple-100 text-purple-700",
  };
  return (
    <span className={`px-2 py-1 rounded-full text-xs font-medium ${colors[status] ?? "bg-gray-100 text-gray-600"}`}>
      {status}
    </span>
  );
}

/** What a table row or card shows. Airbnb and other calendars don't share the price. */
function toLine(stay: Stay, rooms: Room[], currency: string) {
  const first = stay.rows[0];
  const total = stayTotal(stay);
  const payment = stayPaymentStatus(stay);
  const priceUnknown = stay.source.imported && total === 0;
  return {
    id: stay.id,
    guest: stay.guest_name || "No name",
    phone: stay.rows.map((r) => r.phone).find(Boolean),
    room: rooms.find((r) => r.slug === first.room_slug)?.name ?? first.room_slug,
    grouped: !!first.booking_group_id,
    dates: `${formatDate(stay.check_in)} — ${formatDate(stay.check_out)}`,
    price: priceUnknown ? "Price not known" : fmtMoney(total, first.currency || currency),
    payment: priceUnknown && payment === "unpaid" ? null : payment,
    status: first.booking_status,
    source: stay.source,
  };
}

export function BookingsTable({ stays, rooms, totalRooms, currency }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const router = useRouter();
  const lines = stays.map((s) => toLine(s, rooms, currency));
  const selected = stays.find((s) => s.id === selectedId);
  const close = useCallback(() => setSelectedId(null), []);

  return (
    <>
      {/* Phone and tablet: one card per booking */}
      <ul className="xl:hidden space-y-3">
        {lines.map((line) => {
          return (
            <li key={line.id}>
              <button
                type="button"
                onClick={() => setSelectedId(line.id)}
                className="w-full text-left bg-white rounded-xl shadow-sm border border-gray-200 p-4 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-[#2D4A3E]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-gray-900 truncate">{line.guest}</div>
                    <div className="text-xs text-gray-600">{line.phone}</div>
                  </div>
                  <div className="font-medium text-gray-900 whitespace-nowrap">{line.price}</div>
                </div>
                <div className="mt-2 text-sm text-gray-700">
                  {line.room}
                  {line.grouped && (
                    <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-700">grouped</span>
                  )}
                </div>
                <div className="text-sm text-gray-600">
                  {line.dates}
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <SourceBadge source={line.source} />
                  {line.payment && <PaymentBadge status={line.payment} />}
                  <StatusBadge status={line.status} />
                </div>
              </button>
            </li>
          );
        })}
        {lines.length === 0 && (
          <li className="admin-card py-12 text-center text-gray-600">No bookings found.</li>
        )}
      </ul>

      <div className="hidden xl:block bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 border-b border-gray-100">
                <th className="text-left px-4 py-3 font-medium text-gray-600">Guest</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Room</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Dates</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Source</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Price</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Payment</th>
                <th className="text-left px-4 py-3 font-medium text-gray-600">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {lines.map((line) => {
                return (
                  <tr
                    key={line.id}
                    onClick={() => setSelectedId(line.id)}
                    className="hover:bg-gray-50 transition-colors cursor-pointer"
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setSelectedId(line.id); }}
                        className="font-medium text-gray-900 text-left hover:underline focus-visible:outline-2 focus-visible:outline-[#2D4A3E] rounded"
                      >
                        {line.guest}
                      </button>
                      <div className="text-xs text-gray-500">{line.phone}</div>
                    </td>
                    <td className="px-4 py-3 text-gray-600">
                      {line.room}
                      {line.grouped && (
                        <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-100 text-purple-700">
                          grouped
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-gray-600 whitespace-nowrap">
                      {line.dates}
                    </td>
                    <td className="px-4 py-3"><SourceBadge source={line.source} className="whitespace-nowrap" /></td>
                    <td className="px-4 py-3 font-medium text-gray-900">{line.price}</td>
                    <td className="px-4 py-3">{line.payment ? <PaymentBadge status={line.payment} /> : "—"}</td>
                    <td className="px-4 py-3"><StatusBadge status={line.status} /></td>
                  </tr>
                );
              })}
              {lines.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-gray-500">
                    No bookings found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Imported bookings can't be changed here: the read-only panel says where to do it. */}
      {selected?.source.imported && (
        <BookingDrawer stay={selected} totalRooms={totalRooms} currency={currency} onClose={close} onEdit={close} />
      )}
      {selected && !selected.source.imported && (
        <BookingDetailModal
          bookingId={selected.id}
          rooms={rooms}
          currency={currency}
          onClose={close}
          onUpdated={() => {
            close();
            router.refresh();
          }}
        />
      )}
    </>
  );
}
