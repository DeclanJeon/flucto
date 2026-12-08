/**
 * Conservative flash/linear-fade transition refinement ported from shotspec's
 * 32x18 rgb24 rawvideo pass: removes brief flash-induced false cuts and adds
 * linear fade/dissolve boundary candidates without any external dependencies.
 */

import { spawn } from 'node:child_process';
import type {
  FlashTransitionCandidate,
  GradualTransitionCandidate,
  TransitionRefinementSummary,
} from '../../shared/analysisTypes.js';
import { buildTransitionDecodeArgs } from './avCommands.js';
import type { CutCandidate } from './ffmpegSignals.js';

export const TRANSITION_WIDTH = 32;
export const TRANSITION_HEIGHT = 18;
export const TRANSITION_FRAME_BYTES = TRANSITION_WIDTH * TRANSITION_HEIGHT * 3; // 1728 bytes

const RECENT_MAX = 6;
const FLASH_MIN_DURATION_S = 0.01;
const FLASH_MAX_DURATION_S = 0.20;
const FLASH_RETURN_L1_MAX = 4.0;
const FLASH_EXCURSION_L1_MIN = 40.0;
const FLASH_MERGE_GAP_S = 0.02;

const GRADUAL_AMP_MIN = 0.05;
const GRADUAL_AMP_MAX = 18.0;
const GRADUAL_COSINE_MIN = 0.97;
const GRADUAL_MIN_DURATION_S = 0.18;
const GRADUAL_MAX_DURATION_S = 2.0;
const GRADUAL_TOTAL_DIFF_MIN = 25.0;

const FLASH_BOUNDARY_PAD_S = 0.001;
const GRADUAL_BOUNDARY_PAD_S = 0.05;
const SHOWINFO_PTS_PATTERN = /\bn:\s*\d+\s+pts:.*?pts_time:([\d.eE+-]+)/;
const MAX_STDERR_CHARS = 16 * 1024;

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export interface TransitionScanResult {
  flashCandidates: FlashTransitionCandidate[];
  gradualCandidates: GradualTransitionCandidate[];
  framesProcessed: number;
}

export const parseShowinfoPtsLine = (line: string): number | null => {
  const match = SHOWINFO_PTS_PATTERN.exec(line);
  if (!match) return null;
  const pts = Number.parseFloat(match[1]);
  return Number.isFinite(pts) ? pts : null;
};

const meanAbsDiff = (a: Uint8Array, b: Uint8Array): number => {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / len;
};

export interface TransitionScanner {
  push(timeS: number, frame: Uint8Array): void;
  finish(): TransitionScanResult;
}

