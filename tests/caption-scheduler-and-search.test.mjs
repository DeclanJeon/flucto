import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseJson3Captions, scheduleRetryAttempt } from '../dist-electron/main/transcript/captionExtractor.js';
import { buildYtDlpDownloadArgs } from '../dist-electron/main/services/orchestrator.js';
import { withAnonymousPage } from '../dist-electron/main/search/webIndexSearch.js';
import { runYtDlpJson } from '../dist-electron/main/media/ytDlp.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('scheduleRetryAttempt releases scheduler lock while sleeping between retries', async () => {
  const order = [];
  let lock = Promise.resolve();
  const fakeScheduler = {
    run: async (task) => {
      const prev = lock;
      let release;
      lock = new Promise((r) => { release = r; });
      await prev;
      try {
        return await task();
      } finally {
        release();
      }
    },
  };

  let aAttempts = 0;
  const taskA = scheduleRetryAttempt({
    scheduler: fakeScheduler,
    minIntervalMs: 0,
    maxRetries: 1,
    attemptFn: async () => {
      aAttempts += 1;
      order.push(`A-attempt-${aAttempts}`);
      if (aAttempts === 1) throw new Error('HTTP Error 429: Too Many Requests');
      return 'A-ok';
    },
    shouldRetry: (err) => String(err).includes('429'),
    getDelayMs: () => 80,
  });

  const taskB = new Promise((resolve) => {
    setTimeout(() => {
      resolve(
        fakeScheduler.run(async () => {
          order.push('B-ran-during-A-backoff');
          return 'B-ok';
        }),
      );
    }, 15);
  });

  const [aRes, bRes] = await Promise.all([taskA, taskB]);
  assert.equal(aRes, 'A-ok');
  assert.equal(bRes, 'B-ok');
  assert.deepEqual(order, ['A-attempt-1', 'B-ran-during-A-backoff', 'A-attempt-2']);
});

test('parseJson3Captions returns empty array on malformed JSON instead of throwing', () => {
  assert.deepEqual(parseJson3Captions('{not valid json'), []);
});

test('orchestrator buildYtDlpDownloadArgs normalizes audio quality presets and places -- before URL', () => {
  const mp3High = buildYtDlpDownloadArgs(
    null,
    {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      format: 'mp3',
      outputDir: '/tmp/out',
      quality: { video: '1080p', audio: '320kbps' },
    },
    { ytDlpPath: '/usr/bin/yt-dlp', ffmpegPath: '/usr/bin/ffmpeg' },
  );
  const qIdxHigh = mp3High.indexOf('--audio-quality');
  assert.equal(mp3High[qIdxHigh + 1], '320K');
  assert.deepEqual(mp3High.slice(-2), ['--', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ']);

  const mp3Worst = buildYtDlpDownloadArgs(
    null,
    {
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      format: 'mp3',
      outputDir: '/tmp/out',
      quality: { video: '1080p', audio: 'worst' },
    },
    { ytDlpPath: '/usr/bin/yt-dlp', ffmpegPath: '/usr/bin/ffmpeg' },
  );
  const qIdxWorst = mp3Worst.indexOf('--audio-quality');
  assert.equal(mp3Worst[qIdxWorst + 1], '64K');
});

test('browserSearch reuses shared withAnonymousPage pool and webIndexSearch guards disconnected browser and DDG fetch timeout', () => {
  const browserSearchSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'main', 'search', 'browserSearch.ts'), 'utf8');
  assert.ok(!browserSearchSrc.includes('chromium.launch('), 'browserSearch must not launch unbounded Chromium instances directly');
  assert.match(browserSearchSrc, /withAnonymousPage\(/, 'browserSearch must reuse shared withAnonymousPage pool');

  const webIndexSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'main', 'search', 'webIndexSearch.ts'), 'utf8');
  assert.match(webIndexSrc, /once\('disconnected'/, 'webIndexSearch must reset browserPromise on browser disconnect');
  assert.match(webIndexSrc, /AbortSignal\.timeout\(/, 'fetchDdgVideos must enforce a fetch timeout');
});

const createFakeBrowser = (label) => {
  const emitter = new EventEmitter();
  return Object.assign(emitter, {
    closed: false,
    async newContext() {
      return {
        async route() {},
        async newPage() { return { label }; },
        async close() {},
      };
    },
    async close() {
      this.closed = true;
    },
  });
};

test('withAnonymousPage recovers from launch failure and browser disconnect events at runtime', async () => {
  let launches = 0;

  // 1. Launch failure must clear cached browserPromise so next caller can launch.
  await assert.rejects(
    () => withAnonymousPage(
      async () => 'never',
      {
        launchBrowser: async () => {
          launches += 1;
          throw new Error('chrome crashed on boot');
        },
      },
    ),
    /Google Chrome/,
  );
  assert.equal(launches, 1);

  // 2. Disconnect mid-session must clear cached browserPromise so a fresh browser launches.
  const browser1 = createFakeBrowser('b1');
  const browser2 = createFakeBrowser('b2');
  let releaseFirst;
  const firstHold = new Promise((resolve) => { releaseFirst = resolve; });

  const firstRun = withAnonymousPage(
    async (page) => {
      browser1.emit('disconnected');
      await firstHold;
      return page.label;
    },
    {
      launchBrowser: async () => {
        launches += 1;
        return browser1;
      },
    },
  );

  // Give firstRun a tick to launch browser1 and emit disconnected while slot is held.
  await new Promise((resolve) => setTimeout(resolve, 20));
  const secondRun = withAnonymousPage(
    async (page) => page.label,
    {
      launchBrowser: async () => {
        launches += 1;
        return browser2;
      },
    },
  );
  releaseFirst();

  const [label1, label2] = await Promise.all([firstRun, secondRun]);
  assert.equal(label1, 'b1');
  assert.equal(label2, 'b2');
  assert.equal(launches, 3, 'browser2 must be launched fresh after browser1 disconnected');
});

test('runYtDlpJson enforces timeoutMs instead of hanging indefinitely', async (t) => {
  const captionExtractorSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'src', 'main', 'transcript', 'captionExtractor.ts'),
    'utf8',
  );
  assert.match(captionExtractorSrc, /timeoutMs:\s*DEFAULT_CAPTION_TIMEOUT_MS/, 'fetchCaptionInfo must forward DEFAULT_CAPTION_TIMEOUT_MS');

  if (process.platform === 'win32') {
    t.skip('POSIX sleeping stub script test runs on Linux/macOS');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-ytdlp-timeout-'));
  const stubPath = path.join(tmpDir, 'fake-yt-dlp.sh');
  fs.writeFileSync(stubPath, '#!/bin/sh\nsleep 10\n', { mode: 0o755 });
  try {
    const started = Date.now();
    await assert.rejects(
      () => runYtDlpJson(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        ['--skip-download'],
        stubPath,
        { timeoutMs: 120 },
      ),
      /Process timed out after 120ms/,
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 4000, `expected quick timeout, took ${elapsed}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
