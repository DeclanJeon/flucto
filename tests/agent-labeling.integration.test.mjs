import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deadPid } from './dead-pid.mjs';
import { renderContactSheet, resolveSheetFont, tileSizeFor } from '../dist-electron/main/analysis/contactSheet.js';
import { hasVidstab, measureShotCameraMotion, resolveVidstabFfmpeg } from '../dist-electron/main/analysis/cameraMotion.js';
import { prepareAgentLabeling } from '../dist-electron/main/services/agentLabeling.js';

const ffmpegPath = process.env.FLUCTO_TEST_FFMPEG?.trim();
const prepareSkip = ffmpegPath ? false : 'Set FLUCTO_TEST_FFMPEG to run the real prepare pipeline.';
/** vidstabdetect is an optional ffmpeg capability: builds without libvidstab measure nothing. */
const ffmpegHasVidstab = ffmpegPath
  ? / vidstabdetect /.test(execFileSync(ffmpegPath, ['-hide_banner', '-filters']).toString())
  : false;
const vidstabSkip = prepareSkip || (ffmpegHasVidstab ? false : 'The test ffmpeg was built without libvidstab (no vidstabdetect filter).');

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
      // Flat colour frames carry no contrast, so vidstabdetect matches no field even when it exists.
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
    // The camera pass falls back to a vidstab-capable ffmpeg elsewhere (env / PATH) when the primary has none.
    const cameraBinary = await resolveVidstabFfmpeg(ffmpegPath);
    assert.equal(state.cameraMotionBinary, cameraBinary);
    assert.equal(
      result.warnings.includes('vidstabdetect unavailable: camera motion not measured'),
      cameraBinary === null,
      result.warnings.join('\n'),
    );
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

