import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderContactSheet, resolveSheetFont, tileSizeFor } from '../dist-electron/main/analysis/contactSheet.js';

const ffmpegPath = process.env.FLUCTO_TEST_FFMPEG?.trim();

const probeWidth = (imagePath) => {
  const ffprobePath = path.join(path.dirname(ffmpegPath), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  return Number(execFileSync(ffprobePath, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width', '-of', 'csv=p=0', imagePath,
  ]).toString().trim());
};

test('renderContactSheet renders JPEG sheets for 5, 1 and 3 tiles under a Korean path with a space', {
  skip: ffmpegPath ? false : 'Set FLUCTO_TEST_FFMPEG to run the real contact sheet render.',
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '분석 폴더-'));
  try {
    const videoPath = path.join(dir, 'src video.mp4');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=4',
      '-pix_fmt', 'yuv420p', '-y', videoPath,
    ]);
    const cases = [
      { name: 'five', times: [0.5, 1, 1.5, 2.5, 3.5] },
      { name: 'one', times: [1.2] },
      { name: 'three', times: [0.5, 2, 3.5] },
    ];
    for (const { name, times } of cases) {
      const outPath = path.join(dir, 'frames', `sheet-${name}.jpg`);
      const ref = await renderContactSheet({
        ffmpegPath, videoPath, shotId: 'S001', startS: 0.5, endS: 3.5, times, outPath,
      });
      const bytes = fs.readFileSync(outPath);
      assert.equal(bytes[0], 0xff, name);
      assert.equal(bytes[1], 0xd8, name);
      assert.equal(ref.path, outPath);
      assert.deepEqual(ref.tiles, times.map((t, index) => ({ index, t })));
      assert.equal(typeof ref.hasTimecodes, 'boolean');
    }
    if (process.env.FLUCTO_KEEP_SHEET_DIR) {
      fs.cpSync(path.join(dir, 'frames'), process.env.FLUCTO_KEEP_SHEET_DIR, { recursive: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderContactSheet renders a portrait 360x640 source with a portrait tile size', {
  skip: ffmpegPath ? false : 'Set FLUCTO_TEST_FFMPEG to run the real contact sheet render.',
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portrait-sheet-'));
  try {
    const videoPath = path.join(dir, 'portrait.mp4');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=10:duration=4',
      '-pix_fmt', 'yuv420p', '-y', videoPath,
    ]);
    const outPath = path.join(dir, 'frames', 'sheet-portrait.jpg');
    const times = [0.5, 1.5, 2.5, 3.5];
    const tileSize = tileSizeFor(360, 640);
    assert.deepEqual(tileSize, { width: 216, height: 384 });
    const ref = await renderContactSheet({
      ffmpegPath, videoPath, shotId: 'S001', startS: 0.5, endS: 3.5, times, outPath, tileSize,
    });
    const bytes = fs.readFileSync(outPath);
    assert.equal(bytes[0], 0xff);
    assert.equal(bytes[1], 0xd8);
    assert.equal(ref.tiles.length, 4);
    if (process.env.FLUCTO_KEEP_SHEET_DIR) {
      fs.cpSync(path.join(dir, 'frames'), process.env.FLUCTO_KEEP_SHEET_DIR, { recursive: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderContactSheet pads a single portrait tile sheet to at least 440 px wide', {
  skip: ffmpegPath ? false : 'Set FLUCTO_TEST_FFMPEG to run the real contact sheet render.',
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portrait-one-'));
  try {
    const videoPath = path.join(dir, 'portrait.mp4');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=360x640:rate=10:duration=4',
      '-pix_fmt', 'yuv420p', '-y', videoPath,
    ]);
    const outPath = path.join(dir, 'frames', 'sheet-one.jpg');
    const ref = await renderContactSheet({
      ffmpegPath, videoPath, shotId: 'S001', startS: 0.5, endS: 3.5, times: [1.2], outPath,
      tileSize: tileSizeFor(360, 640),
    });
    if (ref.hasTimecodes) assert.ok(probeWidth(outPath) >= 440);
    else assert.ok(probeWidth(outPath) > 0);
    if (process.env.FLUCTO_KEEP_SHEET_DIR) {
      fs.cpSync(path.join(dir, 'frames'), process.env.FLUCTO_KEEP_SHEET_DIR, { recursive: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renderContactSheet escapes a font path containing Korean, quote, colon and spaces', {
  skip: !ffmpegPath ? 'Set FLUCTO_TEST_FFMPEG to run the real contact sheet render.'
    : process.platform === 'win32' ? 'Colon and quote are not valid in Windows paths.' : false,
}, async () => {
  const realFont = resolveSheetFont();
  assert.ok(realFont, 'a system font is required for the escaping test');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'escape-sheet-'));
  const previousFont = process.env.FLUCTO_SHEET_FONT;
  try {
    const fontDir = path.join(dir, "분 석's:dir");
    fs.mkdirSync(fontDir);
    const fontCopy = path.join(fontDir, path.basename(realFont));
    fs.copyFileSync(realFont, fontCopy);
    process.env.FLUCTO_SHEET_FONT = fontCopy;
    const videoPath = path.join(dir, 'src.mp4');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10:duration=4',
      '-pix_fmt', 'yuv420p', '-y', videoPath,
    ]);
    const outPath = path.join(dir, 'frames', 'sheet-escape.jpg');
    const ref = await renderContactSheet({
      ffmpegPath, videoPath, shotId: 'S001', startS: 0.5, endS: 3.5, times: [0.5, 2], outPath,
    });
    assert.equal(ref.hasTimecodes, true);
    assert.ok(probeWidth(outPath) > 0);
  } finally {
    if (previousFont === undefined) delete process.env.FLUCTO_SHEET_FONT;
    else process.env.FLUCTO_SHEET_FONT = previousFont;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
