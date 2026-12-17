import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import localFont from 'next/font/local';
import './globals.css';
import './operations.css';
import './operations-tokens.css';
import './operations-skeleton.css';
import { themeScript } from './theme-script';

const plex = localFont({
  src: [
    { path: './fonts/IBMPlexSans-Regular.woff2', weight: '400', style: 'normal' },
    { path: './fonts/IBMPlexSans-Medium.woff2', weight: '500', style: 'normal' },
    { path: './fonts/IBMPlexSans-SemiBold.woff2', weight: '600', style: 'normal' },
    { path: './fonts/IBMPlexSans-Bold.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-plex',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'RMC2 | Rose Managed Care',
  description: 'Shared portal for inquiries, proposals, MOAs, approvals and client protection.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
      'max-snippet': 0,
      'max-image-preview': 'none',
      'max-video-preview': 0,
    },
  },
  icons: { icon: '/rmc2-logo.png', apple: '/apple-touch-icon.png' },
  // iPhone: installable from Safari (Add to Home Screen), which is required for phone notifications.
  appleWebApp: { capable: true, title: 'RMC2', statusBarStyle: 'default' },
};
export const viewport: Viewport = { themeColor: '#172e50' };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Per-request nonce from proxy.ts; reading headers() also ensures dynamic rendering so Next.js attaches the nonce to its scripts.
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  // The theme script sets data-theme on <html> before React loads, hence suppressHydrationWarning on that element only.
  return <html lang="en" className={plex.variable} suppressHydrationWarning><head><script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeScript }} /></head><body>{children}</body></html>;
}
