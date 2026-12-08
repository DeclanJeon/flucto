import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deadPid } from './dead-pid.mjs';
import { buildMotionProfileArgs, containsDiskFrameOutput } from '../dist-electron/main/analysis/avCommands.js';
import { framesBudgetFor, selectMotionFrameTimes, uniformFrameTimes } from '../dist-electron/main/analysis/framePlan.js';
import { readMotionProfile } from '../dist-electron/main/analysis/ffmpegSignals.js';
import { validateAgentLabelBatch } from '../dist-electron/main/analysis/agentLabelValidation.js';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { buildContactSheetArgs, escapeDrawtext, resolveSheetFont, tileSizeFor } from '../dist-electron/main/analysis/contactSheet.js';
import {
  analysisFrameSize,
  buildVidstabArgs,
  hasVidstab,
  parseTrf,
  resolveVidstabFfmpeg,
  summarizeCameraMotion,
} from '../dist-electron/main/analysis/cameraMotion.js';
import { AGENT_LABELING_INSTRUCTIONS } from '../dist-electron/main/services/agentLabelingInstructions.js';
import { CAMERA_MOTIONS, SHOT_ANGLES, SHOT_BEAT_ROLES, SHOT_SIZES, THREAT_LEVELS } from '../dist-electron/shared/agentLabelTypes.js';
import { labelingStatus, mergeAgentLabels } from '../dist-electron/main/services/agentLabeling.js';
import { assignAgentScenes, writeStructuredAnalysisReport } from '../dist-electron/main/services/analysisReport.js';
import { parseTimelineJson } from '../dist-electron/shared/timelineModel.js';
import { buildPromptBlocks, writeTimelineExports } from '../dist-electron/main/services/timelineExports.js';

const baseBatch = () => ({ batchId: 'B001', labeledBy: { agent: 'pi', model: 'm' }, shots: [{ shotId: 'S001' }] });

test('validateAgentLabelBatch accepts a minimal batch', () => {
  const result = validateAgentLabelBatch(baseBatch());
  assert.equal(result.ok, true);
  assert.equal(result.batch.shots[0].shotId, 'S001');
});