test('prepareAgentLabeling adds the 4 fps detail sheets after the motion sheet and leaves other shots motion-based', {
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
    assert.equal(detailed.sheets.length, 2, '--detail adds a sheet instead of replacing the motion sheet');
    assert.equal(detailed.sheets[0].path, path.join(outputDir, 'frames', 'S001.jpg'));
    assert.equal(detailed.sheets[1].path, path.join(outputDir, 'frames', 'S001-2.jpg'));
    assert.ok(fs.existsSync(detailed.sheets[1].path));
    const motionTiles = detailed.sheets[0].tiles.map((tile) => tile.t);
    assert.ok(motionTiles.length >= 4, 'the whole shot keeps its motion-based sheet');
    assert.ok(motionTiles.some((t) => t > 1.0), 'the motion sheet still covers the part outside --detail');
    assert.deepEqual(detailed.sheets[1].tiles.map((tile) => tile.t), [0.5, 0.75, 1]);
    const untouched = request.shots.find((shot) => shot.shotId === 'S002');
    assert.equal(untouched.sheets.length, 1);
    assert.ok(untouched.sheets[0].tiles.length >= 4, 'shots outside --detail keep motion-based selection');
    assert.ok(untouched.sheets[0].tiles.some((tile) => tile.t > 1.0));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling refuses a non-empty dir that was never prepared and leaves its frames/ intact', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-guard-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'v.mp4'), ['black', 'white', 'red']);
    const projectDir = path.join(root, 'project');
    fs.mkdirSync(path.join(projectDir, 'frames'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'frames', 'render_0001.png'), 'user image sequence', 'utf8');
    await assert.rejects(
      () => prepareAgentLabeling(prepareInput(videoPath, projectDir), { ffmpegPath }),
      (error) => /prepare-state\.json/.test(error.message) && /-o/.test(error.message) && /frames/.test(error.message),
    );
    assert.equal(fs.readFileSync(path.join(projectDir, 'frames', 'render_0001.png'), 'utf8'), 'user image sequence');
    assert.deepEqual(fs.readdirSync(projectDir), ['frames']);

    // An empty dir (and the labels/ an interrupted run left behind) stays usable.
    const emptyDir = path.join(root, 'job');
    fs.mkdirSync(path.join(emptyDir, 'labels'), { recursive: true });
    const prepared = await prepareAgentLabeling(prepareInput(videoPath, emptyDir), { ffmpegPath });
    assert.equal(prepared.shotCount, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling recovers a dir an interrupted run left without prepare-state.json', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-interrupted-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'v.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    // Interrupted after the frames/ swap but before prepare-state.json was written, with a dead run's tmp dir left over.
    const labelPath = path.join(outputDir, 'labels', 'B001.json');
    fs.writeFileSync(labelPath, 'kept by the agent', 'utf8');
    fs.rmSync(path.join(outputDir, 'prepare-state.json'));
    fs.mkdirSync(path.join(outputDir, `frames.tmp-${deadPid()}`), { recursive: true });

    await assert.rejects(
      () => prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath }),
      (error) => /--force/.test(error.message),
    );
    const forced = await prepareAgentLabeling(prepareInput(videoPath, outputDir, { force: true }), { ffmpegPath });
    assert.equal(forced.shotCount, 3);
    assert.equal(fs.readFileSync(labelPath, 'utf8'), 'kept by the agent', 'prepare never deletes labels/');
    assert.deepEqual(fs.readdirSync(outputDir).filter((name) => name.startsWith('frames.tmp-')), []);
    assert.ok(fs.existsSync(path.join(outputDir, 'prepare-state.json')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling warns about stale label files when it regenerates, and merge repeats the warning', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-stale-'));
  try {
    const first = writeColorVideo(path.join(root, 'first.mp4'), ['black', 'white', 'red']);
    const other = writeColorVideo(path.join(root, 'other.mp4'), ['navy', 'yellow', 'white']);
    const outputDir = path.join(root, 'job');
    await prepareAgentLabeling(prepareInput(first, outputDir), { ffmpegPath });
    const labelPath = path.join(outputDir, 'labels', 'B001.json');
    fs.writeFileSync(labelPath, JSON.stringify({
      batchId: 'B001', labeledBy: { agent: 'pi', model: 'test-vision' }, shots: [{ shotId: 'S001', shotSize: 'ms' }],
    }), 'utf8');

    const forced = await prepareAgentLabeling(prepareInput(other, outputDir, { force: true }), { ffmpegPath });
    assert.ok(forced.warnings.some((warning) => warning.includes('B001.json')), forced.warnings.join('\n'));
    assert.ok(fs.existsSync(labelPath), 'prepare never deletes labels/');

    const { mergeAgentLabels } = await import('../dist-electron/main/services/agentLabeling.js');
    const merged = await mergeAgentLabels(outputDir, { keepFrames: true, exports: [] }, {});
    assert.ok(
      merged.labelWarnings.some((warning) => warning.includes('B001') && /older than this prepare run/.test(warning)),
      merged.labelWarnings.join('\n'),
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling re-renders the sheets a merge removed and warns when options changed', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-refresh-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'v.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const prepared = await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    const labelPath = path.join(outputDir, 'labels', 'B001.json');
    fs.writeFileSync(labelPath, 'kept by the agent', 'utf8');
    fs.rmSync(path.join(outputDir, 'frames'), { recursive: true, force: true });

    const reused = await prepareAgentLabeling(prepareInput(videoPath, outputDir, { batchSize: 2 }), { ffmpegPath });
    assert.equal(reused.sheetCount, prepared.sheetCount);
    assert.ok(reused.warnings.some((warning) => warning.includes('--batch-size') && warning.includes('--force')), reused.warnings.join('\n'));
    assert.ok(reused.warnings.some((warning) => /re-rendered/.test(warning)), reused.warnings.join('\n'));
    assert.ok(reused.warnings.some((warning) => /pass --force to regenerate/.test(warning)), reused.warnings.join('\n'));
    for (const shot of readJson(reused.requestPath).shots) {
      for (const sheet of shot.sheets) assert.ok(fs.existsSync(sheet.path), sheet.path);
    }
    assert.equal(fs.readFileSync(labelPath, 'utf8'), 'kept by the agent');
    assert.deepEqual(fs.readdirSync(outputDir).filter((name) => name.startsWith('frames.tmp-')), []);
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
    assert.equal(first.sheets.length, 3, 'the motion sheet plus detail tiles spilling onto a third sheet');
    assert.equal(first.sheets[0].path, path.join(outputDir, 'frames', 'S001.jpg'));
    assert.equal(first.sheets[1].path, path.join(outputDir, 'frames', 'S001-2.jpg'));
    assert.equal(first.sheets[2].path, path.join(outputDir, 'frames', 'S001-3.jpg'));
    for (const sheet of first.sheets) assert.ok(fs.existsSync(sheet.path), sheet.path);
    assert.ok(first.sheets[0].tiles.length <= 8, 'sheet 0 stays the motion-based one');
    assert.equal(first.sheets[1].tiles.length, 12);
    assert.ok(first.sheets[2].tiles.length >= 1);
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

test('prepareAgentLabeling warns that --sub-lang needs a caption source for a local file', { skip: prepareSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-sublang-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'v.mp4'), ['black', 'white']);
    const result = await prepareAgentLabeling(
      prepareInput(videoPath, path.join(root, 'job'), { subLang: 'ko' }),
      { ffmpegPath },
    );
    assert.ok(result.warnings.some((warning) => warning.includes('--sub-lang') && warning.includes('--subs')), result.warnings.join('\n'));
    assert.equal(readJson(result.requestPath).dialogueSource.kind, 'none');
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

test('hasVidstab agrees with the filter list of the test ffmpeg', { skip: prepareSkip }, async () => {
  assert.equal(await hasVidstab(ffmpegPath), ffmpegHasVidstab);
  assert.equal(await hasVidstab(path.join(path.dirname(ffmpegPath), 'not-an-ffmpeg')), false);
});

/** A still frame moved by a travelling crop: the only motion is the "camera". */
const writeCameraMoveVideo = (dir, name, cropExpr) => {
  const stillPath = path.join(dir, 'still.png');
  if (!fs.existsSync(stillPath)) {
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'mandelbrot=s=1280x720:rate=1',
      '-frames:v', '1', '-y', stillPath,
    ]);
  }
  const outPath = path.join(dir, name);
  execFileSync(ffmpegPath, [
    '-hide_banner', '-loglevel', 'error', '-loop', '1', '-i', stillPath, '-t', '2',
    '-vf', `crop=640:480:${cropExpr},fps=25`, '-pix_fmt', 'yuv420p', '-y', outPath,
  ]);
  return outPath;
};

test('measureShotCameraMotion signs a measured pan and tilt by the camera direction', {
  skip: vidstabSkip,
}, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-vidstab-real-'));
  const tmpDirsBefore = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('flucto-vidstab-'));
  try {
    // 640x480 scaled to 480 px wide = 0.75, so 40 source px/s is 30 px/s measured.
    const probe = { path: '', durationS: 2, width: 640, height: 480, fps: 25, hasAudio: false };
    const measure = async (name, cropExpr) => measureShotCameraMotion(
      { ffmpegPath, videoPath: writeCameraMoveVideo(dir, name, cropExpr), probe },
      { startS: 0, durationS: 2 },
    );

    const panRight = await measure('pan-right.mp4', "x='100+40*t':y=100");
    assert.equal(panRight.method, 'vidstabdetect');
    assert.ok(panRight.panPxPerS > 15 && panRight.panPxPerS < 45, `pan right ${panRight.panPxPerS}`);
    assert.ok(Math.abs(panRight.tiltPxPerS) < 10, `pan right tilt ${panRight.tiltPxPerS}`);

    const panLeft = await measure('pan-left.mp4', "x='300-40*t':y=100");
    assert.ok(panLeft.panPxPerS < -15 && panLeft.panPxPerS > -45, `pan left ${panLeft.panPxPerS}`);

    const tiltDown = await measure('tilt-down.mp4', "x=300:y='50+40*t'");
    assert.ok(tiltDown.tiltPxPerS > 15 && tiltDown.tiltPxPerS < 45, `tilt down ${tiltDown.tiltPxPerS}`);
    assert.ok(Math.abs(tiltDown.panPxPerS) < 10, `tilt down pan ${tiltDown.panPxPerS}`);

    const still = await measure('still.mp4', 'x=300:y=100');
    assert.ok(Math.abs(still.panPxPerS) < 5 && Math.abs(still.tiltPxPerS) < 5, JSON.stringify(still));

    assert.equal(
      await measureShotCameraMotion({ ffmpegPath, videoPath: path.join(dir, 'still.mp4'), probe }, { startS: 0, durationS: 0.4 }),
      null,
      'shots under 0.5 s are not measured',
    );
    assert.equal(
      await measureShotCameraMotion({ ffmpegPath, videoPath: path.join(dir, 'still.mp4'), probe }, { startS: 30, durationS: 2 }),
      null,
      'a segment past the end decodes no frame and leaves no trf: unmeasured, not a failure',
    );
    assert.deepEqual(
      fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('flucto-vidstab-')),
      tmpDirsBefore,
      'every .trf working dir must be removed',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling without any vidstab ffmpeg warns once and records no camera binary', {
  skip: prepareSkip || (ffmpegHasVidstab ? 'The test ffmpeg has vidstabdetect itself.' : false),
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-novidstab-'));
  const savedEnv = { override: process.env.FLUCTO_VIDSTAB_FFMPEG, path: process.env.PATH };
  try {
    const videoPath = writeColorVideo(path.join(root, 'two.mp4'), ['black', 'white']);
    delete process.env.FLUCTO_VIDSTAB_FFMPEG;
    process.env.PATH = root;
    const stages = [];
    const result = await prepareAgentLabeling(prepareInput(videoPath, path.join(root, 'job')), {
      ffmpegPath,
      onProgress: (progress) => stages.push(progress.message ?? ''),
    });
    assert.equal(result.warnings.filter((warning) => warning.includes('vidstabdetect unavailable')).length, 1);
    assert.equal(readJson(path.join(root, 'job', 'prepare-state.json')).cameraMotionBinary, null);
    assert.ok(stages.some((message) => message.includes('Estimating camera motion')), `the frame estimate must run without vid.stab: ${stages.join(',')}`);
    assert.ok(!stages.some((message) => message.includes('Measuring camera motion')), 'the vid.stab stage must not run without a vidstab-capable ffmpeg');
    // Flat colour frames carry no texture, so the estimate has nothing to match and stays unmeasured.
    const request = readJson(path.join(root, 'job', 'labeling-request.json'));
    assert.equal(request.shots[0].cameraMotionMeasured, null);
  } finally {
    if (savedEnv.override === undefined) delete process.env.FLUCTO_VIDSTAB_FFMPEG; else process.env.FLUCTO_VIDSTAB_FFMPEG = savedEnv.override;
    process.env.PATH = savedEnv.path;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling measures camera motion for a real pan', { skip: vidstabSkip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-camera-'));
  try {
    const videoPath = writeCameraMoveVideo(root, 'pan.mp4', "x='100+40*t':y=100");
    const outputDir = path.join(root, 'job');
    const result = await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    // One uninterrupted pan has no cut, so the run is sampled; only vidstab warnings matter here.
    assert.deepEqual(result.warnings.filter((warning) => warning.includes('vidstab')), []);
    const request = readJson(result.requestPath);
    const measured = request.shots[0].cameraMotionMeasured;
    assert.equal(measured.method, 'vidstabdetect');
    assert.ok(measured.panPxPerS > 15, `pan ${measured.panPxPerS}`);
    const state = readJson(path.join(outputDir, 'prepare-state.json'));
    assert.deepEqual(state.camera[request.shots[0].shotId], measured);

    const reused = await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    assert.ok(reused.warnings.some((warning) => warning.includes('Reused the existing prepare state')), reused.warnings.join('\n'));
    assert.deepEqual(readJson(path.join(outputDir, 'prepare-state.json')).camera, state.camera, 'reuse must not re-run vidstabdetect');
    assert.equal(state.cameraMotionBinary, ffmpegPath);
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
          shotId: 'S001', shotSize: 'ms', palette: '흑백', segment: 'establishing', confidence: 0.6,
          beats: [{ t: Number((firstShot.startS + 0.5).toFixed(3)), event: '정지 화면 유지', role: 'other' }],
        },
        { shotId: 'S002', shotSize: 'ws', cameraMotion: 'static' },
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
    assert.equal(labeled.claims.shotSize.value, 'ms');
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

const actionLintPath = process.env.FLUCTO_ACTION_LINT?.trim();
const actionLintSkip = prepareSkip || (actionLintPath && fs.existsSync(actionLintPath) ? false : 'Set FLUCTO_ACTION_LINT to an existing action_lint.py to run the DES-12 lint.');

test('prepare → labels in the DES-12 vocabulary → merge --export action-shots writes lint-readable cells', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-action-vocab-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'three shots.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const prepared = await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    assert.equal(prepared.shotCount, 3);
    const request = readJson(prepared.requestPath);
    const at = (index, offset) => Number((request.shots[index].startS + offset).toFixed(3));
    fs.writeFileSync(path.join(request.labelsDir, 'B001.json'), JSON.stringify({
      batchId: 'B001',
      labeledBy: { agent: 'pi', model: 'test-vision' },
      shots: [
        {
          shotId: 'S001', segment: 'dialogue', zone: 'Z1', screenDirection: 'L>R', shotSize: 'cu', angle: 'eye', cameraMotion: 'static',
          threatInFrame: 'none', beatRole: 'emotion', lineup: false, beats: [],
        },
        {
          shotId: 'S002', segment: 'action', zone: 'Z1', screenDirection: 'L>R', shotSize: 'ms', angle: 'low', cameraMotion: 'pan',
          threatInFrame: 'part', beatRole: 'attack', lineup: true,
          beats: [
            { t: at(1, 0.2), event: '자세를 낮춤', role: 'anticipation' },
            { t: at(1, 0.5), event: '도약', role: 'launch' },
            { t: at(1, 0.8), event: '타격', role: 'contact' },
            { t: at(1, 1.1), event: '쓰러짐', role: 'reaction' },
          ],
        },
        {
          shotId: 'S003', segment: 'establishing', shotSize: 'ws', angle: 'high', cameraMotion: 'crane',
          threatInFrame: 'full', beatRole: 'setup', lineup: null, beats: [],
        },
      ],
    }), 'utf8');

    const { mergeAgentLabels } = await import('../dist-electron/main/services/agentLabeling.js');
    const merged = await mergeAgentLabels(outputDir, { keepFrames: false, exports: ['action-shots'] }, {});
    assert.equal(merged.success, true);
    assert.deepEqual(merged.labelErrors, []);

    const csvPath = path.join(outputDir, 'action_shots.csv');
    const lines = fs.readFileSync(csvPath, 'utf8').slice(1).split('\r\n');
    assert.equal(lines[0], 'cut,t_start,t_end,segment,zone,screen_dir,shot_size,angle,camera_move,threat_in_frame,beat_role,cause_chain,lineup');
    const cell = (line) => line.split(',');
    assert.deepEqual(cell(lines[1]).slice(3), ['release', 'Z1', 'L>R', 'cu', 'eye', 'static', 'none', 'emotion', 'UNKNOWN', 'no']);
    const action = cell(lines[2]);
    assert.deepEqual(action.slice(3, 11), ['action', 'Z1', 'L>R', 'ms', 'low', 'pan', 'part', 'attack']);
    assert.equal(action[11], '자세를 낮춤 > 도약 > 타격 > 쓰러짐');
    assert.equal(action[12], 'yes');
    assert.deepEqual(cell(lines[3]).slice(3), ['release', 'UNKNOWN', 'UNKNOWN', 'ws', 'high', 'crane', 'full', 'setup', 'UNKNOWN', 'UNKNOWN']);

    const timeline = fs.readFileSync(path.join(outputDir, 'timeline.csv'), 'utf8').slice(1).split('\r\n');
    const header = timeline[0].split(',');
    assert.equal(header[header.indexOf('segment') + 1], 'beat_role');
    assert.equal(timeline[2].split(',')[header.indexOf('threat_in_frame')], 'part');
    assert.equal(timeline[2].split(',')[header.indexOf('beat_role')], 'attack');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('action_shots.csv from labels in the DES-12 vocabulary raises no AL00 finding in action_lint.py', {
  skip: actionLintSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-action-lint-'));
  try {
    const videoPath = writeColorVideo(path.join(root, 'three shots.mp4'), ['black', 'white', 'red']);
    const outputDir = path.join(root, 'job');
    const prepared = await prepareAgentLabeling(prepareInput(videoPath, outputDir), { ffmpegPath });
    const request = readJson(prepared.requestPath);
    const at = (index, offset) => Number((request.shots[index].startS + offset).toFixed(3));
    const label = (index, fields, beats = []) => ({
      shotId: `S00${index + 1}`, zone: 'Z1', screenDirection: 'L>R', lineup: false, beats, ...fields,
    });
    fs.writeFileSync(path.join(request.labelsDir, 'B001.json'), JSON.stringify({
      batchId: 'B001',
      labeledBy: { agent: 'pi', model: 'test-vision' },
      shots: [
        label(0, { segment: 'dialogue', shotSize: 'cu', angle: 'eye', cameraMotion: 'static', threatInFrame: 'none', beatRole: 'setup' }),
        label(1, { segment: 'action', shotSize: 'ecu', angle: 'low', cameraMotion: 'handheld', threatInFrame: 'part', beatRole: 'attack' }, [
          { t: at(1, 0.2), event: '자세를 낮춤', role: 'anticipation' },
          { t: at(1, 0.5), event: '도약', role: 'launch' },
          { t: at(1, 0.8), event: '타격', role: 'contact' },
          { t: at(1, 1.1), event: '쓰러짐', role: 'reaction' },
        ]),
        label(2, { segment: 'action', shotSize: 'ws', angle: 'high', cameraMotion: 'pan', threatInFrame: 'full', beatRole: 'aftermath' }),
      ],
    }), 'utf8');

    const { mergeAgentLabels } = await import('../dist-electron/main/services/agentLabeling.js');
    await mergeAgentLabels(outputDir, { keepFrames: false, exports: ['action-shots'] }, {});
    const lint = spawnSync('python3', [actionLintPath, '--shots', path.join(outputDir, 'action_shots.csv')], { encoding: 'utf8' });
    assert.equal(lint.error, undefined, String(lint.error));
    assert.notEqual(lint.status, 2, lint.stderr);
    const vocabularyErrors = lint.stdout.split(/\r?\n/).filter((line) => line.startsWith('AL00'));
    assert.deepEqual(vocabularyErrors, [], lint.stdout);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling with transitions=refined removes brief flash false cuts', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-flash-refine-'));
  try {
    const videoPath = path.join(root, 'flash.mp4');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=red:s=160x120:r=25:d=0.96',
      '-f', 'lavfi', '-i', 'color=white:s=160x120:r=25:d=0.04',
      '-f', 'lavfi', '-i', 'color=red:s=160x120:r=25:d=1.0',
      '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
      '-map', '[v]', '-pix_fmt', 'yuv420p', '-y', videoPath,
    ]);
    const basicDir = path.join(root, 'basic');
    const basic = await prepareAgentLabeling(prepareInput(videoPath, basicDir, { transitions: 'basic' }), { ffmpegPath });
    assert.ok(basic.shotCount >= 2, `basic mode should see raw flash split(s), got ${basic.shotCount}`);

    const refinedDir = path.join(root, 'refined');
    const refined = await prepareAgentLabeling(prepareInput(videoPath, refinedDir, { transitions: 'refined' }), { ffmpegPath });
    assert.ok(refined.transitions.flashCandidates.length >= 1, JSON.stringify(refined.transitions));
    assert.ok(refined.transitions.removedFlashCuts >= 1, JSON.stringify(refined.transitions));
    assert.equal(refined.shotCount, 1, 'flash false cuts are removed so shot stays intact');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('prepareAgentLabeling with transitions=refined detects linear dissolve boundaries', {
  skip: prepareSkip,
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-dissolve-refine-'));
  try {
    const videoPath = path.join(root, 'dissolve.mp4');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'color=red:s=160x120:r=25:d=2',
      '-f', 'lavfi', '-i', 'color=blue:s=160x120:r=25:d=2',
      '-filter_complex', '[0:v][1:v]xfade=transition=fade:duration=1:offset=1[v]',
      '-map', '[v]', '-pix_fmt', 'yuv420p', '-y', videoPath,
    ]);
    const outputDir = path.join(root, 'job');
    const prepared = await prepareAgentLabeling(prepareInput(videoPath, outputDir, { transitions: 'refined' }), { ffmpegPath });
    assert.ok(prepared.transitions.gradualCandidates.length >= 1, JSON.stringify(prepared.transitions));
    assert.ok(prepared.transitions.addedGradualCuts >= 1, JSON.stringify(prepared.transitions));
    assert.equal(prepared.shotCount, 2);
    const request = readJson(prepared.requestPath);
    assert.equal(request.segmentationMode.mode, 'full');
    assert.ok(Math.abs(request.shots[0].endS - 1.5) < 0.2, `expected dissolve midpoint ~1.5s, got ${request.shots[0].endS}`);
    assert.equal(request.shots[0].signals.outgoingTransition?.method, 'linear-image-change-candidate');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
