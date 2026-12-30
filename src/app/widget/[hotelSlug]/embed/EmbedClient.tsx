"use client";

import { useEffect, useMemo, useState } from "react";
import { cn } from "../../components/cn";
import { Calendar } from "../../components/Calendar";
import { CurrencyProvider } from "../../components/CurrencyContext";
import { CurrencyToggle } from "../../components/CurrencyToggle";
import { HeightReporter } from "../../components/HeightReporter";
import { useCurrency } from "../../components/CurrencyContext";
import type { WidgetRoom, WidgetHotel, WidgetPricingTier } from "../../types";

interface EmbedClientProps {
  rooms: WidgetRoom[];
  hotel: WidgetHotel;
}

export function EmbedClient({ rooms, hotel }: EmbedClientProps) {
  return (
    <CurrencyProvider baseCurrency={hotel.currency as "USD" | "GHS"}>
      <div className="mx-auto max-w-md bg-white">
        <HeightReporter />
        {rooms.length === 0 ? (
          <div className="p-8 text-center">
            <p className="font-body text-body text-gray">No rooms available yet.</p>
          </div>
        ) : (
          <BookingFlow rooms={rooms} hotel={hotel} />
        )}
      </div>
    </CurrencyProvider>
  );
}

// --- Helpers ---

function formatDateDisplay(dateStr: string): string {
  if (!dateStr) return "";
  const date = new Date(dateStr + "T12:00:00");
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function formatDateFull(dateStr: string): string {
  const date = new Date(dateStr + "T12:00:00");
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function nightsBetween(checkIn: string, checkOut: string): number {
  const a = new Date(checkIn + "T12:00:00");
  const b = new Date(checkOut + "T12:00:00");
  return Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

/** What a guest can pick: a number of rooms of one room type, at its price. */
interface Option {
  key: string;
  room: WidgetRoom;
  tier: WidgetPricingTier;
  guests: number;
}

function optionName(room: WidgetRoom, tier: WidgetPricingTier): string {
  return room.pricingTiers.length > 1 ? `${room.name} · ${tier.label}` : room.name;
}

/** Every price of every room, lowest first. */
function bookingOptions(rooms: WidgetRoom[]): Option[] {
  return rooms
    .flatMap((room) =>
      room.pricingTiers.map((tier) => ({
        key: `${room.slug}:${tier.rooms}`,
        room,
        tier,
        guests: room.roomType === "standard" ? room.occupancy * tier.rooms : room.occupancy,
      }))
    )
    .sort((a, b) => a.tier.price - b.tier.price);
}

// --- Main Booking Flow ---

function BookingFlow({ rooms, hotel }: { rooms: WidgetRoom[]; hotel: WidgetHotel }) {
  const { formatPrice } = useCurrency();

  // State
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [selectingField, setSelectingField] = useState<"checkIn" | "checkOut" | null>(null);
  const calendarOpen = selectingField !== null;
  const [guests, setGuests] = useState(2);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [checked, setChecked] = useState<{ dates: string; taken: Set<string> } | null>(null);
  /** Options without enough free rooms on the chosen dates; null while checking. */
  const takenKeys = checked?.dates === `${checkIn}/${checkOut}` ? checked.taken : null;

  const options = useMemo(() => bookingOptions(rooms), [rooms]);

  const maxGuests = useMemo(
    () => Math.max(...options.map((o) => o.guests), ...rooms.map((r) => r.occupancy)),
    [options, rooms]
  );

  const nights = checkIn && checkOut ? nightsBetween(checkIn, checkOut) : 0;

  const selected = options.filter((o) => selectedKeys.has(o.key));
  const selectedRoomCount = selected.reduce((sum, o) => sum + o.tier.rooms, 0);
  const totalPrice = nights > 0
    ? selected.reduce((sum, o) => sum + o.tier.price * nights, 0)
    : 0;

  // Which options are taken on the chosen dates
  useEffect(() => {
    if (!checkIn || !checkOut) return;
    let cancelled = false;
    Promise.all(
      options.map(async ({ key, room, tier }) => {
        try {
          const params = new URLSearchParams({ start: checkIn, end: checkOut, roomSlug: room.slug, rooms: String(tier.rooms) });
          const res = await fetch(`/api/widget/${hotel.slug}/availability?${params}`);
          const booked: string[] = (await res.json()).bookedDates ?? [];
          // The answer covers whole stays, also nights outside the chosen dates.
          return booked.some((d) => d >= checkIn && d < checkOut) ? key : null;
        } catch {
          return null;
        }
      })
    ).then((keys) => {
      if (!cancelled) setChecked({ dates: `${checkIn}/${checkOut}`, taken: new Set(keys.filter((k) => k !== null)) });
    });
    return () => {
      cancelled = true;
    };
  }, [hotel.slug, options, checkIn, checkOut]);

  const individualRooms = useMemo(() => rooms.filter((r) => r.roomType !== "group"), [rooms]);
  const groupRoom = useMemo(() => rooms.find((r) => r.roomType === "group"), [rooms]);

  // Room selection: one price per room type, and the group room excludes the individual rooms
  function toggleOption(option: Option) {
    setSelectedKeys((prev) => {
      if (prev.has(option.key)) return new Set(Array.from(prev).filter((k) => k !== option.key));
      if (option.room.roomType === "group") return new Set([option.key]);
      const next = options.filter(
        (o) => prev.has(o.key) && o.room.roomType !== "group" && o.room.slug !== option.room.slug
      );
      next.push(option);
      // If all individual rooms selected, auto-switch to group room
      const groupOption = options.find((o) => o.room === groupRoom);
      if (groupOption && individualRooms.every((r) => next.some((o) => o.room === r))) {
        return new Set([groupOption.key]);
      }
      return new Set(next.map((o) => o.key));
    });
  }

  // WhatsApp URL
  function getWhatsAppUrl(): string {
    if (selected.length === 0) return "#";
    let message = `Hello, I'd like to book at ${hotel.name} for ${guests} guest${guests > 1 ? "s" : ""}.`;
    for (const { room, tier } of selected) {
      message += `\n- ${optionName(room, tier)} (${formatPrice(tier.price)}/night)`;
    }
    if (checkIn && checkOut) {
      message += `\nCheck-in: ${formatDateFull(checkIn)}`;
      message += `\nCheck-out: ${formatDateFull(checkOut)}`;
      message += `\n${nights} night${nights > 1 ? "s" : ""} — ${formatPrice(totalPrice)} total`;
    }
    const phone = hotel.booking.kind === "whatsapp" ? hotel.booking.phone : "";
    return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
  }

  const canBook = checkIn && checkOut && selected.length > 0;

  return (
    <div className="rounded-lg border border-gray-light p-6 md:p-8">
      {/* Currency toggle */}
      <div className="mb-6 flex justify-end">
        <CurrencyToggle />
      </div>

      {/* DATES */}
      <span className="block font-body text-[10px] font-medium uppercase tracking-[0.2em] text-gray">
        Dates
      </span>
      <div className="mt-2 flex gap-3">
        <button
          onClick={() => {
            if (selectingField === "checkIn") {
              setSelectingField(null);
            } else {
              setCheckIn("");
              setCheckOut("");
              setSelectedKeys(new Set());
              setSelectingField("checkIn");
            }
          }}
          className={cn(
            "flex-1 rounded border px-3 py-2.5 text-left font-body text-small transition-colors",
            selectingField === "checkIn"
              ? "border-green ring-2 ring-green bg-green/5 text-black"
              : checkIn
                ? "border-green bg-green/5 text-black"
                : "border-gray-light text-gray/50 hover:border-green/40"
          )}
        >
          {checkIn ? formatDateDisplay(checkIn) : "Check-in"}
        </button>
        <button
          onClick={() => {
            if (selectingField === "checkOut") {
              setSelectingField(null);
            } else if (checkIn) {
              setSelectingField("checkOut");
            } else {
              setSelectingField("checkIn");
            }
          }}
          className={cn(
            "flex-1 rounded border px-3 py-2.5 text-left font-body text-small transition-colors",
            selectingField === "checkOut"
              ? "border-green ring-2 ring-green bg-green/5 text-black"
              : checkOut
                ? "border-green bg-green/5 text-black"
                : "border-gray-light text-gray/50 hover:border-green/40"
          )}
        >
          {checkOut ? formatDateDisplay(checkOut) : "Check-out"}
        </button>
      </div>

      {/* Calendar (inline) */}
      {calendarOpen && (
        <div className="mt-3">
          <Calendar
            checkIn={checkIn}
            checkOut={checkOut}
            initialSelectingCheckOut={selectingField === "checkOut"}
            onSelectCheckIn={(d) => {
              setCheckIn(d);
              setSelectedKeys(new Set());
              setSelectingField("checkOut");
            }}
            onSelectCheckOut={(d) => {
              setCheckOut(d);
              // The calendar clears the check-out ("") on a check-in pick: stay open for the next date.
              if (d) setSelectingField(null);
            }}
            onClose={() => setSelectingField(null)}
            hotelSlug={hotel.slug}
          />
        </div>
      )}

      {/* GUESTS */}
      <div className="mt-6">
        <span className="block font-body text-[10px] font-medium uppercase tracking-[0.2em] text-gray">
          Guests
        </span>
        <div className="mt-2 flex items-center gap-4">
          <button
            onClick={() => setGuests((g) => Math.max(1, g - 1))}
            disabled={guests <= 1}
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-full border font-body text-body transition-colors",
              guests <= 1
                ? "cursor-not-allowed border-gray-light text-gray/30"
                : "border-gray-light text-black hover:border-green"
            )}
          >
            -
          </button>
          <span className="font-body text-small text-black">
            {guests} {guests === 1 ? "guest" : "guests"}
          </span>
          <button
            onClick={() => setGuests((g) => Math.min(maxGuests, g + 1))}
            disabled={guests >= maxGuests}
            className={cn(
              "flex h-9 w-9 items-center justify-center rounded-full border font-body text-body transition-colors",
              guests >= maxGuests
                ? "cursor-not-allowed border-gray-light text-gray/30"
                : "border-gray-light text-black hover:border-green"
            )}
          >
            +
          </button>
        </div>
      </div>

      {/* Divider */}
      <div className="my-6 border-t border-gray-light" />

      {/* ROOMS */}
      {checkIn && checkOut ? (
        <>
          <div className="flex items-baseline justify-between">
            <span className="font-body text-[10px] font-medium uppercase tracking-[0.2em] text-gray">
              Available Rooms
            </span>
            <span className="font-body text-xs text-gray">
              {nights} night{nights > 1 ? "s" : ""}
            </span>
          </div>

          <div className="mt-3 space-y-2">
            {options.map((option) => {
              const { key, room, tier, guests: sleeps } = option;
              const taken = takenKeys?.has(key) ?? false;
              const available = takenKeys !== null && !taken;
              const isSelected = selectedKeys.has(key);
              const total = tier.price * nights;

              return (
                <button
                  key={key}
                  onClick={() => available && toggleOption(option)}
                  disabled={!available}
                  className={cn(
                    "flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-all duration-200",
                    !available
                      ? "cursor-not-allowed border-gray-light bg-gray-light/30 opacity-50"
                      : isSelected
                        ? "border-green bg-green/5"
                        : "border-gray-light bg-white hover:border-green/40"
                  )}
                >
                  {/* Checkbox */}
                  <div className={cn(
                    "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border-2 transition-colors",
                    isSelected ? "border-green bg-green" : "border-gray-light"
                  )}>
                    {isSelected && (
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </div>

                  {/* Room info */}
                  <div className="min-w-0 flex-1">
                    <div className="font-heading text-small font-light text-black">
                      {optionName(room, tier)}
                    </div>
                    <div className="mt-0.5 font-body text-xs text-gray">
                      {sleeps} guest{sleeps > 1 ? "s" : ""}
                      {room.bedType && ` · ${room.bedType}`}
                    </div>
                    {taken && (
                      <div className="mt-1 font-body text-xs text-red-500">Unavailable for these dates</div>
                    )}
                  </div>

                  {/* Price */}
                  <div className="shrink-0 text-right">
                    <div className="font-heading text-small font-light text-green">
                      {formatPrice(tier.price)}
                    </div>
                    <div className="font-body text-[10px] text-gray">/ night</div>
                    {nights > 0 && (
                      <div className="mt-1 font-body text-xs font-medium text-black">
                        {formatPrice(total)}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Combined total */}
          {selected.length > 0 && nights > 0 && (
            <div className="mt-3 flex items-center justify-between rounded bg-green/5 px-3 py-2">
              <span className="font-body text-xs text-gray">
                {selectedRoomCount} room{selectedRoomCount > 1 ? "s" : ""} · {nights} night{nights > 1 ? "s" : ""}
              </span>
              <span className="font-heading text-body font-medium text-green">
                {formatPrice(totalPrice)}
              </span>
            </div>
          )}
        </>
      ) : (
        <p className="text-center font-body text-small text-gray/50">
          Select dates to see available rooms
        </p>
      )}

      {/* Divider */}
      <div className="my-6 border-t border-gray-light" />

      {/* CTA */}
      {hotel.booking.kind === "url" ? (
        <a
          href={hotel.booking.url}
          target="_top"
          className="inline-flex w-full items-center justify-center rounded px-8 py-3.5 font-body text-small font-medium uppercase tracking-wide transition-all duration-300 bg-green text-white hover:bg-green-light"
        >
          Book now
        </a>
      ) : hotel.booking.kind === "whatsapp" ? (
        <a
          href={canBook ? getWhatsAppUrl() : undefined}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(
            "inline-flex w-full items-center justify-center rounded px-8 py-3.5 font-body text-small font-medium uppercase tracking-wide transition-all duration-300",
            canBook
              ? "bg-green text-white hover:bg-green-light"
              : "cursor-not-allowed bg-gray-light text-gray"
          )}
          onClick={(e) => { if (!canBook) e.preventDefault(); }}
        >
          Book on WhatsApp
        </a>
      ) : (
        <p className="text-center font-body text-small text-gray">
          Online booking isn&apos;t available here. To book, please contact {hotel.name} directly.
        </p>
      )}
      {(selected.find((o) => o.room.airbnbUrl)?.room.airbnbUrl ?? rooms.find((r) => r.airbnbUrl)?.airbnbUrl) && (
        <a
          href={(selected.find((o) => o.room.airbnbUrl)?.room.airbnbUrl ?? rooms.find((r) => r.airbnbUrl)?.airbnbUrl) || undefined}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-flex w-full items-center justify-center rounded border border-green px-8 py-2.5 font-body text-xs font-medium uppercase tracking-wide text-green transition-all duration-300 hover:bg-green hover:text-white"
        >
          View on Airbnb
        </a>
      )}
    </div>
  );
}
