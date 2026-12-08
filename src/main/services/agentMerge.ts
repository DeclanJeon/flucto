/**
 * `analyze merge`: folds the agent's label batches into the measurements `analyze prepare`
 * left in the job dir and writes the structured report and timeline exports.
 *
 * Nothing under `labels/` is rewritten here; a rejected batch, shot or beat is reported
 * instead of failing the run.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { AgentSceneProposal, AgentShotLabel, LabelingRequest } from '../../shared/agentLabelTypes.js';
import type {
  AnalysisProgress,
  AnalysisResult,
  CraftTaxonomyRow,
  ShotObservation,
  ShotSemanticLabels,
  ShotSignals,
} from '../../shared/analysisTypes.js';
import { formatTimecode } from '../../shared/analysisTypes.js';
import { summarizeActionShots, type ActionLintSummary } from '../analysis/actionLintSummary.js';
import { computeContinuityDiff, type ContinuityDiffSummary } from '../analysis/continuityDiff.js';
import type { ShotWindow } from '../analysis/ffmpegSignals.js';
import {
  FRAMES_DIR,
  LABELING_REQUEST_FILE,
  LABELS_DIR,
  PREPARE_STATE_FILE,
  listLabelFiles,
  readJsonFile,
  readLabelBatchFile,
  type PrepareState,
} from './agentLabelFiles.js';
import { assignAgentScenes, writeStructuredAnalysisReport, type AgentSceneProposalFromBatch } from './analysisReport.js';
import { matchTechniques, shotIdFor } from './cinematicAnalysis.js';
import { loadCraftTaxonomy } from './craftTaxonomy.js';
import {
  buildActionShotRows,
  writeTimelineExports,
  writeTimelineJson,
  type TimelineExportKind,
  type TimelineJsonData,
  type TimelineShot,
} from './timelineExports.js';

/** A beat read off a tile timecode may land a frame outside the measured cut. */
const BEAT_RANGE_TOLERANCE_S = 0.05;
const SPLIT_EDGE_TOLERANCE_S = 0.05;
const EPSILON = 1e-6;

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export interface MergeAgentLabelsOptions {
  /** Craft taxonomy dir; without it merge skips technique matching. */
  craftDir?: string | null;
  keepFrames: boolean;
  exports: TimelineExportKind[];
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
  actionLintSummary?: ActionLintSummary | null;
  continuityDiff: ContinuityDiffSummary;
}

