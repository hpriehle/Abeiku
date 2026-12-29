import { Cormorant_Garamond, Inter } from "next/font/google";
import { getHotelBySlug } from "@/lib/db";
import { CurrencyProvider } from "../components/CurrencyContext";
import "./widget.css";

const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
  variable: "--font-cormorant",
  display: "swap",
});

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

export const metadata = {
  robots: "noindex, nofollow",
};

export default async function WidgetLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ hotelSlug: string }>;
}) {
  const hotel = await getHotelBySlug((await params).hotelSlug);
  return (
    <div className={`${cormorant.variable} ${inter.variable}`}>
      <CurrencyProvider baseCurrency={hotel?.currency as "USD" | "GHS" | undefined}>{children}</CurrencyProvider>
    </div>
  );
}
