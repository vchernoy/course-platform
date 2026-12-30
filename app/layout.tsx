import { ClerkProvider } from "@clerk/nextjs";
import type { Metadata } from "next";
import "./globals.css";
import "katex/dist/katex.min.css";
import "@vchernoy/active-runtime/style.css";
import "@vchernoy/active-runtime/styles.css";
import "./styles.css";
import "./document-controls.css";
import { EN_NOTES_BOOT_SCRIPT, RU_NOTES_BOOT_SCRIPT } from "@/lib/ru-notes";
import { ANALYTICS_BOOT_SCRIPT, webAnalyticsEnabled } from "@/lib/web-analytics";
import { STYLE_BOOT_SCRIPT } from "@/lib/styles";
import { PLATFORM_NAME, PLATFORM_TAGLINE, PLATFORM_URL } from "@/lib/brand";

function siteUrl(): string | undefined {
  if (process.env.SITE_URL) return process.env.SITE_URL;
  return process.env.VERCEL_ENV === "production" ? PLATFORM_URL : undefined;
}

export const metadata: Metadata = {
  title: PLATFORM_NAME,
  description: PLATFORM_TAGLINE,
  applicationName: PLATFORM_NAME,
  // Absolute URLs for link previews: SITE_URL when set; in production the platform's address;
  // otherwise (local, previews) Next.js picks the deployment's own URL.
  ...(siteUrl() ? { metadataBase: new URL(siteUrl()!) } : {}),
  openGraph: { siteName: PLATFORM_NAME, type: "website" },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <ClerkProvider>
      {/* The boot scripts set data-active-style / data-ru-notes before React hydrates, so attributes may differ. */}
      <html lang="en" suppressHydrationWarning>
        <head>
          <script dangerouslySetInnerHTML={{ __html: STYLE_BOOT_SCRIPT + RU_NOTES_BOOT_SCRIPT + EN_NOTES_BOOT_SCRIPT }} />
          {webAnalyticsEnabled() ? (
            <>
              <script dangerouslySetInnerHTML={{ __html: ANALYTICS_BOOT_SCRIPT }} />
              <script defer src="/_vercel/insights/script.js" />
            </>
          ) : null}
        </head>
        <body className="min-h-screen bg-zinc-50 antialiased">{children}</body>
      </html>
    </ClerkProvider>
  );
}
