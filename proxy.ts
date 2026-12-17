import { NextRequest, NextResponse } from 'next/server';

/** Allowed private-storage origin for direct large-file uploads and 60-second signed redirects (> 4 MB). */
function storageOrigin(): string {
  const raw = (process.env.RMC2_SUPABASE_URL || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
      return url.origin;
    }
  } catch { /* ignore invalid URL; storage layer validates it separately */ }
  return '';
}

function buildCsp(nonce: string, isDev: boolean, isHttps: boolean): string {
  const storage = storageOrigin();
  const extraOrigin = storage ? ' ' + storage : '';
  const directives = [
    "default-src 'self'",
    // Allow only same-origin JS bundles and server-nonced inline scripts (no unsafe-inline, no external script origins);
    // wasm-unsafe-eval supports pdf.js image decoders without allowing JS eval.
    `script-src 'self' 'nonce-${nonce}' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ''}`,
    "script-src-attr 'none'",
    // React inline styles, toast/chart libraries and docx-preview require inline styles; external stylesheets stay blocked.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' blob: data:${extraOrigin}`,
    "font-src 'self' data: blob:",
    `connect-src 'self'${extraOrigin}`,
    `frame-src 'self' blob:${extraOrigin}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Same-origin framing is required for in-app PDF attachment iframes; external sites cannot frame the app.
    "frame-ancestors 'self'",
  ];
  if (isHttps) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

export function proxy(request: NextRequest) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const nonce = Buffer.from(bytes).toString('base64');
  const isDev = process.env.NODE_ENV === 'development';
  const proto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  const isHttps = proto === 'https' || request.nextUrl.protocol === 'https:';
  const csp = buildCsp(nonce, isDev, isHttps);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      // Apply nonce CSP to HTML/page routes; API routes and static files keep their own headers in next.config.ts.
      source: '/((?!api|_next/static|_next/image|favicon\\.ico|robots\\.txt|manifest\\.webmanifest|sw\\.js|.*\\.(?:png|jpg|jpeg|svg|ico|woff2)$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
