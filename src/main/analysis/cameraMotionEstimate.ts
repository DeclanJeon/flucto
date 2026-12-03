/**
 * Camera-motion estimate for ffmpeg builds without vid.stab.
 *
 * The bundled ffmpeg is LGPL and therefore has no `vidstabdetect`, which is
 * GPL. This pass asks that same ffmpeg for nothing but small grayscale frames
 * on stdout and measures global image motion here: for each frame pair it
 * matches a 3×3 grid of blocks, takes the median displacement as pan/tilt and
 * the median radial component as zoom.
 *
 * The result is the same `LocalMotionRow` shape `parseTrf` produces, so every
 * number downstream means exactly what a vid.stab pass would mean — including
 * the signs and the fact that this cannot tell a camera move from a large
 * subject filling the frame. It runs at a smaller width than the 480 px signal
 * pass, so pan/tilt come out in that width's pixels and the caller scales them.
 */

import type { LocalMotionRow } from './cameraMotion.js';
import type { VideoProbe } from '../../shared/analysisTypes.js';

/** Small on purpose: 96 px wide is enough for global motion and keeps the stdout pipe tiny. */
export const ESTIMATE_MAX_WIDTH_PX = 96;
/** Frames sampled per second of a shot; higher and each pair moves too little to match well. */
export const ESTIMATE_MAX_FPS = 12;
/** Upper bound on matched pairs per shot, so a long take cannot stream forever. */
export const ESTIMATE_MAX_PAIRS = 180;
/** Narrowest estimate frame worth matching; below this a 16 px block plus its search range does not fit. */
const MIN_ESTIMATE_WIDTH_PX = 32;
const BLOCK_SIZE = 16;
const SEARCH_RADIUS = 8;
const SAMPLE_STRIDE = 2;
/** Sub-pixel offsets under this are jitter, not motion. */
const SUB_PIXEL_DEADZONE_PX = 0.12;
/** Fields nearer the centre than this turn the radial ratio into noise (same rule as the trf reader). */
const MIN_RADIAL_RADIUS_PX = 16;
/** Block centres as fractions of the usable frame, so no block touches the border it searches into. */
const BLOCK_CENTERS = [0.15, 0.5, 0.85];
/** A block flatter than this has no texture to match: like vid.stab, such frames stay unmeasured instead of reporting zero motion. */
const MIN_BLOCK_VARIANCE = 2;

