import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist-electron', 'cli', 'index.js');
const bundled = path.join(root, 'skills', 'searching-social-media');
const run = (home, ...args) => spawnSync(process.execPath, [cli, 'skill', 'install', ...args], {
  cwd: root,
  env: { ...process.env, HOME: home, USERPROFILE: home },
  encoding: 'utf8',
  timeout: 10_000,
});
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full) : [full];
});

test('bundled skill has the runnable adapter and linked references', () => {
  for (const file of ['SKILL.md', 'references/flucto-contract.md', 'references/search-workflow.md', 'scripts/social_search.py']) {
    assert.equal(fs.existsSync(path.join(bundled, file)), true, file);
  }
});

test('dry run prints targets and writes no files', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-skill-dry-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const result = run(home, '--agent', 'pi', '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout + result.stderr, /\.pi[\\/]agent[\\/]skills/);
  assert.equal(fs.existsSync(path.join(home, '.pi')), false);
});

test('installs only to the selected agent and refuses an existing destination', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-skill-pi-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dest = path.join(home, '.pi', 'agent', 'skills', 'searching-social-media');
  const installed = run(home, '--agent', 'pi');
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(fs.readFileSync(path.join(dest, 'SKILL.md'), 'utf8'), fs.readFileSync(path.join(bundled, 'SKILL.md'), 'utf8'));
  const sentinel = path.join(dest, 'user-note.txt');
  fs.writeFileSync(sentinel, 'keep');
  const refused = run(home, '--agent', 'pi');
  assert.equal(refused.status, 2);
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep');
});

test('force backs up only the skill target before replacing it', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-skill-force-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dest = path.join(home, '.agents', 'skills', 'searching-social-media');
  fs.mkdirSync(dest, { recursive: true }); fs.writeFileSync(path.join(dest, 'old.txt'), 'old');
  const result = run(home, '--agent', 'codex', '--force');
  assert.equal(result.status, 0, result.stderr);
  const backup = fs.readdirSync(path.dirname(dest)).find((name) => name.startsWith('searching-social-media.backup-'));
  assert.ok(backup);
  assert.equal(fs.readFileSync(path.join(path.dirname(dest), backup, 'old.txt'), 'utf8'), 'old');
  assert.equal(fs.existsSync(path.join(dest, 'old.txt')), false);
  assert.equal(fs.existsSync(path.join(dest, 'SKILL.md')), true);
});

test('all installs each registered agent copy and rejects unsupported targets', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-skill-all-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const result = run(home, '--agent', 'all');
  assert.equal(result.status, 0, result.stderr);
  for (const rel of ['.agents/skills', '.claude/skills']) {
    assert.equal(fs.existsSync(path.join(home, rel, 'searching-social-media/SKILL.md')), true, rel);
  }
  assert.equal(fs.existsSync(path.join(home, '.pi')), false, 'Pi shares the .agents skill instead of a duplicate copy');
  const bad = run(home, '--agent', 'unknown');
  assert.notEqual(bad.status, 0);
});

test('installed tree contains the complete bundled source file set', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-skill-tree-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const result = run(home, '--agent', 'claude');
  assert.equal(result.status, 0, result.stderr);
  const installed = walk(path.join(home, '.claude', 'skills', 'searching-social-media'))
    .map((file) => path.relative(path.join(home, '.claude', 'skills', 'searching-social-media'), file).split(path.sep).join('/')).sort();
  const source = ['SKILL.md', 'references/flucto-contract.md', 'references/search-workflow.md', 'scripts/social_search.py'].sort();
  assert.deepEqual(installed, source);
});

test('social_search.py runs against current 1.x Flucto version and blocks 2.0.0+', (t) => {
  const py = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  if (py.status !== 0) { t.skip('python3 unavailable'); return; }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-social-skill-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const makeStub = (name, version) => {
    const file = path.join(dir, process.platform === 'win32' ? `${name}.cmd` : name);
    const payload = JSON.stringify({
      platform: 'youtube',
      query: 'cat',
      videos: [{ id: 'abc123def45', title: 'Cat video', originalUrl: 'https://www.youtube.com/watch?v=abc123def45', platform: 'youtube', searchMethod: 'native', duration: 30, uploader: 'cats' }],
      sources: [{ platform: 'youtube', method: 'native', count: 1, searchUrl: 'https://www.youtube.com/results?search_query=cat' }],
    });
    if (process.platform === 'win32') {
      fs.writeFileSync(file, `@echo off\r\nif "%1"=="--version" (echo ${version}& exit /b 0)\r\necho ${payload}\r\n`);
    } else {
      fs.writeFileSync(file, `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '%s\\n' '${version}'; exit 0; fi\nprintf '%s\\n' '${payload}'\n`);
      fs.chmodSync(file, 0o755);
    }
    return file;
  };

  const script = path.join(bundled, 'scripts', 'social_search.py');
  const currentStub = makeStub('flucto-current', pkg.version);
  const okRun = spawnSync('python3', [script, '--query', 'cat', '--platform', 'youtube', '--executable', currentStub], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(okRun.status, 0, okRun.stderr || okRun.stdout);
  const okReport = JSON.parse(okRun.stdout);
  assert.equal(okReport.status, 'ok');
  assert.equal(okReport.candidates.length, 1);

  const majorStub = makeStub('flucto-v2', '2.0.0');
  const blockedRun = spawnSync('python3', [script, '--query', 'cat', '--platform', 'youtube', '--executable', majorStub], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(blockedRun.status, 2);
  const blockedReport = JSON.parse(blockedRun.stdout);
  assert.equal(blockedReport.status, 'blocked');
});
