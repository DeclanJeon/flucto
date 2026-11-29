import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { safeSend } from '../dist-electron/main/security/ipcGuard.js';
import { convertMultipleTranscriptsToMarkdown } from '../dist-electron/main/services/transcriptMarkdown.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('safeSend skips null or destroyed senders without throwing and delivers to live senders', () => {
  assert.equal(safeSend(null, 'download-progress', { progress: 10 }), false);
  assert.equal(safeSend(undefined, 'download-progress', { progress: 10 }), false);

  let sent = [];
  const destroyedSender = {
    isDestroyed: () => true,
    send: (...args) => { sent.push(args); },
  };
  assert.equal(safeSend(destroyedSender, 'download-progress', { progress: 50 }), false);
  assert.equal(sent.length, 0);

  const liveSender = {
    isDestroyed: () => false,
    send: (...args) => { sent.push(args); },
  };
  assert.equal(safeSend(liveSender, 'download-progress', { progress: 100 }), true);
  assert.deepEqual(sent, [['download-progress', { progress: 100 }]]);
});

test('preload exposes offDownloadProgress, cancelDownload, notifyRendererReady, deduplicates listeners, and removes eager render-ready', () => {
  const preloadSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'preload', 'index.cts'), 'utf8');
  assert.match(preloadSrc, /offDownloadProgress:/, 'preload must expose offDownloadProgress');
  assert.match(preloadSrc, /cancelDownload:/, 'preload must expose cancelDownload');
  assert.match(preloadSrc, /notifyRendererReady:/, 'preload must expose notifyRendererReady');
  assert.ok(
    !/^ipcRenderer\.send\('render-ready'\);/m.test(preloadSrc),
    'preload must not send eager top-level render-ready before React mounts listeners',
  );
  assert.match(preloadSrc, /createChannelSubscription/, 'preload should centralize deduplicating channel subscriptions');
});

test('convertMultipleTranscriptsToMarkdown reports failedUrls alongside counts', async () => {
  const summary = await convertMultipleTranscriptsToMarkdown(
    [
      {
        url: 'https://example.invalid/bad-1',
        title: 'Bad 1',
        settings: {
          language: null,
          includeTimestamps: false,
          includeMetadata: false,
          paragraphGapSeconds: 5,
          saveMarkdownFile: false,
          copyMarkdownToClipboard: false,
        },
      },
    ],
    {
      defaults: {
        language: null,
        includeTimestamps: false,
        includeMetadata: false,
        paragraphGapSeconds: 5,
        saveMarkdownFile: false,
        copyMarkdownToClipboard: false,
      },
      binaries: { ytDlpPath: '/nonexistent/yt-dlp', ffmpegPath: '/nonexistent/ffmpeg' },
      outputDir: '/tmp',
    },
    1,
  );
  assert.equal(summary.total, 1);
  assert.equal(summary.succeeded, 0);
  assert.equal(summary.failed, 1);
  assert.deepEqual(summary.failedUrls, ['https://example.invalid/bad-1']);
});
