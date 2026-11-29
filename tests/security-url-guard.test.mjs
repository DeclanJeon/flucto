import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSafeHttpUrl,
  hostMatches,
  urlPatternMatches,
  isPrivateOrReservedIp,
  assertPublicHttpUrl,
  fetchWithSafeRedirects,
} from '../dist-electron/main/security/urlGuard.js';
import { createPlatformRegistry } from '../dist-electron/main/platforms/index.js';
import { getCommonYtDlpArgs, getRefererForUrl } from '../dist-electron/main/media/ytDlp.js';

test('assertSafeHttpUrl rejects non-http schemes, leading dashes, and control chars', () => {
  assert.equal(assertSafeHttpUrl('https://youtube.com/watch?v=1'), 'https://youtube.com/watch?v=1');
  assert.throws(() => assertSafeHttpUrl('--exec=echo pwned'));
  assert.throws(() => assertSafeHttpUrl('file:///etc/passwd'));
  assert.throws(() => assertSafeHttpUrl('javascript:alert(1)'));
  assert.throws(() => assertSafeHttpUrl('https://example.com/\r\nX-Test: 1'));
  assert.throws(() => assertSafeHttpUrl('http://example.com', 'URL', { httpsOnly: true }));
});

test('hostMatches and urlPatternMatches prevent substring spoofing while preserving VK path scopes', () => {
  assert.equal(hostMatches('https://dropbox.com/file', ['x.com', 'twitter.com']), false);
  assert.equal(hostMatches('https://netflix.com/watch/1', ['x.com']), false);
  assert.equal(hostMatches('https://sub.x.com/user/status/1', ['x.com']), true);
  assert.equal(hostMatches('https://attacker.example/?youtube.com', ['youtube.com']), false);

  assert.equal(urlPatternMatches('https://vk.com/video-12345_67890', 'vk.com/video'), true);
  assert.equal(urlPatternMatches('https://vk.com/clip-12345_67890', 'vk.com/clip'), true);
  assert.equal(urlPatternMatches('https://vk.com/feed', 'vk.com/video'), false);
  assert.equal(urlPatternMatches('https://evil.example/vk.com/video-1_2', 'vk.com/video'), false);

  const registry = createPlatformRegistry();
  assert.equal(registry.resolve('https://dropbox.com/s/abc')?.id, 'generic');
  assert.equal(registry.resolve('https://attacker.example/?youtube.com')?.id, 'generic');
  assert.equal(registry.resolve('https://vk.com/video-123_456')?.id, 'vkvideo');
  assert.equal(getRefererForUrl('https://netflix.com/title/1'), null);
  assert.deepEqual(getCommonYtDlpArgs('https://dropbox.com/s/abc'), []);
});

test('isPrivateOrReservedIp and assertPublicHttpUrl block private IPv4, IPv6, and IPv4-mapped IPv6', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '172.16.0.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::127.0.0.1', '::7f00:1', '::ffff:0:127.0.0.1', '::ffff:0:7f00:1', '64:ff9b::127.0.0.1', '64:ff9b::7f00:1']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `expected private: ${ip}`);
  }
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'), false);

  await assert.rejects(() => assertPublicHttpUrl('http://localhost:8080/a'));
  await assert.rejects(() => assertPublicHttpUrl('http://[::ffff:127.0.0.1]/a'));
  await assert.rejects(() => assertPublicHttpUrl('https://rebind.example/a', {
    dnsLookup: async () => [{ address: '169.254.169.254', family: 4 }],
  }));
});

test('fetchWithSafeRedirects rejects redirects to private/metadata hosts', async () => {
  const dnsLookup = async (host) => host === 'public.example'
    ? [{ address: '93.184.216.34', family: 4 }]
    : [{ address: '169.254.169.254', family: 4 }];
  const fetchImpl = async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
  await assert.rejects(() => fetchWithSafeRedirects('https://public.example/img.jpg', { dnsLookup, fetchImpl }));
});
