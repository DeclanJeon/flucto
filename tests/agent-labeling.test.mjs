import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildMotionProfileArgs, containsDiskFrameOutput } from '../dist-electron/main/analysis/avCommands.js';
import { framesBudgetFor, selectMotionFrameTimes, uniformFrameTimes } from '../dist-electron/main/analysis/framePlan.js';
import { readMotionProfile } from '../dist-electron/main/analysis/ffmpegSignals.js';
import { validateAgentLabelBatch } from '../dist-electron/main/analysis/agentLabelValidation.js';
import { buildContactSheetArgs, escapeDrawtext, resolveSheetFont, tileSizeFor } from '../dist-electron/main/analysis/contactSheet.js';

const baseBatch = () => ({ batchId: 'B001', labeledBy: { agent: 'pi', model: 'm' }, shots: [{ shotId: 'S001' }] });

test('validateAgentLabelBatch accepts a minimal batch', () => {
  const result = validateAgentLabelBatch(baseBatch());
  assert.equal(result.ok, true);
  assert.equal(result.batch.shots[0].shotId, 'S001');
});

test('validateAgentLabelBatch accepts a fully populated shot and scene proposal', () => {
  const batch = baseBatch();
  batch.shots = [{
    shotId: 'S001', shotSize: 'MS', technique: ['rack-focus'], segment: 'action', threatInFrame: null,
    characters: [{ ref: 'hero', speakerGuess: true, pose: null }],
    beats: [{ t: 1.5, event: 'swing', role: 'contact' }], confidence: 0.8, unseen: ['offscreen'],
  }];
  batch.scenes = [{ sceneId: 'SC001', shotIds: ['S001'], rationale: 'same location' }];
  assert.equal(validateAgentLabelBatch(batch).ok, true);
});

test('validateAgentLabelBatch rejects unknown beat role', () => {
  const batch = baseBatch();
  batch.shots[0].beats = [{ t: 1, event: 'hit', role: 'punch' }];
  const result = validateAgentLabelBatch(batch);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('role')), result.errors.join('\n'));
});

test('validateAgentLabelBatch rejects unknown segment value', () => {
  const batch = baseBatch();
  batch.shots[0].segment = 'fight';
  const result = validateAgentLabelBatch(batch);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('segment')));
});

test('validateAgentLabelBatch rejects extra top-level fields and non-numeric beat t', () => {
  const extra = { ...baseBatch(), surprise: true };
  const extraResult = validateAgentLabelBatch(extra);
  assert.equal(extraResult.ok, false);
  assert.ok(extraResult.errors.some((error) => error.includes('surprise')));

  const badT = baseBatch();
  badT.shots[0].beats = [{ t: 'soon', event: 'hit', role: 'contact' }];
  const badTResult = validateAgentLabelBatch(badT);
  assert.equal(badTResult.ok, false);
  assert.ok(badTResult.errors.some((error) => error.includes('/t')));
});

test('validateAgentLabelBatch rejects non-object input', () => {
  assert.equal(validateAgentLabelBatch(null).ok, false);
  assert.equal(validateAgentLabelBatch([]).ok, false);
});

const minGap = (times) => times.slice(1).reduce((min, t, i) => Math.min(min, t - times[i]), Infinity);
const near = (times, target) => times.some((t) => Math.abs(t - target) <= 0.001);

test('framesBudgetFor follows the per-shot frame budget', () => {
  assert.equal(framesBudgetFor(0.3), 1);
  assert.equal(framesBudgetFor(1), 4);
  assert.equal(framesBudgetFor(1.6), 5);
  assert.equal(framesBudgetFor(2.5), 7);
  assert.equal(framesBudgetFor(10), 8);
});

test('selectMotionFrameTimes picks first, last and the motion peak', () => {
  const rows = [10.25, 10.5, 10.75, 11, 11.25, 11.5, 11.75, 12, 12.25, 12.5, 12.75].map((ptsS) => ({
    frameIndex: 0, ptsS, metrics: { 'lavfi.scene_score': ptsS === 11.5 ? 0.9 : 0.01 },
  }));
  const times = selectMotionFrameTimes({ startS: 10, endS: 13 }, rows);
  assert.equal(times.length, 8);
  assert.deepEqual([...times].sort((a, b) => a - b), times);
  assert.ok(near(times, 10.05), times.join(','));
  assert.ok(near(times, 12.95), times.join(','));
  assert.ok(near(times, 11.5), times.join(','));
  assert.ok(minGap(times) >= 0.25 - 1e-9, times.join(','));
});

