import { Ban, CircleCheck, Hourglass, Landmark, Wallet, type LucideIcon } from "lucide-react";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { getHotelById, getPaymentsForHotel } from "@/lib/db";
import { paymentTotals } from "@/lib/payments/ledger";
import { PaymentsTable } from "./PaymentsTable";

function StatCard({ label, value, sub, icon: Icon }: { label: string; value: string | number; sub?: string; icon: LucideIcon }) {
  return (
    <div className="admin-card">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm text-gray-500">{label}</p>
          <p className="text-xl sm:text-2xl font-bold mt-1 text-gray-900 break-words">{value}</p>
          {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
        </div>
        <Icon className="size-6 text-[#2D4A3E] shrink-0" aria-hidden="true" />
      </div>
    </div>
  );
}

/** "GHS 1,400 + USD 100"; zero in the hotel's currency when there is nothing. */
function sums(byCurrency: Record<string, number>, currency: string): string {
  const parts = Object.entries(byCurrency).map(([c, n]) => `${c} ${n.toLocaleString("en-US")}`);
  return parts.join(" + ") || `${currency} 0`;
}

const plural = (n: number) => `${n} ${n === 1 ? "payment" : "payments"}`;

export default async function PaymentsPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");

  const hotel = await getHotelById(session.hotelId);
  if (!hotel) redirect("/admin/login");

  const payments = await getPaymentsForHotel(session.hotelId);
  const totals = paymentTotals(payments);
  const viaAbeiku = totals.fees !== null;

  const payoutLabel = hotel.payout_method === "momo"
    ? "Mobile Money"
    : hotel.paystack_subaccount_code
      ? "Bank Account"
      : "Not set up";

  return (
    <div className="admin-page">
      <h1 className="admin-h1">Payments</h1>
      <p className="admin-subtitle mb-6">
        Every payment Abeiku knows about: your website, WhatsApp bookings, Mobile Money and cards.
        {payments.length > 0 && !viaAbeiku && " None went through Abeiku: guests paid you directly, so there are no Abeiku fees or payouts to show."}
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 sm:gap-4 mb-8 max-sm:[&>:first-child]:col-span-2">
        <StatCard
          icon={CircleCheck}
          label="Total Received"
          value={sums(totals.received, hotel.currency)}
          sub={plural(totals.completed) + (totals.without_amount ? `, ${totals.without_amount} with no amount recorded` : "")}
        />
        <StatCard
          icon={Hourglass}
          label="Pending"
          value={totals.pending}
          sub="Awaiting confirmation"
        />
        <StatCard
          icon={Ban}
          label="Not counted"
          value={totals.not_counted}
          sub="Refunded, cancelled or failed"
        />
        {viaAbeiku && (
          <>
            <StatCard
              icon={Wallet}
              label="Platform Fees Paid"
              value={sums(totals.fees!, hotel.currency)}
              sub="Only on payments through Abeiku"
            />
            <StatCard
              icon={Landmark}
              label="Payout Method"
              value={payoutLabel}
              sub={hotel.payout_method === "momo" ? "Instant via MoMo" : hotel.paystack_subaccount_code ? "T+1 to bank" : undefined}
            />
          </>
        )}
      </div>

      <div className="bg-white rounded-xl shadow-sm border border-gray-200">
        <div className="p-5 border-b border-gray-100">
          <h2 className="text-lg font-semibold text-gray-900">Payment History</h2>
        </div>
        <PaymentsTable payments={payments} viaAbeiku={viaAbeiku} />
      </div>
    </div>
  );
}
