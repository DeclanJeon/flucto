import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALL_SH = path.join(REPO_ROOT, 'scripts', 'cli-setup', 'install.sh');
const INSTALL_PS1 = path.join(REPO_ROOT, 'scripts', 'cli-setup', 'install.ps1');

const tempDirs = [];
const makeTempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Sets up an offline fixture for install.sh by pre-seeding the private Node
 * binary (symlinked to the current Node executable) and a mock npm-cli.js that
 * creates a stub Flucto CLI entrypoint and logs calls.
 */
function preparePosixFixture({ installDirName = 'flucto-install' } = {}) {
  const root = makeTempDir('flucto-inst-');
  const setupDir = path.join(root, 'setup');
  const homeDir = path.join(root, 'home');
  const installDir = path.join(root, installDirName);
  const logFile = path.join(root, 'events.jsonl');

  fs.mkdirSync(setupDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(path.join(installDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(installDir, 'lib', 'node_modules', 'npm', 'bin'), { recursive: true });

  fs.copyFileSync(INSTALL_SH, path.join(setupDir, 'install.sh'));
  fs.chmodSync(path.join(setupDir, 'install.sh'), 0o755);
  fs.writeFileSync(path.join(setupDir, 'flucto-9.9.9.tgz'), 'stub-tarball');

  // Symlink current Node as the private runtime so install.sh skips network downloads.
  fs.symlinkSync(process.execPath, path.join(installDir, 'bin', 'node'));

  const mockNpmCli = `
import fs from 'node:fs';
import path from 'node:path';
const prefixIdx = process.argv.indexOf('--prefix');
const prefix = prefixIdx >= 0 ? process.argv[prefixIdx + 1] : process.cwd();
const logPath = process.env.TEST_EVENT_LOG;
fs.appendFileSync(logPath, JSON.stringify({
  event: 'npm-install',
  skipSkills: process.env.FLUCTO_SKIP_AGENT_SKILLS ?? null,
  args: process.argv.slice(2),
}) + '\\n');
const cliDir = path.join(prefix, 'lib', 'node_modules', 'flucto', 'dist-electron', 'cli');
fs.mkdirSync(cliDir, { recursive: true });
fs.writeFileSync(path.join(prefix, 'lib', 'node_modules', 'flucto', 'package.json'), '{"type":"module"}\\n');
const cliEntry = path.join(cliDir, 'index.js');
fs.writeFileSync(cliEntry, \`#!/usr/bin/env node
import fs from 'node:fs';
const logPath = process.env.TEST_EVENT_LOG;
if (logPath) {
  fs.appendFileSync(logPath, JSON.stringify({
    event: 'cli',
    execPath: process.execPath,
    argv: process.argv.slice(2),
  }) + '\\\\n');
}
if (process.argv.includes('--version')) {
  console.log('9.9.9');
} else if (process.argv.includes('doctor')) {
  console.log(JSON.stringify({ valid: true, paths: { ffmpegPath: process.env.FLUCTO_BIN_DIR + '/ffmpeg' } }));
}
\`);
fs.chmodSync(cliEntry, 0o755);
`;
  fs.writeFileSync(path.join(installDir, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), mockNpmCli);
  fs.writeFileSync(path.join(installDir, 'lib', 'node_modules', 'npm', 'package.json'), '{"type":"module"}\n');

  return { root, setupDir, homeDir, installDir, logFile };
}

const runInstallSh = (setupDir, args, env) =>
  execFileSync('sh', [path.join(setupDir, 'install.sh'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });

const readEvents = (logFile) =>
  fs.readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

test('install.sh exposes only shims/{flucto,fl} on PATH and deduplicates skill installation', { skip: process.platform === 'win32' }, () => {
  const { setupDir, homeDir, installDir, logFile } = preparePosixFixture();
  runInstallSh(setupDir, ['--install-dir', installDir, '--no-profile'], {
    HOME: homeDir,
    TEST_EVENT_LOG: logFile,
    FLUCTO_SKIP_AGENT_SKILLS: '0',
  });

  const shimDir = path.join(installDir, 'shims');
  assert.ok(fs.existsSync(shimDir), 'expected dedicated shims/ directory');
  assert.deepEqual(fs.readdirSync(shimDir).sort(), ['fl', 'flucto'], 'shims/ must only contain flucto and fl');

  // Verify shims invoke the private node binary directly without requiring bin/ on PATH.
  const versionViaFlucto = execFileSync(path.join(shimDir, 'flucto'), ['--version'], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', TEST_EVENT_LOG: logFile },
  }).trim();
  const versionViaFl = execFileSync(path.join(shimDir, 'fl'), ['--version'], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', TEST_EVENT_LOG: logFile },
  }).trim();
  assert.equal(versionViaFlucto, '9.9.9');
  assert.equal(versionViaFl, '9.9.9');

  const events = readEvents(logFile);
  const npmInstall = events.find((e) => e.event === 'npm-install');
  assert.equal(npmInstall?.skipSkills, '1', 'npm install -g must suppress duplicate postinstall skill install');
  const skillCalls = events.filter((e) => e.event === 'cli' && e.argv[0] === 'skill');
  assert.equal(skillCalls.length, 1, 'explicit flucto skill install must run exactly once');
});

test('install.sh safely encodes special characters in JSON marker and shell profile', { skip: process.platform === 'win32' }, () => {
  const { setupDir, homeDir, installDir, logFile } = preparePosixFixture({
    installDirName: 'flucto "quoted" \'dir\'',
  });
  runInstallSh(setupDir, ['--install-dir', installDir], {
    HOME: homeDir,
    TEST_EVENT_LOG: logFile,
    FLUCTO_SKIP_AGENT_SKILLS: '1',
  });

  const marker = JSON.parse(fs.readFileSync(path.join(installDir, 'flucto-cli-install.json'), 'utf8'));
  assert.equal(marker.fluctoCliPrivateInstall, true);
  assert.equal(marker.version, '9.9.9');
  assert.equal(marker.prefix, installDir);
  assert.equal(marker.binDir, path.join(installDir, 'bin'));
  assert.equal(marker.shimDir, path.join(installDir, 'shims'));

  const profilePath = path.join(homeDir, process.platform === 'darwin' ? '.bash_profile' : '.profile');
  const resolved = execFileSync('sh', ['-c', '. "$1"; command -v flucto', 'check', profilePath], {
    encoding: 'utf8',
    env: { HOME: homeDir, PATH: '/usr/bin:/bin' },
  }).trim();
  assert.equal(resolved, path.join(installDir, 'shims', 'flucto'));
});

test('install.sh migrates legacy $BIN_DIR profile entries and stays idempotent on re-run', { skip: process.platform === 'win32' }, () => {
  const { setupDir, homeDir, installDir, logFile } = preparePosixFixture();
  const profilePath = path.join(homeDir, process.platform === 'darwin' ? '.bash_profile' : '.profile');
  const legacyBinDir = path.join(installDir, 'bin');
  fs.writeFileSync(
    profilePath,
    `export USER_KEEP=yes\n\n# Flucto CLI\nexport PATH="${legacyBinDir}:$PATH"\nexport USER_TAIL=1\n`,
  );

  runInstallSh(setupDir, ['--install-dir', installDir], {
    HOME: homeDir,
    TEST_EVENT_LOG: logFile,
    FLUCTO_SKIP_AGENT_SKILLS: '1',
  });
  runInstallSh(setupDir, ['--install-dir', installDir], {
    HOME: homeDir,
    TEST_EVENT_LOG: logFile,
    FLUCTO_SKIP_AGENT_SKILLS: '1',
  });

  const updated = fs.readFileSync(profilePath, 'utf8');
  assert.ok(updated.includes('export USER_KEEP=yes'), 'unrelated user lines must be preserved');
  assert.ok(updated.includes('export USER_TAIL=1'), 'trailing unrelated user lines must be preserved');
  assert.ok(!updated.includes(`export PATH="${legacyBinDir}:$PATH"`), 'legacy binDir PATH entry must be removed');
  const shimMatches = updated.split('\n').filter((line) => line.includes(path.join(installDir, 'shims')));
  assert.equal(shimMatches.length, 1, `expected exactly one shims PATH entry, got:\n${updated}`);
});

test('install.sh anchors Node SHASUMS256.txt lookup and install.ps1 enforces TLS 1.2, shims PATH isolation, and skill dedup', () => {
  const sh = fs.readFileSync(INSTALL_SH, 'utf8');
  assert.match(sh, /grep\s+-E\s+"\^\[0-9a-fA-F\]\{64\}/, 'install.sh must anchor SHASUMS256.txt regex');
  assert.ok(!sh.includes('cat > "$MARKER" <<EOF'), 'install.sh must not write JSON marker via unescaped heredoc');

  const ps1 = fs.readFileSync(INSTALL_PS1, 'utf8');
  assert.match(ps1, /SecurityProtocolType\]::Tls12/, 'install.ps1 must enforce TLS 1.2 for Windows PowerShell 5.1');
  assert.match(ps1, /\^\(\[0-9a-fA-F\]\{64\}\)\\s\+\(node-v24/, 'install.ps1 must anchor SHASUMS256.txt regex');
  assert.match(ps1, /UTF8Encoding\]::new\(\$false\)/, 'install.ps1 must write BOM-free UTF-8 marker JSON');
  assert.match(ps1, /Join-Path \$InstallDir 'shims'/, 'install.ps1 must create a dedicated shims directory');
  assert.match(ps1, /flucto\.cmd/, 'install.ps1 must create shims\\flucto.cmd');
  assert.match(ps1, /fl\.cmd/, 'install.ps1 must create shims\\fl.cmd');
  assert.match(ps1, /%~dp0\.\.\\node\.exe/, 'Windows shims must invoke the private node.exe directly');
  assert.match(ps1, /shimDir/, 'install.ps1 must record shimDir in marker');
  assert.match(ps1, /FLUCTO_SKIP_AGENT_SKILLS/, 'install.ps1 must suppress duplicate postinstall skill install');
  assert.ok(!ps1.includes('foreach ($entry in @($InstallDir, $binDir))'), 'install.ps1 must not add InstallDir or binDir to User PATH');
});