test('selectMotionFrameTimes leaves quiet rows to evenly spread uniform fill', () => {
  const rows = Array.from({ length: 11 }, (_, index) => ({
    frameIndex: index, ptsS: 10.25 + index * 0.25, metrics: { 'lavfi.scene_score': 0.01 },
  }));
  const times = selectMotionFrameTimes({ startS: 10, endS: 13 }, rows);
  assert.equal(times.length, 8);
  assert.ok(minGap(times) >= 0.3, times.join(','));
});

test('selectMotionFrameTimes keeps only first and last for a 0.5 s shot', () => {
  const times = selectMotionFrameTimes({ startS: 0, endS: 0.5 }, []);
  assert.ok(near(times, 0.05), times.join(','));
  assert.ok(near(times, 0.45), times.join(','));
  assert.ok(minGap(times) >= 0.25 - 1e-9, times.join(','));
  assert.ok(times.length <= framesBudgetFor(0.5));
});

test('selectMotionFrameTimes returns the midpoint for very short shots', () => {
  assert.deepEqual(selectMotionFrameTimes({ startS: 10, endS: 10.3 }, []), [10.15]);
});

test('selectMotionFrameTimes falls back to uniform fill without motion rows', () => {
  const times = selectMotionFrameTimes({ startS: 10, endS: 13 }, []);
  assert.equal(times.length, framesBudgetFor(3));
  assert.ok(near(times, 10.05));
  assert.ok(near(times, 12.95));
  assert.ok(minGap(times) >= 0.25 - 1e-9, times.join(','));
});

test('uniformFrameTimes samples at the requested rate inside the window', () => {
  const times = uniformFrameTimes(10, 11, 4);
  assert.ok(times.length >= 4);
  assert.ok(times.every((t) => t >= 10 && t <= 11));
  assert.ok(Math.abs(minGap(times) - 0.25) < 1e-6);
});

test('uniformFrameTimes returns nothing for a non-positive fps or an empty window', () => {
  assert.deepEqual(uniformFrameTimes(10, 11, 0), []);
  assert.deepEqual(uniformFrameTimes(10, 11, -2), []);
  assert.deepEqual(uniformFrameTimes(11, 10, 4), []);
  assert.deepEqual(uniformFrameTimes(10, 10, 4), []);
});

test('buildMotionProfileArgs samples at 4 fps without disk frame output', () => {
  const args = buildMotionProfileArgs({ ffmpegPath: 'ffmpeg', videoPath: '/tmp/in.mp4' });
  assert.ok(args.join(' ').includes('fps=4'));
  assert.equal(containsDiskFrameOutput(args), false);
});

