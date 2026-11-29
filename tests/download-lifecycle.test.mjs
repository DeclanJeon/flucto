import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { execa } from '../dist-electron/main/spawn.js';
import { DownloadTaskRegistry } from '../dist-electron/main/services/downloadTaskRegistry.js';
import { runMediaDownload } from '../dist-electron/main/services/mediaDownload.js';
import { checkAndRefreshBinaries, MANAGED_MARKER_FILE } from '../dist-electron/main/services/binaryRefresh.js';

const tempDirs = [];
const makeTempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

test('execa aborts a running child process via AbortSignal and marks cancelled', async () => {
  const controller = new AbortController();
  const child = execa(
    process.execPath,
    ['-e', 'setTimeout(() => console.log("late"), 10000)'],
    { reject: false, signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 80);
  const started = Date.now();
  const result = await child;
  const elapsed = Date.now() - started;
  assert.equal(result.failed, true);
  assert.equal(result.cancelled, true);
  assert.ok(elapsed < 4000, `expected quick abort, took ${elapsed}ms`);
});

test('execa rejects immediately when given an already-aborted signal', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await execa(
    process.execPath,
    ['-e', 'console.log("should-not-run")'],
    { reject: false, signal: controller.signal },
  );
  assert.equal(result.failed, true);
  assert.equal(result.cancelled, true);
  assert.equal(result.stdout, '');
});

test('execa with default reject:true rejects with cancelled:true when aborted', async () => {
  const controller = new AbortController();
  const child = execa(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 10000)'],
    { signal: controller.signal },
  );
  setTimeout(() => controller.abort(), 80);
  await assert.rejects(
    () => child,
    (error) => Boolean(error && error.cancelled === true),
  );
});

const isPidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
};

const waitUntilPidGone = async (pid, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return !isPidAlive(pid);
};

const spawnParentWithGrandchildScript = [
  'const { spawn } = require("node:child_process");',
  'const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });',
  'console.log("GRANDCHILD:" + gc.pid);',
  'setTimeout(() => {}, 20000);',
].join(' ');

test('execa terminates grandchild processes in the detached tree on AbortSignal', async () => {
  const controller = new AbortController();
  const child = execa(
    process.execPath,
    ['-e', spawnParentWithGrandchildScript],
    { reject: false, signal: controller.signal },
  );

  let grandchildPid = null;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for grandchild PID')), 4000);
    child.stdout?.on('data', (chunk) => {
      const match = chunk.toString('utf8').match(/GRANDCHILD:(\d+)/);
      if (match) {
        grandchildPid = Number(match[1]);
        clearTimeout(timer);
        resolve();
      }
    });
  });

  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  controller.abort();
  const result = await child;
  assert.equal(result.cancelled, true);
  assert.equal(await waitUntilPidGone(grandchildPid), true, `grandchild PID ${grandchildPid} should be terminated`);
});

test('execa result.kill() terminates grandchild processes in the detached tree', async () => {
  const child = execa(
    process.execPath,
    ['-e', spawnParentWithGrandchildScript],
    { reject: false, timeoutMs: 30_000 },
  );

  let grandchildPid = null;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for grandchild PID')), 4000);
    child.stdout?.on('data', (chunk) => {
      const match = chunk.toString('utf8').match(/GRANDCHILD:(\d+)/);
      if (match) {
        grandchildPid = Number(match[1]);
        clearTimeout(timer);
        resolve();
      }
    });
  });

  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);
  child.kill('SIGTERM');
  await child;
  assert.equal(await waitUntilPidGone(grandchildPid), true, `grandchild PID ${grandchildPid} should be terminated by kill()`);
});

test('DownloadTaskRegistry.complete ignores stale controller when requestId was replaced', () => {
  const registry = new DownloadTaskRegistry();
  const first = registry.register('same-id');
  const second = registry.register('same-id');
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, false);

  registry.complete('same-id', first);
  assert.equal(registry.has('same-id'), true, 'stale controller completion must not delete active replacement');

  registry.complete('same-id', second);
  assert.equal(registry.has('same-id'), false);
});

test('DownloadTaskRegistry cancels single tasks, batches, and all active tasks cleanly', () => {
  const registry = new DownloadTaskRegistry();
  const c1 = registry.register('req-1', 'batch-a');
  const c2 = registry.register('req-2', 'batch-a');
  const c3 = registry.register('req-3');
  assert.equal(registry.activeCount(), 3);

  const cancelledSingle = registry.cancel('req-1');
  assert.deepEqual(cancelledSingle, ['req-1']);
  assert.equal(c1.signal.aborted, true);
  assert.equal(c2.signal.aborted, false);
  assert.equal(c3.signal.aborted, false);

  const cancelledBatch = registry.cancel('batch-a');
  assert.deepEqual(cancelledBatch, ['req-2']);
  assert.equal(c2.signal.aborted, true);
  assert.equal(c3.signal.aborted, false);

  const cancelledAll = registry.cancel();
  assert.deepEqual(cancelledAll, ['req-3']);
  assert.equal(c3.signal.aborted, true);
  assert.equal(registry.activeCount(), 0);
});

test('runMediaDownload aborts without retrying and reports cancelled status', async () => {
  const dir = makeTempDir('flucto-cancel-dl-');
  const controller = new AbortController();
  const events = [];
  let sleepCalls = 0;

  // Use node itself as a stub yt-dlp binary that sleeps so we can abort mid-flight.
  const stubBin = process.execPath;
  const promise = runMediaDownload(
    {
      url: 'https://x.com/user/status/1234567890',
      format: 'mp4',
      outputDir: dir,
      requestId: 'cancel-me',
      title: 'Cancel Test',
      signal: controller.signal,
    },
    {
      binaries: { ytDlpPath: stubBin, ffmpegPath: stubBin },
      onProgress: (p) => events.push(p),
      sleep: async () => { sleepCalls += 1; },
    },
  );
  controller.abort();
  const result = await promise;
  assert.equal(result.success, false);
  assert.equal(result.cancelled, true);
  assert.equal(sleepCalls, 0, 'aborted download must never enter retry backoff');
  assert.ok(events.some((e) => e.status === 'cancelled'), `expected cancelled progress event, got ${JSON.stringify(events)}`);
});

test('checkAndRefreshBinaries throttles repeat checks when packaged yt-dlp is current without creating managed.json', async () => {
  const binDir = makeTempDir('flucto-refresh-throttle-');
  let fetchCalls = 0;
  let clock = Date.parse('2026-11-30T00:00:00Z');

  const first = await checkAndRefreshBinaries({
    binDir,
    currentVersion: '2026.11.24',
    checkIntervalMs: 60_000,
    now: () => clock,
    fetchLatestVersion: async () => {
      fetchCalls += 1;
      return '2026.11.24';
    },
  });
  assert.equal(first.refreshed, false);
  assert.equal(first.skipped, true);
  assert.equal(fetchCalls, 1);
  assert.equal(fs.existsSync(path.join(binDir, MANAGED_MARKER_FILE)), false, 'must preserve no-managed.json invariant');

  // Second call inside throttle window must NOT call fetchLatestVersion again.
  clock += 10_000;
  const second = await checkAndRefreshBinaries({
    binDir,
    currentVersion: '2026.11.24',
    checkIntervalMs: 60_000,
    now: () => clock,
    fetchLatestVersion: async () => {
      fetchCalls += 1;
      return '2026.11.24';
    },
  });
  assert.equal(second.refreshed, false);
  assert.equal(second.skipped, true);
  assert.equal(fetchCalls, 1, 'second check inside interval must be throttled');
});
