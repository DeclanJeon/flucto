/**
 * Measured camera motion per shot (ffmpeg `vidstabdetect`, optional capability).
 *
 * vidstabdetect writes one `.trf` line per frame holding the local motion
 * vectors it matched between that frame and the previous one. The numbers here
 * are estimates of GLOBAL IMAGE motion: a camera move and a large subject
 * filling the frame produce the same vectors, so they can never be read as
 * "the camera moved" on their own (see CameraMotionMeasure).
 *
 * The pass is optional: an ffmpeg built without libvidstab has no
 * `vidstabdetect` filter, and prepare then leaves camera motion unmeasured.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CameraMotionMeasure } from '../../shared/agentLabelTypes.js';
import type { VideoProbe } from '../../shared/analysisTypes.js';
import { SIGNAL_PASS_MAX_WIDTH_PX } from './avCommands.js';
import { buildGrayFrameArgs, estimateFrameSize, estimateMotionRows, estimateSampling, splitGrayFrames } from './cameraMotionEstimate.js';
import { ensureBinaryOk, runBuffered } from './ffmpegSignals.js';

/** Below this a shot holds too few frame pairs for a rate in px/s to mean anything. */
export const MIN_MEASURABLE_SHOT_S = 0.5;
/** Fields this close to the frame centre turn the radial ratio into noise. */
const MIN_ZOOM_RADIUS_PX = 16;
/** vid.stab serializes every matched field as `(LM vx vy fieldX fieldY size contrast match)`. */
const LOCAL_MOTION_PATTERN = /\(LM (-?\d+) (-?\d+) (-?\d+) (-?\d+) (\d+) ([-\d.]+) ([-\d.]+)\)/g;
const FRAME_LINE_PATTERN = /^Frame (\d+) \(List \d+ \[/;

export interface LocalMotionRow {
  /** Seconds from the start of the measured segment. */
  t: number;
  /** Median horizontal field motion in px per frame; > 0 means the content moved left (camera panned right). */
  dx: number;
  /** Median vertical field motion in px per frame; > 0 means the content moved up (camera tilted down). */
  dy: number;
  /** Median radial field motion per unit radius, per frame; > 0 means zooming in. null when the frame size is unknown. */
  zoom: number | null;
}

export interface VidstabArgsInput {
  ffmpegPath: string;
  videoPath: string;
  startS: number;
  durationS: number;
  trfPath: string;
}

export interface CameraMotionSource {
  ffmpegPath: string;
  videoPath: string;
  probe: VideoProbe;
}

export interface CameraMotionShot {
  startS: number;
  durationS: number;
}

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const frameRateOrDefault = (fps: number): number => (Number.isFinite(fps) && fps > 0 ? fps : 25);

const round2 = (value: number): number => Math.round(value * 100) / 100;
const round4 = (value: number): number => Math.round(value * 10000) / 10000;

/** `result=<path>` sits inside the filtergraph, where `\`, `:` and `'` are separators (`C:\…` on Windows). */
const escapeFilterValue = (value: string): string => value.replace(/[\\':]/g, (char) => `\\${char}`);

/** The frame vidstabdetect actually sees: the signal passes' width cap with an even height; null when the probe has no dimensions. */
export const analysisFrameSize = (probe: VideoProbe): { width: number; height: number } | null => {
  if (!(probe.width > 0) || !(probe.height > 0)) return null;
  const width = Math.min(SIGNAL_PASS_MAX_WIDTH_PX, probe.width);
  const height = Math.max(2, Math.round((width * probe.height) / probe.width / 2) * 2);
  return { width, height };
};

/** True when this ffmpeg build lists the `vidstabdetect` filter; a broken binary counts as unavailable. */
export const hasVidstab = async (ffmpegPath: string): Promise<boolean> => {
  try {
    const result = await runBuffered(ffmpegPath, ['-hide_banner', '-filters']);
    if (result.code !== 0) return false;
    return /^\s*\S+\s+vidstabdetect\s/m.test(result.stdout.toString('utf8'));
  } catch {
    return false;
  }
};

/** One shot analysed at the signal-pass width; the `.trf` file is the only output. */
export const buildVidstabArgs = ({ ffmpegPath, videoPath, startS, durationS, trfPath }: VidstabArgsInput): string[] => [
  ffmpegPath,
  '-hide_banner',
  '-nostats',
  '-loglevel', 'error',
  '-ss', Math.max(0, startS).toFixed(3),
  '-t', Math.max(0, durationS).toFixed(3),
  '-i', videoPath,
  '-vf', `scale='min(${SIGNAL_PASS_MAX_WIDTH_PX},iw)':-2,vidstabdetect=shakiness=5:show=0:result=${escapeFilterValue(trfPath)}`,
  '-an',
  '-f', 'null',
  '-',
];

/**
 * `.trf` text → one row per frame that carries local motions. Frames vid.stab
 * could not match (the first frame, or a frame without enough contrast) carry
 * an empty list and are dropped instead of being counted as "no motion".
 *
 * The LM vector is vid.stab's compensation vector, the opposite of the content
 * displacement, so it already points the way the camera moved in image space:
 * right/down positive, and a zoom in pulls the vectors toward the centre.
 */
export const parseTrf = (content: string, fps: number, frame: { width: number; height: number } | null): LocalMotionRow[] => {
  const centerX = frame ? frame.width / 2 : 0;
  const centerY = frame ? frame.height / 2 : 0;
  const frameRate = frameRateOrDefault(fps);
  const rows: LocalMotionRow[] = [];
  for (const line of content.split(/\r?\n/)) {
    const head = FRAME_LINE_PATTERN.exec(line);
    if (!head) continue;
    const motions = [...line.matchAll(LOCAL_MOTION_PATTERN)].map((match) => ({
      vx: Number.parseInt(match[1], 10),
      vy: Number.parseInt(match[2], 10),
      x: Number.parseInt(match[3], 10),
      y: Number.parseInt(match[4], 10),
    }));
    if (motions.length === 0) continue;
    const dx = median(motions.map((motion) => motion.vx));
    const dy = median(motions.map((motion) => motion.vy));
    const radial: number[] = [];
    for (const motion of frame ? motions : []) {
      const rx = motion.x - centerX;
      const ry = motion.y - centerY;
      const radiusSquared = rx * rx + ry * ry;
      if (radiusSquared < MIN_ZOOM_RADIUS_PX * MIN_ZOOM_RADIUS_PX) continue;
      radial.push((motion.vx * rx + motion.vy * ry) / radiusSquared);
    }
    rows.push({
      // Frame 1 is the first frame of the segment and never carries a motion.
      t: (Number.parseInt(head[1], 10) - 1) / frameRate,
      dx,
      dy,
      zoom: frame ? (radial.length > 0 ? -median(radial) : 0) : null,
    });
  }
  return rows;
};

/**
 * Per-frame rows → OBSERVED rates. Each rate is the mean motion over the frames
 * vid.stab actually matched, times fps: frames it dropped (no contrast) are not
 * counted as zero motion. `durationS` only guards against an empty segment.
 * Without a single matched frame the shot stays unmeasured (null) rather than
 * reporting a measured zero; `zoomTrend` is null when the frame size was unknown.
 */
export const summarizeCameraMotion = (rows: LocalMotionRow[], durationS: number, fps: number): CameraMotionMeasure | null => {
  if (rows.length === 0 || !(durationS > 0)) return null;
  const frameRate = frameRateOrDefault(fps);
  const perSecond = (pick: (row: LocalMotionRow) => number): number => (rows.reduce((sum, row) => sum + pick(row), 0) / rows.length) * frameRate;
  const zoomKnown = rows.every((row) => row.zoom !== null);
  return {
    panPxPerS: round2(perSecond((row) => row.dx)),
    tiltPxPerS: round2(perSecond((row) => row.dy)),
    zoomTrend: zoomKnown ? round4(perSecond((row) => row.zoom ?? 0)) : null,
    method: 'vidstabdetect',
  };
};

/** True when `candidate` names an existing regular file. */
const isFile = (candidate: string): boolean => {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
};

const realPathOf = (target: string): string => {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
};

/**
 * The ffmpeg to run the camera pass with: FLUCTO_VIDSTAB_FFMPEG, then `primary`,
 * then an `ffmpeg` on PATH other than `primary` — the first that lists
 * vidstabdetect. null when none does.
 */
export const resolveVidstabFfmpeg = async (primary: string): Promise<string | null> => {
  const override = process.env.FLUCTO_VIDSTAB_FFMPEG?.trim();
  if (override && isFile(override) && (await hasVidstab(override))) return override;
  if (await hasVidstab(primary)) return primary;
  const seen = new Set<string>([realPathOf(primary)]);
  const names = process.platform === 'win32' ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (!isFile(candidate)) continue;
      const resolved = realPathOf(candidate);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      if (await hasVidstab(candidate)) return candidate;
    }
  }
  return null;
};

/**
 * Runs one vidstabdetect pass for a single shot. Shots shorter than
 * MIN_MEASURABLE_SHOT_S are not measured; the `.trf` file never outlives the call.
 */
export const measureShotCameraMotion = async (
  source: CameraMotionSource,
  shot: CameraMotionShot,
): Promise<CameraMotionMeasure | null> => {
  if (!(shot.durationS >= MIN_MEASURABLE_SHOT_S)) return null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-vidstab-'));
  const trfPath = path.join(tmpDir, 'motion.trf');
  try {
    const [file, ...args] = buildVidstabArgs({
      ffmpegPath: source.ffmpegPath,
      videoPath: source.videoPath,
      startS: shot.startS,
      durationS: shot.durationS,
      trfPath,
    });
    const result = await runBuffered(file, args);
    ensureBinaryOk({ ...result, command: 'ffmpeg vidstabdetect pass' });
    // No decoded frame (e.g. a segment past the end) leaves no .trf: unmeasured, not a failure.
    if (!fs.existsSync(trfPath)) return null;
    const rows = parseTrf(fs.readFileSync(trfPath, 'utf8'), source.probe.fps, analysisFrameSize(source.probe));
    return summarizeCameraMotion(rows, shot.durationS, source.probe.fps);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};

/**
 * Same measurement from the same ffmpeg, without vid.stab: it decodes small
 * grayscale frames and matches them itself (see cameraMotionEstimate). Used
 * when no vidstab-capable ffmpeg exists — e.g. the bundled LGPL build.
 * Pan and tilt are lifted from the estimate width to the 480 px analysis width
 * so both methods report the same unit; zoom is dimensionless already.
 */
export const measureShotCameraMotionEstimate = async (
  source: CameraMotionSource,
  shot: CameraMotionShot,
): Promise<CameraMotionMeasure | null> => {
  if (!(shot.durationS >= MIN_MEASURABLE_SHOT_S)) return null;
  const size = estimateFrameSize(source.probe);
  const analysis = analysisFrameSize(source.probe);
  if (!size || !analysis) return null;
  const sampling = estimateSampling(shot.durationS);
  if (sampling.frames < 2) return null;
  const args = buildGrayFrameArgs({
    videoPath: source.videoPath,
    startS: shot.startS,
    durationS: shot.durationS,
    ...size,
    fps: sampling.fps,
  });
  const result = await runBuffered(source.ffmpegPath, args);
  ensureBinaryOk({ ...result, command: 'ffmpeg frame estimate pass' });
  const frames = splitGrayFrames(result.stdout, size);
  const scale = analysis.width / size.width;
  const rows = estimateMotionRows(frames, sampling.fps).map((row) => ({ ...row, dx: row.dx * scale, dy: row.dy * scale }));
  const measure = summarizeCameraMotion(rows, shot.durationS, sampling.fps);
  return measure ? { ...measure, method: 'frame-estimate' } : null;
};