test('validateAgentLabelBatch accepts a fully populated shot and scene proposal', () => {
  const batch = baseBatch();
  batch.shots = [{
    shotId: 'S001', shotSize: 'ms', technique: ['rack-focus'], segment: 'action', threatInFrame: null,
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

test('validateAgentLabelBatch holds shotSize, angle and cameraMotion to the lowercase vocabulary', () => {
  for (const [field, good, bad] of [['shotSize', 'ms', 'MS'], ['angle', 'ots', 'eye-level'], ['cameraMotion', 'pan', 'pan-right']]) {
    const accepted = baseBatch();
    accepted.shots[0][field] = good;
    assert.equal(validateAgentLabelBatch(accepted).ok, true, `${field}=${good}`);
    const rejected = baseBatch();
    rejected.shots[0][field] = bad;
    const result = validateAgentLabelBatch(rejected);
    assert.equal(result.ok, false, `${field}=${bad}`);
    assert.ok(result.errors.some((error) => error.includes(field)), result.errors.join('\n'));
  }
});

test('validateAgentLabelBatch holds threatInFrame to the DES-12 levels and beatRole to the cut-level roles', () => {
  for (const [field, good, bad] of [['threatInFrame', 'part', 'partial'], ['beatRole', 'counter', 'contact']]) {
    const accepted = baseBatch();
    accepted.shots[0][field] = good;
    assert.equal(validateAgentLabelBatch(accepted).ok, true, `${field}=${good}`);
    const rejected = baseBatch();
    rejected.shots[0][field] = bad;
    const result = validateAgentLabelBatch(rejected);
    assert.equal(result.ok, false, `${field}=${bad}`);
    assert.ok(result.errors.some((error) => error.includes(field)), result.errors.join('\n'));
  }
  const nulls = baseBatch();
  nulls.shots[0].threatInFrame = null;
  nulls.shots[0].beatRole = null;
  assert.equal(validateAgentLabelBatch(nulls).ok, true);
  const falseValue = baseBatch();
  falseValue.shots[0].threatInFrame = false;
  assert.equal(validateAgentLabelBatch(falseValue).ok, false, 'booleans are no longer accepted');
});

test('validateAgentLabelBatch accepts null for every enum field and bounds confidence to 0..1', () => {
  const unsure = baseBatch();
  unsure.shots[0] = {
    shotId: 'S001', shotSize: null, angle: null, cameraMotion: null, segment: null, confidence: null,
    technique: [], props: [], characters: [], beats: [], unseen: ['시트가 어두움'],
  };
  assert.equal(validateAgentLabelBatch(unsure).ok, true, JSON.stringify(validateAgentLabelBatch(unsure).errors));

  for (const confidence of [4, -0.1]) {
    const outOfRange = baseBatch();
    outOfRange.shots[0].confidence = confidence;
    const result = validateAgentLabelBatch(outOfRange);
    assert.equal(result.ok, false, `confidence=${confidence}`);
    assert.ok(result.errors.some((error) => error.includes('confidence')), result.errors.join('\n'));
  }
});

test('the label schema enums and the shared vocabulary constants stay identical', () => {
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/agent-labels.v1.schema.json', import.meta.url), 'utf8'));
  const enumOf = (field) => schema.$defs.shot.properties[field].enum.filter((value) => value !== null);
  assert.deepEqual(enumOf('shotSize'), [...SHOT_SIZES]);
  assert.deepEqual(enumOf('angle'), [...SHOT_ANGLES]);
  assert.deepEqual(enumOf('cameraMotion'), [...CAMERA_MOTIONS]);
  assert.deepEqual(enumOf('threatInFrame'), [...THREAT_LEVELS]);
  assert.deepEqual(enumOf('beatRole'), [...SHOT_BEAT_ROLES]);
  for (const field of ['shotSize', 'angle', 'cameraMotion', 'segment', 'threatInFrame', 'beatRole']) {
    assert.ok(schema.$defs.shot.properties[field].enum.includes(null), `${field} must allow null`);
  }
});

test('the labeling instructions give the enum vocabulary, the null rule, scene ids and the timecode fallback', () => {
  assert.ok(AGENT_LABELING_INSTRUCTIONS.includes(SHOT_SIZES.join('|')), AGENT_LABELING_INSTRUCTIONS);
  assert.ok(AGENT_LABELING_INSTRUCTIONS.includes(SHOT_ANGLES.join('|')));
  assert.ok(AGENT_LABELING_INSTRUCTIONS.includes(CAMERA_MOTIONS.join('|')));
  assert.ok(AGENT_LABELING_INSTRUCTIONS.includes(THREAT_LEVELS.join('|')));
  assert.ok(AGENT_LABELING_INSTRUCTIONS.includes(SHOT_BEAT_ROLES.join('|')));
  assert.match(AGENT_LABELING_INSTRUCTIONS, /threatInFrame은 .*위협이 화면에/);
  assert.match(AGENT_LABELING_INSTRUCTIONS, /beatRole은 .*주고받기/);
  assert.match(AGENT_LABELING_INSTRUCTIONS, /빈 배열 \[\]/, 'lists must be [] rather than null');
  assert.match(AGENT_LABELING_INSTRUCTIONS, /confidence는 0~1/);
  assert.match(AGENT_LABELING_INSTRUCTIONS, /sheets\[\]\.tiles\[\]\.t/, 'a sheet without timecodes needs the tile times');
  assert.match(AGENT_LABELING_INSTRUCTIONS, /SC001/);
  assert.match(AGENT_LABELING_INSTRUCTIONS, /128자/);
  assert.doesNotMatch(AGENT_LABELING_INSTRUCTIONS, /타입 설명 기준/, 'the agent cannot open the TypeScript type docs');
});

const minGap = (times) => times.slice(1).reduce((min, t, i) => Math.min(min, t - times[i]), Infinity);
const near = (times, target) => times.some((t) => Math.abs(t - target) <= 0.001);

test('framesBudgetFor follows the per-shot frame budget', () => {
  assert.equal(framesBudgetFor(0.3), 4);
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

test('selectMotionFrameTimes keeps first and last for a 0.3 s shot and uses the midpoint only below that', () => {
  const times = selectMotionFrameTimes({ startS: 10, endS: 10.3 }, []);
  assert.ok(near(times, 10.05), times.join(','));
  assert.ok(near(times, 10.25), times.join(','));
  assert.deepEqual(selectMotionFrameTimes({ startS: 10, endS: 10.29 }, []), [10.145]);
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

test('capDetailSheets keeps 20 detail sheets per shot and names the dropped time range', async () => {
  const { capDetailSheets } = await import('../dist-electron/main/services/agentLabeling.js');
  const chunk = (index) => Array.from({ length: 12 }, (_, tile) => index * 3 + tile * 0.25);
  const within = Array.from({ length: 20 }, (_, index) => chunk(index));
  assert.deepEqual(capDetailSheets('S001', within), { chunks: within, warning: null });

  const over = Array.from({ length: 23 }, (_, index) => chunk(index));
  const capped = capDetailSheets('S001', over);
  assert.equal(capped.chunks.length, 20);
  assert.deepEqual(capped.chunks, over.slice(0, 20));
  assert.match(capped.warning, /S001/);
  assert.match(capped.warning, /--detail/);
  assert.ok(capped.warning.includes('00:01:00.000') && capped.warning.includes('00:01:08.750'), capped.warning);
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

const FRAME_480 = { width: 480, height: 360 };
/** `Frame n (List k [...])` line in vid.stab's own `.trf` syntax. */
const trfFrame = (index, motions) =>
  `Frame ${index} (List ${motions.length} [${motions.map(([vx, vy, x, y]) => `(LM ${vx} ${vy} ${x} ${y} 48 0.500000 1.000000)`).join(',')}])`;
const trfFile = (lines) => ['VID.STAB 1', '#      accuracy = 15', ...lines].join('\n');

test('buildVidstabArgs runs vidstabdetect at the signal width and writes only the trf', () => {
  const args = buildVidstabArgs({
    ffmpegPath: 'ffmpeg', videoPath: '/tmp/v.mp4', startS: 1.25, durationS: 2, trfPath: '/tmp/x/motion.trf',
  });
  const filter = args[args.indexOf('-vf') + 1];
  assert.ok(filter.includes("scale='min(480,iw)':-2"), filter);
  assert.ok(filter.includes('vidstabdetect=shakiness=5:show=0:result=/tmp/x/motion.trf'), filter);
  assert.deepEqual(args.slice(-3), ['-f', 'null', '-']);
  assert.deepEqual([args[args.indexOf('-ss') + 1], args[args.indexOf('-t') + 1]], ['1.250', '2.000']);
  assert.ok(args.indexOf('-t') < args.indexOf('-i'), 'the duration must bound the input, not the output');
  assert.equal(containsDiskFrameOutput(args), false);
  const windowsArgs = buildVidstabArgs({
    ffmpegPath: 'ffmpeg', videoPath: 'C:\\v.mp4', startS: 0, durationS: 1, trfPath: 'C:\\tmp\\motion.trf',
  });
  const windowsFilter = windowsArgs[windowsArgs.indexOf('-vf') + 1];
  assert.ok(windowsFilter.includes('result=C\\:\\\\tmp\\\\motion.trf'), windowsFilter);
});

test('parseTrf and summarizeCameraMotion turn a constant field motion into px per second', () => {
  const content = trfFile([
    trfFrame(1, []),
    ...[2, 3, 4, 5].map((index) => trfFrame(index, [[4, 0, 120, 180], [4, 0, 360, 180], [4, 0, 240, 90]])),
  ]);
  const rows = parseTrf(content, 25, FRAME_480);
  assert.equal(rows.length, 4, 'the first frame carries no local motion and is dropped');
  assert.deepEqual(rows.map((row) => row.t), [0.04, 0.08, 0.12, 0.16]);
  assert.ok(rows.every((row) => row.dx === 4 && row.dy === 0), JSON.stringify(rows));
  // The segment is 1 s long: its first frame and any dropped frames must not dilute the rate.
  const measure = summarizeCameraMotion(rows, 1, 25);
  assert.equal(measure.panPxPerS, 4 * 25, 'a constant 4 px per matched frame is 4 × fps px/s whatever the segment duration');
  assert.equal(measure.tiltPxPerS, 0);
  assert.equal(measure.method, 'vidstabdetect');
});

test('parseTrf signs a right pan positive and a down tilt positive', () => {
  const fields = (vx, vy) => [[vx, vy, 120, 180], [vx, vy, 360, 180], [vx, vy, 240, 90], [vx, vy, 240, 270]];
  // vid.stab vectors point the way the camera moved: +x = content moves left = camera pans right.
  const panRight = summarizeCameraMotion(parseTrf(trfFile([trfFrame(2, fields(3, 0))]), 25, FRAME_480), 1 / 25, 25);
  const panLeft = summarizeCameraMotion(parseTrf(trfFile([trfFrame(2, fields(-3, 0))]), 25, FRAME_480), 1 / 25, 25);
  const tiltDown = summarizeCameraMotion(parseTrf(trfFile([trfFrame(2, fields(0, 3))]), 25, FRAME_480), 1 / 25, 25);
  const tiltUp = summarizeCameraMotion(parseTrf(trfFile([trfFrame(2, fields(0, -3))]), 25, FRAME_480), 1 / 25, 25);
  assert.equal(panRight.panPxPerS, 75);
  assert.equal(panLeft.panPxPerS, -75);
  assert.equal(tiltDown.tiltPxPerS, 75);
  assert.equal(tiltUp.tiltPxPerS, -75);
  assert.equal(panRight.tiltPxPerS, 0);
  assert.equal(tiltDown.panPxPerS, 0);
});

test('parseTrf reads fields pulled toward the centre as a zoom in and pushed out as a zoom out', () => {
  // Fields 100 px from the centre moving 2 px inward: 2 % scale change per frame.
  const inward = [[2, 0, 140, 180], [-2, 0, 340, 180], [0, 2, 240, 80], [0, -2, 240, 280]];
  const outward = inward.map(([vx, vy, x, y]) => [-vx, -vy, x, y]);
  const zoomIn = summarizeCameraMotion(parseTrf(trfFile([trfFrame(2, inward)]), 25, FRAME_480), 1 / 25, 25);
  const zoomOut = summarizeCameraMotion(parseTrf(trfFile([trfFrame(2, outward)]), 25, FRAME_480), 1 / 25, 25);
  assert.equal(zoomIn.zoomTrend, 0.5, '0.02 per frame × 25 fps');
  assert.equal(zoomOut.zoomTrend, -0.5);
  assert.equal(zoomIn.panPxPerS, 0, 'a symmetric zoom must not read as a pan');
});

test('parseTrf reads a recorded vidstabdetect trf of a right pan', () => {
  const content = fs.readFileSync(new URL('./fixtures/vidstab-pan-right.trf', import.meta.url), 'utf8');
  const rows = parseTrf(content, 25, FRAME_480);
  assert.equal(rows.length, 6, 'the excerpt holds 7 frame lines, the first without local motions');
  assert.ok(rows.every((row) => row.dx > 0), JSON.stringify(rows));
  const measure = summarizeCameraMotion(rows, 7 / 25, 25);
  assert.ok(measure.panPxPerS > 20 && measure.panPxPerS < 45, `pan ${measure.panPxPerS}`);
  assert.ok(Math.abs(measure.tiltPxPerS) < 5, `tilt ${measure.tiltPxPerS}`);
  assert.ok(Math.abs(measure.zoomTrend) < 0.3, `zoom ${measure.zoomTrend}`);
});

test('summarizeCameraMotion leaves a shot unmeasured without rows or duration', () => {
  assert.equal(summarizeCameraMotion([], 1.5, 25), null);
  assert.equal(summarizeCameraMotion(parseTrf(trfFile([trfFrame(1, []), trfFrame(2, [])]), 25, FRAME_480), 1.5, 25), null);
  assert.equal(summarizeCameraMotion([{ t: 0, dx: 1, dy: 0, zoom: 0 }], 0, 25), null);
});

test('analysisFrameSize caps the width at the signal pass and keeps an even height', () => {
  assert.deepEqual(analysisFrameSize({ width: 1920, height: 1080 }), { width: 480, height: 270 });
  assert.deepEqual(analysisFrameSize({ width: 320, height: 240 }), { width: 320, height: 240 });
});

test('an unknown frame size leaves the zoom unmeasured instead of reporting a zero', () => {
  assert.equal(analysisFrameSize({ width: 0, height: 0 }), null);
  const moving = [[3, 0, 120, 180], [3, 0, 360, 180], [3, 0, 240, 90]];
  const rows = parseTrf(trfFile([trfFrame(2, moving), trfFrame(3, moving)]), 25, null);
  assert.ok(rows.every((row) => row.zoom === null), JSON.stringify(rows));
  const measure = summarizeCameraMotion(rows, 0.08, 25);
  assert.equal(measure.panPxPerS, 75, 'pan and tilt do not need the frame size');
  assert.equal(measure.zoomTrend, null);
});

const findVidstabFfmpeg = async () => {
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    const candidate = path.join(dir, 'ffmpeg');
    if (dir && fs.existsSync(candidate) && await hasVidstab(candidate)) return candidate;
  }
  return null;
};
const vidstabFfmpeg = await findVidstabFfmpeg();
const resolveSkip = vidstabFfmpeg && process.platform !== 'win32' ? false : 'No vidstab-capable ffmpeg on PATH (or Windows: symlinks).';

/** Runs `body` with FLUCTO_VIDSTAB_FFMPEG and PATH replaced, then restores both. */
const withResolveEnv = async (env, pathDir, body) => {
  const saved = { override: process.env.FLUCTO_VIDSTAB_FFMPEG, path: process.env.PATH };
  if (env === undefined) delete process.env.FLUCTO_VIDSTAB_FFMPEG; else process.env.FLUCTO_VIDSTAB_FFMPEG = env;
  process.env.PATH = pathDir;
  try {
    return await body();
  } finally {
    if (saved.override === undefined) delete process.env.FLUCTO_VIDSTAB_FFMPEG; else process.env.FLUCTO_VIDSTAB_FFMPEG = saved.override;
    process.env.PATH = saved.path;
  }
};

test('resolveVidstabFfmpeg honours FLUCTO_VIDSTAB_FFMPEG, then the primary, then an ffmpeg on PATH', { skip: resolveSkip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-resolve-vidstab-'));
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-resolve-empty-'));
  const missingPrimary = path.join(dir, 'no-such-ffmpeg');
  try {
    const onPath = path.join(dir, 'ffmpeg');
    fs.symlinkSync(vidstabFfmpeg, onPath);
    assert.equal(await withResolveEnv(vidstabFfmpeg, emptyDir, () => resolveVidstabFfmpeg(missingPrimary)), vidstabFfmpeg, 'env override');
    assert.equal(
      await withResolveEnv(vidstabFfmpeg, emptyDir, () => resolveVidstabFfmpeg(onPath)), vidstabFfmpeg,
      'the override wins over a vidstab-capable primary',
    );
    assert.equal(await withResolveEnv(undefined, emptyDir, () => resolveVidstabFfmpeg(onPath)), onPath, 'the primary is used when it has vidstab');
    assert.equal(await withResolveEnv(undefined, dir, () => resolveVidstabFfmpeg(missingPrimary)), onPath, 'falls back to ffmpeg on PATH');
    assert.equal(await withResolveEnv(path.join(dir, 'nope'), dir, () => resolveVidstabFfmpeg(missingPrimary)), onPath, 'a broken override falls through');
    assert.equal(await withResolveEnv(undefined, dir, () => resolveVidstabFfmpeg(onPath)), onPath, 'the primary is never searched twice');
    assert.equal(await withResolveEnv(undefined, emptyDir, () => resolveVidstabFfmpeg(missingPrimary)), null, 'nothing capable anywhere');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});

test('resolveVidstabFfmpeg skips a PATH ffmpeg that is the incapable primary itself', { skip: resolveSkip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-resolve-self-'));
  try {
    const fake = path.join(dir, 'ffmpeg');
    fs.writeFileSync(fake, '#!/bin/sh\necho nothing\n', { mode: 0o755 });
    assert.equal(await withResolveEnv(undefined, dir, () => resolveVidstabFfmpeg(fake)), null);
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

test('ensureDirReadyForPrepare accepts an empty dir, the labels/ a run creates and the downloaded source/', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-guard-unit-'));
  try {
    ensureDirReadyForPrepare(path.join(dir, 'missing'), { sourceUrl: null, force: false });
    ensureDirReadyForPrepare(dir, { sourceUrl: null, force: false });
    fs.mkdirSync(path.join(dir, 'labels'));
    ensureDirReadyForPrepare(dir, { sourceUrl: null, force: false });
    fs.mkdirSync(path.join(dir, 'source'));
    fs.writeFileSync(path.join(dir, 'source', 'video.mp4'), 'downloaded', 'utf8');
    ensureDirReadyForPrepare(dir, { sourceUrl: 'https://example.test/v', force: false });
    assert.throws(
      () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force: false }),
      /source/,
      'source/ belongs to a prepare run only when this run downloads into it',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureDirReadyForPrepare names --force for an interrupted prepare and clears its dead frames.tmp dir', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-interrupted-'));
  const stalePid = deadPid();
  try {
    // A prepare killed after the frames/ swap but before prepare-state.json was written.
    fs.mkdirSync(path.join(dir, 'frames'));
    fs.writeFileSync(path.join(dir, 'frames', 'S001.jpg'), 'sheet', 'utf8');
    fs.mkdirSync(path.join(dir, `frames.tmp-${process.pid}`));
    fs.mkdirSync(path.join(dir, `frames.tmp-${stalePid}`));
    fs.writeFileSync(path.join(dir, 'labeling-request.json'), '{"version":1,"batches":[]}', 'utf8');
    fs.mkdirSync(path.join(dir, 'labels'));
    fs.writeFileSync(path.join(dir, 'labels', 'B001.json'), '{"batchId":"B001"}', 'utf8');

    assert.throws(
      () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force: false }),
      (error) => /--force/.test(error.message) && /frames/.test(error.message),
    );
    assert.ok(!fs.existsSync(path.join(dir, `frames.tmp-${stalePid}`)), 'a frames.tmp dir of a dead pid is removed');
    assert.ok(fs.existsSync(path.join(dir, `frames.tmp-${process.pid}`)), 'a live pid still owns its frames.tmp dir');

    ensureDirReadyForPrepare(dir, { sourceUrl: null, force: true });
    assert.ok(!fs.existsSync(path.join(dir, `frames.tmp-${process.pid}`)), 'force clears every frames.tmp dir');
    assert.equal(fs.readFileSync(path.join(dir, 'labels', 'B001.json'), 'utf8'), '{"batchId":"B001"}', 'labels/ is never deleted');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureDirReadyForPrepare keeps refusing a foreign dir and points at an empty -o directory', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-foreign-'));
  try {
    fs.writeFileSync(path.join(dir, 'notes.md'), 'user file', 'utf8');
    for (const force of [false, true]) {
      assert.throws(
        () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force }),
        (error) => /notes\.md/.test(error.message) && /-o/.test(error.message) && !/pass --force/.test(error.message),
        `force=${force}`,
      );
    }
    assert.deepEqual(fs.readdirSync(dir), ['notes.md']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureDirReadyForPrepare never treats a foreign frames/ as prepare-owned, even with force', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-foreign-frames-'));
  try {
    fs.mkdirSync(path.join(dir, 'frames'));
    fs.writeFileSync(path.join(dir, 'frames', 'render_0001.png'), 'user image', 'utf8');
    for (const force of [false, true]) {
      assert.throws(
        () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force }),
        (error) => /frames/.test(error.message) && /-o/.test(error.message) && !/pass --force/.test(error.message),
        `force=${force}`,
      );
    }
    assert.equal(fs.readFileSync(path.join(dir, 'frames', 'render_0001.png'), 'utf8'), 'user image');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureDirReadyForPrepare recognises prepare-shaped frames/ and frames.tmp-<pid>/ and ignores look-alikes', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-owned-frames-'));
  const stalePid = deadPid();
  try {
    fs.mkdirSync(path.join(dir, 'frames'));
    fs.writeFileSync(path.join(dir, 'frames', 'S001.jpg'), 'sheet', 'utf8');
    fs.mkdirSync(path.join(dir, `frames.tmp-${stalePid}`));
    fs.writeFileSync(path.join(dir, `frames.tmp-${stalePid}`, 'S002.jpg'), 'sheet', 'utf8');
    assert.throws(
      () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force: false }),
      (error) => /pass --force/.test(error.message),
    );
    ensureDirReadyForPrepare(dir, { sourceUrl: null, force: true });
    fs.rmSync(path.join(dir, 'frames'), { recursive: true });

    fs.mkdirSync(path.join(dir, 'frames.tmp-abc'));
    fs.writeFileSync(path.join(dir, 'frames.tmp-abc', 'keep.txt'), 'user file', 'utf8');
    fs.mkdirSync(path.join(dir, 'frames.tmp-999998'));
    fs.writeFileSync(path.join(dir, 'frames.tmp-999998', 'keep.txt'), 'user file', 'utf8');
    for (const force of [false, true]) {
      assert.throws(
        () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force }),
        (error) => /frames\.tmp-abc/.test(error.message) && !/pass --force/.test(error.message),
        `force=${force}`,
      );
    }
    assert.equal(fs.readFileSync(path.join(dir, 'frames.tmp-abc', 'keep.txt'), 'utf8'), 'user file');
    assert.equal(fs.readFileSync(path.join(dir, 'frames.tmp-999998', 'keep.txt'), 'utf8'), 'user file');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureDirReadyForPrepare owns labeling-request.json only when it has prepare\'s shape', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-foreign-request-'));
  try {
    for (const content of ['{}', 'not json', '{"version":2,"batches":[]}', '{"version":1}']) {
      fs.writeFileSync(path.join(dir, 'labeling-request.json'), content, 'utf8');
      for (const force of [false, true]) {
        assert.throws(
          () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force }),
          (error) => /labeling-request\.json/.test(error.message) && !/pass --force/.test(error.message),
          `${content} force=${force}`,
        );
      }
      assert.equal(fs.readFileSync(path.join(dir, 'labeling-request.json'), 'utf8'), content);
    }
    fs.writeFileSync(path.join(dir, 'labeling-request.json'), '{"version":1,"batches":[]}', 'utf8');
    ensureDirReadyForPrepare(dir, { sourceUrl: null, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureDirReadyForPrepare treats a regular file named labels as foreign, even with --force', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-labels-file-'));
  try {
    fs.writeFileSync(path.join(dir, 'labels'), 'user notes', 'utf8');
    for (const force of [false, true]) {
      assert.throws(
        () => ensureDirReadyForPrepare(dir, { sourceUrl: null, force }),
        (error) => /labels/.test(error.message) && !/pass --force/.test(error.message),
        `force=${force}`,
      );
    }
    assert.equal(fs.readFileSync(path.join(dir, 'labels'), 'utf8'), 'user notes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureDirReadyForPrepare leaves a prepared dir alone but still prunes its dead frames.tmp dirs', async () => {
  const { ensureDirReadyForPrepare } = await import('../dist-electron/main/services/agentLabeling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepare-prepared-'));
  const stalePid = deadPid();
  try {
    fs.writeFileSync(path.join(dir, 'prepare-state.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(dir, 'analysis.json'), '{}', 'utf8');
    fs.mkdirSync(path.join(dir, `frames.tmp-${stalePid}`));
    ensureDirReadyForPrepare(dir, { sourceUrl: null, force: false });
    assert.ok(!fs.existsSync(path.join(dir, `frames.tmp-${stalePid}`)));
    assert.ok(fs.existsSync(path.join(dir, 'analysis.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

const MERGE_WINDOWS = [
  { index: 0, startS: 0, endS: 1.5, cutType: 'HARD-CUT', outgoingBoundaryCandidate: null },
  { index: 1, startS: 1.5, endS: 3, cutType: 'HARD-CUT', outgoingBoundaryCandidate: null },
];
const MERGE_SHOT_IDS = ['S001', 'S002'];
const mergeSignals = () => ({ motion: 0.2, cutScoreMax: 0.9, lumaMean: 100, lumaStddev: 5, brightnessTrend: 0.1, audioRmsMean: null, silenceRatio: null });

/** A prepare job dir without running ffmpeg: merge only reads prepare-state.json and labels/. */
const writeJobDir = (prefix, { batches = {}, dialogue = {}, camera = {}, windows = MERGE_WINDOWS } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const videoPath = path.join(dir, 'input.mp4');
  fs.writeFileSync(videoPath, 'test-video-placeholder');
  const dialogueSource = { kind: 'subs-file', language: 'ko', automatic: null };
  const segmentation = { mode: 'full', reason: null };
  const state = {
    version: 1,
    videoPath,
    sourceUrl: null,
    videoSha256: 'a'.repeat(64),
    probe: { path: videoPath, durationS: 3, width: 320, height: 240, fps: 10, hasAudio: false },
    segmentation,
    windows,
    signals: Object.fromEntries(MERGE_SHOT_IDS.map((shotId) => [shotId, mergeSignals()])),
    camera: Object.fromEntries(MERGE_SHOT_IDS.map((shotId) => [shotId, camera[shotId] ?? null])),
    dialogue: Object.fromEntries(MERGE_SHOT_IDS.map((shotId) => [shotId, dialogue[shotId] ?? []])),
    dialogueSource,
    warnings: [],
    createdAt: new Date(0).toISOString(),
  };
  fs.writeFileSync(path.join(dir, 'prepare-state.json'), JSON.stringify(state), 'utf8');
  fs.writeFileSync(path.join(dir, 'labeling-request.json'), JSON.stringify({
    version: 1, instructions: 'test', schemaPath: 'schema.json', labelsDir: path.join(dir, 'labels'), batchSize: 1,
    segmentationMode: segmentation, dialogueSource,
    batches: MERGE_SHOT_IDS.map((shotId, index) => ({ batchId: `B00${index + 1}`, shotIds: [shotId] })),
    shots: windows.map((window, index) => ({
      shotId: MERGE_SHOT_IDS[index], startS: window.startS, endS: window.endS,
      startTimecode: '00:00:00.000', endTimecode: '00:00:01.500', sheets: [], signals: mergeSignals(),
      cameraMotionMeasured: null, dialogue: state.dialogue[MERGE_SHOT_IDS[index]],
    })),
  }), 'utf8');
  fs.mkdirSync(path.join(dir, 'labels'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
  for (const shotId of MERGE_SHOT_IDS) fs.writeFileSync(path.join(dir, 'frames', `${shotId}.jpg`), 'jpeg-placeholder');
  for (const [batchId, body] of Object.entries(batches)) {
    fs.writeFileSync(path.join(dir, 'labels', `${batchId}.json`), typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  }
  return dir;
};

const labelBatch = (batchId, shots, scenes) => ({
  batchId, labeledBy: { agent: 'pi', model: 'test-vision' }, shots, ...(scenes ? { scenes } : {}),
});

const readAnalysis = (result) => JSON.parse(fs.readFileSync(result.analysisJsonPath, 'utf8'));
const validateAnalysisRun = (data) => {
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/analysis-run.v1.schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  assert.equal(ajv.validate(schema, data), true, JSON.stringify(ajv.errors));
};

test('writeStructuredAnalysisReport turns agent labels, beats, dialogue and scenes into schema-valid claims', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-agent-report-'));
  try {
    const videoPath = path.join(dir, 'input.mp4');
    fs.writeFileSync(videoPath, 'test-video-placeholder');
    const observation = {
      videoPath, videoName: 'input.mp4', shotId: 'S001', sceneId: 'SC001', index: 0,
      startS: 0, endS: 1.5, durationS: 1.5, startTimecode: '00:00:00.000', endTimecode: '00:00:01.500',
      cutType: 'HARD-CUT', outgoingBoundaryCandidate: null, signals: mergeSignals(), labels: {},
      matchedTechniqueIds: [], matchedEvidence: [], unmatchedAnchors: [], analysisStatus: 'labeled',
    };
    const second = { ...observation, shotId: 'S002', sceneId: 'SC002', index: 1, startS: 1.5, endS: 3, analysisStatus: 'signal-only' };
    const result = await writeStructuredAnalysisReport({
      request: { videoPath, craftDir: dir, outputDir: path.join(dir, 'out'), budget: { maxFramesPerShot: 0, maxApiCalls: 0 }, vision: { enabled: false, provider: null }, sceneThreshold: 0.3 },
      probe: { path: videoPath, durationS: 3, width: 320, height: 240, fps: 10, hasAudio: false },
      observations: [observation, second], taxonomyRows: [], segmentationMode: { mode: 'full', reason: null },
      startedAt: new Date(0).toISOString(),
      agent: {
        labels: new Map([['S001', {
          shotId: 'S001', shotSize: 'ms', angle: null, threatInFrame: 'shadow', beatRole: 'attack', props: ['가방'], confidence: 4,
          beats: [{ t: 1.2, event: '착지', role: 'release' }, { t: 0.4, event: '도약', role: 'launch' }],
        }]]),
        scenes: [{ sceneId: 'SC-A001', shotIds: ['S001'], location: '골목', summary: '추격 시작', rationale: '같은 장소' }],
        dialogue: { S001: [{ startS: 0.2, endS: 1, text: '첫 대사', spansCut: false }], S002: [] },
        camera: { S001: { panPxPerS: 32.5, tiltPxPerS: -1.2, zoomTrend: 0.08, method: 'vidstabdetect' }, S002: null },
        dialogueSource: { kind: 'subs-file', language: 'ko', automatic: null },
        labeledBy: [{ agent: 'pi', model: 'test-vision' }],
      },
    });
    const data = JSON.parse(fs.readFileSync(result.analysisJsonPath, 'utf8'));
    validateAnalysisRun(data);
    const labeled = data.shots.find((shot) => shot.id === 'S001');
    assert.equal(labeled.claims.shotSize.evidenceLevel, 'INFERRED');
    assert.equal(labeled.claims.shotSize.value, 'ms');
    assert.equal(labeled.claims.shotSize.confidence, null, 'confidence outside 0..1 is dropped');
    assert.equal(labeled.claims.angle.evidenceLevel, 'UNKNOWN');
    assert.equal(labeled.claims.threatInFrame.value, 'shadow');
    assert.equal(labeled.claims.beatRole.value, 'attack');
    assert.equal(labeled.claims.beatRole.evidenceLevel, 'INFERRED');
    assert.deepEqual(labeled.claims.props.value, ['가방']);
    assert.deepEqual(labeled.claims.beats.value, [
      { t: 0.4, tRel: 0.4, event: '도약', role: 'launch' },
      { t: 1.2, tRel: 1.2, event: '착지', role: 'release' },
    ]);
    assert.equal(labeled.claims.dialogue.evidenceLevel, 'SOURCE_CONFIRMED');
    assert.equal(labeled.claims.dialogue.value[0].text, '첫 대사');
    assert.equal(data.shots.find((shot) => shot.id === 'S002').claims.dialogue.evidenceLevel, 'UNKNOWN');
    assert.equal(labeled.claims.cameraMotionMeasured.evidenceLevel, 'OBSERVED');
    assert.deepEqual(labeled.claims.cameraMotionMeasured.value, { panPxPerS: 32.5, tiltPxPerS: -1.2, zoomTrend: 0.08, method: 'vidstabdetect' });
    assert.deepEqual(labeled.claims.cameraMotionMeasured.evidenceIds, ['E-S001-SIGNALS']);
    assert.match(labeled.claims.cameraMotionMeasured.reason, /subject motion/);
    assert.match(labeled.claims.cameraMotionMeasured.reason, /pan→zoom cross-talk/);
    const signalEvidence = data.evidence.find((entry) => entry.id === 'E-S001-SIGNALS');
    assert.match(signalEvidence.summary, /vidstab camera motion \(method vidstabdetect\): pan=32\.5 px\/s, tilt=-1\.2 px\/s, zoom=0\.08/);
    assert.doesNotMatch(data.evidence.find((entry) => entry.id === 'E-S002-SIGNALS').summary, /vidstab/);
    assert.equal(labeled.claims.motion.evidenceLevel, 'UNKNOWN', 'the luma motion proxy stays UNKNOWN');
    assert.equal(data.shots.find((shot) => shot.id === 'S002').claims.cameraMotionMeasured, undefined, 'an unmeasured shot carries no measured-camera claim');
    const visionEvidence = data.evidence.find((entry) => entry.id === 'E-S001-VISION');
    assert.equal(visionEvidence.kind, 'frame');
    assert.equal(visionEvidence.requestDestination, null);
    assert.match(visionEvidence.summary, /Contact sheet rendered by flucto/);
    assert.match(visionEvidence.modelVersion, /test-vision/);
    assert.equal(data.evidence.find((entry) => entry.id === 'E-S001-CAPTION').kind, 'caption');
    assert.equal(labeled.sceneId, 'SC-A001');
    const agentScene = data.scenes.find((scene) => scene.id === 'SC-A001');
    assert.equal(agentScene.claims.setting.evidenceLevel, 'INFERRED');
    assert.equal(agentScene.claims.setting.value, '골목');
    assert.equal(agentScene.claims.sceneFunction.value, '추격 시작');
    const fallbackScene = data.scenes.find((scene) => scene.id === 'SC-U001');
    assert.deepEqual(fallbackScene.shotIds, ['S002']);
    assert.equal(fallbackScene.claims.setting.evidenceLevel, 'UNKNOWN');
    assert.ok(data.provenance.generators.some((generator) => generator.name === 'Agent vision' && /test-vision/.test(generator.model)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the agent-mode report CSVs disarm spreadsheet formulas while the legacy ones keep their bytes', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-agent-csv-formula-'));
  try {
    const videoPath = path.join(dir, 'input.mp4');
    fs.writeFileSync(videoPath, 'test-video-placeholder');
    const taxonomyRows = [{
      techniqueId: 'T1', craftDomain: 'camera', lifecycleStage: 'production', titleKo: '클로즈업', titleEn: 'close-up',
      definition: 'd', whenToUse: 'w', howToApply: '=HYPERLINK("http://evil","run")', pitfalls: '@risk',
      anchorTermsKo: [], anchorTermsEn: [], signalHints: [], sourceBook: 'b', sourceLocator: 'l',
      evidenceLevel: 'SOURCE_CONFIRMED', taxonomyVersion: '1',
    }];
    const observation = {
      videoPath, videoName: 'input.mp4', shotId: 'S001', sceneId: 'SC001', index: 0,
      startS: 0, endS: 1.5, durationS: 1.5, startTimecode: '00:00:00.000', endTimecode: '00:00:01.500',
      cutType: 'HARD-CUT', outgoingBoundaryCandidate: null, signals: mergeSignals(), labels: {},
      matchedTechniqueIds: ['T1'], matchedEvidence: [], unmatchedAnchors: [], analysisStatus: 'labeled',
    };
    const run = async (outputDir, agent) => {
      await writeStructuredAnalysisReport({
        request: { videoPath, craftDir: dir, outputDir, budget: { maxFramesPerShot: 0, maxApiCalls: 0 }, vision: { enabled: false, provider: null }, sceneThreshold: 0.3 },
        probe: { path: videoPath, durationS: 3, width: 320, height: 240, fps: 10, hasAudio: false },
        observations: [observation], taxonomyRows, segmentationMode: { mode: 'full', reason: null },
        startedAt: new Date(0).toISOString(),
        ...(agent ? { agent } : {}),
      });
      return readCsvText(path.join(outputDir, 'technique_applications.csv')).slice(1).split('\r\n');
    };
    const agentLines = await run(path.join(dir, 'agent'), {
      labels: new Map([['S001', { shotId: 'S001', shotSize: 'ms' }]]),
      scenes: [], dialogue: {}, camera: {},
      dialogueSource: { kind: 'none', language: null, automatic: null },
      labeledBy: [{ agent: 'pi', model: 'test-vision' }],
    });
    assert.ok(agentLines[1].includes("\"'=HYPERLINK("), agentLines[1]);

    const legacyLines = await run(path.join(dir, 'legacy'), null);
    assert.ok(legacyLines[1].includes('"=HYPERLINK('), legacyLines[1]);
    assert.ok(!legacyLines[1].includes("'=HYPERLINK("), 'the legacy CSVs keep their exact bytes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels rejects an unknown shotId and an out-of-range beat while merging the rest', async () => {
  const dir = writeJobDir('flucto-merge-errors-', {
    batches: {
      B001: labelBatch('B001', [
        { shotId: 'S001', shotSize: 'ms', beats: [{ t: 0.5, event: '타격', role: 'contact' }, { t: 9, event: '늦은 비트', role: 'release' }] },
        { shotId: 'S999', shotSize: 'ws' },
      ]),
    },
    dialogue: { S001: [{ startS: 0.2, endS: 1, text: '첫 대사', spansCut: false }] },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(result.success, true);
    assert.equal(result.shotCount, 2);
    assert.equal(result.labeledShots, 1);
    assert.equal(result.signalOnlyShots, 1);
    assert.equal(result.shotlogPath, null);
    assert.equal(result.techniquesPath, null);
    assert.deepEqual(result.timelinePaths.map((file) => path.basename(file)), ['timeline.csv', 'beats.csv', 'dialogue.csv', 'timeline.md', 'timeline.json']);
    assert.ok(result.labelErrors.some((error) => error.includes('S999')), result.labelErrors.join('\n'));
    assert.ok(result.labelErrors.some((error) => /beat/i.test(error) && error.includes('S001')), result.labelErrors.join('\n'));
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    const labeled = data.shots.find((shot) => shot.id === 'S001');
    assert.equal(labeled.claims.shotSize.evidenceLevel, 'INFERRED');
    assert.deepEqual(labeled.claims.beats.value, [{ t: 0.5, tRel: 0.5, event: '타격', role: 'contact' }]);
    assert.equal(labeled.claims.dialogue.evidenceLevel, 'SOURCE_CONFIRMED');
    assert.equal(data.shots.find((shot) => shot.id === 'S002').claims.shotSize.evidenceLevel, 'UNKNOWN');
    assert.ok(!data.shots.some((shot) => shot.id === 'S999'));
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'));
    assert.ok(manifest.artifactFiles.every((name) => fs.existsSync(path.join(dir, name))), manifest.artifactFiles.join(','));
    assert.ok(!manifest.artifactFiles.includes('shotlog.csv'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels reports a malformed batch file, keeps the valid batch and flags rowsIncomplete', async () => {
  const dir = writeJobDir('flucto-merge-corrupt-', {
    batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'cu' }]), B002: '{not json' },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(result.success, true);
    assert.equal(result.rowsIncomplete, true);
    assert.equal(result.labeledShots, 1);
    assert.ok(result.labelErrors.some((error) => error.includes('B002')), result.labelErrors.join('\n'));
    const data = readAnalysis(result);
    assert.equal(data.shots.find((shot) => shot.id === 'S001').claims.shotSize.value, 'cu');
    assert.equal(data.status, 'partial');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels succeeds without any labels and marks every shot signal-only', async () => {
  const dir = writeJobDir('flucto-merge-empty-');
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(result.success, true);
    assert.equal(result.labeledShots, 0);
    assert.equal(result.signalOnlyShots, 2);
    assert.equal(result.rowsIncomplete, true);
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    assert.deepEqual(data.scenes.map((scene) => scene.id), ['SC-U001']);
    assert.equal(data.shots[0].claims.shotSize.evidenceLevel, 'UNKNOWN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels lets the later batch win for a repeated shot and keeps a warning', async () => {
  const dir = writeJobDir('flucto-merge-dup-', {
    batches: {
      B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ws' }]),
      B002: labelBatch('B002', [{ shotId: 'S001', shotSize: 'cu' }]),
    },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(readAnalysis(result).shots.find((shot) => shot.id === 'S001').claims.shotSize.value, 'cu');
    assert.ok(result.labelWarnings.some((warning) => warning.includes('B002') && warning.includes('S001')), result.labelWarnings.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels keeps the duplicate-label warning out of labelErrors, rowsIncomplete and partialReasons', async () => {
  const dir = writeJobDir('flucto-merge-warning-', {
    batches: {
      B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ws' }, { shotId: 'S002', shotSize: 'ms' }]),
      B002: labelBatch('B002', [{ shotId: 'S001', shotSize: 'cu' }]),
    },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(result.labelWarnings.length, 1, result.labelWarnings.join('\n'));
    assert.deepEqual(result.labelErrors, []);
    assert.equal(result.rowsIncomplete, false);
    assert.deepEqual(result.visionSummary.partialReasons, []);
    assert.equal(readAnalysis(result).status, 'completed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A taxonomy whose anchors are the whole-word craft terms the short label codes stand for. */
const writeCraftDir = (parent, anchors) => {
  const craftDir = path.join(parent, 'craft');
  fs.mkdirSync(craftDir, { recursive: true });
  const header = 'technique_id,craft_domain,lifecycle_stage,title_ko,title_en,definition,when_to_use,how_to_apply,pitfalls,anchor_terms_ko,anchor_terms_en,signal_hints,source_book,source_locator,evidence_level,taxonomy_version';
  const rows = anchors.map((anchor, index) => `T-${index + 1},camera,04-production,기법,Technique,정의,쓰임,적용,주의,,${anchor},,,,reviewed,1`);
  fs.writeFileSync(path.join(craftDir, 'taxonomy.csv'), `${[header, ...rows].join('\r\n')}\r\n`, 'utf8');
  return craftDir;
};

test('mergeAgentLabels expands short label codes into taxonomy terms so --craft anchors match', async () => {
  const dir = writeJobDir('flucto-merge-craft-terms-', {
    batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'cu', angle: 'ots', cameraMotion: 'track' }]) },
  });
  try {
    const craftDir = writeCraftDir(dir, ['close-up', 'over-the-shoulder', 'tracking']);
    const result = await mergeAgentLabels(dir, { craftDir, keepFrames: true, exports: [] }, {});
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    assert.equal(data.shots.find((shot) => shot.id === 'S001').claims.shotSize.value, 'cu', 'the claim keeps the written code');
    assert.deepEqual(
      data.shots.find((shot) => shot.id === 'S001').techniqueApplicationIds.map((id) => id.replace('TA-S001-', '')).sort(),
      ['T-1', 'T-2', 'T-3'],
      JSON.stringify(data.techniqueApplications),
    );
    assert.equal(data.shots.find((shot) => shot.id === 'S002').techniqueApplicationIds.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels treats an empty array label as UNKNOWN and a non-empty one as INFERRED', async () => {
  const dir = writeJobDir('flucto-merge-empty-array-', {
    batches: { B001: labelBatch('B001', [{ shotId: 'S001', props: [], technique: ['추적'] }]) },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    const claims = readAnalysis(result).shots.find((shot) => shot.id === 'S001').claims;
    assert.equal(claims.props.evidenceLevel, 'UNKNOWN');
    assert.equal(claims.technique.evidenceLevel, 'INFERRED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels ignores a scene proposal with an unusable id and reports it in labelErrors', async () => {
  const dir = writeJobDir('flucto-merge-bad-scene-', {
    batches: {
      B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }], [
        { sceneId: 'bad id!', shotIds: ['S001'], location: '골목', summary: '추격', rationale: '같은 장소' },
      ]),
    },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.ok(result.labelErrors.some((error) => error.includes('bad id!')), result.labelErrors.join('\n'));
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    assert.ok(!data.scenes.some((scene) => scene.id === 'bad id!'));
    assert.equal(data.shots.find((shot) => shot.id === 'S001').sceneId, 'SC-U001');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels never reuses an agent-chosen SC-U001 for a fallback scene', async () => {
  const dir = writeJobDir('flucto-merge-scene-collision-', {
    batches: {
      B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }], [
        { sceneId: 'SC-U001', shotIds: ['S001'], location: '골목', summary: '추격', rationale: '같은 장소' },
      ]),
    },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    assert.deepEqual(data.scenes.map((scene) => scene.id), ['SC-U001', 'SC-U002']);
    assert.deepEqual(data.scenes.find((scene) => scene.id === 'SC-U001').shotIds, ['S001']);
    assert.deepEqual(data.scenes.find((scene) => scene.id === 'SC-U002').shotIds, ['S002']);
    assert.equal(new Set(data.scenes.map((scene) => scene.id)).size, data.scenes.length);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels succeeds after the source video is deleted and stamps the prepare-time hash', async () => {
  const dir = writeJobDir('flucto-merge-moved-source-', { batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }]) } });
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'prepare-state.json'), 'utf8'));
    fs.rmSync(state.videoPath);
    const result = await mergeAgentLabels(dir, { keepFrames: false, exports: [] }, {});
    assert.equal(result.success, true);
    assert.equal(readAnalysis(result).source.sha256, state.videoSha256);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels stamps the prepare-time hash even when the source file was replaced', async () => {
  const dir = writeJobDir('flucto-merge-replaced-source-', { batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }]) } });
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'prepare-state.json'), 'utf8'));
    fs.writeFileSync(state.videoPath, 'a different video');
    const result = await mergeAgentLabels(dir, { keepFrames: false, exports: [] }, {});
    assert.equal(readAnalysis(result).source.sha256, state.videoSha256);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels does not list stale legacy CSVs as artifacts', async () => {
  const dir = writeJobDir('flucto-merge-stale-csv-', { batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }]) } });
  try {
    fs.writeFileSync(path.join(dir, 'shotlog.csv'), 'stale', 'utf8');
    fs.writeFileSync(path.join(dir, 'techniques.csv'), 'stale', 'utf8');
    const result = await mergeAgentLabels(dir, { keepFrames: false, exports: [] }, {});
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'));
    assert.ok(!manifest.artifactFiles.includes('shotlog.csv'));
    assert.ok(!manifest.artifactFiles.includes('techniques.csv'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels assigns each shot to one agent scene and falls back to SC-U ids', async () => {
  const dir = writeJobDir('flucto-merge-scenes-', {
    batches: {
      B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }], [
        { sceneId: 'SC-A001', shotIds: ['S001'], location: '골목', summary: '추격', rationale: '같은 장소' },
        { sceneId: 'SC-A002', shotIds: ['S001'], location: '옥상', summary: null, rationale: '중복 제안' },
      ]),
    },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    assert.deepEqual(data.scenes.map((scene) => scene.id), ['SC-A001', 'SC-U001']);
    assert.deepEqual(data.scenes[0].shotIds, ['S001']);
    assert.deepEqual(data.scenes[1].shotIds, ['S002']);
    assert.ok(result.labelErrors.some((error) => error.includes('SC-A002')), result.labelErrors.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const SCENE_RULE_PROPOSALS = [
  { batchId: 'B001', proposal: { sceneId: 'bad id!', shotIds: ['S001'], location: null, summary: null, rationale: '쓸 수 없는 id' } },
  { batchId: 'B001', proposal: { sceneId: 'SC-A001', shotIds: ['S001', 'S404'], location: '골목', summary: '추격', rationale: '같은 장소' } },
  { batchId: 'B002', proposal: { sceneId: 'SC-A002', shotIds: ['S001', 'S002'], location: '옥상', summary: null, rationale: '중복 제안' } },
];
const SCENE_RULE_WARNINGS = [
  'B001: scene id bad id! is not a usable analysis id; the proposal was ignored.',
  'B001: scene SC-A001 references S404, which is not a shot of this prepare run; it was ignored.',
  'B002: S001 already belongs to scene SC-A001; its duplicate in SC-A002 was ignored.',
];

test('assignAgentScenes reports every dropped proposal, unknown shot and duplicate membership', () => {
  const observations = MERGE_SHOT_IDS.map((shotId) => ({ shotId, sceneId: '' }));
  const assignment = assignAgentScenes(observations, SCENE_RULE_PROPOSALS);
  assert.deepEqual(assignment.warnings, SCENE_RULE_WARNINGS);
  assert.deepEqual(assignment.accepted.map((scene) => [scene.sceneId, scene.shotIds]), [['SC-A001', ['S001']], ['SC-A002', ['S002']]]);
  assert.equal(assignment.sceneIdByShot.get('S001'), 'SC-A001');
  assert.equal(assignment.sceneIdByShot.get('S002'), 'SC-A002');
});

test('mergeAgentLabels reports exactly the scene warnings assignAgentScenes returns', async () => {
  const scenesOf = (batchId) => SCENE_RULE_PROPOSALS.filter((entry) => entry.batchId === batchId).map((entry) => entry.proposal);
  const dir = writeJobDir('flucto-merge-scene-rule-', {
    batches: {
      B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }], scenesOf('B001')),
      B002: labelBatch('B002', [{ shotId: 'S002', shotSize: 'ms' }], scenesOf('B002')),
    },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.deepEqual(result.labelErrors, SCENE_RULE_WARNINGS);
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    assert.deepEqual(data.scenes.map((scene) => [scene.id, scene.shotIds]), [['SC-A001', ['S001']], ['SC-A002', ['S002']]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels carries the measured camera motion into the claims and the timeline', async () => {
  const dir = writeJobDir('flucto-merge-camera-', {
    batches: { B001: labelBatch('B001', [{ shotId: 'S001', cameraMotion: 'pan' }]) },
    camera: { S001: { panPxPerS: -18.4, tiltPxPerS: 0.5, zoomTrend: -0.12, method: 'vidstabdetect' } },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    const measured = data.shots.find((shot) => shot.id === 'S001').claims.cameraMotionMeasured;
    assert.equal(measured.evidenceLevel, 'OBSERVED');
    assert.equal(measured.value.panPxPerS, -18.4);
    assert.equal(data.shots.find((shot) => shot.id === 'S002').claims.cameraMotionMeasured, undefined);
    const timeline = fs.readFileSync(path.join(dir, 'timeline.md'), 'utf8');
    assert.match(timeline, /측정 카메라 움직임: pan -18.4 px\/s, tilt 0.5 px\/s, zoom -0.12/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels prints an unknown zoom as n/a and leaves the csv cell empty', async () => {
  const dir = writeJobDir('flucto-merge-camera-nozoom-', {
    batches: { B001: labelBatch('B001', [{ shotId: 'S001' }]) },
    camera: { S001: { panPxPerS: 3, tiltPxPerS: 0, zoomTrend: null, method: 'vidstabdetect' } },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    validateAnalysisRun(readAnalysis(result));
    assert.match(fs.readFileSync(path.join(dir, 'timeline.md'), 'utf8'), /측정 카메라 움직임: pan 3 px\/s, tilt 0 px\/s, zoom n\/a/);
    assert.match(readAnalysis(result).evidence.find((entry) => entry.id === 'E-S001-SIGNALS').summary, /zoom=unknown/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the labeling instructions explain the measured camera motion as a hint', () => {
  assert.match(AGENT_LABELING_INSTRUCTIONS, /cameraMotionMeasured/);
  assert.match(AGENT_LABELING_INSTRUCTIONS, /힌트/);
});

test('mergeAgentLabels deletes frames/ unless keepFrames and still succeeds on a second run', async () => {
  const dir = writeJobDir('flucto-merge-frames-', { batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }]) } });
  try {
    const kept = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(kept.success, true);
    assert.ok(fs.existsSync(path.join(dir, 'frames')));
    const first = await mergeAgentLabels(dir, { keepFrames: false, exports: [] }, {});
    assert.equal(first.success, true);
    assert.equal(fs.existsSync(path.join(dir, 'frames')), false);
    const second = await mergeAgentLabels(dir, { keepFrames: false, exports: [] }, {});
    assert.equal(second.success, true);
    assert.equal(second.labeledShots, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels fails with a message naming prepare-state.json when the dir was never prepared', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-merge-missing-'));
  try {
    await assert.rejects(() => mergeAgentLabels(dir, { keepFrames: false, exports: [] }, {}), /prepare-state\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reusablePreparedDownload reuses the recorded file only for the same url', async () => {
  const { reusablePreparedDownload } = await import('../dist-electron/main/services/agentLabelFiles.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-prepared-download-'));
  try {
    const url = 'https://example.test/watch?v=abc';
    const videoPath = path.join(dir, 'source', 'video.mp4');
    fs.mkdirSync(path.dirname(videoPath), { recursive: true });
    fs.writeFileSync(videoPath, 'downloaded', 'utf8');
    const writeState = (state) => fs.writeFileSync(path.join(dir, 'prepare-state.json'), JSON.stringify(state), 'utf8');

    assert.equal(reusablePreparedDownload(dir, url), null, 'no prepare-state.json yet');
    writeState({ sourceUrl: url, videoPath });
    assert.equal(reusablePreparedDownload(dir, url), videoPath);
    assert.equal(reusablePreparedDownload(dir, 'https://example.test/watch?v=other'), null);
    fs.rmSync(videoPath);
    assert.equal(reusablePreparedDownload(dir, url), null, 'the recorded download is gone');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('labelingStatus reports a batch file that leaves its own shots unlabeled and files merge ignores', () => {
  const dir = writeJobDir('flucto-status-partial-', {
    batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }]), B002: labelBatch('B002', []) },
  });
  try {
    fs.writeFileSync(path.join(dir, 'labels', 'B002-fixed.json'), JSON.stringify(labelBatch('B002', [{ shotId: 'S002', shotSize: 'ws' }])), 'utf8');
    const status = labelingStatus(dir);
    assert.deepEqual(status.pendingBatches, [], 'both batch files exist');
    assert.deepEqual(status.invalidBatches, []);
    assert.deepEqual(status.incompleteBatches, [{ batchId: 'B002', missingShotIds: ['S002'] }]);
    assert.deepEqual(status.unexpectedFiles, ['B002-fixed.json']);
    assert.equal(status.labeledShots, 1, 'a file merge ignores does not count as labeled');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels reads only the request batch files and reports the others as ignored', async () => {
  const dir = writeJobDir('flucto-merge-stray-', {
    batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }]) },
  });
  try {
    fs.writeFileSync(path.join(dir, 'labels', 'B001-fixed.json'), JSON.stringify(labelBatch('B001', [{ shotId: 'S002', shotSize: 'ws' }])), 'utf8');
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(result.labeledShots, 1, 'the stray file must not label S002');
    assert.ok(result.labelWarnings.some((warning) => warning.includes('B001-fixed.json') && /ignored/.test(warning)), result.labelWarnings.join('\n'));
    assert.equal(readAnalysis(result).shots.find((shot) => shot.id === 'S002').claims.shotSize.evidenceLevel, 'UNKNOWN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listLabelFiles matches <batchId>.json exactly and reports every other json as unexpected', async () => {
  const { listLabelFiles } = await import('../dist-electron/main/services/agentLabelFiles.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-label-files-'));
  try {
    const labelsDir = path.join(dir, 'labels');
    fs.mkdirSync(labelsDir);
    for (const name of ['B001.json', 'b002.json', 'notes.json']) fs.writeFileSync(path.join(labelsDir, name), '{}', 'utf8');
    const listed = listLabelFiles(labelsDir, ['B001', 'B002']);
    assert.deepEqual([...listed.byBatch.keys()], ['B001']);
    assert.equal(listed.byBatch.get('B001'), path.join(labelsDir, 'B001.json'));
    assert.deepEqual(listed.unexpected, ['b002.json', 'notes.json'], 'a case-mismatched file is unexpected, not a batch file');

    const missing = listLabelFiles(path.join(dir, 'absent'), ['B001']);
    assert.equal(missing.byBatch.size, 0);
    assert.deepEqual(missing.unexpected, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a case-mismatched label file is unexpected for both labelingStatus and mergeAgentLabels', async () => {
  const dir = writeJobDir('flucto-label-case-');
  try {
    fs.writeFileSync(path.join(dir, 'labels', 'b001.json'), JSON.stringify(labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }])), 'utf8');
    const status = labelingStatus(dir);
    assert.deepEqual(status.pendingBatches, ['B001', 'B002']);
    assert.deepEqual(status.unexpectedFiles, ['b001.json']);
    assert.equal(status.labeledShots, 0);

    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(result.labeledShots, 0, 'merge reads the same files status reports');
    assert.ok(result.labelWarnings.some((warning) => warning.includes('b001.json') && /ignored/.test(warning)), result.labelWarnings.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('labelingStatus lists the batch without a label file and the invalid ones', () => {
  const dir = writeJobDir('flucto-status-', { batches: { B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms' }]) } });
  try {
    const status = labelingStatus(dir);
    assert.equal(status.shotCount, 2);
    assert.equal(status.labeledShots, 1);
    assert.deepEqual(status.pendingBatches, ['B002']);
    assert.deepEqual(status.invalidBatches, []);
    assert.deepEqual(status.incompleteBatches, []);
    assert.deepEqual(status.unexpectedFiles, []);

    fs.writeFileSync(path.join(dir, 'labels', 'B002.json'), '{"batchId":"B002","shots":[{"shotId":"S002"}]}', 'utf8');
    const invalid = labelingStatus(dir);
    assert.deepEqual(invalid.pendingBatches, []);
    assert.equal(invalid.invalidBatches.length, 1);
    assert.equal(invalid.invalidBatches[0].batchId, 'B002');
    assert.ok(invalid.invalidBatches[0].errors.some((error) => error.includes('labeledBy')), invalid.invalidBatches[0].errors.join('\n'));
    assert.equal(invalid.labeledShots, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const timelineShot = (shotId, startS, endS, label = null, extra = {}) => ({ shotId, sceneId: 'SC-A001', startS, endS, label, dialogue: [], camera: null, ...extra });
const readCsvText = (file) => fs.readFileSync(file, 'utf8');
const ACTION_SHOT_HEADER = 'cut,t_start,t_end,segment,zone,screen_dir,shot_size,angle,camera_move,threat_in_frame,beat_role,cause_chain,lineup';
const TIMELINE_HEADER = 'shot_id,scene_id,start_s,end_s,duration_s,segment,beat_role,shot_size,angle,composition,camera_motion,camera_axis,lens_feel,transition_in,technique,'
  + 'lighting_type,light_direction,palette,contrast,characters,location,environment,time_of_day,background,props,direction_notes,narrative_function,screen_direction,zone,'
  + 'threat_in_frame,lineup,confidence,beat_count,measured_pan_px_s,measured_tilt_px_s,measured_zoom_trend,dialogue_text';

test('the agent timeline CSVs disarm spreadsheet formulas in text cells but not in numbers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-formula-'));
  try {
    const shots = [timelineShot('S001', 0, 1.5, {
      shotId: 'S001', directionNotes: '=HYPERLINK("http://evil","click")', zone: '@zone', screenDirection: '-L>R',
      beats: [{ t: 0.5, event: '+타격', role: 'contact' }],
    }, {
      dialogue: [{ startS: 0.2, endS: 1, text: '=cmd|\' /c calc\'!A1', spansCut: false }],
      camera: { panPxPerS: -18.4, tiltPxPerS: -2, zoomTrend: -0.1, method: 'vidstabdetect' },
    })];
    writeTimelineExports(dir, { shots, scenes: [], segmentation: { mode: 'full', reason: null } }, ['action-shots']);
    const timeline = readCsvText(path.join(dir, 'timeline.csv')).slice(1).split('\r\n');
    assert.equal(timeline[0], TIMELINE_HEADER);
    assert.ok(timeline[1].includes("'=HYPERLINK"), timeline[1]);
    assert.ok(timeline[1].includes('-18.4'), 'measured numbers are never prefixed');
    assert.ok(!timeline[1].includes("'-18.4"), timeline[1]);
    const dialogue = readCsvText(path.join(dir, 'dialogue.csv')).slice(1).split('\r\n');
    assert.ok(dialogue[1].includes("'=cmd"), dialogue[1]);
    const beats = readCsvText(path.join(dir, 'beats.csv')).slice(1).split('\r\n');
    assert.ok(beats[1].endsWith("'+타격"), beats[1]);
    const action = readCsvText(path.join(dir, 'action_shots.csv')).slice(1).split('\r\n');
    assert.ok(action[1].includes("'@zone") && action[1].includes("'-L>R"), action[1]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeTimelineExports writes DES-12 action_shots.csv with UNKNOWN for missing label fields', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-action-'));
  try {
    const shots = [
      timelineShot('S001', 0, 1.5, {
        shotId: 'S001', segment: 'action', zone: 'Z1', screenDirection: 'L>R', shotSize: 'ms', angle: 'low', cameraMotion: 'pan', threatInFrame: 'part', beatRole: 'attack', lineup: false,
        beats: [{ t: 0.9, event: '타격', role: 'contact' }, { t: 0.4, event: '도약', role: 'launch' }],
      }),
      timelineShot('S002', 1.5, 3),
    ];
    const paths = writeTimelineExports(dir, { shots, scenes: [], segmentation: { mode: 'full', reason: null } }, ['action-shots']);
    assert.ok(paths.includes(path.join(dir, 'action_shots.csv')));
    const raw = readCsvText(path.join(dir, 'action_shots.csv'));
    assert.ok(raw.startsWith(`\uFEFF${ACTION_SHOT_HEADER}\r\n`), 'UTF-8 BOM, exact header, CRLF');
    assert.ok(!raw.replace(/\r\n/g, '').includes('\n'), 'every line break is CRLF');
    const lines = raw.slice(1).split('\r\n');
    assert.equal(lines[1], 'S001,0,1.5,action,Z1,L>R,ms,low,pan,part,attack,도약 > 타격,no');
    assert.equal(lines[2], 'S002,1.5,3,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN,UNKNOWN');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeTimelineExports maps labels outside the DES-12 vocabulary to UNKNOWN in action_shots.csv only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-des12-'));
  try {
    const shots = [timelineShot('S001', 0, 1.5, {
      shotId: 'S001', segment: 'action', zone: 'Z1', screenDirection: 'L>R', shotSize: 'other', angle: 'other', cameraMotion: 'zoom', threatInFrame: 'none', lineup: true,
    })];
    writeTimelineExports(dir, { shots, scenes: [], segmentation: { mode: 'full', reason: null } }, ['action-shots']);
    const action = readCsvText(path.join(dir, 'action_shots.csv')).slice(1).split('\r\n');
    assert.equal(action[1], 'S001,0,1.5,action,Z1,L>R,UNKNOWN,UNKNOWN,UNKNOWN,none,UNKNOWN,UNKNOWN,yes');
    const timeline = readCsvText(path.join(dir, 'timeline.csv')).slice(1).split('\r\n');
    assert.ok(timeline[1].includes(',other,other,'), timeline[1]);
    assert.ok(timeline[1].includes(',zoom,'), 'timeline.csv keeps the value the agent wrote');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeTimelineExports maps segment, beat role, threat and lineup into the DES-12 cells of action_shots.csv', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-vocab-'));
  try {
    const cells = (label) => timelineShot('S001', 0, 1, { shotId: 'S001', zone: 'Z1', screenDirection: 'L>R', ...label });
    const cases = [
      [{ segment: 'dialogue' }, 3, 'release'],
      [{ segment: 'setpiece' }, 3, 'setpiece'],
      [{ segment: 'release' }, 3, 'release'],
      [{ segment: 'establishing' }, 3, 'release'],
      [{ segment: 'other' }, 3, 'UNKNOWN'],
      [{ segment: null }, 3, 'UNKNOWN'],
      [{ threatInFrame: 'shadow' }, 9, 'shadow'],
      [{ threatInFrame: 'full' }, 9, 'full'],
      [{ threatInFrame: null }, 9, 'UNKNOWN'],
      [{ beatRole: 'crisis' }, 10, 'crisis'],
      [{ beatRole: null }, 10, 'UNKNOWN'],
      [{ beats: [{ t: 0.5, event: '타격', role: 'contact' }] }, 10, 'UNKNOWN'],
      [{ lineup: true }, 12, 'yes'],
      [{ lineup: false }, 12, 'no'],
      [{ lineup: null }, 12, 'UNKNOWN'],
    ];
    for (const [label, column, expected] of cases) {
      writeTimelineExports(dir, { shots: [cells(label)], scenes: [], segmentation: { mode: 'full', reason: null } }, ['action-shots']);
      const row = readCsvText(path.join(dir, 'action_shots.csv')).slice(1).split('\r\n')[1].split(',');
      assert.equal(row[column], expected, JSON.stringify(label));
    }
    writeTimelineExports(dir, { shots: [cells({ segment: 'dialogue', threatInFrame: 'part', beatRole: 'reaction' })], scenes: [], segmentation: { mode: 'full', reason: null } }, []);
    const timeline = readCsvText(path.join(dir, 'timeline.csv')).slice(1).split('\r\n');
    const header = timeline[0].split(',');
    const row = timeline[1].split(',');
    assert.equal(row[header.indexOf('segment')], 'dialogue', 'timeline.csv keeps the written segment');
    assert.equal(row[header.indexOf('beat_role')], 'reaction');
    assert.equal(row[header.indexOf('threat_in_frame')], 'part');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeTimelineExports writes beats, dialogue and timeline files; on-demand files only when requested', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-base-'));
  try {
    const shots = [
      timelineShot('S001', 10, 11.5, {
        shotId: 'S001', shotSize: 'cu', angle: 'eye', cameraMotion: 'static', lightingType: 'key', props: ['가방'], directionNotes: '정면 응시',
        characters: [{ ref: '주인공', expression: '긴장', action: '달리기' }],
        beats: [{ t: 10.4, event: '접촉', role: 'contact' }],
      }, { dialogue: [{ startS: 10.2, endS: 11, text: '가자, "지금"', spansCut: true }], camera: { panPxPerS: 12.5, tiltPxPerS: 0, zoomTrend: 0.1, method: 'vidstabdetect' } }),
      timelineShot('S002', 11.5, 13, null, { sceneId: 'SC-U001' }),
    ];
    const scenes = [
      { sceneId: 'SC-A001', shotIds: ['S001'], location: '골목', summary: '추격', rationale: '같은 장소' },
      { sceneId: 'SC-U001', shotIds: ['S002'], rationale: 'fallback: no agent scene proposal' },
    ];
    const paths = writeTimelineExports(dir, {
      shots, scenes, segmentation: { mode: 'sampled', reason: 'no cuts' }, videoName: 'clip.mp4',
      dialogueSource: { kind: 'platform-captions', language: 'ko', automatic: true },
    }, []);
    assert.deepEqual(paths.map((file) => path.basename(file)), ['timeline.csv', 'beats.csv', 'dialogue.csv', 'timeline.md']);
    assert.ok(!fs.existsSync(path.join(dir, 'action_shots.csv')));
    assert.ok(!fs.existsSync(path.join(dir, 'prompt_blocks.md')));
    for (const name of ['timeline.csv', 'beats.csv', 'dialogue.csv']) {
      const raw = readCsvText(path.join(dir, name));
      assert.ok(raw.startsWith('\uFEFF'), `${name} BOM`);
      assert.ok(raw.endsWith('\r\n'), `${name} CRLF`);
    }
    const beats = readCsvText(path.join(dir, 'beats.csv')).slice(1).split('\r\n');
    assert.equal(beats[0], 'shot_id,t,t_rel,role,event');
    assert.equal(beats[1], 'S001,10.4,0.4,contact,접촉');
    const dialogue = readCsvText(path.join(dir, 'dialogue.csv')).slice(1).split('\r\n');
    assert.equal(dialogue[0], 'shot_id,start_s,end_s,text,spans_cut,source');
    assert.equal(dialogue[1], 'S001,10.2,11,"가자, ""지금""",true,platform-captions:ko:auto');
    const timeline = readCsvText(path.join(dir, 'timeline.csv')).slice(1).split('\r\n');
    assert.equal(timeline[0], TIMELINE_HEADER);
    assert.ok(timeline[1].includes('가자, "지금"') || timeline[1].includes('"가자, ""지금"""'));
    assert.ok(timeline[2].startsWith('S002,SC-U001,11.5,13,1.5,'));
    const markdown = fs.readFileSync(path.join(dir, 'timeline.md'), 'utf8');
    assert.match(markdown, /clip\.mp4/);
    assert.match(markdown, /샘플 모드: 컷 경계가 아니라 일정 간격 구간입니다/);
    assert.match(markdown, /모든 라벨은 에이전트 추정값\(INFERRED\)입니다/);
    assert.match(markdown, /대사는 참고용이며 그대로 옮기지 않습니다/);
    assert.match(markdown, /## SC-A001 \(00:00:10\.000–00:00:11\.500\) — 골목 · 추격/);
    assert.match(markdown, /### S001 00:00:10\.000–00:00:11\.500 \(1\.50s\)/);
    assert.match(markdown, /- 00:00:10\.400 \(\+0\.40s\) \[contact\] 접촉/);
    assert.match(markdown, /> 가자, "지금"/);
    assert.match(markdown, /측정 카메라 움직임: pan 12\.5/);
    assert.match(markdown, /## SC-U001 .* — fallback: no agent scene proposal/);
    assert.match(markdown, /- 라벨 없음 \(UNKNOWN\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildPromptBlocks keeps blocks within 3.0 s and at most two events, splitting a long shot at beats', () => {
  const shots = [
    timelineShot('S001', 0, 1.2, { shotId: 'S001', cameraMotion: 'pan', shotSize: 'ws', angle: 'eye' }),
    timelineShot('S002', 1.2, 2.2),
    timelineShot('S003', 2.2, 6.2, {
      shotId: 'S003', cameraMotion: 'static', shotSize: 'ms',
      beats: [{ t: 3.2, event: '도약', role: 'launch' }, { t: 3.9, event: '타격', role: 'contact' }, { t: 4.7, event: '쓰러짐', role: 'reaction' }],
    }),
  ];
  const blocks = buildPromptBlocks(shots);
  assert.ok(blocks.length >= 3);
  for (const block of blocks) {
    assert.ok(block.endS - block.startS <= 3 + 1e-9, `${block.startS}-${block.endS}`);
    assert.ok(block.events.length <= 2);
  }
  assert.equal(blocks[0].camera, 'pan ws eye');
  assert.deepEqual(blocks[0].shotIds, ['S001', 'S002']);
  assert.equal(blocks[0].result, null);
  assert.equal(blocks[0].events.length, 0);
  assert.equal(blocks[1].startS, 2.2);
  assert.deepEqual(blocks[1].shotIds, ['S003']);
  assert.deepEqual(blocks[1].events, ['도약', '타격']);
  assert.equal(blocks[1].result, null, 'a beat on the split point opens the next piece');
  assert.deepEqual(blocks[2].events, ['쓰러짐']);
  assert.equal(blocks[2].result, '쓰러짐');
  assert.equal(blocks[1].camera, 'static ms');
  assert.equal(blocks[blocks.length - 1].endS, 6.2);
  assert.equal(blocks[2].camera, 'static ms', 'pieces of one split shot share its camera');
});

test('buildPromptBlocks splits a beat-free span over 3 s evenly and reports UNKNOWN camera without a label', () => {
  const blocks = buildPromptBlocks([timelineShot('S001', 0, 7.5)]);
  assert.deepEqual(blocks.map((block) => [block.startS, block.endS]), [[0, 2.5], [2.5, 5], [5, 7.5]]);
  assert.ok(blocks.every((block) => block.camera === 'UNKNOWN' && block.shotIds[0] === 'S001'));
});

test('buildPromptBlocks stays within 3.000 s after the exported times are rounded to milliseconds', () => {
  const cases = [
    // Exactly 3.0 s long, but the start rounds down and the end rounds up.
    [timelineShot('S001', 0.00049999, 3.0005)],
    [timelineShot('S001', 0.4995, 3.4996)],
    [timelineShot('S001', 0, 1.00049999), timelineShot('S002', 1.00049999, 3.0005)],
    [timelineShot('S001', 0.0004, 9.0004, { shotId: 'S001', beats: [{ t: 4.49951, event: '중간', role: 'contact' }] })],
    [timelineShot('S001', 0, 1.4995), timelineShot('S002', 1.4995, 3.0004)],
  ];
  for (const shots of cases) {
    for (const block of buildPromptBlocks(shots)) {
      assert.equal(block.startS, Math.round(block.startS * 1000) / 1000);
      assert.equal(block.endS, Math.round(block.endS * 1000) / 1000);
      assert.ok(block.endS - block.startS <= 3, `${block.startS}–${block.endS} is longer than 3.000 s`);
    }
  }
});

test('writeTimelineExports prompt_blocks.md lists Block sections with the draft notice', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-blocks-'));
  try {
    const shots = [timelineShot('S001', 0, 2, { shotId: 'S001', cameraMotion: 'pan', beats: [{ t: 1, event: '충돌', role: 'contact' }, { t: 1.5, event: '파편', role: 'trace' }] }, { dialogue: [{ startS: 0, endS: 1, text: '대사 하나', spansCut: false }] })];
    writeTimelineExports(dir, { shots, scenes: [], segmentation: { mode: 'full', reason: null } }, ['prompt-blocks']);
    const markdown = fs.readFileSync(path.join(dir, 'prompt_blocks.md'), 'utf8');
    assert.match(markdown, /초안/);
    assert.match(markdown, /## Block 1 \(00:00:00\.000–00:00:02\.000\) · S001/);
    assert.match(markdown, /카메라: pan/);
    assert.match(markdown, /사건: 충돌 \/ 파편/);
    assert.match(markdown, /결과: 파편/);
    assert.match(markdown, /대사: 대사 하나/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels with exports action-shots and prompt-blocks writes every timeline file and lists them', async () => {
  const dir = writeJobDir('flucto-merge-exports-', {
    batches: {
      B001: labelBatch('B001', [
        { shotId: 'S001', shotSize: 'ms', cameraMotion: 'pan', beats: [{ t: 0.5, event: '타격', role: 'contact' }, { t: 9, event: '범위 밖', role: 'release' }] },
      ], [{ sceneId: 'SC-A001', shotIds: ['S001'], location: '골목', rationale: '같은 장소' }]),
    },
    dialogue: { S001: [{ startS: 0.2, endS: 1, text: '첫 대사', spansCut: false }] },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: false, exports: ['action-shots', 'prompt-blocks'] }, {});
    const names = ['timeline.csv', 'beats.csv', 'dialogue.csv', 'timeline.md', 'action_shots.csv', 'prompt_blocks.md', 'timeline.json'];
    assert.deepEqual(result.timelinePaths.map((file) => path.basename(file)), names);
    for (const name of names) assert.ok(fs.existsSync(path.join(dir, name)), name);
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'));
    for (const name of names) assert.ok(manifest.artifactFiles.includes(name), `manifest must list ${name}`);
    assert.ok(manifest.artifactFiles.every((name) => fs.existsSync(path.join(dir, name))), manifest.artifactFiles.join(','));
    const markdown = fs.readFileSync(path.join(dir, 'timeline.md'), 'utf8');
    assert.match(markdown, /## SC-A001 .* — 골목/);
    assert.match(markdown, /## SC-U001 .* — fallback: no agent scene proposal/);
    assert.ok(!markdown.includes('범위 밖'), 'beats rejected by merge are not exported');
    assert.ok(readCsvText(path.join(dir, 'dialogue.csv')).includes('S001,0.2,1,첫 대사,false,subs-file:ko'));
    assert.ok(readCsvText(path.join(dir, 'beats.csv')).includes('S001,0.5,0.5,contact,타격'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels writes a timeline.json the viewer can parse, with final scenes and filtered beats', async () => {
  const dir = writeJobDir('flucto-merge-timeline-json-', {
    batches: {
      B001: labelBatch('B001', [
        { shotId: 'S001', shotSize: 'ms', beats: [{ t: 0.5, event: '타격', role: 'contact' }, { t: 9, event: '범위 밖', role: 'release' }] },
      ], [{ sceneId: 'SC-A001', shotIds: ['S001'], location: '골목', summary: '추격', rationale: '같은 장소' }]),
    },
    dialogue: { S001: [{ startS: 0.2, endS: 1, text: '첫 대사', spansCut: false }] },
    camera: { S002: { panPxPerS: 3, tiltPxPerS: 0, zoomTrend: null, method: 'vidstabdetect' } },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    const jsonPath = path.join(dir, 'timeline.json');
    assert.ok(result.timelinePaths.includes(jsonPath));
    const parsed = parseTimelineJson(JSON.parse(fs.readFileSync(jsonPath, 'utf8')));
    assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.errors.join('\n'));
    const { model } = parsed;
    assert.equal(model.version, 1);
    assert.deepEqual(model.source, {
      videoPath: path.join(dir, 'input.mp4'), videoName: 'input.mp4', durationS: 3, sourceUrl: null,
    });
    assert.deepEqual(model.segmentationMode, { mode: 'full', reason: null });
    assert.deepEqual(model.dialogueSource, { kind: 'subs-file', language: 'ko', automatic: null });
    assert.deepEqual(model.labeledBy, [{ agent: 'pi', model: 'test-vision' }]);
    assert.deepEqual(model.evidence, { labels: 'INFERRED', dialogue: 'SOURCE_CONFIRMED', cameraMotion: 'OBSERVED' });
    assert.deepEqual(model.shots.map((shot) => [shot.shotId, shot.sceneId, shot.startS, shot.endS]), [
      ['S001', 'SC-A001', 0, 1.5],
      ['S002', 'SC-U001', 1.5, 3],
    ]);
    assert.deepEqual(model.scenes.map((scene) => [scene.sceneId, scene.shotIds, scene.fallback]), [
      ['SC-A001', ['S001'], false],
      ['SC-U001', ['S002'], true],
    ]);
    assert.equal(model.scenes[0].location, '골목');
    assert.equal(model.scenes[0].summary, '추격');
    assert.equal(model.scenes[0].rationale, '같은 장소');
    assert.equal(model.scenes[1].location, null);
    assert.equal(model.scenes[1].rationale, 'fallback: no agent scene proposal');
    assert.equal(model.shots[0].label.shotSize, 'ms');
    assert.deepEqual(model.shots[0].label.beats, [{ t: 0.5, tRel: 0.5, event: '타격', role: 'contact' }]);
    assert.deepEqual(model.shots[0].dialogue, [{ startS: 0.2, endS: 1, text: '첫 대사', spansCut: false }]);
    assert.equal(model.shots[0].camera, null);
    assert.equal(model.shots[1].label, null);
    assert.deepEqual(model.shots[1].camera, { panPxPerS: 3, tiltPxPerS: 0, zoomTrend: null, method: 'vidstabdetect' });
    assert.ok(!JSON.stringify(model).includes('범위 밖'), 'beats rejected by merge are not exported');
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'));
    assert.ok(manifest.artifactFiles.includes('timeline.json'), manifest.artifactFiles.join(','));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels still writes timeline.json when the last window has zero length', async () => {
  const dir = writeJobDir('flucto-merge-timeline-json-zero-', {
    windows: [
      { index: 0, startS: 0, endS: 3, cutType: 'HARD-CUT', outgoingBoundaryCandidate: null },
      { index: 1, startS: 3, endS: 3, cutType: 'HARD-CUT', outgoingBoundaryCandidate: null },
    ],
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.ok(result.timelinePaths.includes(path.join(dir, 'timeline.json')));
    const parsed = parseTimelineJson(JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8')));
    assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.errors.join('\n'));
    assert.deepEqual(parsed.model.shots.map((shot) => [shot.shotId, shot.startS, shot.endS]), [['S001', 0, 3], ['S002', 3, 3]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels writes timeline.json even with no labels, and a re-merge rewrites it identically', async () => {
  const dir = writeJobDir('flucto-merge-timeline-json-empty-');
  try {
    await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    const first = fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8');
    const model = JSON.parse(first);
    assert.deepEqual(model.labeledBy, []);
    assert.ok(model.shots.every((shot) => shot.label === null));
    assert.ok(model.scenes.every((scene) => scene.fallback === true));
    await mergeAgentLabels(dir, { keepFrames: true, exports: [] }, {});
    assert.equal(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8'), first);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.artifactFiles.filter((name) => name === 'timeline.json').length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('validateAgentLabelBatch accepts splitAt numbers and rejects non-numeric splitAt', () => {
  const good = baseBatch();
  good.shots[0].splitAt = [1.25, 2.5];
  assert.equal(validateAgentLabelBatch(good).ok, true);

  const bad = baseBatch();
  bad.shots[0].splitAt = ['mid'];
  const res = validateAgentLabelBatch(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((err) => err.includes('splitAt')));
});

test('mergeAgentLabels applies splitAt to expand shots, partition beats/dialogue and expand scene shotIds', async () => {
  const dir = writeJobDir('flucto-merge-split-', {
    windows: [
      { index: 0, startS: 0, endS: 4, cutType: 'HARD-CUT', outgoingBoundaryCandidate: null },
      { index: 1, startS: 4, endS: 5.5, cutType: 'HARD-CUT', outgoingBoundaryCandidate: null },
    ],
    batches: {
      B001: labelBatch('B001', [
        {
          shotId: 'S001',
          shotSize: 'ms',
          splitAt: [2.0, 9.0],
          beats: [
            { t: 0.8, event: '접근', role: 'launch' },
            { t: 2.8, event: '충돌', role: 'contact' },
          ],
        },
        { shotId: 'S002', shotSize: 'cu' },
      ], [
        { sceneId: 'SC-A001', shotIds: ['S001', 'S002'], location: '숲', rationale: '연속' },
      ]),
    },
    dialogue: {
      S001: [{ startS: 1.5, endS: 2.5, text: '조심해', spansCut: false }],
    },
  });
  try {
    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: ['vpr-draft'] }, {});
    assert.equal(result.shotCount, 3);
    assert.ok(result.labelErrors.some((err) => err.includes('splitAt=9')));
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    assert.deepEqual(data.shots.map((s) => [s.id, s.range.startSeconds, s.range.endSeconds]), [
      ['S001a', 0, 2],
      ['S001b', 2, 4],
      ['S002', 4, 5.5],
    ]);
    assert.deepEqual(data.scenes[0].shotIds, ['S001a', 'S001b', 'S002']);
    assert.deepEqual(data.shots[0].claims.beats.value.map((b) => b.event), ['접근']);
    assert.deepEqual(data.shots[1].claims.beats.value.map((b) => b.event), ['충돌']);
    const parsed = parseTimelineJson(JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8')));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.model.shots[0].dialogue[0].spansCut, true);
    assert.equal(parsed.model.shots[1].dialogue[0].spansCut, true);
    assert.ok(fs.existsSync(path.join(dir, 'vpr_draft.md')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('summarizeActionShots and formatCauseChain align with DES-12 rules', async () => {
  const { formatCauseChain, mapActionSegment, summarizeActionShots } = await import('../dist-electron/main/analysis/actionLintSummary.js');
  assert.equal(mapActionSegment('establishing'), 'release');
  assert.equal(mapActionSegment('dialogue'), 'release');
  assert.equal(mapActionSegment('other'), 'UNKNOWN');
  assert.equal(formatCauseChain([
    { t: 1.0, event: '착지', role: 'reaction' },
    { t: 1.0, event: '도약', role: 'launch' },
    { t: 0.5, event: '준비', role: 'anticipation' },
  ]), '준비 > 도약 > 착지');

  const summary = summarizeActionShots([
    {
      cut: 'S001', t_start: 0, t_end: 1.2, segment: 'action', zone: 'Z1', screen_dir: 'L>R',
      shot_size: 'ecu', angle: 'low', camera_move: 'handheld', threat_in_frame: 'part', beat_role: 'attack',
      cause_chain: '준비 > 도약 > 타격 > 반응', lineup: 'no',
    },
    {
      cut: 'S002', t_start: 1.2, t_end: 2.5, segment: 'release', zone: 'Z1', screen_dir: 'L>R',
      shot_size: 'ws', angle: 'eye', camera_move: 'static', threat_in_frame: 'none', beat_role: 'emotion',
      cause_chain: 'UNKNOWN', lineup: 'no',
    },
  ]);
  assert.equal(summary.passed, true);
  assert.equal(summary.metrics.actionCuts, 1);
  assert.equal(summary.metrics.macroEcuRatio, 1);
});

test('computeContinuityDiff flags same-scene drops and screen-direction flips as warnings', async () => {
  const { computeContinuityDiff } = await import('../dist-electron/main/analysis/continuityDiff.js');
  const diff = computeContinuityDiff([
    {
      shotId: 'S001',
      sceneId: 'SC001',
      label: { shotId: 'S001', characters: [{ ref: '기사' }], props: ['검'], screenDirection: 'L>R' },
    },
    {
      shotId: 'S002',
      sceneId: 'SC001',
      label: { shotId: 'S002', characters: [{ ref: '기사' }, { ref: '괴물' }], props: [], screenDirection: 'R>L' },
    },
  ]);
  assert.equal(diff.transitionsChecked, 1);
  assert.equal(diff.warningCount, 1);
  assert.equal(diff.changes[0].severity, 'warning');
  assert.deepEqual(diff.changes[0].charactersAdded, ['괴물']);
  assert.deepEqual(diff.changes[0].propsDropped, ['검']);
  assert.equal(diff.changes[0].screenDirectionFlipped, true);
});

test('writeTimelineExports vpr-draft writes GEN blocks, Cast/Props registry and omits verbatim dialogue', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-vpr-draft-'));
  try {
    const shots = [
      timelineShot('S001', 0, 8, {
        shotId: 'S001', segment: 'establishing', beatRole: 'setup', shotSize: 'ws', angle: 'eye', cameraMotion: 'pan',
        characters: [{ ref: '수호자', role: '주인공' }], props: ['나무지팡이'], location: '안개 낀 숲', lightingType: 'soft',
        beats: [{ t: 2.0, event: '숲 진입', role: 'launch' }],
      }, {
        dialogue: [{ startS: 1, endS: 3, text: '절대 복제 금지 대사 원문', spansCut: false }],
        signals: {
          motion: 0.1, cutScoreMax: 0.5, lumaMean: 90, lumaStddev: 10, brightnessTrend: 0, audioRmsMean: -20, silenceRatio: 0.1,
          audioOnsetsS: [2.1], tempoSegments: [{ startS: 3, endS: 5, kind: 'slow_motion', relativePace: 0.3 }],
        },
      }),
      timelineShot('S002', 8, 16, {
        shotId: 'S002', segment: 'action', beatRole: 'attack', shotSize: 'ecu', angle: 'low', cameraMotion: 'handheld',
        characters: [{ ref: '수호자' }, { ref: '침입자' }],
      }),
    ];
    const paths = writeTimelineExports(dir, { shots, scenes: [], segmentation: { mode: 'full', reason: null }, videoName: 'forest.mp4' }, ['vpr-draft']);
    assert.ok(paths.includes(path.join(dir, 'vpr_draft.md')));
    const md = fs.readFileSync(path.join(dir, 'vpr_draft.md'), 'utf8');
    assert.match(md, /## GEN-01 \(00:00\.0–00:08\.0, 8\.00s\)/);
    assert.match(md, /## GEN-02 \(00:08\.0–00:16\.0, 8\.00s\)/);
    assert.match(md, /\*\*Cast\*\*: 수호자 \(주인공\) — 첫 등장 S001/);
    assert.match(md, /\*\*Prop\*\*: 나무지팡이 \(S001\)/);
    assert.match(md, /Tempo\(OBSERVED\): 3–5s slow_motion/);
    assert.match(md, /Audio Onsets\(OBSERVED\): 2\.1s/);
    assert.doesNotMatch(md, /절대 복제 금지 대사 원문/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeAgentLabels emits INFERRED outgoingTransition claim and timeline/vpr_draft notes without breaking schema', async () => {
  const dir = writeJobDir('flucto-merge-gradual-', {
    batches: {
      B001: labelBatch('B001', [{ shotId: 'S001', shotSize: 'ms', segment: 'establishing' }]),
    },
  });
  try {
    const statePath = path.join(dir, 'prepare-state.json');
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    state.windows[0].outgoingBoundaryCandidate = {
      ptsS: 1.5,
      score: 0,
      cutType: 'ESTIMATED',
      method: 'linear-image-change-candidate',
      transitionRange: { startS: 1.0, endS: 2.0 },
    };
    state.signals.S001.outgoingTransition = {
      startS: 1.0,
      endS: 2.0,
      timeS: 1.5,
      method: 'linear-image-change-candidate',
      reason: 'linear fade/dissolve',
    };
    fs.writeFileSync(statePath, JSON.stringify(state), 'utf8');

    const result = await mergeAgentLabels(dir, { keepFrames: true, exports: ['vpr-draft'] }, {});
    const data = readAnalysis(result);
    validateAnalysisRun(data);
    const shot = data.shots.find((s) => s.id === 'S001');
    assert.equal(shot.boundaryCandidate, null, 'analysis-run schema boundaryCandidate const stays ffmpeg-lavfi-scene-score only');
    assert.equal(shot.claims.outgoingTransition.evidenceLevel, 'INFERRED');
    assert.equal(shot.claims.outgoingTransition.value.startS, 1.0);
    assert.match(fs.readFileSync(path.join(dir, 'timeline.md'), 'utf8'), /전환 후보\(INFERRED\): linear fade\/dissolve 1–2s/);
    assert.match(fs.readFileSync(path.join(dir, 'vpr_draft.md'), 'utf8'), /Transition\(INFERRED\): linear fade\/dissolve 1–2s/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