const statMtimeMs = (filePath: string): number | null => {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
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

/** Timeline input (exports and viewer file) with the final scene ids; shots the agent left out get a synthesized SC-U scene. */
const buildTimelineJsonData = (
  state: PrepareState,
  observations: ShotObservation[],
  labels: Map<string, AgentShotLabel>,
  proposals: AgentSceneProposal[],
  labeledBy: Array<{ agent: string; model: string }>,
  dialogueByShot: Record<string, ReturnType<typeof Array.prototype.slice>>,
  cameraByShot: Record<string, PrepareState['camera'][string]>,
): TimelineJsonData => {
  // Merge already applied the scene rule to these proposals; this only re-derives the ids.
  const assignment = assignAgentScenes(observations, proposals.map((proposal) => ({ batchId: null, proposal })));
  const shots: TimelineShot[] = observations.map((observation) => ({
    shotId: observation.shotId,
    sceneId: assignment.sceneIdByShot.get(observation.shotId) ?? observation.sceneId,
    startS: observation.startS,
    endS: observation.endS,
    label: labels.get(observation.shotId) ?? null,
    dialogue: dialogueByShot[observation.shotId] ?? [],
    camera: cameraByShot[observation.shotId] ?? null,
    signals: observation.signals,
  }));
  const scenes: AgentSceneProposal[] = [];
  const fallbackSceneIds = new Set<string>();
  for (const sceneId of new Set(shots.map((shot) => shot.sceneId))) {
    const shotIds = shots.filter((shot) => shot.sceneId === sceneId).map((shot) => shot.shotId);
    const proposal = assignment.proposalBySceneId.get(sceneId);
    if (!proposal) fallbackSceneIds.add(sceneId);
    scenes.push(proposal ? { ...proposal, shotIds } : { sceneId, shotIds, rationale: FALLBACK_SCENE_RATIONALE });
  }
  return {
    shots,
    scenes,
    segmentation: state.segmentation,
    videoName: path.basename(state.videoPath),
    dialogueSource: state.dialogueSource,
    source: { videoPath: state.videoPath, videoName: path.basename(state.videoPath), durationS: state.probe.durationS, sourceUrl: state.sourceUrl },
    labeledBy,
    fallbackSceneIds,
  };
};

const subShotIdFor = (parentId: string, subIndex: number): string =>
  subIndex < 26 ? `${parentId}${String.fromCharCode(97 + subIndex)}` : `${parentId}-${subIndex + 1}`;

const sliceSignalsForRange = (signals: ShotSignals, startS: number, endS: number, isLastSubShot: boolean): ShotSignals => {
  const subcutCandidatesS = (signals.subcutCandidatesS ?? []).filter((t) => t > startS + EPSILON && t < endS - EPSILON);
  const audioOnsetsS = (signals.audioOnsetsS ?? []).filter((t) => t >= startS - EPSILON && t <= endS + EPSILON);
  const tempoSegments = (signals.tempoSegments ?? [])
    .map((segment) => ({
      ...segment,
      startS: round3(Math.max(startS, segment.startS)),
      endS: round3(Math.min(endS, segment.endS)),
    }))
    .filter((segment) => segment.endS > segment.startS + EPSILON);
  const base: ShotSignals = { ...signals };
  delete base.subcutCandidatesS;
  delete base.audioOnsetsS;
  delete base.tempoSegments;
  delete base.outgoingTransition;
  return {
    ...base,
    ...(subcutCandidatesS.length > 0 ? { subcutCandidatesS } : {}),
    ...(audioOnsetsS.length > 0 ? { audioOnsetsS } : {}),
    ...(tempoSegments.length > 0 ? { tempoSegments } : {}),
    ...(isLastSubShot && signals.outgoingTransition ? { outgoingTransition: signals.outgoingTransition } : {}),
  };
};

const stripSplitAt = (label: AgentShotLabel): AgentShotLabel => {
  if (label.splitAt === undefined) return label;
  const copy: AgentShotLabel = { ...label };
  delete copy.splitAt;
  return copy;
};

interface ResolvedWindow {
  shotId: string;
  window: ShotWindow;
  signals: ShotSignals;
  label: AgentShotLabel | null;
  dialogue: PrepareState['dialogue'][string];
  camera: PrepareState['camera'][string];
}

const expandSplitWindows = (
  state: PrepareState,
  rawLabels: Map<string, AgentShotLabel>,
  splitsByShotId: Map<string, number[]>,
): { entries: ResolvedWindow[]; splitMap: Map<string, string[]> } => {
  const entries: ResolvedWindow[] = [];
  const splitMap = new Map<string, string[]>();

  for (const window of state.windows) {
    const parentId = shotIdFor(window.index);
    const parentSignals = state.signals[parentId];
    if (!parentSignals) throw new Error(`${PREPARE_STATE_FILE} has no signals for ${parentId}; re-run analyze prepare with force.`);
    const parentLabel = rawLabels.get(parentId) ?? null;
    const parentDialogue = state.dialogue?.[parentId] ?? [];
    const parentCamera = state.camera?.[parentId] ?? null;
    const splits = splitsByShotId.get(parentId) ?? [];

    if (splits.length === 0) {
      const cleanLabel = parentLabel ? stripSplitAt(parentLabel) : null;
      entries.push({
        shotId: parentId,
        window,
        signals: parentSignals,
        label: cleanLabel,
        dialogue: parentDialogue,
        camera: parentCamera,
      });
      continue;
    }

    const bounds = [window.startS, ...splits, window.endS];
    const subIds: string[] = [];
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const subId = subShotIdFor(parentId, i);
      const subStart = round3(bounds[i]);
      const subEnd = round3(bounds[i + 1]);
      const isFirst = i === 0;
      const isLast = i === bounds.length - 2;
      subIds.push(subId);

      let subLabel: AgentShotLabel | null = null;
      if (parentLabel) {
        const { beats, ...rest } = stripSplitAt(parentLabel);
        const subBeats = beats
          ? beats.filter((beat) => (isFirst || beat.t >= subStart - EPSILON) && (isLast || beat.t < subEnd - EPSILON))
          : undefined;
        subLabel = {
          ...rest,
          shotId: subId,
          ...(subBeats ? { beats: subBeats } : {}),
        };
      }

      const subDialogue = parentDialogue
        .filter((cue) => cue.startS < subEnd - EPSILON && cue.endS > subStart + EPSILON)
        .map((cue) => ({
          ...cue,
          spansCut: cue.startS < subStart - EPSILON || cue.endS > subEnd + EPSILON,
        }));

      entries.push({
        shotId: subId,
        window: {
          index: entries.length,
          startS: subStart,
          endS: subEnd,
          cutType: isLast ? window.cutType : 'ESTIMATED',
          outgoingBoundaryCandidate: isLast ? window.outgoingBoundaryCandidate : null,
        },
        signals: sliceSignalsForRange(parentSignals, subStart, subEnd, isLast),
        label: subLabel,
        dialogue: subDialogue,
        camera: parentCamera,
      });
    }
    splitMap.set(parentId, subIds);
  }

  return { entries, splitMap };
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
  const rawLabels = new Map<string, AgentShotLabel>();
  const splitsByShotId = new Map<string, number[]>();
  const batchByShotId = new Map<string, string>();
  const proposedScenes: AgentSceneProposalFromBatch[] = [];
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
      const validSplits: number[] = [];
      for (const rawSplit of [...(label.splitAt ?? [])].sort((a, b) => a - b)) {
        const split = round3(rawSplit);
        if (!Number.isFinite(split) || split <= window.startS + SPLIT_EDGE_TOLERANCE_S || split >= window.endS - SPLIT_EDGE_TOLERANCE_S) {
          labelErrors.push(`${batchName}: ${label.shotId} splitAt=${rawSplit} is outside (${round3(window.startS)}, ${round3(window.endS)}) s; the split was ignored.`);
          continue;
        }
        const prev = validSplits[validSplits.length - 1];
        if (prev !== undefined && split - prev < SPLIT_EDGE_TOLERANCE_S) continue;
        validSplits.push(split);
      }
      if (validSplits.length > 0) splitsByShotId.set(label.shotId, validSplits);
      else splitsByShotId.delete(label.shotId);

      rawLabels.set(label.shotId, label.beats ? { ...label, beats } : label);
      batchByShotId.set(label.shotId, batchName);
    }
    for (const proposal of batch.scenes ?? []) proposedScenes.push({ batchId: batchName, proposal });
  }

  const { entries, splitMap } = expandSplitWindows(state, rawLabels, splitsByShotId);
  const labels = new Map<string, AgentShotLabel>();
  const dialogueByShot: Record<string, PrepareState['dialogue'][string]> = {};
  const cameraByShot: Record<string, PrepareState['camera'][string]> = {};
  for (const entry of entries) {
    if (entry.label) labels.set(entry.shotId, entry.label);
    dialogueByShot[entry.shotId] = entry.dialogue;
    cameraByShot[entry.shotId] = entry.camera;
  }

  const expandedScenes: AgentSceneProposalFromBatch[] = proposedScenes.map(({ batchId, proposal }) => ({
    batchId,
    proposal: {
      ...proposal,
      shotIds: proposal.shotIds.flatMap((shotId) => splitMap.get(shotId) ?? [shotId]),
    },
  }));

  const videoName = path.basename(state.videoPath);
  const observations: ShotObservation[] = entries.map((entry, index) => {
    const { shotId, window, signals, label } = entry;
    return {
      videoPath: state.videoPath,
      videoName,
      shotId,
      sceneId: '',
      index,
      startS: window.startS,
      endS: window.endS,
      durationS: Math.max(0, window.endS - window.startS),
      startTimecode: formatTimecode(window.startS),
      endTimecode: formatTimecode(window.endS),
      cutType: window.cutType,
      outgoingBoundaryCandidate: window.outgoingBoundaryCandidate?.method === 'ffmpeg-lavfi-scene-score' ? {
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

  // One rule decides scene membership; the report and the timeline exports replay it on what it kept.
  const sceneAssignment = assignAgentScenes(observations, expandedScenes);
  labelErrors.push(...sceneAssignment.warnings);
  const scenes = sceneAssignment.accepted;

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
  const timelineData = buildTimelineJsonData(
    state,
    observations,
    labels,
    scenes,
    Array.from(labeledBy.values()),
    dialogueByShot,
    cameraByShot,
  );
  const continuityDiff = computeContinuityDiff(timelineData.shots);
  const hasActionSegment = timelineData.shots.some((shot) => shot.label?.segment === 'action' || shot.label?.segment === 'setpiece');
  const actionLintSummary = opts.exports.includes('action-shots') || hasActionSegment
    ? summarizeActionShots(buildActionShotRows(timelineData.shots))
    : null;
  timelineData.continuityDiff = continuityDiff;
  timelineData.actionLintSummary = actionLintSummary;
  const timelinePaths = [...writeTimelineExports(resolved, timelineData, opts.exports), writeTimelineJson(resolved, timelineData)];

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
      dialogue: dialogueByShot,
      camera: cameraByShot,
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
    actionLintSummary,
    continuityDiff,
  };
};