export const createTransitionScanner = (): TransitionScanner => {
  const recent: Array<{ timeS: number; frame: Uint8Array }> = [];
  const flashCandidates: FlashTransitionCandidate[] = [];
  const gradualCandidates: GradualTransitionCandidate[] = [];

  let framesProcessed = 0;
  let previous: { timeS: number; frame: Uint8Array } | null = null;
  let prevDelta: Float32Array | null = null;
  let prevNorm = 0;

  let runStartS: number | null = null;
  let runStartFrame: Uint8Array | null = null;
  let runLastS: number | null = null;
  let runLastFrame: Uint8Array | null = null;

  const flushRun = (): void => {
    if (runStartS !== null && runLastS !== null && runStartFrame && runLastFrame) {
      const duration = runLastS - runStartS;
      const diff = meanAbsDiff(runLastFrame, runStartFrame);
      if (duration >= GRADUAL_MIN_DURATION_S && duration <= GRADUAL_MAX_DURATION_S && diff > GRADUAL_TOTAL_DIFF_MIN) {
        const startS = round3(runStartS);
        const endS = round3(runLastS);
        const prev = gradualCandidates[gradualCandidates.length - 1];
        if (prev && startS <= prev.endS + 0.12 && endS - prev.startS <= GRADUAL_MAX_DURATION_S) {
          prev.endS = endS;
          prev.timeS = round3((prev.startS + endS) / 2);
        } else {
          gradualCandidates.push({
            startS,
            endS,
            timeS: round3((startS + endS) / 2),
            method: 'linear-image-change-candidate',
            reason: 'Strongly aligned low-resolution temporal pixel changes; may be fade/dissolve or a scene illumination effect',
          });
        }
      }
    }
    runStartS = null;
    runStartFrame = null;
    runLastS = null;
    runLastFrame = null;
  };

  return {
    push(timeS: number, frame: Uint8Array): void {
      if (frame.length !== TRANSITION_FRAME_BYTES) {
        throw new Error(`Transition frame size mismatch: expected ${TRANSITION_FRAME_BYTES} bytes, got ${frame.length}`);
      }
      framesProcessed += 1;

      // Flash check: brief excursion (>40 L1) returning to almost the same image (<=4 L1) within <=0.20s.
      for (let i = 0; i < recent.length - 1; i += 1) {
        const old = recent[i];
        const duration = timeS - old.timeS;
        if (duration <= FLASH_MIN_DURATION_S || duration > FLASH_MAX_DURATION_S) continue;
        if (meanAbsDiff(frame, old.frame) > FLASH_RETURN_L1_MAX) continue;

        let maxMiddleDiff = 0;
        let firstExcursionS: number | null = null;
        for (let j = i + 1; j < recent.length; j += 1) {
          const mid = recent[j];
          if (mid.timeS <= old.timeS || mid.timeS >= timeS) continue;
          const d = meanAbsDiff(mid.frame, old.frame);
          if (d > maxMiddleDiff) maxMiddleDiff = d;
          if (firstExcursionS === null && d > FLASH_EXCURSION_L1_MIN) firstExcursionS = mid.timeS;
        }
        if (maxMiddleDiff > FLASH_EXCURSION_L1_MIN && firstExcursionS !== null) {
          const prevFlash = flashCandidates[flashCandidates.length - 1];
          if (!prevFlash || firstExcursionS > prevFlash.endS + FLASH_MERGE_GAP_S) {
            flashCandidates.push({
              startS: round3(firstExcursionS),
              endS: round3(timeS),
              method: 'flash-or-returning-image',
              reason: 'Short strong excursion returns to preceding image; intentional very brief cutaway remains an alternative',
            });
          }
          break;
        }
      }

      if (previous !== null) {
        const delta = new Float32Array(TRANSITION_FRAME_BYTES);
        let absSum = 0;
        let normSq = 0;
        for (let i = 0; i < TRANSITION_FRAME_BYTES; i += 1) {
          const d = frame[i] - previous.frame[i];
          delta[i] = d;
          absSum += Math.abs(d);
          normSq += d * d;
        }
        const norm = Math.sqrt(normSq);
        const amplitude = absSum / TRANSITION_FRAME_BYTES;

        let cosine = 0;
        if (prevDelta !== null && norm > 0.01 && prevNorm > 0.01) {
          let dot = 0;
          for (let i = 0; i < TRANSITION_FRAME_BYTES; i += 1) {
            dot += delta[i] * prevDelta[i];
          }
          cosine = dot / (norm * prevNorm);
        }

        if (amplitude > GRADUAL_AMP_MIN && amplitude < GRADUAL_AMP_MAX && cosine > GRADUAL_COSINE_MIN) {
          if (runStartS === null) {
            const anchor = recent.length >= 2 ? recent[recent.length - 2] : previous;
            runStartS = anchor.timeS;
            runStartFrame = anchor.frame;
          }
          runLastS = timeS;
          runLastFrame = frame;
        } else {
          flushRun();
        }
        prevDelta = delta;
        prevNorm = norm;
      }

      if (recent.length >= RECENT_MAX) recent.shift();
      recent.push({ timeS, frame });
      previous = { timeS, frame };
    },

    finish(): TransitionScanResult {
      flushRun();
      return {
        flashCandidates,
        gradualCandidates,
        framesProcessed,
      };
    },
  };
};

