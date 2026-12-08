/**
 * Shared layout, state types and reads of a prepared job dir: `prepare`, `status` and
 * `merge` must agree on which file belongs to which batch, and the CLI asks the same
 * prepare state whether a URL it is about to download is already on disk.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { AgentLabelBatch, CameraMotionMeasure, LabelingRequest, ShotDialogue } from '../../shared/agentLabelTypes.js';
import type { SegmentationMode, ShotSignals, TransitionMode, TransitionRefinementSummary, VideoProbe } from '../../shared/analysisTypes.js';
import { validateAgentLabelBatch } from '../analysis/agentLabelValidation.js';
import type { ShotWindow } from '../analysis/ffmpegSignals.js';

export const PREPARE_STATE_FILE = 'prepare-state.json';
export const LABELING_REQUEST_FILE = 'labeling-request.json';
export const FRAMES_DIR = 'frames';
export const LABELS_DIR = 'labels';

/** Prepare-time options the sheets, batches and dialogue depend on; a reuse run compares them. */
export interface PrepareOptions {
  sceneThreshold: number;
  /** Minimum spacing between accepted cut candidates; absent in pre-option job dirs. */
  minCutGapS?: number;
  batchSize: number;
  detail: { startS: number; endS: number } | null;
  subsPath: string | null;
  subLang: string | null;
  /** Transition refinement mode; absent in pre-option job dirs. */
  transitions?: TransitionMode;
}

export interface PrepareState {
  version: 1;
  videoPath: string;
  sourceUrl: string | null;
  videoSha256: string;
  probe: VideoProbe;
  segmentation: SegmentationMode;
  transitions?: TransitionRefinementSummary;
  windows: ShotWindow[];
  signals: Record<string, ShotSignals>;
  /** Filled by the optional vidstabdetect pass; null until then. */
  camera: Record<string, CameraMotionMeasure | null>;
  /** The ffmpeg that ran the camera pass; null when no vidstab-capable ffmpeg was found. */
  cameraMotionBinary: string | null;
  dialogue: Record<string, ShotDialogue[]>;
  dialogueSource: LabelingRequest['dialogueSource'];
  /** Absent in job dirs prepared before this field existed; a reuse run then skips the option comparison. */
  options?: PrepareOptions;
  /** Replayed when a later run reuses this state. */
  warnings: string[];
  createdAt: string;
}

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const writeJsonFile = (filePath: string, value: unknown): void => {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

/** A missing file is absent (null); an unreadable or corrupt one is an error naming the file. */
export const readJsonFile = <T>(filePath: string): T | null => {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`${path.basename(filePath)} could not be read (${messageOf(error)}); pass --force to regenerate it.`);
  }
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new Error(`${path.basename(filePath)} is corrupt (${messageOf(error)}); pass --force to regenerate it.`);
  }
};

export type LabelBatchRead = { ok: true; batch: AgentLabelBatch } | { ok: false; errors: string[] };

/** A missing batch file is absent (null); unreadable, corrupt and schema-invalid ones carry named errors. */
export const readLabelBatchFile = (filePath: string): LabelBatchRead | null => {
  const name = path.basename(filePath);
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return { ok: false, errors: [`${name} could not be read (${messageOf(error)}); the batch was skipped.`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, errors: [`${name} is not valid JSON (${messageOf(error)}); the batch was skipped.`] };
  }
  const validation = validateAgentLabelBatch(parsed);
  if (validation.ok) return validation;
  return { ok: false, errors: validation.errors.map((error) => `${name} does not match the label schema: ${error}`) };
};

export interface LabelFileList {
  /** batchId → labels/<batchId>.json; only an exact-case file name counts as that batch. */
  byBatch: Map<string, string>;
  /** Other JSON files in labels/, sorted; merge and status both ignore them. */
  unexpected: string[];
}

/**
 * `labels/<batchId>.json` is matched case-sensitively even on a case-insensitive
 * filesystem, so `b001.json` is an unexpected file for status and merge alike.
 */
export const listLabelFiles = (labelsDir: string, batchIds: string[]): LabelFileList => {
  let entries: string[];
  try {
    entries = fs.readdirSync(labelsDir);
  } catch {
    entries = [];
  }
  const batchIdByFileName = new Map(batchIds.map((batchId) => [`${batchId}.json`, batchId]));
  const byBatch = new Map<string, string>();
  const unexpected: string[] = [];
  // Sorted so merge reads B001 before B002 and a later batch wins a repeated shot.
  for (const name of entries.sort()) {
    const batchId = batchIdByFileName.get(name);
    if (batchId !== undefined) byBatch.set(batchId, path.join(labelsDir, name));
    else if (name.toLowerCase().endsWith('.json')) unexpected.push(name);
  }
  return { byBatch, unexpected };
};

/** Path of the video a previous `analyze prepare` downloaded into `jobDir` for this URL, if it is still there. */
export const reusablePreparedDownload = (jobDir: string, sourceUrl: string): string | null => {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(jobDir, PREPARE_STATE_FILE), 'utf8')) as { sourceUrl?: unknown; videoPath?: unknown };
    if (state.sourceUrl === sourceUrl && typeof state.videoPath === 'string' && fs.existsSync(state.videoPath)) return state.videoPath;
  } catch {
    // No usable earlier state: download again.
  }
  return null;
};
