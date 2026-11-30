import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  hasXAuthCookie,
  parseNetscapeCookies,
  readXSessionCookies,
  summarizeXSession,
} from '../dist-electron/main/search/xSession.js';
import { searchXNative, xVideosFromCards } from '../dist-electron/main/search/xNative.js';
import { clearXProbeCache, searchX } from '../dist-electron/main/search/xSearch.js';

// Session handling: a cookies.txt export is parsed into X-scoped cookies, the
// native page layer is injected, and nothing here touches a real browser.

const COOKIE_FILE = [
  '# Netscape HTTP Cookie File',
  '#HttpOnly_.x.com\tTRUE\t/\tTRUE\t1893456000\tauth_token\tsecret-auth-token',
  '.x.com\tTRUE\t/\tTRUE\t1893456000\tct0\tcsrf-token',
  '.x.com\tTRUE\t/\tTRUE\t0\tguest_id\tv1%3A123',
  '.example.com\tTRUE\t/\tFALSE\t0\tunrelated\tnope',
].join('\n');

const card = (id, handle, text, hasVideo = true) => ({
  href: `https://x.com/${handle}/status/${id}`,
  text,
  hasVideo,
  thumb: `https://pbs.twimg.com/media/${id}.jpg`,
  duration: 42,
});

test('Netscape cookies are filtered to X hosts and keep HttpOnly/session flags', () => {
  const cookies = parseNetscapeCookies(COOKIE_FILE);
  assert.deepEqual(cookies.map((cookie) => cookie.name), ['auth_token', 'ct0', 'guest_id']);
  assert.equal(cookies[0].httpOnly, true);
  assert.equal(cookies[0].domain, '.x.com');
  assert.equal(cookies[2].expires, -1, 'expiry 0 means a session cookie');
  assert.equal(hasXAuthCookie(cookies), true);
});

test('expired or missing auth_token does not count as a usable X session', () => {
  const expired = parseNetscapeCookies('.x.com\tTRUE\t/\tTRUE\t1000\tauth_token\told');
  assert.equal(hasXAuthCookie(expired, Date.parse('2026-01-01T00:00:00Z')), false);
  assert.equal(hasXAuthCookie(parseNetscapeCookies('.x.com\tTRUE\t/\tTRUE\t0\tct0\tcsrf')), false);
});

test('cookies.txt is read from disk without copying or rewriting it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-x-cookies-'));
  const file = path.join(dir, 'cookies.txt');
  fs.writeFileSync(file, COOKIE_FILE);
  const cookies = readXSessionCookies(file);
  assert.equal(cookies.length, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), COOKIE_FILE);
});

test('session search maps video cards to canonical status URLs and drops image posts', () => {
  const videos = xVideosFromCards([
    card('101', 'nature', 'Quoll at night'),
    card('102', 'photos', 'Photo thread', false),
    card('101', 'nature', 'duplicate'),
    card('103', 'wild', ''),
  ], 10);
  assert.deepEqual(videos.map((video) => video.id), ['101', '103']);
  assert.equal(videos[0].originalUrl, 'https://x.com/nature/status/101');
  assert.equal(videos[0].uploader, '@nature');
  assert.equal(videos[1].title, 'Post by @wild');
});

test('session search runs the native page and reports login walls distinctly', async () => {
  const cookies = parseNetscapeCookies(COOKIE_FILE);
  const seen = [];
  const videos = await searchXNative('quoll', 5, cookies, {
    runPage: async (url, passed) => {
      seen.push(url);
      assert.equal(passed.length, 3);
      return { pageUrl: url, state: 'results', cards: [card('201', 'nature', 'clip')] };
    },
  });
  assert.equal(seen.length, 1);
  assert.match(seen[0], /x\.com\/search\?q=quoll&.*f=video|f=video/);
  assert.deepEqual(videos.map((video) => video.id), ['201']);

  await assert.rejects(
    searchXNative('quoll', 5, cookies, {
      runPage: async () => ({ pageUrl: 'https://x.com/i/flow/login', state: 'login-wall', cards: [] }),
    }),
    /logged out or expired/,
  );
});

test('session search treats an explicit no-results page as empty, not as an error', async () => {
  const videos = await searchXNative('nothing', 5, parseNetscapeCookies(COOKIE_FILE), {
    runPage: async () => ({ pageUrl: 'https://x.com/search', state: 'none', cards: [] }),
  });
  assert.deepEqual(videos, []);
});

test('X search prefers the opt-in session and reports native-auth', async () => {
  clearXProbeCache();
  const result = await searchX('quoll', 5, {
    xCookies: parseNetscapeCookies(COOKIE_FILE),
    xRunPage: async () => ({ pageUrl: 'https://x.com/search', state: 'results', cards: [card('301', 'nature', 'clip')] }),
    runPage: async () => {
      throw new Error('index must not run when the session search succeeds');
    },
    probe: async () => {
      throw new Error('probe must not run when the session search succeeds');
    },
  });
  assert.equal(result.method, 'native-auth');
  assert.equal(result.session, 'user-cookies');
  assert.deepEqual(result.videos.map((video) => video.id), ['301']);
  assert.equal(result.nativeError, undefined);
});

