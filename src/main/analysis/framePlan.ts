/**
 * Per-shot frame time planning for contact sheets: motion-weighted picks with
 * first/last always included, plus uniform sampling for detail mode.
 */

import type { MetadataRow } from './ffmpegSignals.js';

const MIN_FRAME_GAP_S = 0.25;
const EDGE_INSET_S = 0.05;
const SHORT_SHOT_S = 0.3;
const MIN_FRAMES = 4;
const MAX_FRAMES = 8;
const EPSILON = 1e-9;

/** Motion rows scoring below this are treated as quiet and left to uniform fill. */
export const MOTION_SCORE_FLOOR = 0.02;

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

/** duration < 0.3 s → 1 (mid); otherwise clamp(4 + floor((dur − 1) × 2), 4, 8), subject to the 0.25 s frame gap. */
export const framesBudgetFor = (durationS: number): number => {
  if (durationS < SHORT_SHOT_S) return 1;
  return Math.min(MAX_FRAMES, Math.max(MIN_FRAMES, MIN_FRAMES + Math.floor((durationS - 1) * 2)));
};

const respectsGap = (candidate: number, chosen: number[]): boolean =>
  chosen.every((time) => Math.abs(time - candidate) >= MIN_FRAME_GAP_S - EPSILON);

/**
 * First (start+0.05) and last (end−0.05) always included; remaining slots go to
 * the highest-scoring motion rows (score ≥ MOTION_SCORE_FLOOR, ≥0.25 s apart), then to evenly spaced fill.
 */
export const selectMotionFrameTimes = (
  window: { startS: number; endS: number },
  motionRows: MetadataRow[],
): number[] => {
  const { startS, endS } = window;
  const durationS = endS - startS;
  const budget = framesBudgetFor(durationS);
  if (budget === 1) return [round3((startS + endS) / 2)];

  const first = startS + EDGE_INSET_S;
  const last = endS - EDGE_INSET_S;
  const chosen = [first, last];

  const candidates = motionRows
    .filter((row) => row.ptsS > first && row.ptsS < last)
    .map((row) => ({ time: row.ptsS, score: row.metrics['lavfi.scene_score'] ?? 0 }))
    .filter((candidate) => candidate.score >= MOTION_SCORE_FLOOR)
    .sort((a, b) => b.score - a.score || a.time - b.time);
  for (const candidate of candidates) {
    if (chosen.length >= budget) break;
    if (respectsGap(candidate.time, chosen)) chosen.push(candidate.time);
  }

  if (chosen.length < budget) {
    const remaining = budget - chosen.length;
    const slots = Array.from({ length: remaining }, (_, index) => first + ((last - first) * (index + 1)) / (remaining + 1));
    // Prefer evenly spaced slots; nudge to the nearest gap-respecting time when a slot collides.
    for (const slot of slots) {
      if (chosen.length >= budget) break;
      if (respectsGap(slot, chosen)) {
        chosen.push(slot);
        continue;
      }
      const fallback = findGapRespectingTime(slot, first, last, chosen);
      if (fallback !== null) chosen.push(fallback);
    }
  }

  return chosen.map(round3).sort((a, b) => a - b);
};

const findGapRespectingTime = (target: number, lo: number, hi: number, chosen: number[]): number | null => {
  const step = 0.01;
  for (let offset = step; offset <= hi - lo; offset += step) {
    for (const candidate of [target - offset, target + offset]) {
      if (candidate > lo && candidate < hi && respectsGap(candidate, chosen)) return candidate;
    }
  }
  return null;
};

/** Evenly spaced times every 1/fps seconds from startS up to and including endS. */
export const uniformFrameTimes = (startS: number, endS: number, fps: number): number[] => {
  if (!(fps > 0) || endS <= startS) return [];
  const step = 1 / fps;
  const times: number[] = [];
  for (let index = 0; startS + index * step <= endS + EPSILON; index += 1) {
    times.push(round3(startS + index * step));
  }
  return times;
};
