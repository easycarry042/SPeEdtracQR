/**
 * `next dev` runs its scripts through eval; without this no page in the dev
 * server responds to a click. Never sent by a build (NODE_ENV is production).
 */
const DEV_EVAL = process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : '';

/**
 * HTTP security headers sent on every response (next.config `headers()`).
 *
 * CSP is the missing piece from the old Laravel `SecurityHeaders` stack; the
 * rest already matched it. The policy assumes fonts and the Sienna toolbar
 * are served from this origin — they must not go back on a CDN, or the
 * browser will refuse them. The one outside script is Google reCAPTCHA, the
 * public form's bot check (lib/recaptcha.ts), which cannot be self-hosted.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${DEV_EVAL} https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://www.google.com/recaptcha/",
  "worker-src 'self' blob:",
  "media-src 'self' blob:",
  "frame-src 'self' https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "upgrade-insecure-requests",
].join('; ');

export const securityHeaders: Array<{ key: string; value: string }> = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'X-XSS-Protection', value: '0' },
  { key: 'Permissions-Policy', value: 'camera=(self), geolocation=(), microphone=()' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
];