test('readMotionProfile emits a row for every 4 fps sample with a real ffmpeg', {
  skip: process.env.FLUCTO_TEST_FFMPEG?.trim() ? false : 'FLUCTO_TEST_FFMPEG not set',
}, async () => {
  const ffmpegPath = process.env.FLUCTO_TEST_FFMPEG.trim();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-motion-'));
  try {
    const videoPath = path.join(dir, 'in.mp4');
    execFileSync(ffmpegPath, [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=3',
      '-pix_fmt', 'yuv420p', '-y', videoPath,
    ]);
    const rows = await readMotionProfile(ffmpegPath, videoPath);
    assert.equal(rows.length, 12);
    assert.ok(Math.abs(rows[0].ptsS) < 0.01);
    for (let i = 1; i < rows.length; i += 1) {
      assert.ok(Math.abs(rows[i].ptsS - rows[i - 1].ptsS - 0.25) < 0.01, `row ${i}: ${rows[i].ptsS}`);
    }
    assert.ok(rows.every((row) => Number.isFinite(row.metrics['lavfi.scene_score'])));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const sheetInput = (overrides = {}) => ({
  ffmpegPath: 'ffmpeg', videoPath: '/tmp/v.mp4', shotId: 'S001', startS: 1, endS: 4,
  times: [1, 1.5, 2, 3, 3.9], outPath: '/tmp/out/S001.jpg', fontPath: '/fonts/a.ttf', ...overrides,
});

test('buildContactSheetArgs builds one input per time, xstack grid, escaped tile timecodes', () => {
  const args = buildContactSheetArgs(sheetInput());
  assert.equal(args.filter((a) => a === '-i').length, 5);
  assert.equal(args.filter((a) => a === '-ss').length, 5);
  const graph = args[args.indexOf('-filter_complex') + 1];
  assert.match(graph, /xstack=inputs=5:layout=0_0\|384_0\|768_0\|1152_0\|0_216:fill=black/);
  assert.ok(graph.includes('00\\:00\\:01.500 (+0.50s)'));
  assert.ok(graph.includes('scale=384:216:force_original_aspect_ratio=decrease,pad=384:216:(ow-iw)/2:(oh-ih)/2,setsar=1'));
  assert.ok(graph.includes('pad=max(iw\\,440):ih+36:0:36:black'));
  assert.ok(graph.includes('S001 · 00\\:00\\:01.000–00\\:00\\:04.000'));
  assert.deepEqual(args.slice(-6, -1), ['-frames:v', '1', '-q:v', '3', '-y']);
  assert.equal(args.at(-1), '/tmp/out/S001.jpg');
  assert.equal(args.at(-2), '-y');
});

test('buildContactSheetArgs uses no xstack for a single tile and omits drawtext without a font', () => {
  const single = buildContactSheetArgs(sheetInput({ times: [2] }));
  assert.ok(!single.join(' ').includes('xstack'));
  const noFont = buildContactSheetArgs(sheetInput({ fontPath: null }));
  assert.ok(!noFont.join(' ').includes('drawtext'));
  assert.ok(noFont.join(' ').includes('xstack=inputs=5'));
});

test('tileSizeFor keeps the source aspect ratio with a 384 long edge', () => {
  assert.deepEqual(tileSizeFor(1920, 1080), { width: 384, height: 216 });
  assert.deepEqual(tileSizeFor(1080, 1920), { width: 216, height: 384 });
  assert.deepEqual(tileSizeFor(1440, 1080), { width: 384, height: 288 });
  assert.deepEqual(tileSizeFor(1000, 1000), { width: 384, height: 384 });
  assert.deepEqual(tileSizeFor(0, 0), { width: 384, height: 216 });
  assert.deepEqual(tileSizeFor(Number.NaN, 1080), { width: 384, height: 216 });
});

test('buildContactSheetArgs uses the supplied tile size for pad, scale and layout', () => {
  const graph = buildContactSheetArgs(sheetInput({ tileSize: { width: 216, height: 384 } }))
    .join(' ');
  assert.ok(graph.includes('scale=216:384:force_original_aspect_ratio=decrease'));
  assert.ok(graph.includes('pad=216:384:(ow-iw)/2:(oh-ih)/2'));
  assert.ok(graph.includes('layout=0_0|216_0|432_0|648_0|0_384'));
});

test('escapeDrawtext escapes backslash, colon, quote and percent', () => {
  assert.equal(escapeDrawtext("a:b'c%"), "a\\:b\\'c\\%");
  assert.equal(escapeDrawtext('C:\\x'), 'C\\:\\\\x');
});

test('resolveSheetFont honors FLUCTO_SHEET_FONT override when the file exists', () => {
  const previous = process.env.FLUCTO_SHEET_FONT;
  try {
    process.env.FLUCTO_SHEET_FONT = process.execPath;
    assert.equal(resolveSheetFont(), process.execPath);
  } finally {
    if (previous === undefined) delete process.env.FLUCTO_SHEET_FONT; else process.env.FLUCTO_SHEET_FONT = previous;
  }
});

test('alignCuesToShots attaches a cue to every overlapped shot and flags spansCut', async () => {
  const { alignCuesToShots } = await import('../dist-electron/main/analysis/dialogueAlign.js');
  const shots = [{ shotId: 'S001', startS: 0, endS: 2 }, { shotId: 'S002', startS: 2, endS: 4 }];
  const aligned = alignCuesToShots([
    { startS: 1.0, endS: 2.5, text: 'across' },
    { startS: 2.5, endS: 3, text: 'inside' },
  ], shots);
  assert.deepEqual(aligned.get('S001'), [{ startS: 1.0, endS: 2.5, text: 'across', spansCut: true }]);
  assert.deepEqual(aligned.get('S002'), [
    { startS: 1.0, endS: 2.5, text: 'across', spansCut: true },
    { startS: 2.5, endS: 3, text: 'inside', spansCut: false },
  ]);
});

test('alignCuesToShots omits shots without cues and cues merely touching a boundary', async () => {
  const { alignCuesToShots } = await import('../dist-electron/main/analysis/dialogueAlign.js');
  const shots = [{ shotId: 'S001', startS: 0, endS: 2 }, { shotId: 'S002', startS: 2, endS: 4 }];
  const aligned = alignCuesToShots([{ startS: 0.5, endS: 2, text: 'ends at cut' }], shots);
  assert.deepEqual([...aligned.keys()], ['S001']);
  assert.equal(aligned.get('S001')[0].spansCut, false);
});

test('segmentsToCues converts segments and drops empty text', async () => {
  const { segmentsToCues } = await import('../dist-electron/main/analysis/dialogueAlign.js');
  const cues = segmentsToCues([
    { text: '  hi  ', start: 1, duration: 1.5 },
    { text: '   ', start: 3, duration: 1 },
  ]);
  assert.deepEqual(cues, [{ startS: 1, endS: 2.5, text: 'hi' }]);
});

test('segmentsToCues + alignCuesToShots drop zero-length cues via no overlap', async () => {
  const { alignCuesToShots, segmentsToCues } = await import('../dist-electron/main/analysis/dialogueAlign.js');
  const cues = segmentsToCues([{ text: 'blip', start: 1, duration: 0 }]);
  assert.equal(alignCuesToShots(cues, [{ shotId: 'S001', startS: 0, endS: 2 }]).size, 0);
});

test('parseCaptionFile parses SRT by extension and by content without leaking index lines', async () => {
  const { parseCaptionFile } = await import('../dist-electron/main/transcript/captionExtractor.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-srt-'));
  const srt = '1\r\n00:00:01,000 --> 00:00:02,500\r\nHello there\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n<i>Bye</i>\r\n';
  try {
    for (const name of ['a.srt', 'a.txt']) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, srt);
      const segments = parseCaptionFile(file);
      assert.deepEqual(segments, [
        { text: 'Hello there', start: 1, duration: 1.5 },
        { text: 'Bye', start: 3, duration: 1 },
      ]);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('clampFrameTimes guards one frame period at 10 fps and 0.04 s at 30 fps', async () => {
  const { clampFrameTimes, frameEofGuardS } = await import('../dist-electron/main/services/agentLabeling.js');
  assert.equal(frameEofGuardS(10), 0.1);
  assert.equal(frameEofGuardS(30), 0.04);
  assert.equal(frameEofGuardS(0), 0.04);
  // 10 fps: the frame at 2.95 only exists at 3.0, which already belongs to the next shot.
  assert.deepEqual(clampFrameTimes([0.05, 1.5, 2.95], 0, 3, 4.5, 10), [0.05, 1.5, 2.9]);
  assert.deepEqual(clampFrameTimes([3.05, 4.45], 3, 4.5, 4.5, 10), [3.05, 4.4]);
  assert.deepEqual(clampFrameTimes([0.05, 2.95], 0, 3, 4.5, 30), [0.05, 2.95]);
  assert.deepEqual(clampFrameTimes([3.05, 4.48], 3, 4.5, 4.5, 30), [3.05, 4.46]);
});

test('clampFrameTimes drops duplicates and keeps one time for a degenerate window', async () => {
  const { clampFrameTimes } = await import('../dist-electron/main/services/agentLabeling.js');
  assert.deepEqual(clampFrameTimes([2.95, 2.96, 3.2], 0, 3, 4.5, 10), [2.9]);
  assert.deepEqual(clampFrameTimes([], 0, 0.02, 4.5, 25), [0]);
});

test('clampFrameTimes never places a frame before the shot start, even for a shot shorter than the guard', async () => {
  const { clampFrameTimes } = await import('../dist-electron/main/services/agentLabeling.js');
  // 10 fps guard is 0.1 s but the shot only lasts 0.05 s: the frame must stay inside [1.0, 1.05).
  assert.deepEqual(clampFrameTimes([1.02, 1.04], 1, 1.05, 10, 10), [1]);
  assert.deepEqual(clampFrameTimes([], 1, 1.05, 10, 10), [1]);
  assert.deepEqual(clampFrameTimes([0.5], 1, 1.01, 10, 10), [1]);
});

test('batchShotIds cuts consecutive shot ids into B001, B002, …', async () => {
  const { batchShotIds } = await import('../dist-electron/main/services/agentLabeling.js');
  const shotIds = Array.from({ length: 5 }, (_, index) => `S${String(index + 1).padStart(3, '0')}`);
  assert.deepEqual(batchShotIds(shotIds, 2), [
    { batchId: 'B001', shotIds: ['S001', 'S002'] },
    { batchId: 'B002', shotIds: ['S003', 'S004'] },
    { batchId: 'B003', shotIds: ['S005'] },
  ]);
  assert.deepEqual(batchShotIds([], 10), []);
});
