/**
 * The viewer model `analyze merge` writes to timeline.json, plus the pure helpers the
 * timeline viewer uses on it. No Node imports: the renderer and the main process share this file.
 */

import type { AgentBeat, AgentShotLabel, CameraMotionMeasure, LabelingRequest, ShotDialogue } from './agentLabelTypes.js';
import type { SegmentationMode } from './analysisTypes.js';

export const TIMELINE_JSON_FILE = 'timeline.json';
export const TIMELINE_EVIDENCE = { labels: 'INFERRED', dialogue: 'SOURCE_CONFIRMED', cameraMotion: 'OBSERVED' } as const;

/** Narrowest bar width (percent) a cut gets, so a one-frame cut stays clickable. */

export interface TimelineBeat extends AgentBeat {
  /** Seconds from the start of the shot. */
  tRel: number;
}

export type TimelineShotLabel = Omit<AgentShotLabel, 'beats'> & { beats?: TimelineBeat[] };

export interface TimelineScene {
  sceneId: string;
  startS: number;
  endS: number;
  shotIds: string[];
  location: string | null;
  summary: string | null;
  rationale: string | null;
  /** True when no agent scene proposal covered these shots and merge synthesized the scene. */
  fallback: boolean;
}

export interface TimelineShot {
  shotId: string;
  sceneId: string;
  startS: number;
  endS: number;
  /** null for a shot the agent did not label; only beats merge accepted are present. */
  label: TimelineShotLabel | null;
  dialogue: ShotDialogue[];
  camera: CameraMotionMeasure | null;
}

export interface TimelineModel {
  version: 1;
  source: { videoPath: string; videoName: string; durationS: number; sourceUrl: string | null };
  segmentationMode: SegmentationMode;
  dialogueSource: LabelingRequest['dialogueSource'];
  labeledBy: Array<{ agent: string; model: string }>;
  evidence: typeof TIMELINE_EVIDENCE;
  scenes: TimelineScene[];
  shots: TimelineShot[];
}

export type ParseTimelineResult = { ok: true; model: TimelineModel } | { ok: false; errors: string[] };

/** What `load-timeline-job` returns: the model plus the one `flucto-media://` URL the viewer may play. */
export interface TimelineJobResult {
  model: TimelineModel;
  videoUrl: string | null;
  videoMissing: boolean;
}

export interface BarItem {
  id: string;
  startS: number;
  endS: number;
}

export interface BarSegment {
  id: string;
  leftPct: number;
  widthPct: number;
}

export interface BeatMarker {
  shotId: string;
  t: number;
  tRel: number;
  role: AgentBeat['role'];
  event: string;
  leftPct: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isNullableString = (value: unknown): boolean => value === null || isString(value);
const isOptionalString = (value: unknown): boolean => value === undefined || isNullableString(value);
const isOptionalStringArray = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.every(isString));

/** A zero-length cut is allowed: a scene candidate at the very end of the video produces one. */
const checkRange = (owner: Record<string, unknown>, label: string, errors: string[]): void => {
  const startOk = isFiniteNumber(owner.startS);
  const endOk = isFiniteNumber(owner.endS);
  if (!startOk) errors.push(`${label}: startS must be a finite number.`);
  if (!endOk) errors.push(`${label}: endS must be a finite number.`);
  if (startOk && endOk && (owner.startS as number) > (owner.endS as number)) errors.push(`${label}: startS must not be greater than endS.`);
};

/** Every scalar label field the detail panel prints as text. */
const LABEL_TEXT_FIELDS = [
  'shotId', 'shotSize', 'angle', 'composition', 'cameraMotion', 'cameraAxis', 'lensFeel', 'transitionIn',
  'lightingType', 'lightDirection', 'palette', 'contrast', 'location', 'environment', 'timeOfDay',
  'background', 'directionNotes', 'narrativeFunction', 'screenDirection', 'zone', 'segment', 'threatInFrame', 'beatRole',
] as const;
const LABEL_LIST_FIELDS = ['technique', 'props', 'unseen'] as const;
const CHARACTER_TEXT_FIELDS = ['ref', 'role', 'expression', 'pose', 'gazeDirection', 'action'] as const;

