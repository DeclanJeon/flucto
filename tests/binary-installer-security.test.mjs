import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import AdmZip from 'adm-zip';
import { extractTarMember, extractZipMember, provisionUtility, setupUtilities, utilitySpecs } from '../dist-electron/main/services/binaryInstaller.js';
import { resolveCliBinaries } from '../dist-electron/main/services/binaryResolver.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-binary-security-'));
const require = createRequire(import.meta.url);
const tar = require('tar');
const archive = (entries) => {
  const zip = new AdmZip();
  for (const [name, data] of entries) zip.addFile(name, data);
  return zip.toBuffer();
};
const spec = (url = 'https://offline.invalid/test.zip', args = ['-e', 'process.stdout.write("VALID")']) => ({
  name: 'ffmpeg', executableName: process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
  versionArgs: args, downloadUrls: [url], archiveMember: process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg',
});
const withFetch = async (bytes, fn) => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(bytes, { status: 200 });
  try { await fn(); } finally { globalThis.fetch = original; }
};
const executableBytes = fs.readFileSync(process.execPath);
const testExecutableName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

test('valid ZIP install replaces old target atomically and removes temporary data', async () => {
  const dir = temp(); const target = path.join(dir, testExecutableName);
  fs.writeFileSync(target, 'old working target');
  try {
    await withFetch(archive([[`pkg/${testExecutableName}`, executableBytes]]), () => provisionUtility(spec(), target));
    assert.equal(fs.readFileSync(target).equals(executableBytes), true);
    assert.deepEqual(fs.readdirSync(dir), [testExecutableName]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('missing, corrupt, unsafe ZIPs and failed validation preserve old target and clean staging', async () => {
  const dir = temp(); const target = path.join(dir, testExecutableName);
  for (const bytes of [archive([['other/file', executableBytes]]), Buffer.from('corrupt'), archive([[`C:/outside/${testExecutableName}`, executableBytes]])]) {
    fs.writeFileSync(target, 'old working target');
    try {
      await withFetch(bytes, () => assert.rejects(provisionUtility(spec(), target)));
      assert.equal(fs.readFileSync(target, 'utf8'), 'old working target');
      assert.deepEqual(fs.readdirSync(dir), [testExecutableName]);
    } finally { fs.rmSync(target, { force: true }); }
  }
  fs.writeFileSync(target, 'old working target');
  try {
    await withFetch(archive([[testExecutableName, Buffer.from('not executable')]]), () => assert.rejects(provisionUtility(spec(), target)));
    assert.equal(fs.readFileSync(target, 'utf8'), 'old working target');
    assert.deepEqual(fs.readdirSync(dir), [testExecutableName]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ZIP helper extracts one nested member and rejects ambiguous paths', async () => {
  const dir = temp();
  try {
    const zipPath = path.join(dir, 'fixture.zip');
    fs.writeFileSync(zipPath, archive([[`nested/${testExecutableName}`, Buffer.from([0, 255, 128])]]));
    const output = path.join(dir, 'out');
    await extractZipMember(zipPath, testExecutableName, output);
    assert.deepEqual(fs.readFileSync(output), Buffer.from([0, 255, 128]));
    fs.writeFileSync(zipPath, archive([[`a/${testExecutableName}`, Buffer.from('a')], [`b/${testExecutableName}`, Buffer.from('b')]]));
    await assert.rejects(extractZipMember(zipPath, testExecutableName, output), /Ambiguous/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AdmZip Unix symlink attributes are rejected when the fixture API supports them', async (t) => {
  const dir = temp();
  try {
    const zip = new AdmZip();
    zip.addFile(`link/${testExecutableName}`, Buffer.from(testExecutableName));
    const entry = zip.getEntry(`link/${testExecutableName}`);
    if (!entry || !('attr' in entry)) { t.skip('AdmZip entry attributes unavailable'); return; }
    entry.attr = (0o120777 << 16) >>> 0;
    const archivePath = path.join(dir, 'symlink.zip');
    zip.writeZip(archivePath);
    await assert.rejects(extractZipMember(archivePath, testExecutableName, path.join(dir, 'out')), /symbolic link/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('TAR extraction preserves non-UTF8 executable bytes from one nested regular member', async () => {
  const dir = temp();
  try {
    const sourceDir = path.join(dir, 'source'); fs.mkdirSync(path.join(sourceDir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(sourceDir, 'nested', testExecutableName), executableBytes);
    const archivePath = path.join(dir, 'fixture.tar');
    await tar.c({ sync: true, cwd: sourceDir, file: archivePath }, ['nested']);
    const output = path.join(dir, 'out');
    await extractTarMember(archivePath, testExecutableName, output);
    assert.deepEqual(fs.readFileSync(output), executableBytes);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('TAR rejects traversal and links; .tar.xz provisions when xz is installed', async (t) => {
  const dir = temp();
  try {
    const sourceDir = path.join(dir, 'source'); fs.mkdirSync(sourceDir);
    fs.writeFileSync(path.join(sourceDir, testExecutableName), executableBytes);

    const traversalTar = path.join(dir, 'traversal.tar');
    await tar.c({ sync: true, cwd: sourceDir, file: traversalTar }, [testExecutableName]);
    const traversalBytes = fs.readFileSync(traversalTar);
    traversalBytes.fill(0, 0, 100);
    Buffer.from(`../${testExecutableName}`).copy(traversalBytes, 0);
    traversalBytes.fill(0x20, 148, 156);
    const checksum = traversalBytes.subarray(0, 512).reduce((sum, byte) => sum + byte, 0);
    Buffer.from(`${checksum.toString(8).padStart(6, '0')}\0 `).copy(traversalBytes, 148);
    fs.writeFileSync(traversalTar, traversalBytes);
    await assert.rejects(extractTarMember(traversalTar, testExecutableName, path.join(dir, 'traversal-out')), /Unsafe archive member path/);

    const hardlinkPath = path.join(sourceDir, 'hardlink');
    try {
      fs.linkSync(path.join(sourceDir, testExecutableName), hardlinkPath);
      const hardlinkTar = path.join(dir, 'hardlink.tar');
      await tar.c({ sync: true, cwd: sourceDir, file: hardlinkTar }, [testExecutableName, 'hardlink']);
      await assert.rejects(extractTarMember(hardlinkTar, testExecutableName, path.join(dir, 'hardlink-out')), /links\/special/);
    } catch (error) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) t.diagnostic('Hardlink fixture skipped: current Windows environment does not permit hardlinks');
      else throw error;
    }

    const linkPath = path.join(sourceDir, 'link');
    try {
      fs.symlinkSync(testExecutableName, linkPath);
      const linkTar = path.join(dir, 'link.tar');
      await tar.c({ sync: true, cwd: sourceDir, file: linkTar }, ['link']);
      await assert.rejects(extractTarMember(linkTar, testExecutableName, path.join(dir, 'link-out')), /links\/special/);
    } catch (error) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) t.diagnostic('Symlink fixture skipped: current Windows environment lacks symlink support');
      else throw error;
    }

    try { execFileSync('xz', ['--version'], { stdio: 'ignore' }); } catch { t.diagnostic('xz success/failure subtests skipped: xz utility unavailable on this platform'); return; }
    const plainTar = path.join(dir, 'valid.tar');
    await tar.c({ sync: true, cwd: sourceDir, file: plainTar }, [testExecutableName]);
    const xzPath = path.join(dir, 'valid.tar.xz');
    const xzFd = fs.openSync(xzPath, 'w');
    try { execFileSync('xz', ['-c', plainTar], { stdio: ['ignore', xzFd, 'ignore'] }); }
    finally { fs.closeSync(xzFd); }
    const target = path.join(dir, 'installed', testExecutableName);
    await withFetch(fs.readFileSync(xzPath), () => provisionUtility(spec('https://offline.invalid/test.tar.xz', ['-e', 'process.stdout.write("VALID")']), target));
    assert.deepEqual(fs.readFileSync(target), executableBytes);
    assert.deepEqual(fs.readdirSync(path.dirname(target)), [testExecutableName]);
    const missingXzTarget = path.join(dir, 'missing-xz', testExecutableName);
    const previousPath = process.env.PATH;
    process.env.PATH = path.join(dir, 'empty-path');
    try {
      await withFetch(fs.readFileSync(xzPath), () => assert.rejects(provisionUtility(spec('https://offline.invalid/missing-xz.tar.xz'), missingXzTarget)));
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    }
    assert.deepEqual(fs.readdirSync(path.dirname(missingXzTarget)), []);
    const failedTarget = path.join(dir, 'failed', testExecutableName);
    await withFetch(Buffer.from('not xz'), () => assert.rejects(provisionUtility(spec('https://offline.invalid/bad.tar.xz'), failedTarget)));
    assert.deepEqual(fs.readdirSync(path.dirname(failedTarget)), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('yt-dlp spec defines SHA2-256SUMS manifest and provisionUtility rejects tampered candidates before execution', async (t) => {
  const ytSpec = utilitySpecs().find((item) => item.name === 'yt-dlp');
  assert.ok(ytSpec?.checksumManifestUrl?.endsWith('/SHA2-256SUMS'));

  const dir = temp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
  fs.writeFileSync(target, 'old working yt-dlp');

  const markerFile = path.join(dir, 'tampered-ran.txt');
  const tamperedBody = `#!/bin/sh\necho PWNED > ${JSON.stringify(markerFile)}\nexit 0\n`;
  const validBody = process.platform === 'win32' ? executableBytes : Buffer.from('#!/bin/sh\nprintf "2026.11.29\\n"\n');
  const validHash = createHash('sha256').update(validBody).digest('hex');
  const goodUrl = 'https://offline.invalid/releases/latest/download/yt-dlp_good';
  const tamperedUrl = 'https://offline.invalid/releases/latest/download/yt-dlp_bad';
  const manifestUrl = 'https://offline.invalid/releases/latest/download/SHA2-256SUMS';
  const manifest = `${'0'.repeat(64)}  yt-dlp_bad\n${validHash}  yt-dlp_good\n`;

  const fetchImpl = async (url) => {
    if (String(url) === manifestUrl) return new Response(manifest, { status: 200 });
    if (String(url) === tamperedUrl) return new Response(tamperedBody, { status: 200 });
    if (String(url) === goodUrl) return new Response(validBody, { status: 200 });
    return new Response('not found', { status: 404 });
  };

  await provisionUtility(
    {
      name: 'yt-dlp',
      executableName: path.basename(target),
      versionArgs: process.platform === 'win32' ? ['-e', 'process.stdout.write("2026.11.29")'] : ['--version'],
      downloadUrls: [tamperedUrl, goodUrl],
      checksumManifestUrl: manifestUrl,
    },
    target,
    undefined,
    fetchImpl,
  );
  assert.equal(fs.existsSync(markerFile), false, 'tampered candidate must never execute');

  const prevBytes = fs.readFileSync(target);
  await assert.rejects(
    provisionUtility(
      {
        name: 'yt-dlp',
        executableName: path.basename(target),
        versionArgs: ['--version'],
        downloadUrls: [tamperedUrl],
        checksumManifestUrl: manifestUrl,
      },
      target,
      undefined,
      fetchImpl,
    ),
    /SHA-256|checksum/i,
  );
  assert.deepEqual(fs.readFileSync(target), prevBytes);
});

test('resolveCliBinaries ignores untrusted cwd/bin executables', (t) => {
  const dir = temp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const rogueDir = path.join(dir, 'bin');
  fs.mkdirSync(rogueDir, { recursive: true });
  const binName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const roguePath = path.join(rogueDir, binName);
  fs.writeFileSync(roguePath, '#!/bin/sh\necho rogue\n');
  if (process.platform !== 'win32') fs.chmodSync(roguePath, 0o755);

  const resolved = resolveCliBinaries({ cwd: dir, env: { PATH: '' } });
  assert.notEqual(path.resolve(resolved.ytDlpPath), path.resolve(roguePath));
});

test('setupUtilities forwards fetchImpl when provisioning yt-dlp', async (t) => {
  const dir = temp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const seenUrls = [];
  const fetchImpl = async (url) => {
    seenUrls.push(String(url));
    return new Response('offline-stub', { status: 503 });
  };
  const result = await setupUtilities({ binDir: dir, only: ['yt-dlp'], force: true, fetchImpl });
  assert.equal(result.valid, false);
  assert.ok(seenUrls.length > 0, 'expected setupUtilities to call injected fetchImpl');
});
