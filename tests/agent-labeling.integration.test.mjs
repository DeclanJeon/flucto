import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { renderContactSheet, resolveSheetFont, tileSizeFor } from '../dist-electron/main/analysis/contactSheet.js';
import { prepareAgentLabeling } from '../dist-electron/main/services/agentLabeling.js';

const ffmpegPath = process.env.FLUCTO_TEST_FFMPEG?.trim();
const prepareSkip = ffmpegPath ? false : 'Set FLUCTO_TEST_FFMPEG to run the real prepare pipeline.';

/**
 * Concat of 1.5 s flat-color sources: the scene detector must find a cut at every
 * color change. black/white/red scores 1.0 at both transitions (red/green/blue does not).
 */
const writeColorVideo = (outPath, colors, seconds = 1.5) => {
  const args = ['-hide_banner', '-loglevel', 'error'];
  for (const color of colors) args.push('-f', 'lavfi', '-i', `color=c=${color}:s=320x240:r=10:d=${seconds}`);
  args.push(
    '-filter_complex', `${colors.map((_, index) => `[${index}:v]`).join('')}concat=n=${colors.length}:v=1:a=0[v]`,
    '-map', '[v]', '-pix_fmt', 'yuv420p', '-y', outPath,
  );
  execFileSync(ffmpegPath, args);
  return outPath;
};

const VTT = [
  'WEBVTT',
  '',
  '00:00:00.200 --> 00:00:01.000',
  '첫 번째 대사',
  '',
  '00:00:01.200 --> 00:00:02.000',
  '컷을 넘어가는 대사',
  '',
].join('\n');

const writeSubs = (dir) => {
  const subsPath = path.join(dir, 'captions.vtt');
  fs.writeFileSync(subsPath, VTT, 'utf8');
  return subsPath;
};

const prepareInput = (videoPath, outputDir, overrides = {}) => ({
  videoPath,
  outputDir,
  sceneThreshold: 0.3,
  batchSize: 10,
  force: false,
  ...overrides,
});

const readJson = (filePath) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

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

