import { redirect } from "next/navigation";
import { getSession } from "@/lib/admin/auth";
import { loadAdminFeatures } from "@/lib/admin/features";
import { MANAGER_ROLE } from "@/lib/admin/roles";
import { CommunicationTabs } from "./CommunicationTabs";

// L3: the WhatsApp inbox only for hotels with WhatsApp connected (or exempt); others go to the dashboard.
export default async function CommunicationLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  if (!session) redirect("/admin/login");
  if (!(await loadAdminFeatures(session)).communication) redirect("/admin/dashboard");
  return <CommunicationTabs manager={session.role === MANAGER_ROLE}>{children}</CommunicationTabs>;
}
