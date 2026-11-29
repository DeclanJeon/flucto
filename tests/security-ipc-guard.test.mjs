import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  assertTrustedIpcEvent,
  assertValidCodexBinaryPath,
  assertValidDownloadDirectory,
  assertValidDownloadSettings,
  assertValidFormatOverrides,
  assertValidTranscriptNetwork,
  encodeGitHubTokenStrict,
  isTrustedIpcSender,
  openSafeExternalUrl,
  registerTrustedMainWindow,
} from '../dist-electron/main/security/ipcGuard.js';

test('isTrustedIpcSender rejects localhost in packaged mode and non-mainFrame senders', () => {
  const mainFrame = { url: 'file:///app/dist/index.html' };
  const otherFrame = { url: 'file:///app/dist/index.html' };
  assert.equal(isTrustedIpcSender({ senderFrame: mainFrame }, { mainFrame, isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), true);
  assert.equal(isTrustedIpcSender({ senderFrame: otherFrame }, { mainFrame, isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), false);
  assert.equal(isTrustedIpcSender({ senderFrame: { url: 'http://localhost:5173/' } }, { isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), false);
  assert.equal(isTrustedIpcSender({ senderFrame: { url: 'http://localhost:5173/' } }, { isPackaged: false }), true);
  assert.equal(isTrustedIpcSender({ senderFrame: { url: 'file:///etc/evil.html' } }, { isPackaged: true, packagedHtmlUrl: 'file:///app/dist/index.html' }), false);
});

test('openSafeExternalUrl allows only http/https', async () => {
  const opened = [];
  assert.equal(await openSafeExternalUrl('https://github.com/DeclanJeon/flucto', async (u) => { opened.push(u); }), true);
  assert.equal(await openSafeExternalUrl('file:///etc/passwd', async (u) => { opened.push(u); }), false);
  assert.equal(await openSafeExternalUrl('ms-msdt:/id', async (u) => { opened.push(u); }), false);
  assert.deepEqual(opened, ['https://github.com/DeclanJeon/flucto']);
});

test('assertValidDownloadDirectory accepts existing directories and null, rejects files and missing paths', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-dl-dir-'));
  const file = path.join(dir, 'not-a-dir.exe');
  fs.writeFileSync(file, 'x');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(assertValidDownloadDirectory(null), null);
  assert.equal(assertValidDownloadDirectory(dir), path.resolve(dir));
  assert.throws(() => assertValidDownloadDirectory(file));
  assert.throws(() => assertValidDownloadDirectory(path.join(dir, 'missing')));
});

test('assertValidCodexBinaryPath enforces codex executable basename and real file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-codex-bin-'));
  const good = path.join(dir, 'codex');
  const bad = path.join(dir, 'bash');
  fs.writeFileSync(good, '');
  fs.writeFileSync(bad, '');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(assertValidCodexBinaryPath(''), '');
  assert.equal(assertValidCodexBinaryPath(good), path.resolve(good));
  assert.throws(() => assertValidCodexBinaryPath(bad));
  assert.throws(() => assertValidCodexBinaryPath('codex'));
});

test('assertValidTranscriptNetwork validates cookiesPath allowlist, proxy scheme, and impersonate chars', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-cookies-'));
  const cookieFile = path.join(dir, 'cookies.txt');
  fs.writeFileSync(cookieFile, '# Netscape');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(assertValidTranscriptNetwork({ cookiesPath: null, cookiesFromBrowser: null, proxy: null, impersonate: null }, new Set()), {
    cookiesPath: null, cookiesFromBrowser: null, proxy: null, impersonate: null,
  });
  assert.equal(assertValidTranscriptNetwork({ cookiesPath: cookieFile, proxy: 'socks5://127.0.0.1:1080', impersonate: 'chrome-120' }, new Set([path.resolve(cookieFile)]))?.cookiesPath, path.resolve(cookieFile));
  assert.throws(() => assertValidTranscriptNetwork({ cookiesPath: cookieFile }, new Set()));
  assert.throws(() => assertValidTranscriptNetwork({ proxy: 'file:///etc/passwd' }, new Set()));
  assert.throws(() => assertValidTranscriptNetwork({ impersonate: 'chrome; rm -rf /' }, new Set()));
});

test('assertValidDownloadSettings rejects malformed formatOverrides', () => {
  const current = { downloadsDirectory: null, qualityPreferences: { video: '1080p', audio: '320kbps' }, formatOverrides: { videoFormatId: null, audioFormatId: null }, notifyPerItemInBatch: false };
  assert.throws(() => assertValidDownloadSettings({ formatOverrides: { videoFormatId: '--exec=id', audioFormatId: null } }, current));
});

test('encodeGitHubTokenStrict fails closed when keychain encryption is unavailable but still allows clearing', () => {
  const noCrypto = { isEncryptionAvailable: () => false, encryptString: () => Buffer.from('') };
  assert.equal(encodeGitHubTokenStrict('', noCrypto), '');
  assert.equal(encodeGitHubTokenStrict('   ', noCrypto), '');
  assert.throws(() => encodeGitHubTokenStrict('ghp_secret', noCrypto), /encryption|keychain/i);
  const fakeCrypto = { isEncryptionAvailable: () => true, encryptString: (v) => Buffer.from(`enc:${v}`) };
  assert.equal(encodeGitHubTokenStrict('ghp_secret', fakeCrypto), Buffer.from('enc:ghp_secret').toString('base64'));
});

test('assertValidFormatOverrides rejects malicious format IDs and assertTrustedIpcEvent fails closed without live mainWindow', () => {
  assert.deepEqual(assertValidFormatOverrides({ videoFormatId: '137', audioFormatId: '140' }), { videoFormatId: '137', audioFormatId: '140' });
  assert.throws(() => assertValidFormatOverrides({ videoFormatId: '--exec=id', audioFormatId: null }));

  registerTrustedMainWindow(() => null, '/app/dist/index.html');
  assert.throws(() => assertTrustedIpcEvent({ senderFrame: { url: 'http://localhost:5173/' } }), /Untrusted IPC sender/);
});
