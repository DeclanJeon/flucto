import { app, dialog, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import type { XSessionInfo, XSessionSettings } from '../../shared/types.js';
import { handleTrustedIpc } from '../security/ipcGuard.js';
import { getStoredXSession, setStoredXSession, settingsStore } from '../store.js';
import { loginToX } from './xLoginWindow.js';
import { readXSessionCookies, xSessionStatus } from './xSession.js';

// Desktop X session settings. The renderer can only reference a cookies.txt
// file that was chosen through the native picker (or the already-stored path);
// arbitrary paths from the renderer are rejected. Cookie values never cross IPC.

let pickedXCookiesPath: string | null = null;

/** Cookies path for X keyword search, only when the user opted in. */
export const getXSearchCookiesPath = (): string | undefined => {
  const settings = getStoredXSession();
  if (!settings.useForSearch || !settings.cookiesPath) return undefined;
  return settings.cookiesPath;
};

/** Cookies path for X downloads, only when the user opted in. */
export const getXDownloadCookiesPath = (): string | undefined => {
  const settings = getStoredXSession();
  if (!settings.useForDownload || !settings.cookiesPath) return undefined;
  return settings.cookiesPath;
};

/**
 * X API v2 bearer token: a value saved through IPC (OS-encrypted) or the
 * environment. The token itself is never returned to the renderer.
 */
export const getXApiToken = (): string | undefined => {
  const envToken = process.env.FLUCTO_X_API_TOKEN?.trim();
  if (envToken) return envToken;
  const stored = settingsStore.get('xApiTokenCipher');
  if (!stored) return undefined;
  try {
    if (!safeStorage.isEncryptionAvailable()) return undefined;
    const token = safeStorage.decryptString(Buffer.from(stored, 'base64')).trim();
    return token || undefined;
  } catch {
    return undefined;
  }
};

handleTrustedIpc('get-x-api-status', (): { configured: boolean; source: 'stored' | 'env' | null } => {
  if (process.env.FLUCTO_X_API_TOKEN?.trim()) return { configured: true, source: 'env' };
  return { configured: Boolean(getXApiToken()), source: getXApiToken() ? 'stored' : null };
});

handleTrustedIpc('set-x-api-token', (_event, token: unknown): { configured: boolean } => {
  const raw = typeof token === 'string' ? token.trim() : '';
  if (!raw) {
    settingsStore.delete('xApiTokenCipher');
    return { configured: Boolean(getXApiToken()) };
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('This system cannot encrypt the X API token; set FLUCTO_X_API_TOKEN instead.');
  }
  // Refuse obviously wrong values early; the real check happens on first search.
  if (!/^[A-Za-z0-9%_-]{20,}$/.test(raw)) throw new Error('That does not look like an X API bearer token.');
  settingsStore.set('xApiTokenCipher', safeStorage.encryptString(raw).toString('base64'));
  return { configured: true };
});

handleTrustedIpc('get-x-session', (): XSessionSettings => getStoredXSession());

/**
 * Login state for the session row: file presence, cookie count and expiry.
 * Reads the file but never returns a cookie name or value.
 */
handleTrustedIpc('get-x-session-info', (): XSessionInfo => {
  const settings = getStoredXSession();
  const empty = { cookieCount: 0, authCookie: false, authExpiresAt: null, expired: false };
  if (!settings.cookiesPath) return { cookiesPath: null, exists: false, ...empty };
  const cookiesPath = settings.cookiesPath;
  if (!fs.existsSync(cookiesPath)) return { cookiesPath, exists: false, ...empty };
  try {
    return { cookiesPath, exists: true, ...xSessionStatus(readXSessionCookies(cookiesPath)) };
  } catch {
    // An unreadable file behaves like an expired session: ask for a new login.
    return { cookiesPath, exists: true, ...empty, expired: true };
  }
});

/** Dedicated Flucto login window: isolated profile, cookies read from our own context. */
handleTrustedIpc('open-x-login', async (): Promise<{ cookieCount: number; authExpiresAt: string | null }> => {
  const profileDir = path.join(app.getPath('userData'), 'x-login-profile');
  const cookiesPath = path.join(app.getPath('userData'), 'x-session.cookies.txt');
  const result = await loginToX(profileDir, cookiesPath);
  const current = getStoredXSession();
  setStoredXSession({ ...current, cookiesPath: result.cookiesPath, useForSearch: true });
  return { cookieCount: result.cookieCount, authExpiresAt: result.authExpiresAt };
});

handleTrustedIpc('clear-x-session', (): XSessionSettings => {
  const current = getStoredXSession();
  if (current.cookiesPath) fs.rmSync(current.cookiesPath, { force: true });
  const next: XSessionSettings = { cookiesPath: null, useForSearch: false, useForDownload: false };
  setStoredXSession(next);
  return next;
});

handleTrustedIpc('pick-x-cookies-file', async (): Promise<string | null> => {
  const result = await dialog.showOpenDialog({
    title: 'Select X cookies.txt',
    properties: ['openFile'],
    filters: [{ name: 'Cookies file', extensions: ['txt'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  pickedXCookiesPath = path.resolve(result.filePaths[0]);
  return pickedXCookiesPath;
});

handleTrustedIpc('set-x-session', (_event, settings: unknown): XSessionSettings => {
  if (!settings || typeof settings !== 'object') throw new Error('Invalid X session settings.');
  const candidate = settings as Partial<XSessionSettings>;
  if (typeof candidate.useForSearch !== 'boolean' || typeof candidate.useForDownload !== 'boolean') {
    throw new Error('Invalid X session settings.');
  }
  const current = getStoredXSession();
  const allowed = new Set<string>();
  if (pickedXCookiesPath) allowed.add(path.resolve(pickedXCookiesPath));
  if (current.cookiesPath) allowed.add(path.resolve(current.cookiesPath));

  let nextPath: string | null = current.cookiesPath;
  if (candidate.cookiesPath === null) {
    nextPath = null;
  } else if (typeof candidate.cookiesPath === 'string') {
    const resolved = path.resolve(candidate.cookiesPath);
    if (!allowed.has(resolved)) throw new Error('Choose the X cookies file through the file picker.');
    nextPath = resolved;
  }

  const next: XSessionSettings = {
    cookiesPath: nextPath,
    useForSearch: candidate.useForSearch,
    useForDownload: candidate.useForDownload,
  };
  setStoredXSession(next);
  return next;
});
