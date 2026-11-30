import fs from 'node:fs';

// X search needs a logged-in session. Flucto only accepts an explicit Netscape
// cookies.txt export: the file stays where the user put it, only the path is
// stored, and the cookie values never reach logs, IPC payloads or search JSON.

export interface XSessionCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

const X_COOKIE_DOMAIN = /(?:^|\.)(?:x\.com|twitter\.com)$/i;

const parseExpiry = (raw: string): number => {
  const value = Number(raw);
  if (!Number.isFinite(value) || value === 0) return -1; // session cookie
  return Math.trunc(value);
};

/** Parses a Netscape cookies.txt export into X-scoped cookies. */
export const parseNetscapeCookies = (text: string): XSessionCookie[] => {
  const cookies: XSessionCookie[] = [];
  const seen = new Set<string>();
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }
    const fields = line.split('\t');
    if (fields.length < 7) continue;
    const [domainRaw, , cookiePath, secureRaw, expiresRaw, name, ...valueParts] = fields;
    const value = valueParts.join('\t');
    if (!domainRaw || !name || !value) continue;
    const domain = domainRaw.replace(/^\./, '');
    if (!X_COOKIE_DOMAIN.test(`.${domain}`)) continue;
    const key = `${domain}\u0000${name}\u0000${cookiePath}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cookies.push({
      name,
      value,
      domain: `.${domain}`,
      path: cookiePath || '/',
      expires: parseExpiry(expiresRaw ?? '0'),
      httpOnly,
      secure: (secureRaw ?? '').toUpperCase() === 'TRUE',
      sameSite: 'Lax',
    });
  }
  return cookies;
};

export const readXSessionCookies = (cookiesPath: string): XSessionCookie[] => {
  const text = fs.readFileSync(cookiesPath, 'utf8');
  return parseNetscapeCookies(text);
};

/** A logged-in X session always carries auth_token (and usually ct0/CSRF). */
export const hasXAuthCookie = (cookies: XSessionCookie[], now = Date.now()): boolean =>
  cookies.some((cookie) =>
    cookie.name === 'auth_token'
    && cookie.value.length > 0
    && (cookie.expires < 0 || cookie.expires * 1000 > now));

export interface XSessionSummary {
  cookieCount: number;
  authCookie: boolean;
  expired: number;
  sessionCookies: number;
}

/** Non-secret session facts for diagnostics (counts only, never values). */
export const summarizeXSession = (cookies: XSessionCookie[], now = Date.now()): XSessionSummary => ({
  cookieCount: cookies.length,
  authCookie: hasXAuthCookie(cookies, now),
  expired: cookies.filter((cookie) => cookie.expires > 0 && cookie.expires * 1000 <= now).length,
  sessionCookies: cookies.filter((cookie) => cookie.expires < 0).length,
});

export const xCookieSummary = (cookies: XSessionCookie[]): string =>
  hasXAuthCookie(cookies) ? 'X session cookies loaded' : 'X session cookies have no valid auth_token';
