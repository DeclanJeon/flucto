/**
 * The renderer's Content-Security-Policy in one place: vite.config.ts injects PROD_CSP as the
 * meta CSP of the built index.html and src/main/index.ts sends DEV_CSP for the dev server, so
 * both must allow the same media scheme the timeline viewer plays from.
 */

/** Only the main process's `flucto-media://` videos may play; no other media source is allowed. */
export const MEDIA_SRC_CSP = "media-src 'self' flucto-media:";

export const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "img-src 'self' data: https:",
  MEDIA_SRC_CSP,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://api.github.com",
].join('; ');

export const DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' http://localhost:5173",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data: https:",
  MEDIA_SRC_CSP,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' http://localhost:5173 ws://localhost:5173 https://api.github.com",
].join('; ');
