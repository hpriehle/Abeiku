"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { managerAllowed } from "@/lib/admin/roles";

const tabs = [
  { href: "/admin/communication/inbox", label: "Inbox" },
  { href: "/admin/communication/report", label: "Report" },
  { href: "/admin/communication/whatsapp", label: "WhatsApp Templates" },
  { href: "/admin/communication/templates", label: "Bot Messages" },
];

export function CommunicationTabs({
  children,
  manager = false,
  botScreens,
}: {
  children: React.ReactNode;
  manager?: boolean;
  /** Bot Messages: only for a hotel with the WhatsApp booking bot on. */
  botScreens: boolean;
}) {
  const pathname = usePathname();

  return (
    <div className="admin-page">
      <h1 className="admin-h1 mb-6">
        Communication
      </h1>

      {/* Horizontal tab bar */}
      <div className="border-b border-gray-200 mb-6">
        <nav className="flex gap-6">
          {/* A manager only gets the tabs their login can open (the server enforces it). */}
          {tabs.filter((tab) => (!manager || managerAllowed(tab.href)) && (botScreens || tab.href !== "/admin/communication/templates")).map((tab) => {
            const isActive =
              pathname === tab.href ||
              (tab.href === "/admin/communication/inbox" && pathname === "/admin/communication");

            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={`pb-3 text-sm font-medium transition-colors ${
                  isActive
                    ? "border-b-2 border-[#2D4A3E] text-[#2D4A3E]"
                    : "text-gray-500 hover:text-gray-700"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </nav>
      </div>

      {children}
    </div>
  );
}
