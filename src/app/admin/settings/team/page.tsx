import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getSession } from "@/lib/admin/auth";
import { canManageTeam } from "@/lib/admin/roles";
import { TeamManager } from "./TeamManager";

export const metadata: Metadata = { title: "Team" };

export default async function TeamPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");
  if (!canManageTeam(session.role)) redirect("/admin");

  return (
    <div className="admin-page-narrow">
      <Link href="/admin/settings" className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700 mb-4">
        &larr; Back to Settings
      </Link>
      <h1 className="admin-h1">Team</h1>
      <p className="admin-subtitle mb-6">
        Give your manager their own login. They can read and answer guest messages and see the calendar and bookings. Nothing else.
      </p>
      <TeamManager />
    </div>
  );
}