export const refineCutCandidates = (
  candidates: CutCandidate[],
  scan: TransitionScanResult,
): { candidates: CutCandidate[]; summary: TransitionRefinementSummary } => {
  const kept: CutCandidate[] = [];
  let removedFlashCuts = 0;

  for (const candidate of candidates) {
    const insideFlash = scan.flashCandidates.some(
      (flash) => candidate.ptsS >= flash.startS - FLASH_BOUNDARY_PAD_S && candidate.ptsS <= flash.endS + FLASH_BOUNDARY_PAD_S,
    );
    if (insideFlash) {
      removedFlashCuts += 1;
      continue;
    }
    kept.push(candidate);
  }

  let addedGradualCuts = 0;
  for (const gradual of scan.gradualCandidates) {
    const alreadyCovered = kept.some(
      (candidate) => candidate.ptsS >= gradual.startS - GRADUAL_BOUNDARY_PAD_S && candidate.ptsS <= gradual.endS + GRADUAL_BOUNDARY_PAD_S,
    );
    if (alreadyCovered) continue;
    addedGradualCuts += 1;
    kept.push({
      ptsS: gradual.timeS,
      score: 0,
      cutType: 'ESTIMATED',
      method: 'linear-image-change-candidate',
      transitionRange: { startS: gradual.startS, endS: gradual.endS },
    });
  }

  kept.sort((left, right) => left.ptsS - right.ptsS);
  return {
    candidates: kept,
    summary: {
      mode: 'refined',
      flashCandidates: scan.flashCandidates,
      gradualCandidates: scan.gradualCandidates,
      removedFlashCuts,
      addedGradualCuts,
    },
  };
};

export const scanVideoTransitions = (ffmpegPath: string, videoPath: string): Promise<TransitionScanResult> => {
  const [file, ...args] = buildTransitionDecodeArgs({ ffmpegPath, videoPath });
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const scanner = createTransitionScanner();
    const pendingTimes: number[] = [];
    const pendingFrames: Uint8Array[] = [];
    let frameRemainder = Buffer.alloc(0);
    let stderrTail = '';
    let stderrLineBuf = '';
    let settled = false;

    const drainPairs = (): void => {
      while (pendingTimes.length > 0 && pendingFrames.length > 0) {
        const timeS = pendingTimes.shift()!;
        const frame = pendingFrames.shift()!;
        scanner.push(timeS, frame);
      }
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      try {
        const combined = frameRemainder.length > 0 ? Buffer.concat([frameRemainder, chunk]) : chunk;
        let offset = 0;
        while (offset + TRANSITION_FRAME_BYTES <= combined.length) {
          pendingFrames.push(new Uint8Array(combined.subarray(offset, offset + TRANSITION_FRAME_BYTES)));
          offset += TRANSITION_FRAME_BYTES;
        }
        frameRemainder = offset < combined.length ? Buffer.from(combined.subarray(offset)) : Buffer.alloc(0);
        drainPairs();
      } catch (error) {
        child.kill('SIGKILL');
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled) return;
      const text = chunk.toString('utf8');
      if (stderrTail.length + text.length > MAX_STDERR_CHARS) {
        stderrTail = (stderrTail + text).slice(-MAX_STDERR_CHARS);
      } else {
        stderrTail += text;
      }
      stderrLineBuf += text;
      const lines = stderrLineBuf.split(/\r?\n/);
      stderrLineBuf = lines.pop() ?? '';
      for (const line of lines) {
        const pts = parseShowinfoPtsLine(line);
        if (pts !== null) pendingTimes.push(pts);
      }
      drainPairs();
    });

    child.on('error', (error) => fail(error));
    child.on('close', (code) => {
      if (settled) return;
      if (stderrLineBuf) {
        const pts = parseShowinfoPtsLine(stderrLineBuf);
        if (pts !== null) pendingTimes.push(pts);
        stderrLineBuf = '';
      }
      try {
        drainPairs();
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (code !== 0) {
        fail(new Error(`ffmpeg transition decode failed with exit code ${code ?? -1}: ${stderrTail.slice(-600)}`));
        return;
      }
      if (frameRemainder.length !== 0 || pendingFrames.length !== 0 || pendingTimes.length !== 0) {
        fail(new Error(`Transition frame/PTS count mismatch (leftover bytes=${frameRemainder.length}, frames=${pendingFrames.length}, pts=${pendingTimes.length})`));
        return;
      }
      settled = true;
      resolve(scanner.finish());
    });
  });
};
