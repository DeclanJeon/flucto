import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  isLgplVersionOutput,
  parseSha256Manifest,
  provisionYtDlpAtomically,
  validateUniversalSliceArch,
} from '../scripts/setup-binaries.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETUP_BINARIES_PATH = path.join(REPO_ROOT, 'scripts', 'setup-binaries.mjs');

const tempDirs = [];
const makeTempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

const thinMachO = (cputype) => {
  const buf = Buffer.alloc(32);
  buf.writeUInt32BE(0xfeedfacf, 0);
  buf.writeUInt32LE(cputype, 4);
  return buf;
};

test('parseSha256Manifest parses standard SHA2-256SUMS entries and ignores blank lines', () => {
  const hash = 'a'.repeat(64);
  const manifest = parseSha256Manifest(`\n${hash}  yt-dlp_linux\n${'B'.repeat(64)} *yt-dlp.exe\n`);
  assert.equal(manifest.get('yt-dlp_linux'), hash);
  assert.equal(manifest.get('yt-dlp.exe'), 'b'.repeat(64));
});

test('isLgplVersionOutput accepts LGPL builds and rejects --enable-gpl or --enable-nonfree', () => {
  assert.equal(isLgplVersionOutput('ffmpeg version 8.1.2\nconfiguration: --disable-gpl --enable-libmp3lame'), true);
  assert.equal(isLgplVersionOutput('ffmpeg version 8.1.2\nconfiguration: --enable-gpl --enable-libx264'), false);
  assert.equal(isLgplVersionOutput('ffmpeg version 8.1.2\nconfiguration: --enable-nonfree'), false);
});

test('provisionYtDlpAtomically verifies SHA2-256SUMS and preserves existing binary on mismatch or failure', async () => {
  const binDir = makeTempDir('flucto-ytdlp-stage-');
  const name = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  const targetPath = path.join(binDir, name);
  fs.writeFileSync(targetPath, 'existing-working-yt-dlp');

  const payload = Buffer.from('#!/bin/sh\necho 2026.11.30\n');
  const goodHash = sha256Hex(payload);
  const url = `https://example.invalid/download/${name}`;
  const sumsUrl = 'https://example.invalid/download/SHA2-256SUMS';

  // Bad checksum must reject AND leave the existing binary completely untouched.
  await assert.rejects(
    provisionYtDlpAtomically({
      url,
      checksumsUrl: sumsUrl,
      targetPath,
      platform: 'linux',
      fetchImpl: async (reqUrl) => {
        if (reqUrl === sumsUrl) return new Response(`${'0'.repeat(64)}  ${name}\n`, { status: 200 });
        return new Response(payload, { status: 200 });
      },
      validateStaged: () => '2026.11.30',
    }),
    /SHA-256 mismatch/,
  );
  assert.equal(fs.readFileSync(targetPath, 'utf8'), 'existing-working-yt-dlp');
  assert.deepEqual(fs.readdirSync(binDir), [name]);

  // Valid checksum replaces existing binary atomically without colliding on wx flags.
  await provisionYtDlpAtomically({
    url,
    checksumsUrl: sumsUrl,
    targetPath,
    platform: 'linux',
    fetchImpl: async (reqUrl) => {
      if (reqUrl === sumsUrl) return new Response(`${goodHash}  ${name}\n`, { status: 200 });
      return new Response(payload, { status: 200 });
    },
    validateStaged: (stagedPath) => {
      assert.notEqual(stagedPath, targetPath, 'validation must run on staged temp file before swap');
      return '2026.11.30';
    },
  });
  assert.deepEqual(fs.readFileSync(targetPath), payload);
  assert.deepEqual(fs.readdirSync(binDir), [name]);
});

test('validateUniversalSliceArch checks Mach-O headers without executing foreign CPU slices', () => {
  const dir = makeTempDir('flucto-slice-');
  const x64File = path.join(dir, 'ffmpeg-x64');
  const arm64File = path.join(dir, 'ffmpeg-arm64');
  fs.writeFileSync(x64File, thinMachO(0x01000007));
  fs.writeFileSync(arm64File, thinMachO(0x0100000c));

  assert.doesNotThrow(() => validateUniversalSliceArch(x64File, 'x64', 'ffmpeg'));
  assert.doesNotThrow(() => validateUniversalSliceArch(arm64File, 'arm64', 'ffmpeg'));
  assert.throws(() => validateUniversalSliceArch(x64File, 'arm64', 'ffmpeg'), /arm64/);
  assert.throws(() => validateUniversalSliceArch(arm64File, 'x64', 'ffmpeg'), /x86_64/);
});

test('setup-binaries.mjs has no shell execSync calls and no dead legacy setup functions', () => {
  const source = fs.readFileSync(SETUP_BINARIES_PATH, 'utf8');
  assert.ok(!source.includes('execSync('), 'setup-binaries.mjs must not invoke shell execSync');
  for (const dead of ['provisionFromSources', 'setupFfmpegUniversal', 'setupFfprobeUniversal', 'setupFfprobe', 'setupFfmpeg']) {
    assert.ok(!source.includes(`function ${dead}`), `dead legacy function ${dead} must be removed`);
  }
});
