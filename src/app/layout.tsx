import type { Metadata } from "next";
import Link from "next/link";

import { WalletButton, WalletProvider } from "@/components/wallet";
import { LogoutButton } from "@/components/LogoutButton";
import "./globals.css";

export const metadata: Metadata = { title: "smol-safe", robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <WalletProvider>
          <header>
            <Link href="/">smol-safe</Link>
            <div className="row">
              <WalletButton />
              <LogoutButton />
            </div>
          </header>
          <main>{children}</main>
        </WalletProvider>
      </body>
    </html>
  );
}
