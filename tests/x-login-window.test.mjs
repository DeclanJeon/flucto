import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loginToX, XLoginError } from '../dist-electron/main/search/xLoginWindow.js';
import { hasXAuthCookie, parseNetscapeCookies } from '../dist-electron/main/search/xSession.js';

// The dedicated login window owns its browser context: cookies are read from
// that context (never from the user's profile), then written as 0600 cookies.txt.

const authCookie = (expires) => ({
  name: 'auth_token',
  value: 'value',
  domain: '.x.com',
  path: '/',
  expires,
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
});

const fakeContext = ({ cookieSets, onClose }) => {
  let call = 0;
  return {
    cookies: async () => {
      const set = cookieSets[Math.min(call, cookieSets.length - 1)];
      call += 1;
      return set;
    },
    newPage: async () => ({ goto: async () => ({}) }),
    close: async () => { onClose?.(); },
  };
};

test('the login window stores the detected session as a private cookies file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-x-login-'));
  const cookiesPath = path.join(dir, 'x-session.cookies.txt');
  let closed = false;
  const result = await loginToX(path.join(dir, 'profile'), cookiesPath, {
    launchContext: async () => fakeContext({ cookieSets: [[], [{ ...authCookie(1893456000), name: 'ct0' }], [authCookie(1893456000)]], onClose: () => { closed = true; } }),
    pollIntervalMs: 1,
    timeoutMs: 5_000,
  });

  assert.equal(closed, true, 'the login window must always close');
  assert.equal(result.cookieCount, 1);
  assert.equal(result.authExpiresAt, new Date(1893456000 * 1000).toISOString());
  const text = fs.readFileSync(cookiesPath, 'utf8');
  assert.match(text, /^# Netscape HTTP Cookie File/);
  assert.equal(hasXAuthCookie(parseNetscapeCookies(text)), true);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(cookiesPath).mode & 0o777, 0o600);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the login window fails clearly when no session is completed in time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-x-login-timeout-'));
  const started = Date.now();
  let clock = started;
  await assert.rejects(
    loginToX(path.join(dir, 'profile'), path.join(dir, 'cookies.txt'), {
      launchContext: async () => fakeContext({ cookieSets: [[]] }),
      now: () => (clock += 50),
      pollIntervalMs: 1,
      timeoutMs: 100,
    }),
    (error) => {
      assert.ok(error instanceof XLoginError);
      assert.match(error.message, /before a session was detected/);
      return true;
    },
  );
  assert.equal(fs.existsSync(path.join(dir, 'cookies.txt')), false, 'a failed login must not leave a cookies file');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('missing inputs are rejected before any browser starts', async () => {
  await assert.rejects(loginToX('', '/tmp/x.txt', { launchContext: async () => { throw new Error('must not launch'); } }), XLoginError);
});
