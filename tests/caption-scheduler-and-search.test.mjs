import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseJson3Captions, scheduleRetryAttempt } from '../dist-electron/main/transcript/captionExtractor.js';
import { buildYtDlpDownloadArgs } from '../dist-electron/main/services/orchestrator.js';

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