test('X search falls back to the verified index when the session is expired', async () => {
  clearXProbeCache();
  const result = await searchX('quoll', 5, {
    xCookies: parseNetscapeCookies(COOKIE_FILE),
    xRunPage: async () => ({ pageUrl: 'https://x.com/i/flow/login', state: 'login-wall', cards: [] }),
    runPage: async () => ({
      pageUrl: 'https://index.example/',
      state: 'results',
      servedPage: true,
      candidates: [{
        href: 'https://x.com/nature/status/401',
        title: 'Quoll clip',
        cardText: 'Quoll clip',
        thumb: '',
        hasVideo: true,
      }],
    }),
    probe: async () => ({
      status: 'video',
      info: { id: '401', title: 'Quoll clip', thumbnail: '', duration: 12, uploader: 'nature' },
    }),
  });
  assert.equal(result.method, 'web-index');
  assert.deepEqual(result.videos.map((video) => video.id), ['401']);
  assert.match(result.nativeError, /X session search failed/);
  assert.match(result.nativeError, /1 carried video/);
});

test('an unreadable cookies file is reported even when the index fallback fails too', async () => {
  clearXProbeCache();
  await assert.rejects(
    searchX('quoll', 5, {
      xCookiesPath: path.join(os.tmpdir(), 'flucto-missing-x-cookies.txt'),
      runPage: async () => ({
        pageUrl: 'https://index.example/',
        state: 'challenge',
        servedPage: false,
        candidates: [],
      }),
      probe: async () => ({ status: 'no-video', reason: null }),
    }),
    (error) => {
      assert.match(error.nativeError, /Could not read the X cookies file/);
      return true;
    },
  );
});

test('session diagnostics report counts only, never cookie values', () => {
  const cookies = parseNetscapeCookies(COOKIE_FILE);
  const summary = summarizeXSession(cookies);
  assert.deepEqual(summary, { cookieCount: 3, authCookie: true, expired: 0, sessionCookies: 1 });
  assert.ok(!JSON.stringify(summary).includes('secret-auth-token'));
});

test('X login walls cover the onboarding redirect X actually serves', async () => {
  const { isXLoginWallUrl } = await import('../dist-electron/main/search/xNative.js');
  // Captured live from a logged-out browser profile.
  assert.equal(isXLoginWallUrl('https://x.com/i/jf/onboarding/web?redirect_after_login=%2Fsearch%3Ff%3Dvideo%26q%3Dcoffee&mode=login'), true);
  assert.equal(isXLoginWallUrl('https://x.com/i/flow/login?redirect_after_login=%2Fhome'), true);
  assert.equal(isXLoginWallUrl('https://x.com/login'), true);
  assert.equal(isXLoginWallUrl('https://x.com/search?q=coffee&f=video'), false);
  assert.equal(isXLoginWallUrl('https://x.com/i/status/123'), false);
  assert.equal(isXLoginWallUrl('not a url'), false);
});

test('X clip length uses the longest time label, not the player position', async () => {
  const { xDurationSeconds } = await import('../dist-electron/main/search/xNative.js');
  // Captured live from x.com/search: the player label reads "0:01 / 0:20".
  assert.equal(xDurationSeconds('0:01 / 0:20'), 20);
  assert.equal(xDurationSeconds('12:34'), 754);
  assert.equal(xDurationSeconds('1:02:03'), 3723);
  assert.equal(xDurationSeconds('no time here'), 0);
  assert.equal(xDurationSeconds(''), 0);
});

test('X cookies round-trip through the Netscape writer', async () => {
  const { serializeNetscapeCookies } = await import('../dist-electron/main/search/xSession.js');
  const original = parseNetscapeCookies(COOKIE_FILE);
  const text = serializeNetscapeCookies(original);
  assert.match(text, /^# Netscape HTTP Cookie File/);
  assert.match(text, /#HttpOnly_\.x\.com\tTRUE\t\/\tTRUE\t1893456000\tauth_token\t/);
  const reparsed = parseNetscapeCookies(text);
  assert.deepEqual(reparsed.map((cookie) => cookie.name), original.map((cookie) => cookie.name));
  assert.equal(reparsed[0].httpOnly, true);
  assert.equal(reparsed[2].expires, -1);
});

test('X session status reports expiry without exposing values', async () => {
  const { xSessionStatus } = await import('../dist-electron/main/search/xSession.js');
  const cookies = parseNetscapeCookies(COOKIE_FILE);

  const live = xSessionStatus(cookies, Date.parse('2026-06-01T00:00:00Z'));
  assert.equal(live.cookieCount, 3);
  assert.equal(live.authCookie, true);
  assert.equal(live.authExpiresAt, new Date(1893456000 * 1000).toISOString());
  assert.equal(live.expired, false);
  assert.equal(JSON.stringify(live).includes('secret-auth-token'), false);

  const stale = xSessionStatus(cookies, Date.parse('2030-01-01T00:00:00Z'));
  assert.equal(stale.authCookie, false);
  assert.equal(stale.expired, true);

  const noAuth = xSessionStatus(cookies.filter((cookie) => cookie.name !== 'auth_token'));
  assert.equal(noAuth.authCookie, false);
  assert.equal(noAuth.authExpiresAt, null);
  assert.equal(noAuth.expired, false);
});
