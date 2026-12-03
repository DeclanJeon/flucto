import assert from 'node:assert/strict';
import test from 'node:test';
import { containsDiskFrameOutput } from '../dist-electron/main/analysis/avCommands.js';
import {
  ESTIMATE_MAX_FPS,
  ESTIMATE_MAX_PAIRS,
  ESTIMATE_MAX_WIDTH_PX,
  buildGrayFrameArgs,
  estimateFrameSize,
  estimateMotionRows,
  estimateSampling,
  measureFramePair,
  splitGrayFrames,
} from '../dist-electron/main/analysis/cameraMotionEstimate.js';

const FRAME = { width: 96, height: 54 };

/** Deterministic two-dimensional texture: a pure gradient cannot be matched, real footage has detail. */
const textureAt = (x, y) => {
  const seed = (x * 374761393 + y * 668265263) >>> 0;
  const mixed = (seed ^ (seed >>> 13)) * 1274126177;
  return (mixed >>> 24) & 0xff;
};

const textureFrame = ({ width, height } = FRAME) => ({
  width,
  height,
  data: Uint8Array.from({ length: width * height }, (_unused, index) => textureAt(index % width, Math.floor(index / width))),
});

/** A frame whose content is `base` moved by (sx, sy) px: content that was at (x+sx, y+sy) is now at (x, y). */
const shiftedFrame = (base, sx, sy) => {
  const data = new Uint8Array(base.width * base.height);
  for (let y = 0; y < base.height; y += 1) {
    for (let x = 0; x < base.width; x += 1) {
      const sourceX = x + sx;
      const sourceY = y + sy;
      const inside = sourceX >= 0 && sourceX < base.width && sourceY >= 0 && sourceY < base.height;
      data[y * base.width + x] = inside ? base.data[sourceY * base.width + sourceX] : 0;
    }
  }
  return { width: base.width, height: base.height, data };
};

/** Content scaled about the frame centre by `scale` (nearest neighbour, no interpolation to bias the match). */
const scaledFrame = (base, scale) => {
  const data = new Uint8Array(base.width * base.height);
  const centerX = base.width / 2;
  const centerY = base.height / 2;
  for (let y = 0; y < base.height; y += 1) {
    for (let x = 0; x < base.width; x += 1) {
      const sourceX = Math.round(centerX + (x - centerX) / scale);
      const sourceY = Math.round(centerY + (y - centerY) / scale);
      const inside = sourceX >= 0 && sourceX < base.width && sourceY >= 0 && sourceY < base.height;
      data[y * base.width + x] = inside ? base.data[sourceY * base.width + sourceX] : 0;
    }
  }
  return { width: base.width, height: base.height, data };
};

const flatFrame = ({ value = 128, width = FRAME.width, height = FRAME.height } = {}) => ({
  width,
  height,
  data: Uint8Array.from({ length: width * height }, () => value),
});

/** Bilinear content shift by fractional pixels: the case whole-pixel matching alone rounds away. */
const subPixelShiftedFrame = (base, sx, sy) => {
  const data = new Uint8Array(base.width * base.height);
  const sample = (x, y) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const at = (px, py) => (px >= 0 && px < base.width && py >= 0 && py < base.height ? base.data[py * base.width + px] : 0);
    const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
    const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
    return Math.round(top * (1 - fy) + bottom * fy);
  };
  for (let y = 0; y < base.height; y += 1) {
    for (let x = 0; x < base.width; x += 1) data[y * base.width + x] = sample(x + sx, y + sy);
  }
  return { width: base.width, height: base.height, data };
};

test('measureFramePair reads a leftward content shift as a rightward pan', () => {
  const base = textureFrame();
  const motion = measureFramePair(base, shiftedFrame(base, 3, 0));
  assert.ok(motion, 'a textured pair must be measurable');
  assert.ok(Math.abs(motion.dx - 3) < 0.1, `content moved left by 3 px, so the camera panned right: pan ${motion.dx}`);
  assert.ok(Math.abs(motion.dy) < 0.1, `tilt ${motion.dy}`);
});

test('measureFramePair reads an upward content shift as a downward tilt', () => {
  const base = textureFrame();
  const motion = measureFramePair(base, shiftedFrame(base, 0, 3));
  assert.ok(motion);
  // Content moved up 3 px; the reader's sign says tilt > 0 means content moves up (camera tilts down).
  assert.ok(Math.abs(motion.dy - 3) < 0.1, `tilt ${motion.dy}`);
  assert.ok(Math.abs(motion.dx) < 0.1, `pan ${motion.dx}`);
});

test('measureFramePair reads content spreading outward as a zoom in', () => {
  const base = textureFrame();
  const motion = measureFramePair(base, scaledFrame(base, 1.05));
  assert.ok(motion);
  assert.ok(motion.zoom !== null && motion.zoom > 0, `zoom ${motion.zoom}`);
  const reversed = measureFramePair(scaledFrame(base, 1.05), base);
  assert.ok(reversed && reversed.zoom !== null && reversed.zoom < 0, `zoom ${reversed?.zoom}`);
});

test('measureFramePair leaves a flat pair unmeasured instead of reporting a zero', () => {
  assert.equal(measureFramePair(flatFrame(), flatFrame()), null);
  assert.equal(measureFramePair(flatFrame(), flatFrame({ value: 200 })), null, 'a brightness step carries no texture either');
});

