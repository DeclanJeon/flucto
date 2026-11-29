import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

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

test('compiled preload runs under sandbox:true require whitelist and contextIsolation proxying with clean unsubscribe', () => {
  const preloadCode = fs.readFileSync(
    path.join(REPO_ROOT, 'dist-electron', 'preload', 'index.cjs'),
    'utf8',
  );

  const listeners = new Map();
  const sentMessages = [];
  const invokedCalls = [];
  let exposedName = null;
  let exposedApi = null;

  const fakeIpcRenderer = {
    on(channel, listener) {
      const set = listeners.get(channel) ?? new Set();
      set.add(listener);
      listeners.set(channel, set);
    },
    off(channel, listener) {
      listeners.get(channel)?.delete(listener);
    },
    send(channel, ...args) {
      sentMessages.push([channel, ...args]);
    },
    invoke(channel, ...args) {
      invokedCalls.push([channel, ...args]);
      return Promise.resolve({ ok: true });
    },
  };

  // Simulate Electron contextBridge: wrap every exposed function so callbacks
  // passed from renderer arrive as brand-new proxy function identities on each call.
  const proxyBridgeValue = (value) => {
    if (typeof value === 'function') {
      return (...args) => {
        const proxiedArgs = args.map((arg) => (typeof arg === 'function' ? (...cbArgs) => arg(...cbArgs) : arg));
        const result = value(...proxiedArgs);
        return typeof result === 'function' ? (...rArgs) => result(...rArgs) : result;
      };
    }
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = proxyBridgeValue(v);
      }
      return out;
    }
    return value;
  };

  const sandboxRequire = (specifier) => {
    if (specifier !== 'electron') {
      throw new Error(`Disallowed require in sandboxed preload: ${specifier}`);
    }
    return {
      ipcRenderer: fakeIpcRenderer,
      contextBridge: {
        exposeInMainWorld(name, api) {
          exposedName = name;
          exposedApi = proxyBridgeValue(api);
        },
      },
    };
  };

  const moduleObj = { exports: {} };
  vm.runInNewContext(preloadCode, {
    require: sandboxRequire,
    module: moduleObj,
    exports: moduleObj.exports,
    process: { contextIsolated: true },
  });

  assert.equal(exposedName, 'api');
  assert.ok(exposedApi, 'preload must expose window.api');
  assert.deepEqual(sentMessages, [], 'preload must not eagerly send render-ready at evaluation time');

  exposedApi.notifyRendererReady();
  assert.deepEqual(sentMessages, [['render-ready']]);

  const emit = (channel, payload) => {
    for (const fn of [...(listeners.get(channel) ?? [])]) {
      fn({}, payload);
    }
  };

  const received = [];
  const handler = (payload) => received.push(payload);

  // React StrictMode mount -> unmount -> remount cycle under contextIsolation proxying
  const unsub1 = exposedApi.onDownloadProgress(handler);
  assert.equal(listeners.get('download-progress').size, 1);
  unsub1();
  assert.equal(listeners.get('download-progress').size, 0, 'unsubscribe must remove exact wrapped listener despite contextBridge proxying');
  unsub1(); // idempotent

  const unsub2 = exposedApi.onDownloadProgress(handler);
  assert.equal(listeners.get('download-progress').size, 1);
  emit('download-progress', { requestId: 'r1', progress: 50 });
  assert.deepEqual(received, [{ requestId: 'r1', progress: 50 }]);

  unsub2();
  assert.equal(listeners.get('download-progress').size, 0);
  emit('download-progress', { requestId: 'r1', progress: 100 });
  assert.deepEqual(received, [{ requestId: 'r1', progress: 50 }], 'no events delivered after unsubscribe');

  // Verify cancelDownload IPC channel wiring
  void exposedApi.cancelDownload('req-42');
  assert.deepEqual(invokedCalls, [['cancel-download', 'req-42']]);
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
