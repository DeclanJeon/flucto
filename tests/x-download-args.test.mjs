import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { buildDownloadArgs } from '../dist-electron/main/services/mediaDownload.js';
import { parseCliArgs } from '../dist-electron/cli/args.js';
import { getCommonYtDlpArgs } from '../dist-electron/main/media/ytDlp.js';
import {
  applyXApiMode,
  classifyXFailure,
  getXArgs,
  getXAttempt,
  isTerminalXFailure,
  isXUrl,
} from '../dist-electron/main/platforms/xStrategy.js';

// X/Twitter yt-dlp arguments: the only documented `twitter:api` values are
// graphql (default), legacy and syndication. `graph` and `twitter:video=true`
// were never valid and must not reappear anywhere in the request paths.

const argsFor = (url, xApi) => buildDownloadArgs(
  { url, format: 'mp4', outputDir: path.join('/tmp', 'flucto-x-download') },
  { ytDlpPath: '/bin/yt-dlp', ffmpegPath: '/bin/ffmpeg' },
  [],
  xApi,
);

const extractorArgs = (args) => args
  .map((arg, index) => (arg === '--extractor-args' ? args[index + 1] : null))
  .filter(Boolean);

test('X download args use a documented extractor api and drop invented flags', () => {
  const args = argsFor('https://x.com/user/status/1234567890');
  const extractors = extractorArgs(args);
  assert.ok(extractors.includes('twitter:api=graphql'), `expected graphql, got ${extractors.join(', ')}`);
  assert.ok(!extractors.some((value) => /twitter:api=(?:graph|legacy)\b/.test(value)));
  assert.ok(!args.some((value) => value.includes('twitter:video=')));
  assert.ok(args.includes('--no-playlist'));
  assert.equal(args[args.length - 1], 'https://x.com/user/status/1234567890');
});

test('X download args accept the syndication retry mode without duplicating the key', () => {
  const args = argsFor('https://twitter.com/user/status/42', 'syndication');
  const extractors = extractorArgs(args);
  assert.deepEqual(extractors.filter((value) => value.startsWith('twitter:api=')), ['twitter:api=syndication']);
});

test('shared X metadata args never send legacy or graph', () => {
  const args = getCommonYtDlpArgs('https://x.com/user/status/1');
  const extractors = extractorArgs(args);
  assert.deepEqual(extractors.filter((value) => value.startsWith('twitter:api=')), ['twitter:api=graphql']);
  assert.ok(!args.some((value) => value.includes('twitter:video=')));
  assert.deepEqual(getCommonYtDlpArgs('https://example.com/v/1'), []);
});

test('applyXApiMode rewrites existing twitter extractor args instead of appending duplicates', () => {
  const rewritten = applyXApiMode(
    ['--no-warnings', '--extractor-args', 'twitter:api=legacy;twitter:video=true', '--format', 'best'],
    'graphql',
  );
  assert.deepEqual(rewritten, ['--no-warnings', '--format', 'best', '--extractor-args', 'twitter:api=graphql']);
  assert.deepEqual(getXArgs('syndication').slice(-2), ['--extractor-args', 'twitter:api=syndication']);
});

test('X attempt ladder is graphql, syndication, then session only when available', () => {
  assert.deepEqual(getXAttempt(0, false), { api: 'graphql', useSession: false });
  assert.deepEqual(getXAttempt(1, false), { api: 'syndication', useSession: false });
  assert.equal(getXAttempt(2, false), null);
  assert.deepEqual(getXAttempt(2, true), { api: 'graphql', useSession: true });
  assert.equal(getXAttempt(3, true), null);
});

test('X failure classification distinguishes terminal failures from retryable ones', () => {
  assert.equal(classifyXFailure('ERROR: [twitter] 123: No video could be found in this tweet'), 'no-video');
  assert.equal(classifyXFailure('ERROR: [twitter] 123: NSFW content is age restricted'), 'sensitive-media');
  assert.equal(classifyXFailure('ERROR: Login required, please log in'), 'login-wall');
  assert.equal(classifyXFailure('HTTP Error 429: Too Many Requests'), 'rate-limited');
  assert.equal(classifyXFailure('ERROR: [twitter] 123: No longer available'), 'deleted');
  assert.equal(classifyXFailure('Some unrelated failure'), null);

  assert.equal(isTerminalXFailure('no-video'), true);
  assert.equal(isTerminalXFailure('deleted'), true);
  assert.equal(isTerminalXFailure('protected-account'), true);
  assert.equal(isTerminalXFailure('sensitive-media'), false, 'sensitive media may still open with a session');
  assert.equal(isTerminalXFailure(null), false);
});

test('X host detection stays on the two X hosts', () => {
  assert.equal(isXUrl('https://x.com/user/status/1'), true);
  assert.equal(isXUrl('https://mobile.twitter.com/user/status/1'), true);
  assert.equal(isXUrl('https://notx.com/user/status/1'), false);
});

// Retry ladder, end to end: a stub binary receives the real yt-dlp arguments.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { after, mock } from 'node:test';
import { runMediaDownload } from '../dist-electron/main/services/mediaDownload.js';

const retryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-x-retry-'));
const stubBinary = path.join(retryDir, 'yt-dlp-stub.js');
const argsLog = path.join(retryDir, 'args.log');
let stubStderr = '';
fs.writeFileSync(stubBinary, [
  "const fs = require('fs');",
  `fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
  "process.stderr.write(process.env.FLUCTO_STUB_STDERR || '');",
  "process.exit(1);",
].join('\n'));

const nativeSpawn = childProcess.spawn;
const spawnMock = mock.method(childProcess, 'spawn', (file, args = [], options = {}) => {
  if (path.resolve(file) !== path.resolve(stubBinary)) return nativeSpawn(file, args, options);
  return nativeSpawn(process.execPath, [stubBinary, ...args], {
    ...options,
    env: { ...(options.env ?? process.env), FLUCTO_STUB_STDERR: stubStderr },
  });
});
syncBuiltinESMExports();

after(() => {
  spawnMock.mock.restore();
  syncBuiltinESMExports();
  fs.rmSync(retryDir, { recursive: true, force: true });
});

const downloadWithStub = async (url = 'https://x.com/user/status/1234567890') => {
  fs.writeFileSync(argsLog, '');
  return runMediaDownload(
    { url, format: 'mp4', outputDir: retryDir, requestId: 'x-retry' },
    { binaries: { ytDlpPath: stubBinary, ffmpegPath: '/bin/ffmpeg' }, sleep: async () => {} },
  );
};

test('a retryable X failure retries once with syndication instead of the old graph value', async () => {
  stubStderr = 'ERROR: [twitter] 1234567890: Login required, unable to fetch guest token';
  const result = await downloadWithStub();
  assert.equal(result.success, false);
  const attempts = fs.readFileSync(argsLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(attempts.length, 2, `expected two attempts, got ${attempts.length}`);
  assert.ok(attempts[0].join(' ').includes('twitter:api=graphql'));
  assert.ok(attempts[1].join(' ').includes('twitter:api=syndication'));
  assert.ok(!attempts.some((args) => /twitter:api=(?:graph|legacy)\b/.test(args.join(' '))));
  assert.match(result.message, /logged-in session/);
});

test('an X post without video fails once without burning retries', async () => {
  stubStderr = 'ERROR: [twitter] 1234567890: No video could be found in this tweet';
  const result = await downloadWithStub();
  assert.equal(result.success, false);
  const attempts = fs.readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(attempts.length, 1, 'terminal failures must not retry');
  assert.match(result.message, /no downloadable video/);
});

test('--x-items selects videos inside a multi-video post', () => {
  const args = buildDownloadArgs(
    { url: 'https://x.com/user/status/77', format: 'mp4', outputDir: '/tmp/flucto-x-items', xPlaylistItems: [1, 3] },
    { ytDlpPath: '/bin/yt-dlp', ffmpegPath: '/bin/ffmpeg' },
  );
  assert.deepEqual(args.slice(args.indexOf('--playlist-items'), args.indexOf('--playlist-items') + 2), ['--playlist-items', '1,3']);
  assert.ok(!args.includes('--no-playlist'));
});

test('--x-items is ignored for other platforms', () => {
  const args = buildDownloadArgs(
    { url: 'https://www.youtube.com/watch?v=abcDEF12345', format: 'mp4', outputDir: '/tmp/flucto-x-items', xPlaylistItems: [1, 3] },
    { ytDlpPath: '/bin/yt-dlp', ffmpegPath: '/bin/ffmpeg' },
  );
  assert.ok(args.includes('--no-playlist'));
  assert.ok(!args.includes('--playlist-items'));
});

test('CLI accepts --x-items and rejects out-of-range positions', () => {
  const parsed = parseCliArgs(['download', 'https://x.com/user/status/77', '--x-items', '2,1,2']);
  assert.deepEqual(parsed.xItems, [2, 1]);
  assert.throws(() => parseCliArgs(['download', 'https://x.com/user/status/77', '--x-items', '5']), /1-4/);
  assert.throws(() => parseCliArgs(['download', 'https://x.com/user/status/77', '--x-items', 'a']), /1-4/);
});

test('a transient non-X failure gets exactly one retry and a clear hint', async () => {
  stubStderr = 'ERROR: [download] Got error: HTTP Error 567: Unknown Status. Giving up after 10 retries';
  const result = await downloadWithStub('https://www.bilibili.com/video/BV1cr4y1s7Q1');
  assert.equal(result.success, false);
  const attempts = fs.readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(attempts.length, 2, `expected 2 attempts, got ${attempts.length}`);
  assert.match(result.message, /Bilibili is throttling this network/);
});

test('a non-transient non-X failure does not retry', async () => {
  stubStderr = 'ERROR: Video unavailable';
  const result = await downloadWithStub('https://www.youtube.com/watch?v=abcDEF12345');
  assert.equal(result.success, false);
  const attempts = fs.readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(attempts.length, 1);
});

test('Bilibili args carry one referer and bounded retries', () => {
  const args = buildDownloadArgs(
    { url: 'https://www.bilibili.com/video/BV1cr4y1s7Q1', format: 'mp4', outputDir: '/tmp/flucto-bili' },
    { ytDlpPath: '/bin/yt-dlp', ffmpegPath: '/bin/ffmpeg' },
  );
  const headers = args.map((arg, index) => (arg === '--add-header' ? args[index + 1] : null)).filter(Boolean);
  assert.equal(headers.filter((header) => /^referer:/i.test(String(header))).length, 1);
  assert.ok(args.includes('--retries') && args.includes('3'));
});