test('prepareAgentLabeling writes sheets, batches and shot dialogue for a 3-shot video', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'three shots.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const stages = [];
    const result = await prepareAgentLabeling(
      prepareInput(videoPath, outputDir, { subsPath: writeSubs(root) }),
      { ffmpegPath, onProgress: (progress) => stages.push(progress.stage) },
    );

    assert.equal(result.shotCount, 3, 'the scene detector must find 2 cuts at threshold 0.3');
    assert.equal(result.batchCount, 1);
    assert.equal(result.sheetCount, 3);
    assert.equal(result.dialogueCues, 2);
    assert.equal(result.dir, outputDir);
    assert.ok(stages.includes('probe') && stages.includes('detect') && stages.includes('label') && stages.includes('emit'), stages.join(','));

    const request = readJson(result.requestPath);
    assert.equal(request.version, 1);
    assert.equal(request.batchSize, 10);
    assert.deepEqual(request.batches, [{ batchId: 'B001', shotIds: ['S001', 'S002', 'S003'] }]);
    assert.equal(request.labelsDir, path.join(outputDir, 'labels'));
    assert.ok(fs.existsSync(request.labelsDir));
    assert.ok(fs.existsSync(request.schemaPath), request.schemaPath);
    assert.ok(request.instructions.includes('labels/<batchId>.json'), request.instructions);
    assert.equal(request.dialogueSource.kind, 'subs-file');
    assert.equal(request.dialogueSource.automatic, null);
    assert.equal(request.segmentationMode.mode, 'full');

    assert.equal(request.shots.length, 3);
    for (const shot of request.shots) {
      assert.ok(shot.sheets.length >= 1, shot.shotId);
      for (const sheet of shot.sheets) {
        assert.ok(fs.existsSync(sheet.path), sheet.path);
        assert.ok(sheet.tiles.length >= 1);
        for (const tile of sheet.tiles) {
          assert.ok(tile.t >= shot.startS && tile.t <= shot.endS, `${shot.shotId} tile ${tile.t}`);
        }
      }
      assert.equal(shot.cameraMotionMeasured, null);
      assert.equal(typeof shot.signals.lumaMean, 'number');
    }
    assert.equal(request.shots[0].sheets[0].path, path.join(outputDir, 'frames', 'S001.jpg'));
    assert.equal(request.shots[0].dialogue.length, 2);
    assert.equal(request.shots[0].dialogue[0].text, '첫 번째 대사');
    assert.equal(request.shots[0].dialogue[1].spansCut, true);
    assert.equal(request.shots[1].dialogue.length, 1);
    assert.equal(request.shots[1].dialogue[0].spansCut, true);
    assert.deepEqual(request.shots[2].dialogue, []);

    const state = readJson(path.join(outputDir, 'prepare-state.json'));
    assert.equal(state.version, 1);
    assert.equal(state.videoPath, videoPath);
    assert.equal(typeof state.videoSha256, 'string');
    assert.equal(state.windows.length, 3);
    assert.deepEqual(state.camera, { S001: null, S002: null, S003: null });
    assert.equal(Object.keys(state.signals).length, 3);
    assert.equal(state.dialogueSource.kind, 'subs-file');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling reuses the same dir and never touches labels/', { skip: prepareSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-reuse-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'same.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const first = await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });

    const labelPath = path.join(outputDir, 'labels', 'B001.json');
    const labelBody = JSON.stringify({ batchId: 'B001', labeledBy: { agent: 'test', model: 'test' }, shots: [] });
    fs.writeFileSync(labelPath, labelBody, 'utf8');
    const labelStat = fs.statSync(labelPath);
    const sheetStat = fs.statSync(path.join(outputDir, 'frames', 'S001.jpg'));

    const second = await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    assert.equal(second.dir, first.dir);
    assert.equal(second.shotCount, first.shotCount);
    assert.equal(second.sheetCount, first.sheetCount);
    assert.equal(fs.readFileSync(labelPath, 'utf8'), labelBody);
    assert.equal(fs.statSync(labelPath).mtimeMs, labelStat.mtimeMs);
    assert.equal(fs.statSync(path.join(outputDir, 'frames', 'S001.jpg')).mtimeMs, sheetStat.mtimeMs, 'reuse must not re-render sheets');

    const forced = await prepareAgentLabeling(prepareInput(videoPath, outputDir, { force: true }), { ffmpegPath });
    assert.equal(forced.shotCount, first.shotCount);
    assert.equal(fs.readFileSync(labelPath, 'utf8'), labelBody, 'force must keep labels/ untouched');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling refuses a different source video in the same dir', { skip: prepareSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-other-'));
  try {
    const outputDir = path.join(root, 'job');
    const first = writeColorVideo(path.join(root, 'first.mp4'), ['black', 'white', 'red']);
    const other = writeColorVideo(path.join(root, 'other.mp4'), ['navy', 'yellow', 'white']);
    await prepareAgentLabeling(prepareInput(first, outputDir), { ffmpegPath });
    await assert.rejects(
      () => prepareAgentLabeling(prepareInput(other, outputDir), { ffmpegPath }),
      /different source/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling samples the detail range at 4 fps and leaves other shots motion-based', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-detail-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'detail.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const result = await prepareAgentLabeling(
      prepareInput(videoPath, outputDir, { detail: { startS: 0.5, endS: 1.0 } }),
      { ffmpegPath },
    );
    const request = readJson(result.requestPath);
    const detailed = request.shots.find((shot) => shot.shotId === 'S001');
    assert.deepEqual(detailed.sheets.flatMap((sheet) => sheet.tiles.map((tile) => tile.t)), [0.5, 0.75, 1]);
    const untouched = request.shots.find((shot) => shot.shotId === 'S002');
    assert.ok(untouched.sheets[0].tiles.length >= 4, 'shots outside --detail keep motion-based selection');
    assert.ok(untouched.sheets[0].tiles.some((tile) => tile.t > 1.0));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling splits a long detail range into -2 sheets and reports shot-based label progress', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-long-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'long.mp4'), ['black', 'white'], 5);
    const outputDir = path.join(root, 'job');
    const labelEvents = [];
    const result = await prepareAgentLabeling(
      prepareInput(videoPath, outputDir, { detail: { startS: 0, endS: 5 } }),
      { ffmpegPath, onProgress: (progress) => { if (progress.stage === 'label') labelEvents.push(progress); } },
    );
    const request = readJson(result.requestPath);
    assert.equal(request.shots.length, 2);
    const first = request.shots[0];
    assert.equal(first.sheets.length, 2, 'more than 12 tiles must spill onto a second sheet');
    assert.equal(first.sheets[0].path, path.join(outputDir, 'frames', 'S001.jpg'));
    assert.equal(first.sheets[1].path, path.join(outputDir, 'frames', 'S001-2.jpg'));
    assert.ok(fs.existsSync(first.sheets[1].path));
    assert.equal(first.sheets[0].tiles.length, 12);
    assert.ok(first.sheets[1].tiles.length >= 1);
    assert.equal(result.sheetCount, request.shots.reduce((total, shot) => total + shot.sheets.length, 0));

    assert.ok(labelEvents.length >= 2);
    for (const event of labelEvents) {
      assert.equal(event.shotsTotal, 2, 'label progress counts shots, not sheets');
      assert.ok(event.shotsDone <= 2);
    }
    assert.equal(labelEvents.at(-1).shotsDone, 2);
    assert.ok(labelEvents.some((event) => /sheet/.test(event.message ?? '')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling warns about a missing subs file, still succeeds and replays the warning on reuse', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-nosubs-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'v.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const subsPath = path.join(root, 'missing.vtt');
    const first = await prepareAgentLabeling(prepareInput(videoPath, outputDir, { subsPath }), { ffmpegPath });
    assert.equal(readJson(first.requestPath).dialogueSource.kind, 'none');
    assert.equal(first.shotCount, 3);
    assert.ok(first.warnings.some((warning) => warning.includes(subsPath)), first.warnings.join('|'));
    assert.deepEqual(readJson(path.join(outputDir, 'prepare-state.json')).warnings, first.warnings);

    const reused = await prepareAgentLabeling(prepareInput(videoPath, outputDir, { subsPath }), { ffmpegPath });
    assert.ok(reused.warnings.some((warning) => warning.includes(subsPath)), 'persisted warning must reappear on reuse');
    assert.ok(reused.warnings.some((warning) => /Reused/.test(warning)));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling rejects a corrupt prepare-state.json unless force regenerates it', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-corrupt-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'v.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    const statePath = path.join(outputDir, 'prepare-state.json');
    fs.writeFileSync(statePath, '{"version": 1, "videoSha', 'utf8');

    await assert.rejects(
      () => prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath }),
      (error) => error instanceof Error && /prepare-state\.json/.test(error.message) && /--force/.test(error.message),
    );
    const forced = await prepareAgentLabeling(prepareInput(videoPath, outputDir, { force: true }), { ffmpegPath });
    assert.equal(forced.shotCount, 3);
    assert.equal(readJson(statePath).version, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling keeps the previous frames and state when a forced re-render fails', {
  skip: ffmpegPath ? (process.platform === 'win32' ? 'Needs a POSIX shell wrapper.' : false) : prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-fail-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'v.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    const requestPath = path.join(outputDir, 'labeling-request.json');
    const statePath = path.join(outputDir, 'prepare-state.json');
    const requestBefore = fs.readFileSync(requestPath, 'utf8');
    const stateBefore = fs.readFileSync(statePath, 'utf8');
    const sheetBefore = fs.readFileSync(path.join(outputDir, 'frames', 'S001.jpg'));

    const wrapperDir = path.join(root, 'wrapper');
    fs.mkdirSync(wrapperDir);
    const wrapperPath = path.join(wrapperDir, 'ffmpeg');
    fs.writeFileSync(
      wrapperPath,
      `#!/bin/sh\nfor arg in "$@"; do case "$arg" in *frames.tmp-*) exit 1;; esac; done\nexec "${ffmpegPath}" "$@"\n`,
      { mode: 0o755 },
    );
    fs.symlinkSync(path.join(path.dirname(ffmpegPath), 'ffprobe'), path.join(wrapperDir, 'ffprobe'));

    await assert.rejects(() => prepareAgentLabeling(prepareInput(videoPath, outputDir, { force: true }), { ffmpegPath: wrapperPath }));
    assert.equal(fs.readFileSync(requestPath, 'utf8'), requestBefore);
    assert.equal(fs.readFileSync(statePath, 'utf8'), stateBefore);
    assert.deepEqual(fs.readFileSync(path.join(outputDir, 'frames', 'S001.jpg')), sheetBefore);
    assert.deepEqual(fs.readdirSync(outputDir).filter((name) => name.startsWith('frames.tmp-')), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepare → agent labels → merge writes an agent-labelled analysis.json and clears frames/', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-merge-real-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'three shots.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const prepared = await prepareAgentLabeling(
      prepareInput(videoPath, outputDir, { subsPath: writeSubs(root), batchSize: 2 }),
      { ffmpegPath },
    );
    assert.equal(prepared.shotCount, 3);
    const request = readJson(prepared.requestPath);
    assert.equal(request.batches.length, 2);

    const firstShot = request.shots[0];
    fs.writeFileSync(path.join(request.labelsDir, 'B001.json'), JSON.stringify({
      batchId: 'B001',
      labeledBy: { agent: 'pi', model: 'test-vision' },
      shots: [
        {
          shotId: 'S001', shotSize: 'MS', palette: '흑백', segment: 'establishing', confidence: 0.6,
          beats: [{ t: Number((firstShot.startS + 0.5).toFixed(3)), event: '정지 화면 유지', role: 'other' }],
        },
        { shotId: 'S002', shotSize: 'WS', cameraMotion: 'static' },
      ],
      scenes: [{ sceneId: 'SC-A001', shotIds: ['S001', 'S002'], location: '스튜디오', summary: '색 전환', rationale: '같은 배경' }],
    }), 'utf8');

    const { labelingStatus, mergeAgentLabels } = await import('../dist-electron/main/services/agentLabeling.js');
    const status = labelingStatus(outputDir);
    assert.equal(status.shotCount, 3);
    assert.equal(status.labeledShots, 2);
    assert.deepEqual(status.pendingBatches, ['B002']);

    const merged = await mergeAgentLabels(outputDir, { keepFrames: false, exports: [] }, {});
    assert.equal(merged.success, true);
    assert.deepEqual(merged.labelErrors, []);
    assert.equal(merged.labeledShots, 2);
    assert.equal(merged.signalOnlyShots, 1);
    assert.equal(merged.rowsIncomplete, true);
    assert.equal(fs.existsSync(path.join(outputDir, 'frames')), false, 'merge must clear the temporary frames');
    assert.ok(fs.existsSync(path.join(outputDir, 'labels', 'B001.json')), 'merge must never touch labels/');

    const data = readJson(merged.analysisJsonPath);
    const labeled = data.shots.find((shot) => shot.id === 'S001');
    assert.equal(labeled.claims.shotSize.value, 'MS');
    assert.equal(labeled.claims.shotSize.evidenceLevel, 'INFERRED');
    assert.equal(labeled.claims.shotSize.confidence, 0.6);
    assert.equal(labeled.claims.beats.value.length, 1);
    assert.equal(labeled.claims.dialogue.evidenceLevel, 'SOURCE_CONFIRMED');
    assert.equal(labeled.claims.dialogue.value[0].text, '첫 번째 대사');
    assert.equal(labeled.sceneId, 'SC-A001');
    assert.equal(data.shots.find((shot) => shot.id === 'S003').claims.shotSize.evidenceLevel, 'UNKNOWN');
    assert.deepEqual(data.scenes.map((scene) => scene.id), ['SC-A001', 'SC-U001']);
    assert.equal(data.source.sha256, readJson(path.join(outputDir, 'prepare-state.json')).videoSha256);

    const manifest = readJson(merged.manifestPath);
    for (const name of manifest.artifactFiles) assert.ok(fs.existsSync(path.join(outputDir, name)), name);

    fs.rmSync(videoPath);
    const second = await mergeAgentLabels(outputDir, { keepFrames: false, exports: [] }, {});
    assert.equal(second.success, true, 'a second merge with frames and the source video gone must still succeed');
    assert.equal(second.labeledShots, 2);
    assert.equal(readJson(second.analysisJsonPath).source.sha256, data.source.sha256);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