const checkCharacters = (characters: unknown, owner: string, errors: string[]): void => {
  if (characters === undefined) return;
  if (!Array.isArray(characters)) {
    errors.push(`${owner}: label characters must be an array.`);
    return;
  }
  characters.forEach((character, index) => {
    if (!isRecord(character)) {
      errors.push(`${owner}: label characters ${index} must be an object.`);
      return;
    }
    const textOk = CHARACTER_TEXT_FIELDS.every((field) => isOptionalString(character[field]));
    const speakerOk = character.speakerGuess === undefined || character.speakerGuess === null || typeof character.speakerGuess === 'boolean';
    if (!textOk || !speakerOk) errors.push(`${owner}: label characters ${index} needs string or null fields.`);
  });
};

/** Checks every label field the viewer renders, so a hand-edited file cannot crash the panel mid-render. */
const checkLabel = (label: unknown, owner: string, errors: string[]): void => {
  if (label === null) return;
  if (!isRecord(label)) {
    errors.push(`${owner}: label must be an object or null.`);
    return;
  }
  for (const field of LABEL_TEXT_FIELDS) {
    if (!isOptionalString(label[field])) errors.push(`${owner}: label ${field} must be a string or null.`);
  }
  for (const field of LABEL_LIST_FIELDS) {
    if (!isOptionalStringArray(label[field])) errors.push(`${owner}: label ${field} must be an array of strings.`);
  }
  if (!(label.lineup === undefined || label.lineup === null || typeof label.lineup === 'boolean')) {
    errors.push(`${owner}: label lineup must be a boolean or null.`);
  }
  if (!(label.confidence === undefined || label.confidence === null || (isFiniteNumber(label.confidence) && label.confidence >= 0 && label.confidence <= 1))) {
    errors.push(`${owner}: label confidence must be a number between 0 and 1, or null.`);
  }
  if (label.splitAt !== undefined && (!Array.isArray(label.splitAt) || !label.splitAt.every(isFiniteNumber))) {
    errors.push(`${owner}: label splitAt must be an array of finite numbers.`);
  }
  checkCharacters(label.characters, owner, errors);
  if (label.beats === undefined) return;
  if (!Array.isArray(label.beats)) {
    errors.push(`${owner}: label beats must be an array.`);
    return;
  }
  label.beats.forEach((beat, index) => {
    if (!isRecord(beat) || !isFiniteNumber(beat.t) || !isFiniteNumber(beat.tRel) || !isString(beat.event) || !isString(beat.role)) {
      errors.push(`${owner}: beat ${index} needs finite t and tRel plus string event and role.`);
    }
  });
};

const checkDialogue = (dialogue: unknown, owner: string, errors: string[]): void => {
  if (!Array.isArray(dialogue)) {
    errors.push(`${owner}: dialogue must be an array.`);
    return;
  }
  dialogue.forEach((cue, index) => {
    if (!isRecord(cue) || !isFiniteNumber(cue.startS) || !isFiniteNumber(cue.endS) || !isString(cue.text) || typeof cue.spansCut !== 'boolean') {
      errors.push(`${owner}: dialogue cue ${index} needs finite startS and endS, string text and boolean spansCut.`);
    }
  });
};

const checkCamera = (camera: unknown, owner: string, errors: string[]): void => {
  if (camera === null) return;
  if (!isRecord(camera) || !isFiniteNumber(camera.panPxPerS) || !isFiniteNumber(camera.tiltPxPerS) || !(camera.zoomTrend === null || isFiniteNumber(camera.zoomTrend))) {
    errors.push(`${owner}: camera must be null or have finite panPxPerS and tiltPxPerS and a finite or null zoomTrend.`);
  }
};

