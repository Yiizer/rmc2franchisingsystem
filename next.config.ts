import type { NextConfig } from "next";
// The private proposal templates (resources/private, not in git) are bundled into the API function only
// (never public/); CLI deploys upload them from this PC via .vercelignore.
// Attached proposal PDFs are inspected in a worker thread (lib/operations/attached-pdf-worker.mjs). Turbopack replaces the worker's
// path with a bundled worker chunk (pdf-lib inside it), so the file itself is not read in production; pdf.js is external, and its
// legacy build and fake-worker module are traced in explicitly (they are loaded with import()). The TEST deploy is the check.
const attachedPdfWorker=['./lib/operations/attached-pdf-worker.mjs','./node_modules/pdfjs-dist/legacy/build/pdf.mjs','./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'];
// Security headers on every response (security review 2026-11-13; non-searchable + full CSP added 2026-12-17).
// Full nonce-based Content-Security-Policy for HTML pages is set per request in proxy.ts; API routes keep
// frame-ancestors 'self' here so inline PDF attachments open inside the app's own <iframe> without conflicting CSP headers.
const securityHeaders=[
  {key:'X-Robots-Tag',value:'noindex, nofollow, noarchive, nosnippet'},
  {key:'X-Frame-Options',value:'SAMEORIGIN'},
  {key:'X-Content-Type-Options',value:'nosniff'},
  {key:'Referrer-Policy',value:'strict-origin-when-cross-origin'},
  {key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=(), payment=()'},
  {key:'Strict-Transport-Security',value:'max-age=63072000; includeSubDomains'},
];
const apiCspHeaders=[
  {key:'Content-Security-Policy',value:"frame-ancestors 'self'"},
];
const config:NextConfig={async headers(){return [{source:'/:path*',headers:securityHeaders},{source:'/api/:path*',headers:apiCspHeaders}];},images:{unoptimized:true},devIndicators:false,serverExternalPackages:['exceljs','pizzip','playwright-core','imapflow','mailparser','web-push','pdfjs-dist'],outputFileTracingIncludes:{'/api/operations/[[...path]]':['./resources/private/**/*',...attachedPdfWorker]},outputFileTracingExcludes:{'/*':['./.data/**/*','./test-results/**/*']}};
if(process.env.VERCEL)console.log('[rmc2] build env present:',['RMC2_DB','RMC2_DATABASE_URL','RMC2_STORAGE','RMC2_SUPABASE_SECRET_KEY'].map(name=>name+'='+Boolean(process.env[name])).join(' '));
export default config;
