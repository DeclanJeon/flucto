import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildDownloadArgs, downloadImageUrls, runMediaDownload } from '../dist-electron/main/services/mediaDownload.js';
import { normalizeChannelTarget } from '../dist-electron/main/services/mediaInfo.js';
import { parseBatchFileContent } from '../dist-electron/main/services/batch.js';
import { downloadReleaseAsset } from '../dist-electron/main/services/releaseDownload.js';
import { labelShotFramesOpenai } from '../dist-electron/main/services/visionProvider.js';

const binaries = { ytDlpPath: '/usr/bin/yt-dlp', ffmpegPath: '/usr/bin/ffmpeg' };

test('buildDownloadArgs places -- before URL, omits --no-check-certificates, and rejects option injection', () => {
  const args = buildDownloadArgs({ url: 'https://example.com/v', format: 'mp4', outputDir: '/tmp/out' }, binaries);
  assert.equal(args.includes('--no-check-certificates'), false);
  assert.deepEqual(args.slice(-2), ['--', 'https://example.com/v']);
  assert.throws(() => buildDownloadArgs({ url: '--exec=id', format: 'mp4', outputDir: '/tmp/out' }, binaries));
});

test('normalizeChannelTarget rejects leading-dash handles and non-http targets', () => {
  assert.equal(normalizeChannelTarget('@blender'), 'https://www.youtube.com/@blender/videos');
  assert.throws(() => normalizeChannelTarget('--exec=id'));
  assert.throws(() => normalizeChannelTarget('-badhandle'));
  assert.throws(() => normalizeChannelTarget('file:///etc/passwd'));
});

test('parseBatchFileContent fails fast with line number on option injection or non-http lines', () => {
  assert.deepEqual(parseBatchFileContent('# comment\nhttps://example.com/1\n; skip\nhttps://example.com/2'), ['https://example.com/1', 'https://example.com/2']);
  assert.throws(() => parseBatchFileContent('https://example.com/1\n--exec=id\n'), /line 2/i);
  assert.throws(() => parseBatchFileContent('file:///etc/passwd\n'), /line 1/i);
});

test('downloadImageUrls rejects private IPs, disallows .svg extension, and enforces maxBytes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-img-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ssrf = await downloadImageUrls(['http://127.0.0.1/secret.png'], dir, 'test');
  assert.equal(ssrf.succeeded.length, 0);
  assert.equal(ssrf.failed.length, 1);

  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
  const svgRes = await downloadImageUrls(['https://cdn.example/pic'], dir, 'post', {
    dnsLookup: publicDns,
    fetchImpl: async () => new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }),
  });
  assert.equal(svgRes.succeeded.length, 0);
  assert.match(svgRes.failed[0].message, /svg|unsupported/i);

  const bigRes = await downloadImageUrls(['https://cdn.example/big.jpg'], dir, 'post', {
    dnsLookup: publicDns,
    maxBytes: 10,
    fetchImpl: async () => new Response(Buffer.alloc(20), { status: 200, headers: { 'content-type': 'image/jpeg' } }),
  });
  assert.equal(bigRes.succeeded.length, 0);
  assert.match(bigRes.failed[0].message, /size|limit/i);
});

test('downloadReleaseAsset rejects path-traversal asset names', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-rel-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(() => downloadReleaseAsset({
    release: { tagName: 'v1.0.0', version: '1.0.0', url: 'https://example.com', publishedAt: '', assets: [] },
    asset: { name: '../evil.dmg', url: 'https://example.com/evil.dmg', size: 10 },
    outputDir: dir,
  }), /invalid.*asset|path/i);
});

test('visionProvider refuses cleartext http baseURL for non-loopback hosts', async () => {
  await assert.rejects(() => labelShotFramesOpenai(
    { provider: 'openai-compatible', model: 'm', baseURL: 'http://remote.example/v1', apiKey: 'secret' },
    [{ timestampS: 0.5, jpeg: Buffer.from([0xff, 0xd8, 0xff]) }],
    { motion: 0, cutScoreMax: 0, lumaMean: 50, lumaStddev: 1, brightnessTrend: 0, audioRmsMean: null, silenceRatio: null },
    { used: 0, limit: 1 },
  ), /https/i);
});

test('runMediaDownload rejects credential-bearing Threads URLs upfront before adapter dispatch', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-threads-cred-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = await runMediaDownload(
    { url: 'https://user:pass@www.threads.com/@creator/post/AbC123', format: 'mp4', outputDir: dir },
    { binaries },
  );
  assert.equal(result.success, false);
  assert.match(result.message, /credentials/i);
});
