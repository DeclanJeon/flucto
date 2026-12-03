/**
 * `analyze prepare`: measures shots with the existing ffmpeg signal passes,
 * renders one timecoded contact sheet per shot and writes the labeling request
 * that the calling agent's own vision model works from.
 *
 * Everything under `labels/` belongs to the agent: prepare creates the folder
 * and never deletes or rewrites anything inside it, not even with `force`.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type {
  AgentLabelBatch,
  AgentSceneProposal,
  AgentShotLabel,
  CameraMotionMeasure,
  DialogueCue,
  LabelingRequest,
  LabelingRequestShot,
  SheetRef,
  ShotDialogue,
} from '../../shared/agentLabelTypes.js';
import type {
  AnalysisProgress,
  AnalysisResult,
  CraftTaxonomyRow,
  SegmentationMode,
  ShotObservation,
  ShotSemanticLabels,
  ShotSignals,
  VideoProbe,
} from '../../shared/analysisTypes.js';
import { formatTimecode } from '../../shared/analysisTypes.js';
import { validateAgentLabelBatch } from '../analysis/agentLabelValidation.js';
import { measureShotCameraMotion, resolveVidstabFfmpeg } from '../analysis/cameraMotion.js';
import { renderContactSheet, resolveSheetFont, tileSizeFor } from '../analysis/contactSheet.js';
import { alignCuesToShots, segmentsToCues } from '../analysis/dialogueAlign.js';
import {
  computeShotSignals,
  probeVideo,
  readAudioRmsRows,
  readLumaRows,
  readMotionProfile,
  readSceneRows,
  readSilences,
  type MetadataRow,
  type ShotWindow,
  type SilenceInterval,
} from '../analysis/ffmpegSignals.js';
import { selectMotionFrameTimes, uniformFrameTimes } from '../analysis/framePlan.js';
import type { CaptionNetworkOptions } from '../net/captionNetwork.js';
import { extractTranscript, parseCaptionFile } from '../transcript/captionExtractor.js';
import { listLabelFiles, PREPARE_STATE_FILE } from './agentLabelFiles.js';
import { AGENT_LABELING_INSTRUCTIONS } from './agentLabelingInstructions.js';
import { assignAgentScenes, writeStructuredAnalysisReport } from './analysisReport.js';
import { matchTechniques, segmentFromProbeAndRows, shotIdFor } from './cinematicAnalysis.js';
import { loadCraftTaxonomy } from './craftTaxonomy.js';
import { writeTimelineExports, type TimelineExportData, type TimelineShot } from './timelineExports.js';

export { PREPARE_STATE_FILE };
export const LABELING_REQUEST_FILE = 'labeling-request.json';
export const FRAMES_DIR = 'frames';
/** Each prepare renders into `frames.tmp-<pid>` before swapping it into `frames/`. */
const FRAMES_TMP_PREFIX = `${FRAMES_DIR}.tmp-`;
export const LABELS_DIR = 'labels';
/** Where `analyze prepare <url> -o <dir>` downloads the source before prepare runs. */
const SOURCE_DIR = 'source';

const DETAIL_FPS = 4;
const MAX_TILES_PER_SHEET = 12;
const SHEET_CONCURRENCY = 4;
/** One vidstabdetect pass decodes a whole shot; two at a time keep the CPU busy without thrashing it. */
const CAMERA_MOTION_CONCURRENCY = 2;
const SHOT_COUNT_WARN_THRESHOLD = 300;
/** A beat read off a tile timecode may land a frame outside the measured cut. */
const BEAT_RANGE_TOLERANCE_S = 0.05;
/** `$defs.id` of schemas/analysis-run.v1.schema.json: agent scene ids must pass it to reach analysis.json. */
const ANALYSIS_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
/** Minimum tail guard; one frame period wins when the source runs below 25 fps. */
const FRAME_EOF_GUARD_S = 0.04;

const require = createRequire(import.meta.url);
const AGENT_LABEL_SCHEMA_PATH = require.resolve('../../../schemas/agent-labels.v1.schema.json');

/** Prepare-time options the sheets, batches and dialogue depend on; a reuse run compares them. */
export interface PrepareOptions {
  sceneThreshold: number;
  batchSize: number;
  detail: { startS: number; endS: number } | null;
  subsPath: string | null;
  subLang: string | null;
}

