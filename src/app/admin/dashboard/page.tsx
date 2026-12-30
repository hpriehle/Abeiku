import { CalendarDays, type LucideIcon, MessageSquare, Star, Wallet } from "lucide-react";
import {
  getAllBookings,
  getReviewStats,
  getConversationCount,
  getReferralStats,
  getHotelById,
  getUnreadMessageCount,
} from "@/lib/db";
import { toCalendarRow } from "@/lib/bookings/calendar-view";
import { bookingRevenue, bookingStays, countStays } from "@/lib/bookings/overview";
import { isBookingBotEnabled } from "@/lib/whatsapp/inbound";
import { getSession } from "@/lib/admin/auth";
import { redirect } from "next/navigation";
import { CalendarBoard } from "../calendar/CalendarBoard";

function StatCard({ label, value, sub, icon: Icon }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon: LucideIcon }) {
  return (
    <div className="admin-card p-3 sm:p-6">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm text-gray-500">{label}</p>
          <p className="text-lg sm:text-2xl font-bold sm:mt-1 text-gray-900">{value}</p>
          {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
        </div>
        <Icon className="hidden sm:block size-6 text-[#2D4A3E] shrink-0" aria-hidden="true" />
      </div>
    </div>
  );
}

export default async function DashboardPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");

  const { hotelId } = session;
  const hotel = await getHotelById(hotelId);
  const currency = hotel?.currency || "GHS";

  // Only the booking bot collects guest reviews and hands out referral codes.
  const botOn = isBookingBotEnabled(hotel);

  const [rawBookings, conversations, unread, reviews, referrals] = await Promise.all([
    getAllBookings(hotelId),
    getConversationCount(hotelId),
    getUnreadMessageCount(hotelId),
    botOn ? getReviewStats(hotelId) : null,
    botOn ? getReferralStats(hotelId) : null,
  ]);
  const rows = rawBookings.map(toCalendarRow);
  const bookings = countStays(bookingStays(rows), new Date().toISOString().slice(0, 10));
  const revenue = bookingRevenue(rows, currency);
  const unpaid = revenue.lines.filter((l) => l.unpaid > 0);

  return (
    <div className="admin-page">
      <h1 className="admin-h1 mb-3 sm:mb-6">Dashboard</h1>

      {/* C1: every booking from every source, the main block of the dashboard. */}
      <div className="mb-8">
        <CalendarBoard onDashboard />
      </div>

      <div className={`grid gap-3 sm:gap-4 mb-8 ${reviews ? "grid-cols-2 lg:grid-cols-4" : "grid-cols-1 sm:grid-cols-3"}`}>
        <StatCard
          icon={CalendarDays}
          label="Total Bookings"
          value={bookings.total}
          sub={`${bookings.upcoming} upcoming · ${bookings.inHouse} in-house`}
        />
        <StatCard
          icon={Wallet}
          label={revenue.includesWhatsApp ? "Website and WhatsApp bookings" : "Website bookings"}
          value={revenue.lines.map((l) => (
            <span key={l.currency} className="block">{l.currency} {l.paid.toLocaleString()}</span>
          ))}
          sub={["Paid", ...unpaid.map((l) => `${l.currency} ${l.unpaid.toLocaleString()} not paid yet`)].join(" · ")}
        />
        {reviews && (
          <StatCard
            icon={Star}
            label="Avg Rating"
            value={reviews.totalReviews > 0 ? reviews.averageRating.toFixed(1) : "—"}
            sub={`${reviews.totalReviews} reviews`}
          />
        )}
        <StatCard
          icon={MessageSquare}
          label="Conversations"
          value={conversations}
          sub={`${unread} unread ${unread === 1 ? "message" : "messages"}${
            referrals ? ` · ${referrals.totalCodes} referral codes · ${referrals.totalUses} uses` : ""
          }`}
        />
      </div>

      <div className={`grid grid-cols-1 gap-6 ${reviews ? "lg:grid-cols-2" : ""}`}>
        {/* Booking Status Breakdown */}
        <div className="admin-card">
          <h3 className="text-lg font-semibold text-gray-900 mb-4">Booking Status</h3>
          <div className="space-y-3">
            <StatusBar label="Upcoming" count={bookings.upcoming} total={bookings.total} color="bg-blue-500" />
            <StatusBar label="In-house" count={bookings.inHouse} total={bookings.total} color="bg-green-500" />
            <StatusBar label="Past" count={bookings.past} total={bookings.total} color="bg-gray-400" />
          </div>
        </div>

        {/* Rating Distribution */}
        {reviews && (
          <div className="admin-card">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">Rating Distribution</h3>
            {reviews.totalReviews > 0 ? (
              <div className="space-y-3">
                <RatingBar stars={5} count={reviews.fiveStars} total={reviews.totalReviews} />
                <RatingBar stars={4} count={reviews.fourStars} total={reviews.totalReviews} />
                <RatingBar stars={3} count={reviews.threeStars} total={reviews.totalReviews} />
                <RatingBar stars={2} count={reviews.twoStars} total={reviews.totalReviews} />
                <RatingBar stars={1} count={reviews.oneStar} total={reviews.totalReviews} />
              </div>
            ) : (
              <p className="text-gray-500 text-sm">No reviews yet.</p>
            )}
          </div>
        )}
      </div>

    </div>
  );
}

function StatusBar({ label, count, total, color }: { label: string; count: number; total: number; color: string }) {
  const pct = total > 0 ? (count / total) * 100 : 0;
  return (
    <div className="flex items-center gap-3">
      <span className="text-sm text-gray-600 w-24">{label}</span>
      <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-sm font-medium text-gray-700 w-8 text-right">{count}</span>
    </div>
  );
}

function RatingBar({ stars, count, total }: { stars: number; count: number; total: number }) {
  const pct = total > 0 ? (count / total) * 100 : 0;
  return (
    <div className="flex items-center gap-3">
      <span className="text-sm text-gray-600 w-12">{stars} star</span>
      <div className="flex-1 h-2 bg-gray-100 rounded-full overflow-hidden">
        <div className="h-full rounded-full bg-yellow-400" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-sm font-medium text-gray-700 w-8 text-right">{count}</span>
    </div>
  );
}
