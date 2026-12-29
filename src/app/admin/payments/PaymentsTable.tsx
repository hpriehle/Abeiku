import type { HotelPayment } from "@/lib/payments/ledger";

const STATUS: Record<HotelPayment["status"], { label: string; style: string }> = {
  completed: { label: "Paid", style: "bg-green-100 text-green-800" },
  pending: { label: "Pending", style: "bg-yellow-100 text-yellow-800" },
  failed: { label: "Failed", style: "bg-red-100 text-red-800" },
  refunded: { label: "Refunded", style: "bg-gray-100 text-gray-700" },
  cancelled: { label: "Cancelled", style: "bg-gray-100 text-gray-700" },
};

function day(d: string | null): string {
  if (!d) return "?";
  return new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Accra" });
}

function StatusBadge({ p }: { p: HotelPayment }) {
  const { label, style } = STATUS[p.status];
  return (
    <>
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${style}`}>{label}</span>
      {p.stay_cancelled && p.status === "completed" && (
        <span className="block text-xs text-gray-600 mt-1">Stay cancelled, not refunded</span>
      )}
    </>
  );
}

function PaidOn({ p }: { p: HotelPayment }) {
  if (p.date_exact) return <>{day(p.date)}</>;
  return <span title="The exact payment date was not recorded">Recorded {day(p.date)}</span>;
}

function Money({ amount, currency }: { amount: number | null; currency: string }) {
  if (amount == null) return <span className="font-normal text-gray-600">Not recorded</span>;
  return <>{currency} {amount.toLocaleString("en-US")}</>;
}

function Stay({ p }: { p: HotelPayment }) {
  if (!p.check_in && !p.check_out) return <>Not recorded</>;
  return (
    <>
      <span className="whitespace-nowrap">{day(p.check_in)}</span> → <span className="whitespace-nowrap">{day(p.check_out)}</span>
    </>
  );
}

export function PaymentsTable({ payments, viaAbeiku }: { payments: HotelPayment[]; viaAbeiku: boolean }) {
  if (payments.length === 0) {
    return (
      <div className="p-8 text-center text-sm text-gray-500">
        No payments yet. Payments will appear here once guests start booking.
      </div>
    );
  }

  return (
    <>
      <ul className="xl:hidden divide-y divide-gray-100">
        {payments.map((p) => (
          <li key={p.id} className="p-4 text-sm">
            <div className="flex items-start justify-between gap-3">
              <span className="font-medium text-gray-900 min-w-0 break-words">{p.guest_name}</span>
              <span className="font-semibold text-gray-900 whitespace-nowrap">
                <Money amount={p.amount} currency={p.currency} />
              </span>
            </div>
            <div className="flex items-start justify-between gap-3 mt-1">
              <div className="text-gray-600">
                <div>{p.method} · <PaidOn p={p} /></div>
                <div>Stay: <Stay p={p} /></div>
                {p.via_abeiku && (
                  <div>
                    Fee <Money amount={p.via_abeiku.fee} currency={p.currency} /> · Payout: {p.via_abeiku.payout ?? "none"}
                  </div>
                )}
              </div>
              <div className="text-right shrink-0"><StatusBadge p={p} /></div>
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden xl:block overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-500 uppercase tracking-wider">
              <th className="px-4 py-3">Date paid</th>
              <th className="px-4 py-3">Guest</th>
              <th className="px-4 py-3">Stay</th>
              <th className="px-4 py-3 text-right">Amount</th>
              <th className="px-4 py-3">Method</th>
              <th className="px-4 py-3">Status</th>
              {viaAbeiku && <th className="px-4 py-3 text-right">Fee</th>}
              {viaAbeiku && <th className="px-4 py-3">Payout</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {payments.map((p) => (
              <tr key={p.id} className="hover:bg-gray-50/50 align-top">
                <td className="px-4 py-3 text-gray-600"><PaidOn p={p} /></td>
                <td className="px-4 py-3 font-medium text-gray-900">{p.guest_name}</td>
                <td className="px-4 py-3 text-gray-600"><Stay p={p} /></td>
                <td className="px-4 py-3 text-right font-medium text-gray-900 whitespace-nowrap">
                  <Money amount={p.amount} currency={p.currency} />
                </td>
                <td className="px-4 py-3 text-gray-600">{p.method}</td>
                <td className="px-4 py-3"><StatusBadge p={p} /></td>
                {viaAbeiku && (
                  <td className="px-4 py-3 text-right text-gray-600 whitespace-nowrap">
                    {p.via_abeiku ? <Money amount={p.via_abeiku.fee} currency={p.currency} /> : "None"}
                  </td>
                )}
                {viaAbeiku && (
                  <td className="px-4 py-3 text-gray-600">{p.via_abeiku ? p.via_abeiku.payout ?? "none" : "Paid to you"}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
