import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { createExecutableFixtures } from './executable-fixtures.mjs';

import { parseCliArgs, CliUsageError } from '../dist-electron/cli/args.js';
import { createMultiJobOutputDir, slugifyJobLabel } from '../dist-electron/cli/jobOutput.js';
import { parseBatchFileContent, runWithConcurrency } from '../dist-electron/main/services/batch.js';
import { checkBinaryHealth, hasUsableFfprobe, resolveCliBinaries } from '../dist-electron/main/services/binaryResolver.js';
import { pinnedAvSourceFor, setupUtilities } from '../dist-electron/main/services/binaryInstaller.js';
import { applyCliUpdate, checkForCliUpdate, downloadCliUpdate, parseChecksumManifest, verifySha256 } from '../dist-electron/main/services/cliUpdater.js';
import { compareVersions, parseGitHubRelease } from '../dist-electron/main/services/githubRelease.js';
import { parseDownloadProgress } from '../dist-electron/main/services/mediaDownload.js';
import { normalizeTranscriptSettings, saveMarkdownFile, transcriptWordCount } from '../dist-electron/main/services/transcriptMarkdown.js';

const tempDirs = [];
const makeTempDir = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-cli-test-'));
  tempDirs.push(directory);
  return directory;
};
after(() => {
  for (const directory of tempDirs) fs.rmSync(directory, { recursive: true, force: true });
});

const writeExecutable = createExecutableFixtures();

const updateAssets = [
  { name: 'Flucto-1.10.0-x64-setup.exe', browser_download_url: 'https://example.test/setup.exe', size: 10, content_type: 'application/octet-stream' },
  { name: 'Flucto-1.10.0-universal.dmg', browser_download_url: 'https://example.test/universal.dmg', size: 10, content_type: 'application/octet-stream' },
  { name: 'Flucto-1.10.0-universal.zip', browser_download_url: 'https://example.test/universal.zip', size: 10, content_type: 'application/octet-stream' },
  { name: 'Flucto-1.10.0-arm64.zip', browser_download_url: 'https://example.test/arm64.zip', size: 10, content_type: 'application/octet-stream' },
  { name: 'Flucto-1.10.0-arm64-setup.exe', browser_download_url: 'https://example.test/arm64-setup.exe', size: 10, content_type: 'application/octet-stream' },
  { name: 'Flucto-1.10.0-x86_64.AppImage', browser_download_url: 'https://example.test/flucto.AppImage', size: 11, content_type: 'application/octet-stream' },
  { name: 'Flucto-1.10.0-cli-setup.zip', browser_download_url: 'https://example.test/cli-setup.zip', size: 13, content_type: 'application/zip' },
  { name: 'checksums-sha256.txt', browser_download_url: 'https://example.test/checksums.txt', size: 12, content_type: 'text/plain' },
];
const expectedUpdateAsset = 'Flucto-1.10.0-cli-setup.zip';

test('CLI parser handles transcript stdout/json flags and defaults', () => {
  const options = parseCliArgs(['transcript', 'https://example.test/video', '--stdout', '--json', '--language', 'auto', '--no-timestamps']);
  assert.equal(options.command, 'transcript');
  assert.equal(options.positional[0], 'https://example.test/video');
  assert.equal(options.stdout, true);
  assert.equal(options.json, true);
  assert.equal(options.language, 'auto');
  assert.equal(options.timestamps, false);
});

test('CLI parser handles channel to-md nested command and limit/out flags', () => {
  const nested = parseCliArgs(['channel', 'to-md', '@learn-ai-lab', '--limit', '20', '--out', './notes', '--json']);
  assert.equal(nested.command, 'channel-to-md');
  assert.equal(nested.positional[0], '@learn-ai-lab');
  assert.equal(nested.limit, 20);
  assert.equal(nested.outputDir, './notes');
  assert.equal(nested.json, true);

  const flat = parseCliArgs(['channel-to-md', 'https://youtube.com/@x', '--limit', '5', '-o', '/tmp/md']);
  assert.equal(flat.command, 'channel-to-md');
  assert.equal(flat.limit, 5);
  assert.equal(flat.outputDir, '/tmp/md');

  assert.throws(() => parseCliArgs(['channel', 'wat', '@x']), /channel subcommand/);
  assert.throws(() => parseCliArgs(['channel', 'to-md']), /exactly one channel/);
});