/** Validates a parsed timeline.json. Every problem found is listed; the model is returned only when there are none. */
export const parseTimelineJson = (value: unknown): ParseTimelineResult => {
  if (!isRecord(value)) return { ok: false, errors: ['timeline.json must be a JSON object.'] };
  const errors: string[] = [];
  if (value.version !== 1) errors.push(`version must be 1 (got ${JSON.stringify(value.version)}).`);

  const source = value.source;
  if (!isRecord(source)) {
    errors.push('source must be an object.');
  } else {
    if (!isString(source.videoPath)) errors.push('source.videoPath must be a string.');
    if (!isString(source.videoName)) errors.push('source.videoName must be a string.');
    if (!isFiniteNumber(source.durationS) || source.durationS < 0) errors.push('source.durationS must be a finite number of at least 0.');
    if (!isNullableString(source.sourceUrl)) errors.push('source.sourceUrl must be a string or null.');
  }
  const segmentation = value.segmentationMode;
  if (!isRecord(segmentation) || (segmentation.mode !== 'full' && segmentation.mode !== 'sampled') || !isNullableString(segmentation.reason)) {
    errors.push('segmentationMode must be { mode: "full" | "sampled", reason: string | null }.');
  }
  const dialogueSource = value.dialogueSource;
  if (!isRecord(dialogueSource) || !['subs-file', 'platform-captions', 'none'].includes(dialogueSource.kind as string)) {
    errors.push('dialogueSource.kind must be subs-file, platform-captions or none.');
  }
  if (!Array.isArray(value.labeledBy) || !value.labeledBy.every((entry) => isRecord(entry) && isString(entry.agent) && isString(entry.model))) {
    errors.push('labeledBy must be an array of { agent, model } strings.');
  }
  const evidence = value.evidence;
  if (!isRecord(evidence) || evidence.labels !== TIMELINE_EVIDENCE.labels || evidence.dialogue !== TIMELINE_EVIDENCE.dialogue || evidence.cameraMotion !== TIMELINE_EVIDENCE.cameraMotion) {
    errors.push('evidence must be { labels: "INFERRED", dialogue: "SOURCE_CONFIRMED", cameraMotion: "OBSERVED" }.');
  }

  const sceneIds = new Set<string>();
  const shotIds = new Set<string>();
  const scenes = Array.isArray(value.scenes) ? value.scenes : null;
  const shots = Array.isArray(value.shots) ? value.shots : null;
  if (!scenes) errors.push('scenes must be an array.');
  if (!shots) errors.push('shots must be an array.');

  const shotRanges = new Map<string, { startS: number; endS: number }>();
  const shotRecords: Record<string, unknown>[] = [];
  for (const [index, shot] of (shots ?? []).entries()) {
    if (!isRecord(shot) || !isString(shot.shotId) || !isString(shot.sceneId)) {
      errors.push(`shots[${index}] must be an object with string shotId and sceneId.`);
      continue;
    }
    const owner = shot.shotId;
    if (shotIds.has(owner)) errors.push(`${owner}: duplicate shotId.`);
    shotIds.add(owner);
    checkRange(shot, owner, errors);
    checkLabel(shot.label, owner, errors);
    checkDialogue(shot.dialogue, owner, errors);
    checkCamera(shot.camera, owner, errors);
    if (isFiniteNumber(shot.startS) && isFiniteNumber(shot.endS)) shotRanges.set(owner, { startS: shot.startS, endS: shot.endS });
    shotRecords.push(shot);
  }
  shotRecords.forEach((shot, index) => {
    const previous = shotRecords[index - 1];
    if (previous && isFiniteNumber(shot.startS) && isFiniteNumber(previous.startS) && shot.startS < previous.startS) {
      errors.push(`${shot.shotId as string}: shots must be in time order (starts before ${previous.shotId as string}).`);
    }
  });

  for (const [index, scene] of (scenes ?? []).entries()) {
    if (!isRecord(scene) || !isString(scene.sceneId) || !Array.isArray(scene.shotIds) || !scene.shotIds.every(isString)) {
      errors.push(`scenes[${index}] must be an object with a string sceneId and a string shotIds array.`);
      continue;
    }
    const owner = scene.sceneId;
    if (sceneIds.has(owner)) errors.push(`${owner}: duplicate sceneId.`);
    sceneIds.add(owner);
    checkRange(scene, owner, errors);
    if (!isNullableString(scene.location) || !isNullableString(scene.summary) || !isNullableString(scene.rationale)) errors.push(`${owner}: location, summary and rationale must be strings or null.`);
    if (typeof scene.fallback !== 'boolean') errors.push(`${owner}: fallback must be a boolean.`);
    for (const shotId of scene.shotIds as string[]) {
      if (!shotIds.has(shotId)) errors.push(`${owner}: shotIds names ${shotId}, which is not a shot.`);
      const range = shotRanges.get(shotId);
      if (range && isFiniteNumber(scene.startS) && isFiniteNumber(scene.endS) && (scene.startS > range.startS || scene.endS < range.endS)) {
        errors.push(`${owner}: startS and endS must span shot ${shotId} (${range.startS}–${range.endS}).`);
      }
    }
  }
  for (const shot of shotRecords) {
    if (!sceneIds.has(shot.sceneId as string)) errors.push(`${shot.shotId as string}: sceneId ${shot.sceneId as string} is not a scene.`);
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, model: value as unknown as TimelineModel };
};

