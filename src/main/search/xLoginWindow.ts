import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { serializeNetscapeCookies, type XSessionCookie } from './xSession.js';

// Dedicated X login window. Flucto owns the browser profile and reads cookies
// from the context it launched, so the user's main browser (and its keychain)
// is never touched and no manual cookies.txt export is needed.
//
// The cookies file lives next to the app's user data with 0600 permissions;
// only its path is stored in settings.

const LOGIN_URL = 'https://x.com/login';
const POLL_INTERVAL_MS = 1_500;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

export interface XLoginCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None' | 'lax' | 'strict' | 'none' | 'unspecified';
}

export interface XLoginPage {
  goto(url: string, options?: { waitUntil?: 'domcontentloaded'; timeout?: number }): Promise<unknown>;
}

export interface XLoginContext {
  cookies(url?: string): Promise<XLoginCookie[]>;
  newPage(): Promise<XLoginPage>;
  close(): Promise<void>;
}

export interface XLoginDeps {
  launchContext?: (profileDir: string) => Promise<XLoginContext>;
  now?: () => number;
  pollIntervalMs?: number;
  timeoutMs?: number;
  onStatus?: (message: string) => void;
}

export interface XLoginResult {
  cookiesPath: string;
  cookieCount: number;
  /** ISO timestamp of the auth cookie's expiry, when it has one. */
  authExpiresAt: string | null;
}

export class XLoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XLoginError';
  }
}

const defaultLaunch = (profileDir: string): Promise<XLoginContext> => chromium.launchPersistentContext(profileDir, {
  channel: 'chrome',
  headless: false,
  args: ['--no-first-run', '--no-default-browser-check'],
  viewport: { width: 1100, height: 820 },
}) as unknown as Promise<XLoginContext>;

const toSessionCookie = (cookie: XLoginCookie): XSessionCookie => ({
  name: cookie.name,
  value: cookie.value,
  domain: cookie.domain,
  path: cookie.path || '/',
  expires: typeof cookie.expires === 'number' ? cookie.expires : -1,
  httpOnly: Boolean(cookie.httpOnly),
  secure: Boolean(cookie.secure),
  sameSite: cookie.sameSite === 'Strict' || cookie.sameSite === 'strict'
    ? 'Strict'
    : cookie.sameSite === 'None' || cookie.sameSite === 'none' ? 'None' : 'Lax',
});

const isXHost = (domain: string): boolean => /(?:^|\.)(?:x\.com|twitter\.com)$/i.test(domain.replace(/^\./, ''));

/**
 * Opens the login window and waits for a real X session. Resolves once an
 * auth cookie appears, then writes a 0600 cookies.txt for the search and
 * download paths. Throws XLoginError on timeout or cancellation.
 */
export async function loginToX(
  profileDir: string,
  cookiesPath: string,
  deps: XLoginDeps = {},
): Promise<XLoginResult> {
  if (!profileDir || !cookiesPath) throw new XLoginError('The X login window needs a profile and output path.');
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });

  const launch = deps.launchContext ?? defaultLaunch;
  const now = deps.now ?? (() => Date.now());
  const pollIntervalMs = deps.pollIntervalMs ?? POLL_INTERVAL_MS;
  const deadline = now() + (deps.timeoutMs ?? LOGIN_TIMEOUT_MS);

  const context = await launch(profileDir);
  try {
    const page = await context.newPage();
    deps.onStatus?.('Complete the X login in the window that just opened.');
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });

    let sessionCookies: XSessionCookie[] = [];
    while (now() <= deadline) {
      const cookies = (await context.cookies('https://x.com')).filter((cookie) => isXHost(cookie.domain));
      const auth = cookies.find((cookie) => cookie.name === 'auth_token' && cookie.value.length > 0);
      if (auth) {
        sessionCookies = cookies.map(toSessionCookie);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }

    if (sessionCookies.length === 0) {
      throw new XLoginError('The X login window closed or timed out before a session was detected. Open it again and finish the login.');
    }

    fs.mkdirSync(path.dirname(cookiesPath), { recursive: true });
    fs.writeFileSync(cookiesPath, serializeNetscapeCookies(sessionCookies), { mode: 0o600 });
    const auth = sessionCookies.find((cookie) => cookie.name === 'auth_token');
    return {
      cookiesPath,
      cookieCount: sessionCookies.length,
      authExpiresAt: auth && auth.expires > 0 ? new Date(auth.expires * 1000).toISOString() : null,
    };
  } finally {
    await context.close().catch(() => {});
  }
}