test('CLI Codex vision mode requires only a model and local Codex CLI authentication', () => {
  const keys = ['FLUCTO_VISION_PROVIDER', 'FLUCTO_VISION_MODEL', 'FLUCTO_VISION_BASE_URL', 'FLUCTO_VISION_API_KEY', 'FLUCTO_CODEX_PATH'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    process.env.FLUCTO_VISION_PROVIDER = 'codex-cli';
    process.env.FLUCTO_VISION_MODEL = 'gpt-6-luna';
    delete process.env.FLUCTO_VISION_BASE_URL;
    delete process.env.FLUCTO_VISION_API_KEY;
    process.env.FLUCTO_CODEX_PATH = '/tmp/codex';
    const options = parseCliArgs(['analyze', 'video.mp4', '--craft', 'craft', '--allow-vision-api']);
    assert.equal(options.allowVisionApi, true);
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('multi-file job folders are created as dedicated subdirectories', () => {
  const temp = makeTempDir();
  assert.equal(slugifyJobLabel('@LIFECODEofficial'), 'LIFECODEofficial');
  const jobA = createMultiJobOutputDir(temp, 'channel-md', '라이프코드 LIFECODE');
  const jobB = createMultiJobOutputDir(temp, 'batch-md', 'urls');
  const craftJob = createMultiJobOutputDir(temp, 'craft', 'reference-video');
  assert.ok(jobA.startsWith(temp));
  assert.ok(jobB.startsWith(temp));
  assert.ok(craftJob.startsWith(temp));
  assert.notEqual(jobA, jobB);
  assert.ok(fs.existsSync(jobA));
  assert.ok(fs.existsSync(jobB));
  assert.ok(fs.existsSync(craftJob));
  assert.match(path.basename(jobA), /channel-md-/);
  assert.match(path.basename(jobB), /batch-md-/);
  assert.match(path.basename(craftJob), /craft-/);
});

test('normalizeChannelTarget expands handles and @ URLs', async () => {
  const { normalizeChannelTarget } = await import('../dist-electron/main/services/mediaInfo.js');
  assert.equal(normalizeChannelTarget('@learn-ai-lab'), 'https://www.youtube.com/@learn-ai-lab/videos');
  assert.equal(normalizeChannelTarget('learn-ai-lab'), 'https://www.youtube.com/@learn-ai-lab/videos');
  assert.equal(
    normalizeChannelTarget('https://www.youtube.com/@learn-ai-lab'),
    'https://www.youtube.com/@learn-ai-lab/videos',
  );
  assert.equal(
    normalizeChannelTarget('https://www.youtube.com/@learn-ai-lab/videos'),
    'https://www.youtube.com/@learn-ai-lab/videos',
  );
});

test('CLI parser rejects unknown commands and invalid download formats', () => {
  assert.throws(() => parseCliArgs(['wat']), CliUsageError);
  assert.throws(() => parseCliArgs(['download', 'https://example.test/video', '--format', 'md']), /download supports only mp4 or mp3/);
});

test('CLI analyze URL requires explicit download consent while local-file analysis does not', () => {
  const local = parseCliArgs(['analyze', './reference.mp4', '--craft', './craft']);
  assert.equal(local.allowDownload, false);
  assert.equal(local.craftDir, './craft');
  assert.throws(() => parseCliArgs(['analyze', 'https://www.youtube.com/watch?v=abc', '--craft', './craft']), /--allow-download/);
  const remote = parseCliArgs(['analyze', 'https://www.youtube.com/watch?v=abc', '--craft', './craft', '--allow-download']);
  assert.equal(remote.allowDownload, true);
});

test('CLI parser handles setup and update commands', () => {
  const setup = parseCliArgs(['setup', '--check-only', '--force', '--bin-dir', '/tmp/flucto-bin', '--json']);
  assert.equal(setup.command, 'setup');
  assert.equal(setup.checkOnly, true);
  assert.equal(setup.force, true);
  assert.equal(setup.binDir, '/tmp/flucto-bin');

  const update = parseCliArgs(['update', 'download', '--output-dir', '/tmp/releases', '--json']);
  assert.equal(update.command, 'update');
  assert.equal(update.updateAction, 'download');
  assert.equal(update.outputDir, '/tmp/releases');

  const apply = parseCliArgs(['update', 'apply', '--json']);
  assert.equal(apply.updateAction, 'apply');
});


test('CLI parser defaults batch md and channel concurrency to 1 and accepts network flags', () => {
  const batchMd = parseCliArgs(['batch', './urls.txt', '--format', 'md']);
  assert.equal(batchMd.command, 'batch');
  assert.equal(batchMd.format, 'md');
  assert.equal(batchMd.concurrency, 1);

  const batchMp4 = parseCliArgs(['batch', './urls.txt', '--format', 'mp4']);
  assert.equal(batchMp4.concurrency, 2);

  const channel = parseCliArgs(['channel', 'to-md', '@x']);
  assert.equal(channel.concurrency, 1);

  const network = parseCliArgs([
    'md',
    'https://example.test/video',
    '--cookies', '/tmp/cookies.txt',
    '--cookies-from-browser', 'chrome:Default',
    '--proxy', 'socks5://127.0.0.1:9050',
    '--impersonate', 'chrome',
  ]);
  assert.equal(network.cookies, '/tmp/cookies.txt');
  assert.equal(network.cookiesFromBrowser, 'chrome:Default');
  assert.equal(network.proxy, 'socks5://127.0.0.1:9050');
  assert.equal(network.impersonate, 'chrome');
});

test('CLI parser accepts short command and option aliases', () => {
  const download = parseCliArgs(['d', 'https://example.test/video', '-f', 'mp3', '-o', '/tmp/out', '-j']);
  assert.equal(download.command, 'download');
  assert.equal(download.format, 'mp3');
  assert.equal(download.outputDir, '/tmp/out');
  assert.equal(download.json, true);

  const transcript = parseCliArgs(['t', 'https://example.test/video', '-l', 'auto', '-s', '-j']);
  assert.equal(transcript.command, 'transcript');
  assert.equal(transcript.language, 'auto');
  assert.equal(transcript.stdout, true);
  assert.equal(transcript.json, true);

  const languages = parseCliArgs(['l', 'https://example.test/video']);
  assert.equal(languages.command, 'languages');

  const doctor = parseCliArgs(['doc']);
  assert.equal(doctor.command, 'doctor');

  const version = parseCliArgs(['v']);
  assert.equal(version.command, 'version');
});

test('batch parser matches desktop comment and blank-line rules', () => {
  assert.deepEqual(
    parseBatchFileContent('\n# comment\nhttps://one.example\n; skipped\n] skipped\n https://two.example \n'),
    ['https://one.example', 'https://two.example'],
  );
});

test('runWithConcurrency preserves input order', async () => {
  const results = await runWithConcurrency([3, 1, 2], 2, async (value) => value * 2);
  assert.deepEqual(results, [6, 2, 4]);
});

test('binary resolver prefers explicit paths and health check verifies executables', () => {
  const temp = makeTempDir();
  const ytDlp = path.join(temp, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const ffmpeg = path.join(temp, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  writeExecutable(ytDlp);
  writeExecutable(ffmpeg);
  const ffprobe = path.join(temp, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  writeExecutable(ffprobe);

  const binaries = resolveCliBinaries({ ytDlpPath: ytDlp, ffmpegPath: ffmpeg, env: { PATH: '' }, cwd: temp });
  assert.deepEqual(binaries, { ytDlpPath: ytDlp, ffmpegPath: ffmpeg });
  assert.deepEqual(checkBinaryHealth(binaries).missing, []);
  assert.equal(hasUsableFfprobe(ffmpeg), true);
  fs.unlinkSync(ffprobe);
  assert.equal(hasUsableFfprobe(ffmpeg), false);
});

test('setupUtilities check-only validates provided bin dir without downloading', async () => {
  const temp = makeTempDir();
  const ytDlp = path.join(temp, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const ffmpeg = path.join(temp, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  writeExecutable(ytDlp, '2026.01.01');
  const pinnedVersion = pinnedAvSourceFor('ffmpeg', process.platform, process.arch).expectedVersionPrefix;
  writeExecutable(ffmpeg, `ffmpeg version ${pinnedVersion}`);
  writeExecutable(path.join(temp, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), `ffprobe version ${pinnedVersion}`);

  const result = await setupUtilities({ binDir: temp, checkOnly: true, env: { PATH: '' }, cwd: temp });
  assert.equal(result.valid, true);
  assert.deepEqual(result.missing, []);
  assert.equal(result.utilities.map((utility) => utility.status).join(','), 'present,present,present');
  assert.deepEqual(result.utilities.map(({ name, version }) => ({ name, version })), [
    { name: 'yt-dlp', version: '2026.01.01' },
    { name: 'ffmpeg', version: `ffmpeg version ${pinnedVersion}` },
    { name: 'ffprobe', version: `ffprobe version ${pinnedVersion}` },
  ]);
});

test('setupUtilities check-only reports missing target bin dir even when PATH has binaries', async () => {
  const pathBin = makeTempDir();
  const emptyTarget = makeTempDir();
  const ytDlp = path.join(pathBin, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const ffmpeg = path.join(pathBin, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  writeExecutable(ytDlp);
  writeExecutable(ffmpeg);

  const result = await setupUtilities({ binDir: emptyTarget, checkOnly: true, env: { PATH: pathBin }, cwd: emptyTarget });
  assert.equal(result.valid, false);
  assert.deepEqual(result.missing, ['yt-dlp', 'ffmpeg', 'ffprobe']);
  assert.equal(result.utilities.map((utility) => utility.status).join(','), 'missing,failed,failed');
});

test('setupUtilities force does not overwrite explicit binary paths', async () => {
  const temp = makeTempDir();
  const ytDlp = path.join(temp, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  const ffmpeg = path.join(temp, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  writeExecutable(ytDlp, 'original-yt-dlp');
  writeExecutable(ffmpeg, 'ffmpeg version 8.1.2');
  writeExecutable(path.join(temp, process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'), 'ffprobe version 8.1.2');
  const originalYtDlp = fs.readFileSync(ytDlp, 'utf8');
  const originalFfmpeg = fs.readFileSync(ffmpeg, 'utf8');

  const result = await setupUtilities({ ytDlpPath: ytDlp, ffmpegPath: ffmpeg, force: true, env: { PATH: '' }, cwd: temp });
  assert.equal(result.valid, true);
  assert.equal(fs.readFileSync(ytDlp, 'utf8'), originalYtDlp);
  assert.equal(fs.readFileSync(ffmpeg, 'utf8'), originalFfmpeg);
});


test('download progress parser extracts percentage, speed and ETA', () => {
  assert.deepEqual(parseDownloadProgress('[download] 42.5% of 10.00MiB at 1.25MiB/s ETA 00:12'), {
    progress: 42.5,
    speed: '1.25MiB/s',
    eta: '00:12',
  });
});

test('transcript settings normalize auto sentinel and default missing fields', () => {
  const settings = normalizeTranscriptSettings({ language: 'auto', includeTimestamps: false });
  assert.equal(settings.language, null);
  assert.equal(settings.includeTimestamps, false);
  assert.equal(settings.includeMetadata, true);
  assert.equal(settings.saveMarkdownFile, true);
});

test('markdown saver allocates unique filenames and word count ignores whitespace', () => {
  const temp = makeTempDir();
  const first = saveMarkdownFile(temp, 'Test/Video', 'hello world');
  const second = saveMarkdownFile(temp, 'Test/Video', 'hello again');
  assert.notEqual(first, second);
  assert.match(path.basename(first), /^TestVideo_\d{8}\.md$/);
  assert.match(path.basename(second), /^TestVideo_\d{8}-2\.md$/);
  assert.equal(transcriptWordCount('  hello   world\nagain  '), 3);
});

test('GitHub release helpers parse versions, choose assets, and report update checks', async () => {
  const release = parseGitHubRelease({
    tag_name: 'v1.10.0',
    html_url: 'https://github.com/DeclanJeon/flucto/releases/tag/v1.10.0',
    published_at: '2026-07-06T00:00:00Z',
    assets: updateAssets,
  });

  assert.equal(compareVersions('1.10.0', '1.9.1'), 1);
  assert.equal(release.version, '1.10.0');

  const check = await checkForCliUpdate({ currentVersion: '1.9.1', release });
  assert.equal(check.updateAvailable, true);
  assert.equal(check.recommendedAsset, expectedUpdateAsset);
});

test('CLI update never recommends a desktop installer when the CLI archive is absent', async () => {
  const release = parseGitHubRelease({
    tag_name: 'v1.10.0',
    assets: updateAssets.filter((asset) => !asset.name.includes('-cli-setup.zip')),
  });
  const check = await checkForCliUpdate({ currentVersion: '1.9.1', release });
  assert.equal(check.recommendedAsset, null);
});



test('downloadCliUpdate verifies checksums and never leaves a corrupt final file', async () => {
  const payload = Buffer.from('real cli setup archive bytes');
  const goodHash = createHash('sha256').update(payload).digest('hex');
  const release = parseGitHubRelease({
    tag_name: 'v1.10.0',
    assets: updateAssets,
  });
  const outputDir = makeTempDir();
  const finalPath = path.join(outputDir, expectedUpdateAsset);

  // Tampered manifest: download succeeds, checksum fails, final path stays clean.
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('checksums.txt')) {
      return new Response(`${'0'.repeat(64)}  ${expectedUpdateAsset}\n`);
    }
    return new Response(payload, { headers: { 'content-length': String(payload.length) } });
  };
  try {
    await assert.rejects(
      () => downloadCliUpdate({ currentVersion: '1.9.1', outputDir, release }),
      /Checksum verification failed/,
    );
    assert.equal(fs.existsSync(finalPath), false);
    assert.equal(fs.readdirSync(outputDir).filter((n) => !n.startsWith('.')).length, 0);

    // Correct manifest: verified bytes land at the final name.
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('checksums.txt')) {
        return new Response(`${goodHash}  ${expectedUpdateAsset}\n`);
      }
      return new Response(payload, { headers: { 'content-length': String(payload.length) } });
    };
    const result = await downloadCliUpdate({ currentVersion: '1.9.1', outputDir, release });
    assert.equal(result.downloaded, true);
    assert.equal(result.checksumVerified, true);
    assert.equal(result.path, finalPath);
    assert.equal(fs.readFileSync(finalPath).toString(), payload.toString());
    assert.equal(fs.readdirSync(outputDir).filter((n) => n.startsWith('.flucto-dl-')).length, 0);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
test('checksum failure preserves a previously downloaded verified installer', async () => {
  const outputDir = makeTempDir();
  const finalPath = path.join(outputDir, expectedUpdateAsset);
  const verifiedBytes = Buffer.from('previous verified CLI installer');
  fs.writeFileSync(finalPath, verifiedBytes);
  const release = parseGitHubRelease({ tag_name: 'v1.10.0', assets: updateAssets });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => String(url).endsWith('checksums.txt')
    ? new Response(`${'0'.repeat(64)}  ${expectedUpdateAsset}\n`)
    : new Response('tampered replacement');
  try {
    await assert.rejects(() => downloadCliUpdate({ currentVersion: '1.9.1', outputDir, release }), /Checksum verification failed/);
    assert.deepEqual(fs.readFileSync(finalPath), verifiedBytes);
  } finally {
    globalThis.fetch = previousFetch;
  }
});


test('downloadCliUpdate fails when checksum manifest omits selected asset', async () => {
  const release = parseGitHubRelease({
    tag_name: 'v1.10.0',
    html_url: 'https://github.com/DeclanJeon/flucto/releases/tag/v1.10.0',
    published_at: '2026-07-06T00:00:00Z',
    assets: updateAssets,
  });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('checksums.txt')) {
      return new Response('b3f33710e86e05e2d982a508900ac82501875a586be829837679c6efa381037b  Other.AppImage\n');
    }
    return new Response('release-asset');
  };
  try {
    await assert.rejects(
      () => downloadCliUpdate({ currentVersion: '1.9.1', outputDir: makeTempDir(), release }),
      /Checksum manifest does not include/,
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('checksum helpers verify files', async () => {
  const temp = makeTempDir();
  const asset = path.join(temp, 'Flucto.AppImage');
  fs.writeFileSync(asset, 'release-asset', 'utf8');
  const hash = 'b3f33710e86e05e2d982a508900ac82501875a586be829837679c6efa381037b';
  const manifest = parseChecksumManifest(`${hash}  ${asset}\n`);
  assert.equal(manifest.entries.get('Flucto.AppImage'), hash);
  assert.equal(await verifySha256(asset, hash), true);

});


test('update apply in source installs points at git instead of release assets', async () => {
  const result = await applyCliUpdate({ currentVersion: '1.9.1', installMode: 'source' });
  assert.equal(result.applied, false);
  assert.match(result.next, /git pull/);
});

// ---- private-install update from the GitHub release tarball ----
const AdmZip = (await import('adm-zip')).default;

const makePrivateInstall = (version) => {
  const root = makeTempDir();
  fs.writeFileSync(path.join(root, 'flucto-cli-install.json'), '{}');
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'node'), '');
  fs.mkdirSync(path.join(root, 'lib', 'node_modules', 'npm', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), '');
  const pkgDir = path.join(root, 'lib', 'node_modules', 'flucto');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'flucto', version }));
  return { root, modulePath: path.join(pkgDir, 'dist-electron', 'main', 'services', 'cliUpdater.js'), pkgDir };
};

const makeReleaseFixture = ({ version, withTgz = true, badChecksum = false }) => {
  const zip = new AdmZip();
  if (withTgz) zip.addFile(`flucto-${version}.tgz`, Buffer.from('fake-tarball'));
  zip.addFile('install.sh', Buffer.from('#!/bin/sh\n'));
  const zipBuffer = zip.toBuffer();
  const zipName = `Flucto-${version}-cli-setup.zip`;
  const hash = badChecksum ? '0'.repeat(64) : createHash('sha256').update(zipBuffer).digest('hex');
  const release = parseGitHubRelease({
    tag_name: `v${version}`, html_url: 'https://example.test/r', published_at: '2026-01-01T00:00:00Z',
    assets: [
      { name: zipName, browser_download_url: 'https://example.test/cli.zip', size: zipBuffer.length, content_type: 'application/zip' },
      { name: 'checksums-sha256.txt', browser_download_url: 'https://example.test/sums.txt', size: 10, content_type: 'text/plain' },
    ],
  });
  const fetchImpl = async (url) => (String(url).endsWith('sums.txt')
    ? new Response(`${hash}  ${zipName}\n`)
    : new Response(zipBuffer));
  return { release, fetchImpl };
};

test('private update installs the release tarball extracted from the verified setup zip and confirms the version', async () => {
  const { root, modulePath, pkgDir } = makePrivateInstall('1.25.0');
  const { release, fetchImpl } = makeReleaseFixture({ version: '1.25.1' });
  const calls = [];
  const execImpl = async (file, args) => {
    calls.push({ file, args });
    const tgz = args.at(-1);
    assert.ok(fs.readFileSync(tgz, 'utf8') === 'fake-tarball', 'npm must receive the extracted tarball');
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'flucto', version: '1.25.1' }));
    return { failed: false, stdout: '', stderr: '' };
  };
  const result = await applyCliUpdate({ currentVersion: '1.25.0', release, fetchImpl, execImpl, modulePath });
  assert.equal(result.applied, true, result.reason);
  assert.equal(result.installedVersion, '1.25.1');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args.slice(1, 5), ['install', '-g', '--prefix', root]);
  assert.match(calls[0].args.at(-1), /flucto-1\.25\.1\.tgz$/);
});

test('private update fails instead of claiming success when the installed version did not change', async () => {
  const { modulePath } = makePrivateInstall('1.25.0');
  const { release, fetchImpl } = makeReleaseFixture({ version: '1.25.1' });
  const execImpl = async () => ({ failed: false, stdout: '', stderr: '' }); // npm "succeeds" but installs nothing new
  const result = await applyCliUpdate({ currentVersion: '1.25.0', release, fetchImpl, execImpl, modulePath });
  assert.equal(result.applied, false);
  assert.match(result.reason, /1\.25\.0.*1\.25\.1|expected 1\.25\.1/);
});

test('private update refuses a setup zip that fails checksum verification and never runs npm', async () => {
  const { modulePath } = makePrivateInstall('1.25.0');
  const { release, fetchImpl } = makeReleaseFixture({ version: '1.25.1', badChecksum: true });
  let ran = false;
  const execImpl = async () => { ran = true; return { failed: false, stdout: '', stderr: '' }; };
  const result = await applyCliUpdate({ currentVersion: '1.25.0', release, fetchImpl, execImpl, modulePath });
  assert.equal(result.applied, false);
  assert.equal(ran, false);
});

test('private update reports a setup zip without a tarball', async () => {
  const { modulePath } = makePrivateInstall('1.25.0');
  const { release, fetchImpl } = makeReleaseFixture({ version: '1.25.1', withTgz: false });
  const result = await applyCliUpdate({ currentVersion: '1.25.0', release, fetchImpl, execImpl: async () => ({ failed: false, stdout: '', stderr: '' }), modulePath });
  assert.equal(result.applied, false);
  assert.match(result.reason, /tarball/i);
});

test('private update is a no-op when already on the latest release', async () => {
  const { modulePath } = makePrivateInstall('1.25.1');
  const { release, fetchImpl } = makeReleaseFixture({ version: '1.25.1' });
  let ran = false;
  const result = await applyCliUpdate({ currentVersion: '1.25.1', release, fetchImpl, execImpl: async () => { ran = true; return { failed: false }; }, modulePath });
  assert.equal(result.applied, false);
  assert.equal(result.upToDate, true);
  assert.equal(ran, false);
});

test('npm-mode update refuses to report success while the npm registry lags the GitHub release', async () => {
  const { release } = makeReleaseFixture({ version: '1.25.1' });
  const calls = [];
  const execImpl = async (file, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'view') return { failed: false, stdout: '1.25.0\n', stderr: '' };
    return { failed: false, stdout: '', stderr: '' };
  };
  const result = await applyCliUpdate({ currentVersion: '1.25.0', release, execImpl, installMode: 'npm', modulePath: '/usr/lib/node_modules/flucto/x.js' });
  assert.equal(result.applied, false);
  assert.match(result.reason, /registry/i);
  assert.match(result.next, /update download/);
  assert.ok(!calls.some((c) => c.startsWith('install')), 'must not reinstall the same stale version');
});

test('CLI analyze prepare/merge/status parse subcommands, flags and usage errors', () => {
  const prepare = parseCliArgs(['analyze', 'prepare', './ref.mp4', '--subs', 'a.vtt', '--sub-lang', 'ko', '--detail', '12.5-20', '--batch-size', '5', '-o', '/tmp/job']);
  assert.equal(prepare.analyzeSubcommand, 'prepare');
  assert.equal(prepare.craftDir, undefined);
  assert.equal(prepare.subs, 'a.vtt');
  assert.equal(prepare.subLang, 'ko');
  assert.deepEqual(prepare.detail, { startS: 12.5, endS: 20 });
  assert.equal(prepare.batchSize, 5);
  assert.equal(prepare.outputDirExplicit, true);
  assert.equal(prepare.minCutGapS, 0.3);
  assert.equal(prepare.transitions, 'refined');
  assert.equal(parseCliArgs(['analyze', 'prepare', './ref.mp4', '--transitions', 'basic']).transitions, 'basic');
  assert.throws(() => parseCliArgs(['analyze', 'prepare', './ref.mp4', '--transitions', 'magic']), /--transitions/);
  assert.equal(parseCliArgs(['analyze', 'prepare', './ref.mp4', '--min-cut-gap', '0.2']).minCutGapS, 0.2);
  assert.throws(() => parseCliArgs(['analyze', 'prepare', './ref.mp4', '--min-cut-gap', '0.01']), /--min-cut-gap/);

  const merge = parseCliArgs(['analyze', 'merge', '/tmp/job', '--keep-frames', '--export', 'action-shots', '--export', 'prompt-blocks,vpr-draft,action-shots']);
  assert.equal(merge.analyzeSubcommand, 'merge');
  assert.equal(merge.keepFrames, true);
  assert.deepEqual(merge.exports, ['action-shots', 'prompt-blocks', 'vpr-draft']);
  const status = parseCliArgs(['analyze', 'status', '/tmp/job']);
  assert.equal(status.analyzeSubcommand, 'status');
  assert.equal(status.batchSize, 10);
  assert.equal(status.keepFrames, false);
  assert.deepEqual(status.exports, []);

  const withoutOutputDir = parseCliArgs(['analyze', 'prepare', './ref.mp4']);
  assert.equal(withoutOutputDir.outputDirExplicit, false);
  process.env.FLUCTO_OUTPUT_DIR = '/tmp/env-output';
  try {
    const fromEnv = parseCliArgs(['analyze', 'prepare', './ref.mp4']);
    assert.equal(fromEnv.outputDir, '/tmp/env-output');
    assert.equal(fromEnv.outputDirExplicit, false, 'FLUCTO_OUTPUT_DIR is a base dir, not an explicit job dir');
    assert.equal(parseCliArgs(['analyze', 'prepare', './ref.mp4', '--out', '/tmp/job']).outputDirExplicit, true);
  } finally {
    delete process.env.FLUCTO_OUTPUT_DIR;
  }

  assert.throws(() => parseCliArgs(['analyze', 'prepare']), CliUsageError);
  assert.throws(() => parseCliArgs(['analyze', 'merge']), CliUsageError);
  assert.throws(() => parseCliArgs(['analyze', 'prepare', 'https://www.youtube.com/watch?v=abc']), /--allow-download/);
  assert.equal(parseCliArgs(['analyze', 'prepare', 'https://www.youtube.com/watch?v=abc', '--allow-download']).allowDownload, true);
  assert.throws(() => parseCliArgs(['analyze', 'prepare', 'a.mp4', '--detail', '5-2']), /--detail/);
  assert.throws(() => parseCliArgs(['analyze', 'prepare', 'a.mp4', '--detail', 'abc']), /--detail/);
  assert.throws(() => parseCliArgs(['analyze', 'prepare', 'a.mp4', '--batch-size', '0']), /--batch-size/);
  assert.throws(() => parseCliArgs(['analyze', 'prepare', 'a.mp4', '--batch-size', '51']), /--batch-size/);
  assert.throws(() => parseCliArgs(['analyze', 'merge', 'dir', '--export', 'bogus']), /--export/);
  assert.throws(() => parseCliArgs(['analyze', './x.mp4']), /--craft/);
});

test('CLI analyze subcommands refuse --dry-run while the legacy estimate keeps it', () => {
  for (const argv of [['analyze', 'prepare', 'a.mp4'], ['analyze', 'merge', '/tmp/job'], ['analyze', 'status', '/tmp/job']]) {
    assert.throws(() => parseCliArgs([...argv, '--dry-run']), /--dry-run/, argv.join(' '));
  }
  assert.equal(parseCliArgs(['analyze', './ref.mp4', '--craft', './craft', '--dry-run']).dryRun, true);
});

test('CLI analyze status reports pending, incomplete, invalid batches and ignored label files', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = path.resolve('dist-electron/cli/index.js');
  const dir = makeTempDir();
  const shotIds = ['S001', 'S002', 'S003'];
  const signals = { motion: 0.2, cutScoreMax: 0.9, lumaMean: 100, lumaStddev: 5, brightnessTrend: 0.1, audioRmsMean: null, silenceRatio: null };
  const segmentation = { mode: 'full', reason: null };
  const videoPath = path.join(dir, 'input.mp4');
  fs.writeFileSync(videoPath, 'test-video-placeholder');
  fs.writeFileSync(path.join(dir, 'prepare-state.json'), JSON.stringify({
    version: 1, videoPath, sourceUrl: null, videoSha256: 'a'.repeat(64),
    probe: { path: videoPath, durationS: 3, width: 320, height: 240, fps: 10, hasAudio: false },
    segmentation,
    windows: shotIds.map((_, index) => ({ index, startS: index, endS: index + 1, cutType: 'HARD-CUT', outgoingBoundaryCandidate: null })),
    signals: Object.fromEntries(shotIds.map((shotId) => [shotId, signals])),
    camera: {}, dialogue: {}, dialogueSource: { kind: 'none', language: null, automatic: null },
    warnings: [], createdAt: new Date(0).toISOString(),
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'labeling-request.json'), JSON.stringify({
    version: 1, instructions: 'test', schemaPath: 'schema.json', labelsDir: path.join(dir, 'labels'), batchSize: 2,
    segmentationMode: segmentation, dialogueSource: { kind: 'none', language: null, automatic: null },
    batches: [{ batchId: 'B001', shotIds: ['S001', 'S002'] }, { batchId: 'B002', shotIds: ['S003'] }],
    shots: shotIds.map((shotId, index) => ({
      shotId, startS: index, endS: index + 1, startTimecode: '00:00:00.000', endTimecode: '00:00:01.000',
      sheets: [], signals, cameraMotionMeasured: null, dialogue: [],
    })),
  }), 'utf8');
  fs.mkdirSync(path.join(dir, 'labels'));
  // B001 covers only the first of its two shots; the "fixed" copy is not a request batch file.
  fs.writeFileSync(path.join(dir, 'labels', 'B001.json'), JSON.stringify({
    batchId: 'B001', labeledBy: { agent: 'pi', model: 'test-vision' }, shots: [{ shotId: 'S001', shotSize: 'ms' }],
  }), 'utf8');
  fs.writeFileSync(path.join(dir, 'labels', 'B001-fixed.json'), '{"batchId":"B001"}', 'utf8');

  const json = spawnSync(process.execPath, ['--import', './tests/electron-stub-loader.mjs', cli, 'analyze', 'status', dir, '--json'], { encoding: 'utf8' });
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.equal(report.labeledShots, 1);
  assert.deepEqual(report.pendingBatches, ['B002']);
  assert.deepEqual(report.incompleteBatches, [{ batchId: 'B001', missingShotIds: ['S002'] }]);
  assert.deepEqual(report.unexpectedFiles, ['B001-fixed.json']);

  const text = spawnSync(process.execPath, ['--import', './tests/electron-stub-loader.mjs', cli, 'analyze', 'status', dir], { encoding: 'utf8' });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /incomplete batch B001: S002/);
  assert.match(text.stdout, /pending batches: B002/);
  assert.match(text.stderr, /B001-fixed\.json/, 'notices go to stderr like the other info lines');
});

test('CLI analyze prepare <url> checks the -o directory before it downloads anything', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = path.resolve('dist-electron/cli/index.js');
  const dir = makeTempDir();
  fs.writeFileSync(path.join(dir, 'notes.md'), 'user file', 'utf8');
  const run = spawnSync(process.execPath, [
    '--import', './tests/electron-stub-loader.mjs', cli,
    'analyze', 'prepare', 'https://www.youtube.com/watch?v=neverFetched', '--allow-download', '-o', dir, '--json',
  ], { encoding: 'utf8' });
  assert.equal(run.status, 5, run.stderr);
  assert.match(JSON.parse(run.stdout).error, /notes\.md/);
  assert.deepEqual(fs.readdirSync(dir), ['notes.md'], 'the guard runs before the download creates source/');
});

test('CLI analyze merge and status exit 5 naming prepare-state.json when the dir is not prepared', async () => {
  const { spawnSync } = await import('node:child_process');
  const cli = path.resolve('dist-electron/cli/index.js');
  const dir = makeTempDir();
  for (const subcommand of ['merge', 'status']) {
    const run = spawnSync(process.execPath, ['--import', './tests/electron-stub-loader.mjs', cli, 'analyze', subcommand, dir], { encoding: 'utf8' });
    assert.equal(run.status, 5, run.stderr);
    assert.match(run.stderr, /prepare-state\.json/);
  }
  const json = spawnSync(process.execPath, ['--import', './tests/electron-stub-loader.mjs', cli, 'analyze', 'status', dir, '--json'], { encoding: 'utf8' });
  assert.equal(json.status, 5);
  assert.match(JSON.parse(json.stdout).error, /prepare-state\.json/);
});