/**
 * The shot playing at time `t`: ranges are half-open [start, end); before the first shot the first one.
 * In a gap between shots, and past the end, the last shot that has already started.
 */
export const shotAt = (model: TimelineModel, t: number): TimelineShot | null => {
  const { shots } = model;
  if (shots.length === 0) return null;
  if (!(t >= shots[0].startS)) return shots[0];
  const playing = shots.find((shot) => t >= shot.startS && t < shot.endS);
  if (playing) return playing;
  let started = shots[0];
  for (const shot of shots) {
    if (shot.startS <= t) started = shot;
  }
  return started;
};

/** The neighbouring shot, clamped at both ends; null when `shotId` is not in the model. */
export const adjacentShot = (model: TimelineModel, shotId: string, delta: -1 | 1): TimelineShot | null => {
  const index = model.shots.findIndex((shot) => shot.shotId === shotId);
  if (index < 0) return null;
  return model.shots[Math.min(model.shots.length - 1, Math.max(0, index + delta))];
};

const clampPct = (value: number): number => Math.min(100, Math.max(0, value));

/**
 * Bar geometry in percent of the duration, at the true time position: left = start / duration,
 * width = length / duration, both clamped to the track. There is no minimum width here, so the
 * bars stay aligned with the playhead and the beat markers; the viewer widens very short bars
 * visually with CSS.
 */
export const barSegments = (items: BarItem[], durationS: number): BarSegment[] => {
  if (!(durationS > 0) || !Number.isFinite(durationS)) return items.map((item) => ({ id: item.id, leftPct: 0, widthPct: 0 }));
  return items.map((item) => {
    const leftPct = clampPct((item.startS / durationS) * 100);
    const rightPct = clampPct((item.endS / durationS) * 100);
    return { id: item.id, leftPct, widthPct: Math.max(0, rightPct - leftPct) };
  });
};

/** Every accepted beat of every shot as one time-ordered list with its position on the timeline bar. */
export const beatMarkers = (model: TimelineModel): BeatMarker[] => {
  const { durationS } = model.source;
  return model.shots
    .flatMap((shot) => (shot.label?.beats ?? []).map((beat) => ({
      shotId: shot.shotId,
      t: beat.t,
      tRel: beat.tRel,
      role: beat.role,
      event: beat.event,
      leftPct: durationS > 0 ? clampPct((beat.t / durationS) * 100) : 0,
    })))
    .sort((a, b) => a.t - b.t);
};

export interface BeatLabelInput {
  leftPct: number;
  label: string;
}

export interface BeatLabelPlacement {
  /** Row the label is drawn on; alternates so close markers do not share a line. */
  lane: 0 | 1;
  /** False only when the label would collide in both lanes; the marker keeps its aria-label and title. */
  showLabel: boolean;
  startPct: number;
  endPct: number;
  /** Where the label is centred: the marker position, moved inward at the track edges. */
  centerPct: number;
}

const LABEL_BASE_WIDTH_PCT = 2.2;
const LABEL_CHAR_WIDTH_PCT = 0.45;

/**
 * Stagger beat labels on two lines. Each label is placed in the first lane where it clears the previous
 * label of that lane by minGapPct; the markers themselves are not moved. Results follow the input order.
 */
export const layoutBeatLabels = (markers: BeatLabelInput[], minGapPct: number): BeatLabelPlacement[] => {
  const spans = markers.map((marker) => {
    const width = Math.min(100, LABEL_BASE_WIDTH_PCT + LABEL_CHAR_WIDTH_PCT * [...marker.label].length);
    const startPct = Math.min(100 - width, Math.max(0, clampPct(marker.leftPct) - width / 2));
    return { startPct, endPct: startPct + width, centerPct: startPct + width / 2 };
  });
  const order = markers.map((_, index) => index).sort((a, b) => spans[a].startPct - spans[b].startPct || a - b);
  const laneEnd: [number, number] = [-Infinity, -Infinity];
  const lanes: Array<{ lane: 0 | 1; showLabel: boolean }> = markers.map(() => ({ lane: 0, showLabel: false }));
  for (const index of order) {
    const lane = ([0, 1] as const).find((candidate) => spans[index].startPct >= laneEnd[candidate] + minGapPct);
    if (lane === undefined) continue;
    laneEnd[lane] = spans[index].endPct;
    lanes[index] = { lane, showLabel: true };
  }
  return spans.map((span, index) => ({ ...lanes[index], ...span }));
};