export interface GrayFrame {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface FrameMotion {
  /** Content displacement in px per frame; the camera moves the opposite way. */
  dx: number;
  dy: number;
  /** Radial content motion per unit radius per frame; > 0 is a zoom in. */
  zoom: number | null;
}

export interface EstimateSampling {
  fps: number;
  /** Frames to expect on stdout, including the first one that carries no motion. */
  frames: number;
}

export interface GrayFrameArgsInput {
  videoPath: string;
  startS: number;
  durationS: number;
  width: number;
  height: number;
  fps: number;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  const value = sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  // -0 and 0 are the same motion; report the plain zero so a caller can compare with ===.
  return value === 0 ? 0 : value;
};

const rateOrDefault = (fps: number): number => (Number.isFinite(fps) && fps > 0 ? fps : ESTIMATE_MAX_FPS);

/** Even dimensions only: an odd row width would shear the frame when reading the byte stream. */
const even = (value: number): number => Math.max(2, Math.round(value / 2) * 2);

/** Size of one estimate frame for a probed video; null when the video is too small to match. */
export const estimateFrameSize = (probe: VideoProbe): { width: number; height: number } | null => {
  if (!(probe.width > 0) || !(probe.height > 0)) return null;
  const width = even(Math.min(ESTIMATE_MAX_WIDTH_PX, probe.width));
  if (width < MIN_ESTIMATE_WIDTH_PX) return null;
  return { width, height: even((width * probe.height) / probe.width) };
};

/** Sample rate and frame count for one shot: short shots keep 12 fps, long ones thin out to ESTIMATE_MAX_PAIRS. */
export const estimateSampling = (durationS: number): EstimateSampling => {
  if (!(durationS > 0)) return { fps: ESTIMATE_MAX_FPS, frames: 0 };
  const frames = Math.max(2, Math.min(ESTIMATE_MAX_PAIRS + 1, Math.floor(durationS * ESTIMATE_MAX_FPS) + 1));
  return { fps: Math.min(ESTIMATE_MAX_FPS, (frames - 1) / durationS), frames };
};

/** Decode only: no audio, no image output, grayscale raw frames on the stdout pipe. */
export const buildGrayFrameArgs = ({ videoPath, startS, durationS, width, height, fps }: GrayFrameArgsInput): string[] => [
  '-hide_banner',
  '-nostats',
  '-loglevel', 'error',
  '-ss', Math.max(0, startS).toFixed(3),
  '-t', Math.max(0, durationS).toFixed(3),
  '-i', videoPath,
  '-vf', `fps=${rateOrDefault(fps).toFixed(3)},scale=${width}:${height}:flags=area,format=gray`,
  '-an',
  '-f', 'rawvideo',
  '-pix_fmt', 'gray',
  '-',
];

/** stdout bytes → whole frames; a trailing partial frame (a killed pipe) is dropped, never zero-padded. */
export const splitGrayFrames = (buffer: Uint8Array, size: { width: number; height: number }): GrayFrame[] => {
  const bytes = size.width * size.height;
  if (!(bytes > 0)) return [];
  const frames: GrayFrame[] = [];
  for (let offset = 0; offset + bytes <= buffer.length; offset += bytes) {
    frames.push({ width: size.width, height: size.height, data: buffer.subarray(offset, offset + bytes) });
  }
  return frames;
};

/** Mean absolute deviation from the block's own mean, over the same sampled pixels the search compares. */
const blockVariance = (frame: GrayFrame, x0: number, y0: number): number => {
  let sum = 0;
  let count = 0;
  for (let y = 0; y < BLOCK_SIZE; y += SAMPLE_STRIDE) {
    const row = (y0 + y) * frame.width + x0;
    for (let x = 0; x < BLOCK_SIZE; x += SAMPLE_STRIDE) {
      sum += frame.data[row + x];
      count += 1;
    }
  }
  const mean = sum / count;
  let deviation = 0;
  for (let y = 0; y < BLOCK_SIZE; y += SAMPLE_STRIDE) {
    const row = (y0 + y) * frame.width + x0;
    for (let x = 0; x < BLOCK_SIZE; x += SAMPLE_STRIDE) deviation += Math.abs(frame.data[row + x] - mean);
  }
  return deviation / count;
};

/** Sum of absolute differences of one block, sampled every SAMPLE_STRIDE px so the search stays cheap. */
const blockSad = (prev: GrayFrame, next: GrayFrame, x0: number, y0: number, sx: number, sy: number): number => {
  let sad = 0;
  for (let y = 0; y < BLOCK_SIZE; y += SAMPLE_STRIDE) {
    const prevRow = (y0 + y) * prev.width + x0;
    const nextRow = (y0 + y + sy) * next.width + x0 + sx;
    for (let x = 0; x < BLOCK_SIZE; x += SAMPLE_STRIDE) sad += Math.abs(prev.data[prevRow + x] - next.data[nextRow + x]);
  }
  return sad;
};

/**
 * Sub-pixel offset from the SAD values on either side of an integer minimum.
 * Matching on whole pixels alone biases a slow, steady move toward zero (a
 * 0.5 px per frame pan reads as an alternating 0/1), so the rate would come out
 * short by half. A flat or inverted neighbourhood carries no usable offset.
 */
const subPixel = (left: number, center: number, right: number): number => {
  const denominator = left - 2 * center + right;
  if (!(denominator > 0)) return 0;
  const offset = (0.5 * (left - right)) / denominator;
  // Below this the curvature is noise: keeping it would turn a still shot into a slow drift.
  if (Math.abs(offset) < SUB_PIXEL_DEADZONE_PX) return 0;
  return Math.abs(offset) <= 0.5 ? offset : 0;
};

/** Best block displacement, searched one pixel at a time, then refined to sub-pixel by the SAD curve. */
const bestDisplacement = (prev: GrayFrame, next: GrayFrame, x0: number, y0: number): { sx: number; sy: number } => {
  let best = { sx: 0, sy: 0, sad: Number.POSITIVE_INFINITY };
  for (let sy = -SEARCH_RADIUS; sy <= SEARCH_RADIUS; sy += 1) {
    for (let sx = -SEARCH_RADIUS; sx <= SEARCH_RADIUS; sx += 1) {
      const sad = blockSad(prev, next, x0, y0, sx, sy);
      if (sad < best.sad) best = { sx, sy, sad };
    }
  }
  const interior = Math.abs(best.sx) < SEARCH_RADIUS && Math.abs(best.sy) < SEARCH_RADIUS;
  if (!interior) return { sx: best.sx, sy: best.sy };
  const at = (sx: number, sy: number): number => blockSad(prev, next, x0, y0, sx, sy) ;
  const offsetX = subPixel(at(best.sx - 1, best.sy), best.sad, at(best.sx + 1, best.sy));
  const offsetY = subPixel(at(best.sx, best.sy - 1), best.sad, at(best.sx, best.sy + 1));
  return { sx: best.sx + offsetX, sy: best.sy + offsetY };
};

/**
 * One frame pair → pan, tilt and zoom of the image content.
 * Signs follow the vid.stab reader: pan > 0 means the content moved left (the
 * camera panned right), tilt > 0 means it moved up (the camera tilted down),
 * zoom > 0 means the content spread outward (the camera zoomed in).
 */
export const measureFramePair = (prev: GrayFrame, next: GrayFrame): FrameMotion | null => {
  if (prev.width !== next.width || prev.height !== next.height) return null;
  const { width, height } = prev;
  const margin = SEARCH_RADIUS + BLOCK_SIZE / 2;
  const cxMin = margin;
  const cxMax = width - margin;
  const cyMin = margin;
  const cyMax = height - margin;
  if (cxMax < cxMin || cyMax < cyMin) return null;
  const dxs: number[] = [];
  const dys: number[] = [];
  const radial: number[] = [];
  for (const fx of BLOCK_CENTERS) {
    for (const fy of BLOCK_CENTERS) {
      const cx = Math.round(cxMin + (cxMax - cxMin) * fx);
      const cy = Math.round(cyMin + (cyMax - cyMin) * fy);
      const x0 = Math.round(cx - BLOCK_SIZE / 2);
      const y0 = Math.round(cy - BLOCK_SIZE / 2);
      // Flat blocks carry no texture on either side: like vid.stab, leave the pair unmeasured rather than report a zero.
      if (blockVariance(prev, x0, y0) < MIN_BLOCK_VARIANCE || blockVariance(next, x0, y0) < MIN_BLOCK_VARIANCE) continue;
      const best = bestDisplacement(prev, next, x0, y0);
      dxs.push(best.sx);
      dys.push(best.sy);
      const rx = cx - width / 2;
      const ry = cy - height / 2;
      const radiusSquared = rx * rx + ry * ry;
      if (radiusSquared < MIN_RADIAL_RADIUS_PX * MIN_RADIAL_RADIUS_PX) continue;
      radial.push((best.sx * rx + best.sy * ry) / radiusSquared);
    }
  }
  if (dxs.length === 0) return null;
  const pan = -median(dxs);
  const tilt = -median(dys);
  return {
    // `+ 0` folds -0 into 0 so a caller can compare with ===.
    dx: pan + 0,
    dy: tilt + 0,
    zoom: radial.length > 0 ? median(radial) : null,
  };
};

/** Below this mean displacement per pair the match is mostly quantisation noise, so measure over a longer lag instead. */
const MIN_LAG_MAGNITUDE_PX = 0.5;

/** Frame pairs `lag` apart → rows in px per frame, with the pair end as the row time. */
const pairsDisplacement = (frames: GrayFrame[], lag: number, fps: number): LocalMotionRow[] => {
  const frameRate = rateOrDefault(fps);
  const rows: LocalMotionRow[] = [];
  for (let index = lag; index < frames.length; index += 1) {
    const motion = measureFramePair(frames[index - lag], frames[index]);
    if (!motion) continue;
    rows.push({ t: index / frameRate, dx: motion.dx / lag, dy: motion.dy / lag, zoom: motion.zoom === null ? null : motion.zoom / lag });
  }
  return rows;
};

/**
 * Every frame pair → rows at the sampling rate; the first frame carries no
 * motion and is skipped. A slow, steady move (under half a pixel per pair) is
 * re-measured one frame further apart and divided by the lag: whole-pixel
 * matching on such a move reads mostly zeros, which halves the reported rate.
 */
export const estimateMotionRows = (frames: GrayFrame[], fps: number): LocalMotionRow[] => {
  const direct = pairsDisplacement(frames, 1, fps);
  if (direct.length === 0 || frames.length < 5) return direct;
  const magnitude = direct.reduce((sum, row) => sum + Math.hypot(row.dx, row.dy), 0) / direct.length;
  if (magnitude >= MIN_LAG_MAGNITUDE_PX) return direct;
  const lagged = pairsDisplacement(frames, 2, fps);
  return lagged.length > 0 ? lagged : direct;
};
