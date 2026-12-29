import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { loadPartnerAdminView } from "@/lib/db/partner-admin-view";
import { InfluencersClient } from "./InfluencersClient";

export const metadata: Metadata = { title: "Partners" };

export default async function AdminPartnersPage() {
  const session = await getSession();
  if (!session) redirect("/admin/login");

  return <InfluencersClient initial={await loadPartnerAdminView(session.hotelId)} />;
}
