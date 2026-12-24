import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { brandingCss, resolveBranding } from "@/branding.config";
import { LogoutButton } from "@/components/LogoutButton";
import { WalletButton, WalletProvider } from "@/components/wallet";
import "./theme.css";
import "./globals.css";

// Branding comes from env at request time, so Coolify can change it without a rebuild.
export async function generateMetadata(): Promise<Metadata> {
  await connection();
  const b = resolveBranding();
  const icons = [
    ...(b.favicon ? [{ url: b.favicon }] : []),
    ...(b.icon ? [{ url: b.icon, type: "image/svg+xml" }] : []),
  ];
  const apple = b.appleIcon ? { apple: [{ url: b.appleIcon, sizes: "180x180", type: "image/png" }] } : {};
  return {
    title: b.appName,
    robots: { index: false, follow: false },
    ...(icons.length || b.appleIcon ? { icons: { ...(icons.length ? { icon: icons } : {}), ...apple } } : {}),
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const b = resolveBranding();
  const css = brandingCss(b);
  return (
    <html lang="en" data-scheme={b.scheme} data-brand="">
      <head>{css ? <style>{css}</style> : null}</head>
      <body>
        <WalletProvider>
          <header>
            <Link href="/" className="brand">
              {b.logo && <img src={b.logo} alt="" />}
              <span>{b.appName}</span>
              {b.envLabel && <span className="env-label">{b.envLabel}</span>}
            </Link>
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