test('measureFramePair refuses frames of different sizes', () => {
  assert.equal(measureFramePair(textureFrame(), textureFrame({ width: 96, height: 56 })), null);
});

test('measureFramePair keeps a sub-pixel shift instead of rounding it to zero', () => {
  const base = textureFrame();
  const motion = measureFramePair(base, subPixelShiftedFrame(base, 0.4, 0));
  assert.ok(motion);
  // Bilinear content is a harder case than a real lens, so only the direction and the non-zero order are pinned.
  assert.ok(motion.dx > 0.1 && motion.dx < 0.7, `pan ${motion.dx}`);
});

test('estimateMotionRows stamps one row per pair and skips the first frame', () => {
  const base = textureFrame();
  const frames = [base, shiftedFrame(base, 2, 0), shiftedFrame(base, 4, 0)];
  const rows = estimateMotionRows(frames, 10);
  assert.equal(rows.length, 2, 'three frames carry two motions');
  assert.deepEqual(rows.map((row) => row.t), [0.1, 0.2]);
  // Each row is the motion between two consecutive frames, not from the first frame.
  for (const row of rows) assert.ok(Math.abs(row.dx - 2) < 0.1, `pan ${row.dx}`);
});

test('estimateMotionRows measures a slow move one frame further apart and divides by the lag', () => {
  const base = textureFrame();
  // 0.4 px per pair is under half a pixel: whole-pixel matching alone would read mostly zero.
  const frames = Array.from({ length: 6 }, (_unused, index) => subPixelShiftedFrame(base, 0.4 * index, 0));
  const rows = estimateMotionRows(frames, 12);
  assert.equal(rows.length, 4, 'a two-frame lag halves the number of pairs');
  for (const row of rows) assert.ok(Math.abs(row.dx - 0.4) < 0.2, `pan ${row.dx}`);
  assert.deepEqual(rows.map((row) => row.t), [2 / 12, 3 / 12, 4 / 12, 5 / 12]);
});

test('estimateMotionRows keeps an unmeasurable pair out instead of counting it as zero motion', () => {
  const base = textureFrame();
  const frames = [base, flatFrame(), shiftedFrame(base, 2, 0)];
  assert.deepEqual(estimateMotionRows(frames, 10), []);
});

test('splitGrayFrames keeps whole frames only and drops a truncated tail', () => {
  const bytes = FRAME.width * FRAME.height;
  const buffer = new Uint8Array(bytes * 2 + 7);
  buffer[0] = 7;
  buffer[bytes] = 9;
  const frames = splitGrayFrames(buffer, FRAME);
  assert.equal(frames.length, 2, 'a partial final frame must not be zero-padded into a fake frame');
  assert.equal(frames[0].data[0], 7);
  assert.equal(frames[1].data[0], 9);
  assert.equal(frames[0].data.length, bytes);
  assert.deepEqual(splitGrayFrames(new Uint8Array(0), FRAME), []);
  assert.deepEqual(splitGrayFrames(buffer, { width: 0, height: 0 }), []);
});

test('estimateFrameSize caps the width and keeps both dimensions even', () => {
  assert.deepEqual(estimateFrameSize({ width: 1920, height: 1080 }), { width: ESTIMATE_MAX_WIDTH_PX, height: 54 });
  assert.deepEqual(estimateFrameSize({ width: 64, height: 41 }), { width: 64, height: 42 });
  assert.deepEqual(estimateFrameSize({ width: 48, height: 27 }), { width: 48, height: 28 });
  assert.equal(estimateFrameSize({ width: 0, height: 0 }), null, 'an unknown frame size cannot be matched');
  assert.equal(estimateFrameSize({ width: 20, height: 20 }), null, 'a frame too small for a block and its search is unmeasurable');
});

test('estimateSampling thins long shots down to the pair cap', () => {
  const short = estimateSampling(1);
  assert.equal(short.frames, ESTIMATE_MAX_FPS + 1);
  assert.equal(short.fps, ESTIMATE_MAX_FPS);
  const long = estimateSampling(600);
  assert.equal(long.frames, ESTIMATE_MAX_PAIRS + 1, 'a ten-minute shot must not stream thousands of pairs');
  assert.ok(long.fps > 0 && long.fps < 1, `fps ${long.fps}`);
  assert.deepEqual(estimateSampling(0), { fps: ESTIMATE_MAX_FPS, frames: 0 });
});

test('buildGrayFrameArgs decodes small grayscale frames on the stdout pipe only', () => {
  const args = buildGrayFrameArgs({ videoPath: '/tmp/v.mp4', startS: 1.25, durationS: 2, width: 96, height: 54, fps: 12 });
  const filter = args[args.indexOf('-vf') + 1];
  assert.equal(filter, 'fps=12.000,scale=96:54:flags=area,format=gray');
  assert.equal(args[args.indexOf('-ss') + 1], '1.250');
  assert.equal(args[args.indexOf('-t') + 1], '2.000');
  assert.ok(args.indexOf('-t') < args.indexOf('-i'), 'the duration must bound the input, not the output');
  assert.deepEqual(args.slice(-5), ['-f', 'rawvideo', '-pix_fmt', 'gray', '-']);
  assert.ok(args.includes('-an'));
  assert.equal(containsDiskFrameOutput(args), false);
});