export interface PrepareState {
  version: 1;
  videoPath: string;
  sourceUrl: string | null;
  videoSha256: string;
  probe: VideoProbe;
  segmentation: SegmentationMode;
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

export interface PrepareAgentLabelingInput {
  videoPath: string;
  sourceUrl?: string;
  /** The job dir itself: prepare writes straight into it so re-runs can resume. */
  outputDir: string;
  sceneThreshold: number;
  batchSize: number;
  detail?: { startS: number; endS: number } | null;
  subsPath?: string | null;
  subLang?: string | null;
  force: boolean;
}

export interface PrepareAgentLabelingDeps {
  ffmpegPath: string;
  /** Preferred ffmpeg for the camera pass only; falls back like resolveVidstabFfmpeg. */
  vidstabFfmpegPath?: string;
  ytDlpPath?: string;
  /** Cookies/proxy/impersonate for platform caption fetches, as `flucto md` uses them. */
  captionNetwork?: CaptionNetworkOptions;
  onProgress?: (progress: AnalysisProgress) => void;
}

export interface PrepareAgentLabelingResult {
  dir: string;
  requestPath: string;
  shotCount: number;
  batchCount: number;
  sheetCount: number;
  dialogueCues: number;
  warnings: string[];
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const writeJsonFile = (filePath: string, value: unknown): void => {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
};

/** A missing file is absent (null); an unreadable or corrupt one is an error naming the file. */
const readJsonFile = <T>(filePath: string): T | null => {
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

/** Streamed so multi-GB sources never land in memory. */
export const sha256OfFile = async (filePath: string): Promise<string> => {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(filePath), hash);
  return hash.digest('hex');
};

/** B001, B002, … over consecutive shot ids. */
export const batchShotIds = (shotIds: string[], batchSize: number): LabelingRequest['batches'] => {
  const size = Math.max(1, Math.floor(batchSize));
  const batches: LabelingRequest['batches'] = [];
  for (let index = 0; index < shotIds.length; index += size) {
    batches.push({
      batchId: `B${String(batches.length + 1).padStart(3, '0')}`,
      shotIds: shotIds.slice(index, index + size),
    });
  }
  return batches;
};

const overlapRange = (
  window: { startS: number; endS: number },
  detail: { startS: number; endS: number },
): { startS: number; endS: number } | null => {
  const startS = Math.max(window.startS, detail.startS);
  const endS = Math.min(window.endS, detail.endS);
  return endS > startS ? { startS, endS } : null;
};

/**
 * `-ss t` drops every frame starting before `t`, so a tail guard shorter than one
 * frame period either overshoots the stream (no frame at all) or lands on the next
 * shot's first frame.
 */
export const frameEofGuardS = (fps: number): number =>
  Number.isFinite(fps) && fps > 0 ? Math.max(FRAME_EOF_GUARD_S, 1 / fps) : FRAME_EOF_GUARD_S;

/** Clamp planned times into the decodable part of the shot and drop duplicates. */
export const clampFrameTimes = (
  times: number[],
  startS: number,
  endS: number,
  durationS: number,
  fps: number,
): number[] => {
  const guard = frameEofGuardS(fps);
  const shotStart = Math.max(0, startS);
  // Short shots keep their own start; only the end of the stream can pull a time back before it.
  const upper = Math.min(Math.max(shotStart, Math.min(endS, durationS) - guard), Math.max(0, durationS - guard));
  const lower = Math.min(shotStart, upper);
  const clamped = new Set<number>();
  for (const time of times) clamped.add(round3(Math.min(Math.max(time, lower), upper)));
  const sorted = Array.from(clamped).sort((left, right) => left - right);
  return sorted.length > 0 ? sorted : [round3(lower)];
};

/** Detail mode can plan more tiles than fit one sheet; clampFrameTimes guarantees at least one. */
const chunkTimes = (times: number[], perSheet: number): number[][] => {
  const chunks: number[][] = [];
  for (let index = 0; index < times.length; index += perSheet) chunks.push(times.slice(index, index + perSheet));
  return chunks;
};

const sheetPathFor = (framesDir: string, shotId: string, sheetIndex: number): string =>
  path.join(framesDir, sheetIndex === 0 ? `${shotId}.jpg` : `${shotId}-${sheetIndex + 1}.jpg`);

const SHEET_FILE_PATTERN = /^S\d{3,}(-\d+)?\.jpg$/;
const FRAMES_TMP_DIR_PATTERN = /^frames\.tmp-\d+$/;

/** Prepare's own sheet folder holds nothing but `S###[-n].jpg`; anything else is the user's. */
const isSheetFolder = (folderPath: string): boolean => {
  try {
    const folderEntries = fs.readdirSync(folderPath, { withFileTypes: true });
    return folderEntries.every((entry) => entry.isFile() && SHEET_FILE_PATTERN.test(entry.name));
  } catch {
    return false;
  }
};

const isPrepareRequestFile = (filePath: string): boolean => {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return false;
    const candidate = parsed as { version?: unknown; batches?: unknown };
    return candidate.version === 1 && Array.isArray(candidate.batches);
  } catch {
    return false;
  }
};

/** `frames/`, `frames.tmp-<digits>/` and labeling-request.json count as prepare's only when they look like its output. */
const looksLikeInterruptedPrepareOutput = (dir: string, name: string): boolean => {
  if (name === FRAMES_DIR || FRAMES_TMP_DIR_PATTERN.test(name)) return isSheetFolder(path.join(dir, name));
  if (name === LABELING_REQUEST_FILE) return isPrepareRequestFile(path.join(dir, name));
  return false;
};

/**
 * Entries a prepare run may find in its own `-o` dir. A first run only owns what it creates
 * itself (the empty labels/) and the source/ the CLI downloaded into; a `--force` run also
 * owns everything an interrupted run leaves behind, and replaces it. A `frames/` or request
 * file that does not look like prepare's output is foreign and blocks even with `--force`.
 * labels/ is never deleted.
 */
const isPrepareOwnedEntry = (dir: string, name: string, sourceUrl: string | null, force: boolean): boolean => {
  if (name === SOURCE_DIR) return sourceUrl !== null;
  if (name === LABELS_DIR) {
    if (force) return true;
    try {
      return fs.readdirSync(path.join(dir, LABELS_DIR)).length === 0;
    } catch {
      return false;
    }
  }
  return force && looksLikeInterruptedPrepareOutput(dir, name);
};

/** A `frames.tmp-<pid>` of a prepare that is still running belongs to that run; every other one is debris. */
const isPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

const removeStaleFrameTmpDirs = (dir: string, entries: string[], force: boolean): void => {
  for (const name of entries) {
    if (!FRAMES_TMP_DIR_PATTERN.test(name) || !isSheetFolder(path.join(dir, name))) continue;
    if (!force && isPidAlive(Number(name.slice(FRAMES_TMP_PREFIX.length)))) continue;
    fs.rmSync(path.join(dir, name), { recursive: true, force: true });
  }
};

/**
 * Clears the `frames.tmp-*` an interrupted prepare left behind and refuses a dir that holds
 * foreign files: without prepare-state.json the folder is not a flucto job dir, so prepare
 * would replace its `frames/` and write analysis files over same-named files.
 */
export const ensureDirReadyForPrepare = (dir: string, options: { sourceUrl: string | null; force: boolean }): void => {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  removeStaleFrameTmpDirs(dir, entries, options.force);
  if (entries.includes(PREPARE_STATE_FILE)) return;
  const remaining = fs.readdirSync(dir);
  const blocking = remaining.filter((name) => !isPrepareOwnedEntry(dir, name, options.sourceUrl, options.force)).sort();
  if (blocking.length === 0) return;
  // Only prepare's own leftovers are recoverable; a user's files need a different -o dir.
  const interrupted = !options.force && blocking.every((name) => isPrepareOwnedEntry(dir, name, options.sourceUrl, true));
  throw new Error(
    `${dir} is not empty (${blocking.slice(0, 5).join(', ')}${blocking.length > 5 ? ', …' : ''}) and has no ${PREPARE_STATE_FILE}: `
    + `prepare replaces ${FRAMES_DIR}/ and writes its own files here. `
    + (interrupted
      ? `An interrupted prepare run leaves exactly these entries: pass --force to replace them (${LABELS_DIR}/ is never deleted), or choose an empty or new -o directory.`
      : 'Choose an empty or new -o directory.'),
  );
};

interface SheetRenderPlan {
  shotId: string;
  startS: number;
  endS: number;
  times: number[];
  /** Final path inside frames/ that the request and the agent see. */
  outPath: string;
  /** Where the sheet is rendered until every sheet is done. */
  tmpPath: string;
}

interface SheetRenderContext {
  ffmpegPath: string;
  videoPath: string;
  fontPath: string | null;
  tileSize: { width: number; height: number };
  framesDir: string;
  framesTmpDir: string;
}

/** Renders into frames.tmp-<pid> and swaps it into frames/ only when every sheet succeeded. */
const renderSheetsAtomically = async (
  plans: SheetRenderPlan[],
  context: SheetRenderContext,
  onSheetRendered?: (plan: SheetRenderPlan, renderedSheets: number) => void,
): Promise<SheetRef[]> => {
  let renderFailure: unknown = null;
  let renderedSheets = 0;
  fs.rmSync(context.framesTmpDir, { recursive: true, force: true });
  fs.mkdirSync(context.framesTmpDir, { recursive: true });
  const rendered = await mapWithConcurrency(plans, SHEET_CONCURRENCY, async (plan) => {
    if (renderFailure) return null;
    try {
      const sheet = await renderContactSheet({
        ffmpegPath: context.ffmpegPath,
        videoPath: context.videoPath,
        shotId: plan.shotId,
        startS: plan.startS,
        endS: plan.endS,
        times: plan.times,
        outPath: plan.tmpPath,
        fontPath: context.fontPath,
        tileSize: context.tileSize,
      });
      renderedSheets += 1;
      onSheetRendered?.(plan, renderedSheets);
      return { ...sheet, path: plan.outPath };
    } catch (error) {
      renderFailure = error;
      return null;
    }
  });
  if (renderFailure) {
    fs.rmSync(context.framesTmpDir, { recursive: true, force: true });
    throw renderFailure;
  }
  // Only a complete render replaces the previous frames/.
  fs.rmSync(context.framesDir, { recursive: true, force: true });
  fs.renameSync(context.framesTmpDir, context.framesDir);
  return rendered as SheetRef[];
};

const PREPARE_OPTION_FLAGS: Array<[keyof PrepareOptions, string]> = [
  ['sceneThreshold', '--scene-threshold'],
  ['batchSize', '--batch-size'],
  ['detail', '--detail'],
  ['subsPath', '--subs'],
  ['subLang', '--sub-lang'],
];

/** CLI flags whose current value differs from the one the stored sheets and batches were built with. */
const changedPrepareOptions = (stored: PrepareOptions | undefined, requested: PrepareOptions): string[] => {
  if (!stored) return [];
  return PREPARE_OPTION_FLAGS
    .filter(([key]) => JSON.stringify(stored[key] ?? null) !== JSON.stringify(requested[key] ?? null))
    .map(([, flag]) => flag);
};

const mapWithConcurrency = async <T, R>(
  items: T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (let index = next; index < items.length; index = next) {
      next = index + 1;
      results[index] = await run(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
};

const countDialogueCues = (dialogue: Record<string, ShotDialogue[]>): number => {
  const keys = new Set<string>();
  for (const cues of Object.values(dialogue)) {
    for (const cue of cues) keys.add(`${cue.startS}|${cue.endS}|${cue.text}`);
  }
  return keys.size;
};

interface DialogueOutcome {
  cues: DialogueCue[];
  source: LabelingRequest['dialogueSource'];
  warnings: string[];
}

const NO_DIALOGUE: LabelingRequest['dialogueSource'] = { kind: 'none', language: null, automatic: null };

/** --subs file → platform captions → none. Caption failures never fail prepare. */
const resolveDialogue = async (
  input: PrepareAgentLabelingInput,
  deps: PrepareAgentLabelingDeps,
): Promise<DialogueOutcome> => {
  if (input.subsPath) {
    try {
      return {
        cues: segmentsToCues(parseCaptionFile(input.subsPath)),
        source: { kind: 'subs-file', language: input.subLang ?? null, automatic: null },
        warnings: [],
      };
    } catch (error) {
      return { cues: [], source: NO_DIALOGUE, warnings: [`Subtitle file ${input.subsPath} could not be read: ${messageOf(error)}`] };
    }
  }
  if (input.sourceUrl) {
    try {
      const transcript = await extractTranscript(input.sourceUrl, {
        language: input.subLang ?? null,
        binaries: { ytDlpPath: deps.ytDlpPath },
        ...(deps.captionNetwork ? { network: deps.captionNetwork } : {}),
      });
      const language = transcript.metadata.language || input.subLang || null;
      const chosen = transcript.availableLanguages.find((candidate) => candidate.code === language) ?? null;
      return {
        cues: segmentsToCues(transcript.segments),
        source: { kind: 'platform-captions', language, automatic: chosen ? chosen.isAuto : null },
        warnings: [],
      };
    } catch (error) {
      return { cues: [], source: NO_DIALOGUE, warnings: [`Captions for ${input.sourceUrl} are unavailable: ${messageOf(error)}`] };
    }
  }
  return {
    cues: [],
    source: NO_DIALOGUE,
    // A local file has no caption source to pick a language from.
    warnings: input.subLang ? [`--sub-lang ${input.subLang} needs a caption source: pass --subs <file> for a local video. This run has no dialogue.`] : [],
  };
};

const reuseSummary = (
  dir: string,
  requestPath: string,
  state: PrepareState,
  request: LabelingRequest,
  warnings: string[],
): PrepareAgentLabelingResult => ({
  dir,
  requestPath,
  shotCount: request.shots.length,
  batchCount: request.batches.length,
  sheetCount: request.shots.reduce((total, shot) => total + shot.sheets.length, 0),
  dialogueCues: countDialogueCues(state.dialogue),
  warnings: [...(state.warnings ?? []), ...warnings, 'Reused the existing prepare state for the same source video; pass --force to regenerate.'],
});

/** A --detail range is capped at 20 sheets (240 tiles) per shot; past that the agent pass stops being affordable. */
const MAX_DETAIL_SHEETS_PER_SHOT = 20;

/** Caps the detail sheets of one shot; the dropped tail is named by its time range. */
export const capDetailSheets = (shotId: string, chunks: number[][]): { chunks: number[][]; warning: string | null } => {
  if (chunks.length <= MAX_DETAIL_SHEETS_PER_SHOT) return { chunks, warning: null };
  const dropped = chunks.slice(MAX_DETAIL_SHEETS_PER_SHOT).flat();
  return {
    chunks: chunks.slice(0, MAX_DETAIL_SHEETS_PER_SHOT),
    warning: `${shotId}: --detail planned ${chunks.length} sheets; only the first ${MAX_DETAIL_SHEETS_PER_SHOT} `
      + `(${MAX_DETAIL_SHEETS_PER_SHOT * MAX_TILES_PER_SHEET} tiles) were rendered. `
      + `${formatTimecode(dropped[0])}–${formatTimecode(dropped[dropped.length - 1])} has no detail sheet; `
      + 'narrow --detail or prepare that range in its own job dir.',
  };
};

export const prepareAgentLabeling = async (
  input: PrepareAgentLabelingInput,
  deps: PrepareAgentLabelingDeps,
): Promise<PrepareAgentLabelingResult> => {
  const dir = path.resolve(input.outputDir);
  const framesDir = path.join(dir, FRAMES_DIR);
  const framesTmpDir = path.join(dir, `${FRAMES_TMP_PREFIX}${process.pid}`);
  const labelsDir = path.join(dir, LABELS_DIR);
  const statePath = path.join(dir, PREPARE_STATE_FILE);
  const requestPath = path.join(dir, LABELING_REQUEST_FILE);
  const requestedOptions: PrepareOptions = {
    sceneThreshold: input.sceneThreshold,
    batchSize: input.batchSize,
    detail: input.detail ?? null,
    subsPath: input.subsPath ?? null,
    subLang: input.subLang ?? null,
  };
  ensureDirReadyForPrepare(dir, { sourceUrl: input.sourceUrl ?? null, force: input.force });
  fs.mkdirSync(labelsDir, { recursive: true });

  const progress = (stage: AnalysisProgress['stage'], shotsTotal: number, shotsDone: number, message?: string): void => {
    deps.onProgress?.({ stage, shotsTotal, shotsDone, status: 'running', message });
  };

  progress('probe', 0, 0, `Hashing ${path.basename(input.videoPath)}`);
  const videoSha256 = await sha256OfFile(input.videoPath);
  const existingState = input.force ? null : readJsonFile<PrepareState>(statePath);
  if (existingState) {
    if (existingState.videoSha256 !== videoSha256) {
      throw new Error(`${dir} was prepared from a different source video (sha256 mismatch); pass --force to regenerate it.`);
    }
    const existingRequest = readJsonFile<LabelingRequest>(requestPath);
    if (existingRequest) {
      const reuseWarnings: string[] = [];
      const changedOptions = changedPrepareOptions(existingState.options, requestedOptions);
      if (changedOptions.length > 0) {
        reuseWarnings.push(`${changedOptions.join(', ')} differ from the prepared run; the stored sheets, batches and dialogue are reused unchanged. Pass --force to rebuild them.`);
      }
      if (!fs.existsSync(framesDir)) {
        // A successful merge removes frames/; re-render the stored sheet plan and leave labels/ alone.
        const sheetPlans: SheetRenderPlan[] = existingRequest.shots.flatMap((shot) => shot.sheets.map((sheet, sheetIndex) => ({
          shotId: shot.shotId,
          startS: shot.startS,
          endS: shot.endS,
          times: sheet.tiles.map((tile) => tile.t),
          outPath: sheetPathFor(framesDir, shot.shotId, sheetIndex),
          tmpPath: sheetPathFor(framesTmpDir, shot.shotId, sheetIndex),
        })));
        progress('label', existingRequest.shots.length, 0, `Re-rendering ${sheetPlans.length} missing contact sheet(s)`);
        await renderSheetsAtomically(sheetPlans, {
          ffmpegPath: deps.ffmpegPath,
          videoPath: input.videoPath,
          fontPath: resolveSheetFont(),
          tileSize: tileSizeFor(existingState.probe.width, existingState.probe.height),
          framesDir,
          framesTmpDir,
        });
        reuseWarnings.push(`${FRAMES_DIR}/ was missing (a successful merge removes it); the contact sheets were re-rendered from the stored plan.`);
      }
      return reuseSummary(dir, requestPath, existingState, existingRequest, reuseWarnings);
    }
  }

  const warnings: string[] = [];
  const existingLabelFiles = fs.readdirSync(labelsDir).filter((name) => name.toLowerCase().endsWith('.json')).sort();
  if (existingLabelFiles.length > 0) {
    warnings.push(`${LABELS_DIR}/ already holds ${existingLabelFiles.join(', ')} from an earlier prepare run; prepare never deletes them, so merge would apply them to the shots measured now. Delete the stale files if this run uses a different source or segmentation.`);
  }
  const probe = await probeVideo(deps.ffmpegPath, input.videoPath);
  progress('detect', 0, 0, `Scene, luma and motion passes (${probe.durationS.toFixed(0)}s video)`);
  const [sceneRows, lumaRows, motionRows, silences, audioRmsRows] = await Promise.all([
    readSceneRows(deps.ffmpegPath, input.videoPath, input.sceneThreshold),
    readLumaRows(deps.ffmpegPath, input.videoPath),
    readMotionProfile(deps.ffmpegPath, input.videoPath),
    probe.hasAudio ? readSilences(deps.ffmpegPath, input.videoPath) : Promise.resolve([] as SilenceInterval[]),
    probe.hasAudio ? readAudioRmsRows(deps.ffmpegPath, input.videoPath) : Promise.resolve([] as MetadataRow[]),
  ]);

  const segmented = segmentFromProbeAndRows(probe, sceneRows);
  const windows = segmented.windows;
  progress('detect', windows.length, 0, `${windows.length} shot(s) (${segmented.segmentation.mode})`);
  if (segmented.segmentation.mode === 'sampled') {
    warnings.push(`Segmentation fell back to uniform sampling (${segmented.segmentation.reason ?? 'no scene candidates'}); shot rows are time slices, not cuts.`);
  }
  if (windows.length > SHOT_COUNT_WARN_THRESHOLD) {
    warnings.push(`${windows.length} shots exceed ${SHOT_COUNT_WARN_THRESHOLD}; label a range with --detail or analyze a shorter clip to keep the agent pass affordable.`);
  }

  const dialogue = await resolveDialogue(input, deps);
  warnings.push(...dialogue.warnings);
  const dialogueByShot = alignCuesToShots(
    dialogue.cues,
    windows.map((window) => ({ shotId: shotIdFor(window.index), startS: window.startS, endS: window.endS })),
  );

  const camera: Record<string, CameraMotionMeasure | null> = {};
  for (const window of windows) camera[shotIdFor(window.index)] = null;
  const cameraMotionBinary = await resolveVidstabFfmpeg(deps.vidstabFfmpegPath ?? deps.ffmpegPath);
  if (cameraMotionBinary) {
    progress('detect', windows.length, 0, `Measuring camera motion for ${windows.length} shot(s)`);
    let failedShots = 0;
    let firstFailure = '';
    let measuredShots = 0;
    await mapWithConcurrency(windows, CAMERA_MOTION_CONCURRENCY, async (window) => {
      const shotId = shotIdFor(window.index);
      try {
        camera[shotId] = await measureShotCameraMotion(
          { ffmpegPath: cameraMotionBinary, videoPath: input.videoPath, probe },
          { startS: window.startS, durationS: Math.max(0, window.endS - window.startS) },
        );
      } catch (error) {
        failedShots += 1;
        if (!firstFailure) firstFailure = messageOf(error);
      }
      measuredShots += 1;
      progress('detect', windows.length, measuredShots, `Camera motion measured for ${measuredShots}/${windows.length} shot(s)`);
    });
    // A failed pass never fails prepare: those shots stay unmeasured.
    if (failedShots > 0) {
      warnings.push(`vidstabdetect failed for ${failedShots} of ${windows.length} shot(s) (first error: ${firstFailure}); their camera motion is not measured.`);
    }
  } else {
    warnings.push('vidstabdetect unavailable: camera motion not measured');
  }

  const sheetPlans: SheetRenderPlan[] = [];
  for (const window of windows) {
    const shotId = shotIdFor(window.index);
    const clamp = (times: number[]): number[] => clampFrameTimes(times, window.startS, window.endS, probe.durationS, probe.fps);
    // The motion-based sheet always comes first; --detail only appends denser sheets for the overlap.
    const chunks = chunkTimes(clamp(selectMotionFrameTimes(window, motionRows)), MAX_TILES_PER_SHEET);
    const detailRange = input.detail ? overlapRange(window, input.detail) : null;
    if (detailRange) {
      const detail = capDetailSheets(shotId, chunkTimes(clamp(uniformFrameTimes(detailRange.startS, detailRange.endS, DETAIL_FPS)), MAX_TILES_PER_SHEET));
      if (detail.warning) warnings.push(detail.warning);
      chunks.push(...detail.chunks);
    }
    chunks.forEach((chunk, sheetIndex) => {
      sheetPlans.push({
        shotId,
        startS: window.startS,
        endS: window.endS,
        times: chunk,
        outPath: sheetPathFor(framesDir, shotId, sheetIndex),
        tmpPath: sheetPathFor(framesTmpDir, shotId, sheetIndex),
      });
    });
  }

  progress('label', windows.length, 0, `Rendering ${sheetPlans.length} contact sheet(s)`);
  const fontPath = resolveSheetFont();
  const tileSize = tileSizeFor(probe.width, probe.height);
  const sheetsLeftByShot = new Map<string, number>();
  for (const plan of sheetPlans) sheetsLeftByShot.set(plan.shotId, (sheetsLeftByShot.get(plan.shotId) ?? 0) + 1);
  let shotsDone = 0;
  const sheets = await renderSheetsAtomically(
    sheetPlans,
    { ffmpegPath: deps.ffmpegPath, videoPath: input.videoPath, fontPath, tileSize, framesDir, framesTmpDir },
    (plan, renderedSheets) => {
      const sheetsLeft = (sheetsLeftByShot.get(plan.shotId) ?? 1) - 1;
      sheetsLeftByShot.set(plan.shotId, sheetsLeft);
      if (sheetsLeft === 0) shotsDone += 1;
      progress('label', windows.length, shotsDone, `${renderedSheets}/${sheetPlans.length} contact sheet(s) rendered`);
    },
  );

  const sheetsByShot = new Map<string, SheetRef[]>();
  sheetPlans.forEach((plan, index) => {
    const list = sheetsByShot.get(plan.shotId) ?? [];
    list.push(sheets[index]);
    sheetsByShot.set(plan.shotId, list);
  });

  progress('emit', windows.length, windows.length, 'Writing labeling request');
  const signals: Record<string, ShotSignals> = {};
  const dialogueRecord: Record<string, ShotDialogue[]> = {};
  const shots: LabelingRequestShot[] = windows.map((window) => {
    const shotId = shotIdFor(window.index);
    const shotSignals = computeShotSignals(window, sceneRows, lumaRows, silences, audioRmsRows, probe.hasAudio);
    const shotDialogue = dialogueByShot.get(shotId) ?? [];
    signals[shotId] = shotSignals;
    dialogueRecord[shotId] = shotDialogue;
    return {
      shotId,
      startS: round3(window.startS),
      endS: round3(window.endS),
      startTimecode: formatTimecode(window.startS),
      endTimecode: formatTimecode(window.endS),
      sheets: sheetsByShot.get(shotId) ?? [],
      signals: shotSignals,
      cameraMotionMeasured: camera[shotId],
      dialogue: shotDialogue,
    };
  });

  const request: LabelingRequest = {
    version: 1,
    instructions: AGENT_LABELING_INSTRUCTIONS,
    schemaPath: AGENT_LABEL_SCHEMA_PATH,
    labelsDir,
    batchSize: input.batchSize,
    segmentationMode: segmented.segmentation,
    dialogueSource: dialogue.source,
    batches: batchShotIds(shots.map((shot) => shot.shotId), input.batchSize),
    shots,
  };
  const state: PrepareState = {
    version: 1,
    videoPath: input.videoPath,
    sourceUrl: input.sourceUrl ?? null,
    videoSha256,
    probe,
    segmentation: segmented.segmentation,
    windows,
    signals,
    camera,
    cameraMotionBinary,
    dialogue: dialogueRecord,
    dialogueSource: dialogue.source,
    options: requestedOptions,
    warnings,
    createdAt: new Date().toISOString(),
  };
  writeJsonFile(statePath, state);
  writeJsonFile(requestPath, request);

  return {
    dir,
    requestPath,
    shotCount: shots.length,
    batchCount: request.batches.length,
    sheetCount: sheets.length,
    dialogueCues: countDialogueCues(dialogueRecord),
    warnings,
  };
};

export interface MergeAgentLabelsOptions {
  /** Craft taxonomy dir; without it merge skips technique matching. */
  craftDir?: string | null;
  keepFrames: boolean;
  exports: Array<'action-shots' | 'prompt-blocks'>;
}

export interface MergeAgentLabelsDeps {
  onProgress?: (progress: AnalysisProgress) => void;
}

export interface AgentMergeResult extends AnalysisResult {
  /** Rejected batches, shots and beats; merge still succeeds and reports them. */
  labelErrors: string[];
  /** Non-fatal notes (a later batch overriding an earlier label); they do not make the run partial. */
  labelWarnings: string[];
  timelinePaths: string[];
}

export interface LabelingStatus {
  shotCount: number;
  labeledShots: number;
  pendingBatches: string[];
  /** Batches whose file is valid but leaves some of their shots unlabeled; they still need work. */
  incompleteBatches: Array<{ batchId: string; missingShotIds: string[] }>;
  invalidBatches: Array<{ batchId: string; errors: string[] }>;
  /** JSON files in labels/ that are not labels/<batchId>.json; merge ignores them. */
  unexpectedFiles: string[];
}

type LabelBatchRead = { ok: true; batch: AgentLabelBatch } | { ok: false; errors: string[] };

const statMtimeMs = (filePath: string): number | null => {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
};

/** A missing batch file is absent (null); unreadable, corrupt and schema-invalid ones carry named errors. */
const readLabelBatchFile = (filePath: string): LabelBatchRead | null => {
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

/**
 * Craft taxonomy anchors are whole words ("close-up", "tracking"), so the short label
 * codes are expanded before the matcher compares them. Codes that are already words
 * (`pan`, `static`, `low`, `dutch`, …) stay as they are.
 */
const CRAFT_TERM_BY_LABEL_CODE: Record<string, string> = {
  ecu: 'extreme close-up',
  cu: 'close-up',
  mcu: 'medium close-up',
  ms: 'medium shot',
  fs: 'full shot',
  ws: 'wide shot',
  ews: 'extreme wide shot',
  topdown: 'top-down',
  eye: 'eye-level',
  ots: 'over-the-shoulder',
  pov: 'pov',
  track: 'tracking',
  whip: 'whip pan',
  push: 'push-in',
  pull: 'pull-out',
};

const craftTermFor = (code: string | null | undefined): string | undefined =>
  code ? CRAFT_TERM_BY_LABEL_CODE[code] ?? code : undefined;

/** The subset of an agent label the taxonomy matcher and the production plan text read. */
const toSemanticLabels = (label: AgentShotLabel): ShotSemanticLabels => {
  const subjectKind = (label.characters ?? []).map((character) => character.ref.trim()).filter(Boolean).join(', ');
  const candidate: ShotSemanticLabels = {
    shotSize: craftTermFor(label.shotSize),
    angle: craftTermFor(label.angle),
    cameraMotion: craftTermFor(label.cameraMotion),
    cameraAxis: label.cameraAxis ?? undefined,
    lightingType: label.lightingType ?? undefined,
    palette: label.palette ?? undefined,
    composition: label.composition ?? undefined,
    subjectKind: subjectKind || undefined,
    narrativeFunctionGuess: label.narrativeFunction ?? undefined,
    transitionGuess: label.transitionIn ?? undefined,
    actionPhaseSummary: label.directionNotes ?? undefined,
    confidence: typeof label.confidence === 'number' && Number.isFinite(label.confidence) ? label.confidence : undefined,
  };
  return Object.fromEntries(Object.entries(candidate).filter(([, value]) => value !== undefined)) as ShotSemanticLabels;
};

const FALLBACK_SCENE_RATIONALE = 'fallback: no agent scene proposal';

/** Timeline input with the final scene ids; shots the agent left out get a synthesized SC-U scene. */
const buildTimelineExportData = (
  state: PrepareState,
  observations: ShotObservation[],
  labels: Map<string, AgentShotLabel>,
  proposals: AgentSceneProposal[],
): TimelineExportData => {
  const assignment = assignAgentScenes(observations, proposals);
  const shots: TimelineShot[] = observations.map((observation) => ({
    shotId: observation.shotId,
    sceneId: assignment.sceneIdByShot.get(observation.shotId) ?? observation.sceneId,
    startS: observation.startS,
    endS: observation.endS,
    label: labels.get(observation.shotId) ?? null,
    dialogue: state.dialogue?.[observation.shotId] ?? [],
    camera: state.camera?.[observation.shotId] ?? null,
  }));
  const scenes: AgentSceneProposal[] = [];
  for (const sceneId of new Set(shots.map((shot) => shot.sceneId))) {
    const shotIds = shots.filter((shot) => shot.sceneId === sceneId).map((shot) => shot.shotId);
    const proposal = assignment.proposalBySceneId.get(sceneId);
    scenes.push(proposal ? { ...proposal, shotIds } : { sceneId, shotIds, rationale: FALLBACK_SCENE_RATIONALE });
  }
  return { shots, scenes, segmentation: state.segmentation, videoName: path.basename(state.videoPath), dialogueSource: state.dialogueSource };
};

/**
 * Merges the agent's label batches into the measured prepare state and writes the
 * structured report. Invalid batches, unknown shot ids and out-of-range beats are
 * reported in `labelErrors` instead of failing the run.
 */
export const mergeAgentLabels = async (
  dir: string,
  opts: MergeAgentLabelsOptions,
  deps: MergeAgentLabelsDeps = {},
): Promise<AgentMergeResult> => {
  const startedAt = new Date().toISOString();
  const resolved = path.resolve(dir);
  const state = readJsonFile<PrepareState>(path.join(resolved, PREPARE_STATE_FILE));
  if (!state) throw new Error(`${resolved} has no ${PREPARE_STATE_FILE}; run analyze prepare on the source video first.`);
  const request = readJsonFile<LabelingRequest>(path.join(resolved, LABELING_REQUEST_FILE));
  if (!request) throw new Error(`${resolved} has no ${LABELING_REQUEST_FILE}; run analyze prepare on the source video first.`);
  const labelsDir = path.join(resolved, LABELS_DIR);
  const windowByShotId = new Map(state.windows.map((window) => [shotIdFor(window.index), window]));

  const labelErrors: string[] = [];
  const labelWarnings: string[] = [];
  const labels = new Map<string, AgentShotLabel>();
  const batchByShotId = new Map<string, string>();
  const scenes: AgentSceneProposal[] = [];
  const sceneIdByShotId = new Map<string, string>();
  const labeledBy = new Map<string, { agent: string; model: string }>();

  const labelFiles = listLabelFiles(labelsDir, request.batches.map((batch) => batch.batchId));
  for (const name of labelFiles.unexpected) {
    labelWarnings.push(`${LABELS_DIR}/${name} is not a batch file of this prepare run (expected ${LABELS_DIR}/<batchId>.json); it was ignored.`);
  }
  const progress = (stage: AnalysisProgress['stage'], shotsDone: number, message: string): void => {
    deps.onProgress?.({ stage, shotsTotal: state.windows.length, shotsDone, status: 'running', message });
  };
  progress('label', 0, `Reading ${labelFiles.byBatch.size} label batch file(s)`);
  const preparedAtMs = Date.parse(state.createdAt);
  // Sorted by name: B001 before B002, so a later batch wins a repeated shot.
  for (const [batchName, filePath] of labelFiles.byBatch) {
    // prepare never deletes labels/, so a file older than the current prepare run may describe other shots.
    const writtenAtMs = statMtimeMs(filePath);
    if (Number.isFinite(preparedAtMs) && writtenAtMs !== null && writtenAtMs < preparedAtMs) {
      labelWarnings.push(`${batchName}: ${LABELS_DIR}/${path.basename(filePath)} is older than this prepare run (${state.createdAt}); it may label the shots of an earlier run.`);
    }
    const read = readLabelBatchFile(filePath);
    if (!read || !read.ok) {
      labelErrors.push(...(read?.errors ?? []));
      continue;
    }
    const batch = read.batch;
    labeledBy.set(`${batch.labeledBy.agent}/${batch.labeledBy.model}`, batch.labeledBy);
    for (const label of batch.shots) {
      const window = windowByShotId.get(label.shotId);
      if (!window) {
        labelErrors.push(`${batchName}: ${label.shotId} is not a shot of this prepare run; the label was ignored.`);
        continue;
      }
      const previousBatch = batchByShotId.get(label.shotId);
      if (previousBatch) labelWarnings.push(`${batchName}: ${label.shotId} was already labeled in ${previousBatch}; the later label wins.`);
      const beats = (label.beats ?? []).filter((beat) => {
        const inRange = beat.t >= window.startS - BEAT_RANGE_TOLERANCE_S && beat.t <= window.endS + BEAT_RANGE_TOLERANCE_S;
        if (!inRange) labelErrors.push(`${batchName}: ${label.shotId} beat t=${beat.t} is outside ${round3(window.startS)}–${round3(window.endS)} s; the beat was dropped.`);
        return inRange;
      });
      labels.set(label.shotId, label.beats ? { ...label, beats } : label);
      batchByShotId.set(label.shotId, batchName);
    }
    for (const proposal of batch.scenes ?? []) {
      if (!ANALYSIS_ID_PATTERN.test(proposal.sceneId)) {
        labelErrors.push(`${batchName}: scene id ${proposal.sceneId} is not a usable analysis id; the proposal was ignored.`);
        continue;
      }
      const freshShotIds: string[] = [];
      for (const shotId of proposal.shotIds) {
        if (!windowByShotId.has(shotId)) {
          labelErrors.push(`${batchName}: scene ${proposal.sceneId} references ${shotId}, which is not a shot of this prepare run; it was ignored.`);
          continue;
        }
        const assignedSceneId = sceneIdByShotId.get(shotId);
        if (assignedSceneId) {
          labelErrors.push(`${batchName}: ${shotId} already belongs to scene ${assignedSceneId}; its duplicate in ${proposal.sceneId} was ignored.`);
          continue;
        }
        sceneIdByShotId.set(shotId, proposal.sceneId);
        freshShotIds.push(shotId);
      }
      if (freshShotIds.length > 0) scenes.push({ ...proposal, shotIds: freshShotIds });
    }
  }

  const videoName = path.basename(state.videoPath);
  const observations: ShotObservation[] = state.windows.map((window) => {
    const shotId = shotIdFor(window.index);
    const signals = state.signals[shotId];
    if (!signals) throw new Error(`${PREPARE_STATE_FILE} has no signals for ${shotId}; re-run analyze prepare with force.`);
    const label = labels.get(shotId) ?? null;
    return {
      videoPath: state.videoPath,
      videoName,
      shotId,
      sceneId: '',
      index: window.index,
      startS: window.startS,
      endS: window.endS,
      durationS: Math.max(0, window.endS - window.startS),
      startTimecode: formatTimecode(window.startS),
      endTimecode: formatTimecode(window.endS),
      cutType: window.cutType,
      outgoingBoundaryCandidate: window.outgoingBoundaryCandidate ? {
        timeSeconds: window.outgoingBoundaryCandidate.ptsS,
        score: window.outgoingBoundaryCandidate.score,
        method: window.outgoingBoundaryCandidate.method,
        verification: 'estimated',
      } : null,
      signals,
      labels: label ? toSemanticLabels(label) : {},
      visionOutcome: label ? 'labeled' : 'not-requested',
      frameRequestAttempted: false,
      frameRequestResponseReceived: false,
      frameRequestDestination: null,
      matchedTechniqueIds: [],
      matchedEvidence: [],
      unmatchedAnchors: [],
      analysisStatus: label ? 'labeled' : 'signal-only',
    };
  });

  const taxonomyRows: CraftTaxonomyRow[] = opts.craftDir ? loadCraftTaxonomy(opts.craftDir).rows : [];
  for (const observation of observations) {
    if (taxonomyRows.length === 0) break;
    const outcome = matchTechniques(observation.cutType, observation.signals, observation.labels, taxonomyRows);
    observation.matchedTechniqueIds = outcome.matchedIds;
    observation.matchedEvidence = outcome.matchedEvidence;
    observation.unmatchedAnchors = outcome.unmatchedAnchors;
  }

  const labeledShots = observations.filter((observation) => observation.analysisStatus === 'labeled').length;
  const signalOnlyShots = observations.length - labeledShots;
  const visionSummary = {
    attemptedModelCalls: 0,
    modelCallLimit: 0,
    labeledShots,
    signalOnlyShots,
    partialReasons: [
      ...(signalOnlyShots > 0 ? ['unlabeled-shots'] : []),
      ...(labelErrors.length > 0 ? ['label-errors'] : []),
    ],
    frameRequestAttempted: false,
    frameRequestResponseReceived: false,
    externalFrameRequestAttempted: false,
    localServerFrameRequestAttempted: false,
    // Flucto transmits nothing here; where the calling agent's own model runs is not observable.
    externalOnwardTransmission: null,
  };

  // The timeline files are written first so the manifest can list them as artifacts.
  progress('emit', observations.length, 'Writing the timeline exports');
  const timelinePaths = writeTimelineExports(resolved, buildTimelineExportData(state, observations, labels, scenes), opts.exports);

  progress('emit', observations.length, 'Writing the analysis report');
  const structured = await writeStructuredAnalysisReport({
    // Report-only request: merge reuses prepare's measurements, so budget and vision settings are unused.
    request: {
      videoPath: state.videoPath,
      ...(state.sourceUrl ? { sourceUrl: state.sourceUrl } : {}),
      craftDir: opts.craftDir ?? '',
      outputDir: resolved,
      budget: { maxFramesPerShot: 0, maxApiCalls: 0 },
      vision: { enabled: false, provider: null },
      sceneThreshold: 0,
    },
    probe: state.probe,
    observations,
    taxonomyRows,
    segmentationMode: state.segmentation,
    startedAt,
    visionSummary,
    // The hash recorded by prepare: the source may have moved or changed since, and rehashing a multi-GB file is wasted work.
    sourceSha256: state.videoSha256,
    additionalArtifacts: timelinePaths,
    agent: {
      labels,
      scenes,
      dialogue: state.dialogue ?? {},
      camera: state.camera ?? {},
      dialogueSource: state.dialogueSource,
      labeledBy: Array.from(labeledBy.values()),
    },
  });

  if (!opts.keepFrames) fs.rmSync(path.join(resolved, FRAMES_DIR), { recursive: true, force: true });

  return {
    success: true,
    videoPath: state.videoPath,
    outputDir: resolved,
    // Agent mode writes no legacy CSVs; only the files merge actually produced are reported.
    shotlogPath: null,
    techniquesPath: null,
    analysisJsonPath: structured.analysisJsonPath,
    manifestPath: structured.manifestPath,
    toolRecommendationsPath: structured.toolRecommendationsPath,
    shotCount: observations.length,
    rowsIncomplete: signalOnlyShots > 0 || labelErrors.length > 0 || state.segmentation.mode !== 'full',
    segmentationMode: state.segmentation,
    labeledShots,
    signalOnlyShots,
    unknownShots: 0,
    budgetExceeded: false,
    visionSummary,
    matchedTechniqueCount: new Set(observations.flatMap((observation) => observation.matchedTechniqueIds)).size,
    labelErrors,
    labelWarnings,
    timelinePaths,
  };
};

/** Labeling progress of a prepared dir: which batches the agent still has to write or finish. */
export const labelingStatus = (dir: string): LabelingStatus => {
  const resolved = path.resolve(dir);
  const labelsDir = path.join(resolved, LABELS_DIR);
  const request = readJsonFile<LabelingRequest>(path.join(resolved, LABELING_REQUEST_FILE));
  if (!request) throw new Error(`${resolved} has no ${LABELING_REQUEST_FILE}; run analyze prepare on the source video first.`);
  const shotIds = new Set(request.shots.map((shot) => shot.shotId));
  const labeledShotIds = new Set<string>();
  const pendingBatches: string[] = [];
  const invalidBatches: LabelingStatus['invalidBatches'] = [];
  const validBatches: Array<{ batchId: string; shotIds: string[] }> = [];
  const labelFiles = listLabelFiles(labelsDir, request.batches.map((batch) => batch.batchId));
  for (const batch of request.batches) {
    const filePath = labelFiles.byBatch.get(batch.batchId);
    const read = filePath ? readLabelBatchFile(filePath) : null;
    if (!read) {
      pendingBatches.push(batch.batchId);
      continue;
    }
    if (!read.ok) {
      invalidBatches.push({ batchId: batch.batchId, errors: read.errors });
      continue;
    }
    validBatches.push(batch);
    for (const label of read.batch.shots) if (shotIds.has(label.shotId)) labeledShotIds.add(label.shotId);
  }
  // A shot another valid batch file labeled still counts as done, as it does in merge.
  const incompleteBatches = validBatches
    .map((batch) => ({ batchId: batch.batchId, missingShotIds: batch.shotIds.filter((shotId) => !labeledShotIds.has(shotId)) }))
    .filter((batch) => batch.missingShotIds.length > 0);
  return {
    shotCount: request.shots.length,
    labeledShots: labeledShotIds.size,
    pendingBatches,
    incompleteBatches,
    invalidBatches,
    unexpectedFiles: labelFiles.unexpected,
  };
};
