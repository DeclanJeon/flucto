import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveYtDlpJsRuntime, buildYouTubeChallengeArgs } from '../dist-electron/main/media/ytDlpJsRuntime.js';
import { getCommonYtDlpArgs } from '../dist-electron/main/media/ytDlp.js';
import { createYouTubeAdapter } from '../dist-electron/main/platforms/youtube.js';

const probe = (overrides = {}) => ({
  isElectron: false,
  execPath: '/opt/flucto/bin/node',
  which: () => null,
  ...overrides,
});

test('prefers deno, which yt-dlp supports best, when it is on PATH', () => {
  const runtime = resolveYtDlpJsRuntime(probe({ which: (name) => (name === 'deno' ? '/usr/bin/deno' : null) }));
  assert.deepEqual(runtime, { name: 'deno', path: '/usr/bin/deno' });
});

test('reuses the Node binary running the CLI so yt-dlp can solve YouTube challenges', () => {
  assert.deepEqual(resolveYtDlpJsRuntime(probe()), { name: 'node', path: '/opt/flucto/bin/node' });
});

test('inside Electron uses node or bun from PATH instead of the Electron binary', () => {
  assert.deepEqual(
    resolveYtDlpJsRuntime(probe({ isElectron: true, which: (name) => (name === 'node' ? '/usr/bin/node' : null) })),
    { name: 'node', path: '/usr/bin/node' },
  );
  assert.deepEqual(
    resolveYtDlpJsRuntime(probe({ isElectron: true, which: (name) => (name === 'bun' ? '/usr/bin/bun' : null) })),
    { name: 'bun', path: '/usr/bin/bun' },
  );
  assert.equal(resolveYtDlpJsRuntime(probe({ isElectron: true })), null);
});

test('challenge args enable the runtime and the EJS solver script', () => {
  assert.deepEqual(buildYouTubeChallengeArgs({ name: 'node', path: '/x/node' }), [
    '--js-runtimes', 'node:/x/node',
    '--remote-components', 'ejs:github',
  ]);
  assert.deepEqual(buildYouTubeChallengeArgs(null), ['--remote-components', 'ejs:github']);
});

test('YouTube yt-dlp args carry the challenge solver on every shared path; other sites do not', () => {
  const common = getCommonYtDlpArgs('https://www.youtube.com/watch?v=abc');
  assert.ok(common.includes('--remote-components'));
  assert.ok(common.includes('--js-runtimes'));
  const adapterArgs = createYouTubeAdapter().getYtDlpArgs('https://youtu.be/abc');
  assert.ok(adapterArgs.includes('--remote-components'));
  assert.ok(adapterArgs.includes('--force-ipv4'));
  assert.ok(!getCommonYtDlpArgs('https://www.reddit.com/r/x/comments/1/t/').includes('--remote-components'));
});
