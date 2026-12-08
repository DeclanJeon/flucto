/**
 * Timeline exports written by `analyze merge`: timeline.csv, beats.csv, dialogue.csv
 * and timeline.md always, action_shots.csv (DES-12 columns) and prompt_blocks.md on demand.
 * Every label here is an agent estimate; the files say so and carry no media.
 */

import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentBeat,
  AgentSceneProposal,
  AgentShotLabel,
  CameraMotionMeasure,
  LabelingRequest,
  ShotDialogue,
} from '../../shared/agentLabelTypes.js';
import { CAMERA_MOTIONS, SHOT_ANGLES, SHOT_BEAT_ROLES, SHOT_SIZES, THREAT_LEVELS } from '../../shared/agentLabelTypes.js';
import type { SegmentationMode, ShotSignals } from '../../shared/analysisTypes.js';
import { formatTimecode } from '../../shared/analysisTypes.js';
import {
  formatCauseChain,
  mapActionSegment,
  type ActionLintSummary,
  type ActionShotRow,
} from '../analysis/actionLintSummary.js';
import type { ContinuityDiffSummary, ContinuityTransitionDiff } from '../analysis/continuityDiff.js';
import {
  TIMELINE_EVIDENCE,
  TIMELINE_JSON_FILE,
  parseTimelineJson,
  type TimelineModel,
  type TimelineScene,
  type TimelineShotLabel,
  type TimelineShot as ViewerShot,
} from '../../shared/timelineModel.js';
import { writeCsvFile } from '../analysis/csvWriter.js';

/** Agent labels and platform captions are untrusted text; these CSVs are advertised for spreadsheets. */
const CSV_OPTIONS = { guardFormulas: true } as const;

export interface TimelineShot {
  shotId: string;
  sceneId: string;
  startS: number;
  endS: number;
  label: AgentShotLabel | null;
  dialogue: ShotDialogue[];
  camera: CameraMotionMeasure | null;
  signals?: ShotSignals;
}

export interface TimelineExportData {
  shots: TimelineShot[];
  scenes: AgentSceneProposal[];
  segmentation: SegmentationMode;
  /** Source file name shown in the timeline.md header. */
  videoName?: string;
  dialogueSource?: LabelingRequest['dialogueSource'];
  continuityDiff?: ContinuityDiffSummary;
  actionLintSummary?: ActionLintSummary | null;
}

/** What the viewer file needs beyond the CSV/markdown exports. */
export interface TimelineJsonData extends TimelineExportData {
  source: TimelineModel['source'];
  labeledBy: TimelineModel['labeledBy'];
  /** Scene ids merge synthesized because no agent proposal covered their shots. */
  fallbackSceneIds: ReadonlySet<string>;
}

export type TimelineExportKind = 'action-shots' | 'prompt-blocks' | 'vpr-draft';

export interface PromptBlock {
  startS: number;
  endS: number;
  shotIds: string[];
  camera: string;
  events: string[];
  result: string | null;
  dialogue: string[];
}

export const MAX_PROMPT_BLOCK_S = 3;
const UNKNOWN = 'UNKNOWN';
const EPSILON = 1e-6;
const ACTION_SHOT_COLUMNS = ['cut', 't_start', 't_end', 'segment', 'zone', 'screen_dir', 'shot_size', 'angle', 'camera_move', 'threat_in_frame', 'beat_role', 'cause_chain', 'lineup'];
/**
 * DES-12 `action_lint` accepts a narrower vocabulary than the label schema: it has no
 * `other` for sizes and angles and no `other`/`zoom` for moves. Those labels become
 * UNKNOWN in action_shots.csv only; timeline.csv keeps the value the agent wrote.
 */
const DES12_SHOT_SIZES = new Set<string>(SHOT_SIZES.filter((value) => value !== 'other'));
const DES12_ANGLES = new Set<string>(SHOT_ANGLES.filter((value) => value !== 'other'));
const DES12_CAMERA_MOVES = new Set<string>(CAMERA_MOTIONS.filter((value) => value !== 'other' && value !== 'zoom'));

/** `dialogue` and `establishing` map to DES-12's release stretch; `other`/null become UNKNOWN. */
const DES12_THREAT_LEVELS = new Set<string>(THREAT_LEVELS);
const DES12_BEAT_ROLES = new Set<string>(SHOT_BEAT_ROLES);

const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const sortedBeats = (label: AgentShotLabel | null): AgentBeat[] => [...(label?.beats ?? [])].sort((a, b) => a.t - b.t);
const textOrUnknown = (value: string | null | undefined): string => (value && value.trim() ? value : UNKNOWN);
/** action_lint wants `yes|no`, not `true|false`. */
const yesNoOrUnknown = (value: boolean | null | undefined): string => (typeof value === 'boolean' ? (value ? 'yes' : 'no') : UNKNOWN);
const segmentCell = (value: string | null | undefined): string => mapActionSegment(value);
const des12OrUnknown = (value: string | null | undefined, vocabulary: Set<string>): string => (value && vocabulary.has(value) ? value : UNKNOWN);
/** The schema bounds confidence to 0–1; an older batch file outside that range carries no usable score. */
const confidenceCell = (value: number | null | undefined): number | '' =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : '';
const joinPresent = (values: Array<string | null | undefined>, separator: string): string => values.filter((value): value is string => Boolean(value && value.trim())).join(separator);

const describeCharacter = (character: NonNullable<AgentShotLabel['characters']>[number]): string => {
  const detail = joinPresent([character.expression, character.action], '/');
  return detail ? `${character.ref}(${detail})` : character.ref;
};

const describeDialogueSource = (source: LabelingRequest['dialogueSource'] | undefined): string => {
  if (!source || source.kind === 'none') return 'none';
  return [source.kind, source.language, source.automatic === true ? 'auto' : null].filter(Boolean).join(':');
};

const writeTimelineCsv = (filePath: string, shots: TimelineShot[]): void => {
  const columns = [
    'shot_id', 'scene_id', 'start_s', 'end_s', 'duration_s', 'segment', 'beat_role', 'shot_size', 'angle', 'composition', 'camera_motion', 'camera_axis',
    'lens_feel', 'transition_in', 'technique', 'lighting_type', 'light_direction', 'palette', 'contrast', 'characters', 'location', 'environment',
    'time_of_day', 'background', 'props', 'direction_notes', 'narrative_function', 'screen_direction', 'zone', 'threat_in_frame', 'lineup',
    'confidence', 'beat_count', 'measured_pan_px_s', 'measured_tilt_px_s', 'measured_zoom_trend', 'dialogue_text',
  ];
  writeCsvFile(filePath, columns, shots.map((shot) => {
    const label = shot.label;
    return [
      shot.shotId, shot.sceneId, round3(shot.startS), round3(shot.endS), round3(shot.endS - shot.startS),
      label?.segment, label?.beatRole, label?.shotSize, label?.angle, label?.composition, label?.cameraMotion, label?.cameraAxis,
      label?.lensFeel, label?.transitionIn, (label?.technique ?? []).join(' | '), label?.lightingType, label?.lightDirection, label?.palette, label?.contrast,
      (label?.characters ?? []).map(describeCharacter).join(' | '), label?.location, label?.environment,
      label?.timeOfDay, label?.background, (label?.props ?? []).join(' | '), label?.directionNotes, label?.narrativeFunction, label?.screenDirection, label?.zone,
      label?.threatInFrame, typeof label?.lineup === 'boolean' ? String(label.lineup) : '',
      confidenceCell(label?.confidence), label ? (label.beats ?? []).length : '',
      shot.camera?.panPxPerS, shot.camera?.tiltPxPerS, shot.camera?.zoomTrend,
      shot.dialogue.map((cue) => cue.text).join(' / '),
    ];
  }), CSV_OPTIONS);
};

const writeBeatsCsv = (filePath: string, shots: TimelineShot[]): void => {
  const rows = shots.flatMap((shot) => sortedBeats(shot.label).map((beat) => [shot.shotId, round3(beat.t), round3(beat.t - shot.startS), beat.role, beat.event]));
  writeCsvFile(filePath, ['shot_id', 't', 't_rel', 'role', 'event'], rows, CSV_OPTIONS);
};

const writeDialogueCsv = (filePath: string, shots: TimelineShot[], source: LabelingRequest['dialogueSource'] | undefined): void => {
  const sourceLabel = describeDialogueSource(source);
  const rows = shots.flatMap((shot) => shot.dialogue.map((cue) => [shot.shotId, round3(cue.startS), round3(cue.endS), cue.text, String(cue.spansCut), sourceLabel]));
  writeCsvFile(filePath, ['shot_id', 'start_s', 'end_s', 'text', 'spans_cut', 'source'], rows, CSV_OPTIONS);
};

export const buildActionShotRows = (shots: TimelineShot[]): ActionShotRow[] => shots.map((shot) => {
  const label = shot.label;
  const beats = sortedBeats(label);
  return {
    cut: shot.shotId,
    t_start: round3(shot.startS),
    t_end: round3(shot.endS),
    segment: segmentCell(label?.segment),
    zone: textOrUnknown(label?.zone),
    screen_dir: textOrUnknown(label?.screenDirection),
    shot_size: des12OrUnknown(label?.shotSize, DES12_SHOT_SIZES),
    angle: des12OrUnknown(label?.angle, DES12_ANGLES),
    camera_move: des12OrUnknown(label?.cameraMotion, DES12_CAMERA_MOVES),
    threat_in_frame: des12OrUnknown(label?.threatInFrame, DES12_THREAT_LEVELS),
    beat_role: des12OrUnknown(label?.beatRole, DES12_BEAT_ROLES),
    cause_chain: formatCauseChain(beats),
    lineup: yesNoOrUnknown(label?.lineup),
  };
});

const writeActionShotsCsv = (filePath: string, shots: TimelineShot[]): void => {
  const rows = buildActionShotRows(shots);
  writeCsvFile(filePath, ACTION_SHOT_COLUMNS, rows.map((row) => [
    row.cut, row.t_start, row.t_end, row.segment, row.zone, row.screen_dir,
    row.shot_size, row.angle, row.camera_move, row.threat_in_frame, row.beat_role, row.cause_chain, row.lineup,
  ]), CSV_OPTIONS);
};

const formatDuration = (seconds: number): string => `${round3(Math.max(0, seconds)).toFixed(2)}s`;
const formatRange = (startS: number, endS: number): string => `${formatTimecode(startS)}–${formatTimecode(endS)}`;

const describeShotLines = (shot: TimelineShot): string[] => {
  const label = shot.label;
  const lines: string[] = [];
  if (!label) {
    lines.push('- 라벨 없음 (UNKNOWN)');
  } else {
    const camera = joinPresent([
      label.shotSize ? `shotSize ${label.shotSize}` : null,
      label.angle ? `angle ${label.angle}` : null,
      label.cameraMotion ? `cameraMotion ${label.cameraMotion}` : null,
      label.lightingType ? `lighting ${label.lightingType}` : null,
    ], ' · ');
    if (camera) lines.push(`- ${camera}`);
    const characters = (label.characters ?? []).map(describeCharacter).join(', ');
    if (characters) lines.push(`- 인물: ${characters}`);
    if (label.props && label.props.length > 0) lines.push(`- 소품: ${label.props.join(', ')}`);
    if (label.directionNotes) lines.push(`- 연출: ${label.directionNotes}`);
  }
  for (const beat of sortedBeats(label)) {
    lines.push(`- ${formatTimecode(beat.t)} (+${round3(beat.t - shot.startS).toFixed(2)}s) [${beat.role}] ${beat.event}`);
  }
  for (const cue of shot.dialogue) lines.push(`> ${cue.text}`);
  if (shot.camera) {
    lines.push(`- 측정 카메라 움직임: pan ${shot.camera.panPxPerS} px/s, tilt ${shot.camera.tiltPxPerS} px/s, zoom ${shot.camera.zoomTrend ?? 'n/a'}`);
  }
  if (shot.signals?.audioOnsetsS?.length) {
    lines.push(`- 오디오 임팩트 후보(OBSERVED): ${shot.signals.audioOnsetsS.map((t) => `${t}s`).join(', ')}`);
  }
  if (shot.signals?.tempoSegments?.length) {
    lines.push(`- 속도 변화 후보(OBSERVED): ${shot.signals.tempoSegments.map((seg) => `${seg.startS}–${seg.endS}s (${seg.kind}, x${seg.relativePace})`).join(', ')}`);
  }
  if (shot.signals?.subcutCandidatesS?.length) {
    lines.push(`- 내부 컷 후보(OBSERVED): ${shot.signals.subcutCandidatesS.map((t) => `${t}s`).join(', ')}`);
  }
  if (shot.signals?.outgoingTransition) {
    lines.push(`- 전환 후보(INFERRED): linear fade/dissolve ${shot.signals.outgoingTransition.startS}–${shot.signals.outgoingTransition.endS}s`);
  }
  return lines;
};

const describeScene = (sceneId: string, group: TimelineShot[], proposal: AgentSceneProposal | undefined): string => {
  const summary = proposal ? joinPresent([proposal.location, proposal.summary], ' · ') || proposal.rationale : '';
  const range = formatRange(Math.min(...group.map((shot) => shot.startS)), Math.max(...group.map((shot) => shot.endS)));
  return `## ${sceneId} (${range})${summary ? ` — ${summary}` : ''}`;
};

const buildTimelineMarkdown = (data: TimelineExportData): string => {
  const lines: string[] = [`# 타임라인${data.videoName ? ` — ${data.videoName}` : ''}`, ''];
  if (data.segmentation.mode === 'sampled') {
    lines.push('> 샘플 모드: 컷 경계가 아니라 일정 간격 구간입니다.');
    if (data.segmentation.reason) lines.push(`> 사유: ${data.segmentation.reason}`);
  } else {
    lines.push('> 분할 모드: 컷 경계 기준(full)');
  }
  lines.push('> 모든 라벨은 에이전트 추정값(INFERRED)입니다. 측정값이 아니므로 검수가 필요합니다.');
  lines.push('> 대사는 참고용이며 그대로 옮기지 않습니다 (DES-12 §9).', '');
  const proposalBySceneId = new Map(data.scenes.map((scene) => [scene.sceneId, scene]));
  const groups = new Map<string, TimelineShot[]>();
  for (const shot of data.shots) groups.set(shot.sceneId, [...(groups.get(shot.sceneId) ?? []), shot]);
  for (const [sceneId, group] of groups) {
    lines.push(describeScene(sceneId, group, proposalBySceneId.get(sceneId)), '');
    for (const shot of group) {
      lines.push(`### ${shot.shotId} ${formatRange(shot.startS, shot.endS)} (${formatDuration(shot.endS - shot.startS)})`, ...describeShotLines(shot), '');
    }
  }
  const lint = data.actionLintSummary;
  if (lint && (lint.metrics.actionCuts > 0 || lint.metrics.setpieceCuts > 0)) {
    const pct = (value: number | null): string => (value === null ? 'n/a' : `${Math.round(value * 100)}%`);
    lines.push(
      '## DES-12 액션 리듬 요약',
      '',
      `- 액션/세트피스 컷: ${lint.metrics.actionCuts} / ${lint.metrics.setpieceCuts} (release ${lint.metrics.releaseCuts})`,
      `- Action ASL: ${lint.metrics.actionAslS !== null ? `${lint.metrics.actionAslS.toFixed(2)}s` : 'n/a'} · Macro/ECU ${pct(lint.metrics.macroEcuRatio)} · Low/Top/POV ${pct(lint.metrics.dynamicAngleRatio)} · 위협 노출 ${pct(lint.metrics.threatRatio)} · 이동 카메라 ${pct(lint.metrics.movingCameraRatio)} · lineup ${lint.metrics.lineupCount}`,
      `- 판정: ${lint.passed ? 'PASS (0 findings)' : `FAIL (${lint.findings.length} finding(s))`}`,
    );
    for (const finding of lint.findings.slice(0, 12)) {
      lines.push(`  - [${finding.code}] ${finding.target}: ${finding.message}`);
    }
    lines.push('');
  }
  const continuity = data.continuityDiff;
  if (continuity && continuity.changes.length > 0) {
    lines.push('## 연속성 변화 요약', '');
    for (const change of continuity.changes) {
      const parts: string[] = [];
      if (change.charactersAdded.length > 0) parts.push(`인물 +[${change.charactersAdded.join(', ')}]`);
      if (change.charactersDropped.length > 0) parts.push(`인물 -[${change.charactersDropped.join(', ')}]`);
      if (change.propsAdded.length > 0) parts.push(`소품 +[${change.propsAdded.join(', ')}]`);
      if (change.propsDropped.length > 0) parts.push(`소품 -[${change.propsDropped.join(', ')}]`);
      if (change.screenDirectionFlipped) parts.push('화면 방향 반전(180° 주의)');
      const scope = change.sameScene ? '같은 씬' : '씬 전환';
      lines.push(`- [${change.severity.toUpperCase()}] ${change.fromShotId} → ${change.toShotId} (${scope}): ${parts.join(' · ')}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
};

interface ShotPiece {
  shot: TimelineShot;
  startS: number;
  endS: number;
  isFirst: boolean;
  isLast: boolean;
}

/**
 * Splits a shot longer than the block limit at beat times; a beat-free stretch over the limit
 * splits evenly. Every bound is rounded to a millisecond first, so the exported block times
 * (also rounded) can never add up to more than MAX_PROMPT_BLOCK_S.
 */
const splitShot = (shot: TimelineShot): ShotPiece[] => {
  const shotStartS = round3(shot.startS);
  const shotEndS = round3(shot.endS);
  if (shotEndS - shotStartS <= MAX_PROMPT_BLOCK_S + EPSILON) return [{ shot, startS: shotStartS, endS: shotEndS, isFirst: true, isLast: true }];
  const points = Array.from(new Set(sortedBeats(shot.label).map((beat) => round3(beat.t)).filter((t) => t > shotStartS + EPSILON && t < shotEndS - EPSILON))).concat(shotEndS);
  const bounds: Array<[number, number]> = [];
  let cursor = shotStartS;
  while (cursor < shotEndS - EPSILON) {
    const reachable = points.filter((point) => point > cursor + EPSILON && point <= cursor + MAX_PROMPT_BLOCK_S + EPSILON);
    if (reachable.length > 0) {
      const next = reachable[reachable.length - 1];
      bounds.push([cursor, next]);
      cursor = next;
      continue;
    }
    const next = points.find((point) => point > cursor + EPSILON) ?? shotEndS;
    const count = Math.ceil((next - cursor) / MAX_PROMPT_BLOCK_S - EPSILON);
    const step = (next - cursor) / count;
    for (let index = 0; index < count; index += 1) bounds.push([cursor + step * index, index === count - 1 ? next : cursor + step * (index + 1)]);
    cursor = next;
  }
  // Round each bound here so the piece lengths the grouping compares are already the exported ones.
  return bounds.map(([startS, endS], index) => ({ shot, startS: round3(startS), endS: round3(endS), isFirst: index === 0, isLast: index === bounds.length - 1 }));
};

const beatsOfPiece = (piece: ShotPiece): AgentBeat[] =>
  sortedBeats(piece.shot.label).filter((beat) => (piece.isFirst || beat.t >= piece.startS) && (piece.isLast || beat.t < piece.endS));

const dialogueOfPiece = (piece: ShotPiece): ShotDialogue[] =>
  piece.isFirst && piece.isLast
    ? piece.shot.dialogue
    : piece.shot.dialogue.filter((cue) => cue.startS < piece.endS - EPSILON && cue.endS > piece.startS + EPSILON);

const cameraOf = (shot: TimelineShot): string => joinPresent([shot.label?.cameraMotion, shot.label?.shotSize, shot.label?.angle], ' ') || UNKNOWN;

/** Groups consecutive shot pieces into blocks of at most 3.0 s: a draft for review, never a final prompt. */
export const buildPromptBlocks = (shots: TimelineShot[]): PromptBlock[] => {
  const blocks: Array<{ startS: number; endS: number; pieces: ShotPiece[] }> = [];
  for (const piece of shots.flatMap(splitShot)) {
    const current = blocks[blocks.length - 1];
    if (current && piece.endS - current.startS <= MAX_PROMPT_BLOCK_S + EPSILON) {
      current.endS = piece.endS;
      current.pieces.push(piece);
    } else {
      blocks.push({ startS: piece.startS, endS: piece.endS, pieces: [piece] });
    }
  }
  return blocks.map((block) => {
    // startS/endS come from already-rounded piece bounds, so round3 here only removes float noise.
    const beats = block.pieces.flatMap(beatsOfPiece);
    const dialogue: string[] = [];
    const seenCues = new Set<string>();
    for (const cue of block.pieces.flatMap(dialogueOfPiece)) {
      const key = `${cue.startS}|${cue.endS}|${cue.text}`;
      if (seenCues.has(key)) continue;
      seenCues.add(key);
      dialogue.push(cue.text);
    }
    return {
      startS: round3(block.startS),
      endS: round3(block.endS),
      shotIds: Array.from(new Set(block.pieces.map((piece) => piece.shot.shotId))),
      camera: cameraOf(block.pieces[0].shot),
      events: beats.slice(0, 2).map((beat) => beat.event),
      result: [...beats].reverse().find((beat) => beat.role === 'reaction' || beat.role === 'trace')?.event ?? null,
      dialogue,
    };
  });
};

const buildPromptBlocksMarkdown = (shots: TimelineShot[]): string => {
  const lines = [
    '# 프롬프트 블록 (초안)',
    '',
    '> 에이전트 추정 라벨에서 자동으로 묶은 초안입니다. 반드시 검수한 뒤 사용하세요.',
    '> 대사는 참고용이며 그대로 옮기지 않습니다 (DES-12 §9).',
    '',
  ];
  buildPromptBlocks(shots).forEach((block, index) => {
    lines.push(
      `## Block ${index + 1} (${formatRange(block.startS, block.endS)}) · ${block.shotIds.join(', ')}`,
      `카메라: ${block.camera}`,
      `사건: ${block.events.length > 0 ? block.events.join(' / ') : UNKNOWN}`,
      `결과: ${block.result ?? UNKNOWN}`,
      `대사: ${block.dialogue.length > 0 ? block.dialogue.join(' / ') : '없음'}`,
      '',
    );
  });
  return `${lines.join('\n')}\n`;
};

const MAX_VPR_GEN_BLOCK_S = 15;

const formatShortStamp = (seconds: number): string => {
  const safe = Math.max(0, seconds);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
};

const dominantValue = (values: Array<string | null | undefined>): string | null => {
  const counts = new Map<string, number>();
  for (const raw of values) {
    const val = raw?.trim();
    if (!val) continue;
    counts.set(val, (counts.get(val) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [val, count] of counts) {
    if (count > bestCount) {
      best = val;
      bestCount = count;
    }
  }
  return best;
};

const groupVprBlocks = (shots: TimelineShot[]): Array<{ genId: string; startS: number; endS: number; shots: TimelineShot[] }> => {
  const blocks: Array<{ startS: number; endS: number; shots: TimelineShot[] }> = [];
  for (const shot of shots) {
    const current = blocks[blocks.length - 1];
    if (current && shot.endS - current.startS <= MAX_VPR_GEN_BLOCK_S + EPSILON) {
      current.endS = shot.endS;
      current.shots.push(shot);
    } else {
      blocks.push({ startS: shot.startS, endS: shot.endS, shots: [shot] });
    }
  }
  return blocks.map((block, index) => ({
    genId: `GEN-${String(index + 1).padStart(2, '0')}`,
    startS: round3(block.startS),
    endS: round3(block.endS),
    shots: block.shots,
  }));
};

/** Builds a DES-45 action_timeline / VPR draft skeleton from merged shot labels & OBSERVED signals. */
export const buildVprDraftMarkdown = (data: TimelineExportData): string => {
  const lines: string[] = [
    `# VPR / Action Timeline 초안${data.videoName ? ` — ${data.videoName}` : ''}`,
    '',
    '> 에이전트 추정(INFERRED) 라벨과 ffmpeg 측정(OBSERVED) 신호로 생성한 DES-45 타임라인 초안입니다.',
    '> 대사 원문은 DES-12 §9에 따라 복제하지 않으며, 큐 존재 여부만 표시합니다.',
    '',
  ];

  const castMap = new Map<string, { firstShot: string; roles: Set<string> }>();
  const propMap = new Map<string, string[]>();
  for (const shot of data.shots) {
    for (const ch of shot.label?.characters ?? []) {
      const ref = ch.ref.trim();
      if (!ref) continue;
      const entry = castMap.get(ref) ?? { firstShot: shot.shotId, roles: new Set<string>() };
      if (ch.role?.trim()) entry.roles.add(ch.role.trim());
      castMap.set(ref, entry);
    }
    for (const prop of shot.label?.props ?? []) {
      const p = prop.trim();
      if (!p) continue;
      const list = propMap.get(p) ?? [];
      if (!list.includes(shot.shotId)) list.push(shot.shotId);
      propMap.set(p, list);
    }
  }

  const dominantLoc = dominantValue(data.shots.map((s) => s.label?.location));
  const dominantEnv = dominantValue(data.shots.map((s) => s.label?.environment));
  const dominantLight = dominantValue(data.shots.map((s) => s.label?.lightingType));
  const dominantPalette = dominantValue(data.shots.map((s) => s.label?.palette));

  lines.push('## 1. Cast / Props / Look 기준 (자동 집계)', '');
  if (castMap.size > 0) {
    for (const [ref, info] of castMap) {
      const roles = info.roles.size > 0 ? ` (${Array.from(info.roles).join(', ')})` : '';
      lines.push(`- **Cast**: ${ref}${roles} — 첫 등장 ${info.firstShot}`);
    }
  } else {
    lines.push('- **Cast**: 미라벨링');
  }
  if (propMap.size > 0) {
    for (const [prop, shotIds] of propMap) {
      lines.push(`- **Prop**: ${prop} (${shotIds.join(', ')})`);
    }
  }
  const lookParts = [
    dominantLoc ? `장소 ${dominantLoc}` : null,
    dominantEnv ? `환경 ${dominantEnv}` : null,
    dominantLight ? `조명 ${dominantLight}` : null,
    dominantPalette ? `색감 ${dominantPalette}` : null,
  ].filter(Boolean);
  if (lookParts.length > 0) lines.push(`- **Look**: ${lookParts.join(' · ')}`);
  lines.push('');

  const diffByTargetShot = new Map<string, ContinuityTransitionDiff>();
  for (const change of data.continuityDiff?.changes ?? []) {
    diffByTargetShot.set(change.toShotId, change);
  }

  lines.push('## 2. DES-45 Action Timeline 블록 (≤15s 단위 초안)', '');
  for (const block of groupVprBlocks(data.shots)) {
    const dur = round3(block.endS - block.startS).toFixed(2);
    lines.push(`## ${block.genId} (${formatShortStamp(block.startS)}–${formatShortStamp(block.endS)}, ${dur}s) · ${block.shots.map((s) => s.shotId).join(', ')}`, '');
    for (const shot of block.shots) {
      const label = shot.label;
      const segTag = joinPresent([label?.segment, label?.beatRole], ' / ');
      lines.push(`### ${formatShortStamp(shot.startS)}–${formatShortStamp(shot.endS)} | ${shot.shotId}${segTag ? ` [${segTag}]` : ''}`);

      const camParts = joinPresent([label?.shotSize, label?.angle, label?.cameraMotion, label?.lensFeel], ' · ');
      const measuredCam = shot.camera
        ? `측정(${shot.camera.method}): pan ${shot.camera.panPxPerS}, tilt ${shot.camera.tiltPxPerS}, zoom ${shot.camera.zoomTrend ?? 'n/a'}`
        : null;
      const camLine = joinPresent([camParts || null, measuredCam], ' | ');
      if (camLine) lines.push(`- Camera: ${camLine}`);

      const castLine = (label?.characters ?? []).map(describeCharacter).join(', ');
      if (castLine) lines.push(`- Cast: ${castLine}`);
      if (label?.props?.length) lines.push(`- Props: ${label.props.join(', ')}`);

      const beats = sortedBeats(label);
      if (beats.length > 0) {
        lines.push(`- Beats: ${beats.map((b) => `+${round3(b.t - shot.startS).toFixed(2)}s [${b.role}] ${b.event}`).join(' → ')}`);
      }
      if (shot.signals?.tempoSegments?.length) {
        lines.push(`- Tempo(OBSERVED): ${shot.signals.tempoSegments.map((s) => `${s.startS}–${s.endS}s ${s.kind} (x${s.relativePace})`).join(', ')}`);
      }
      if (shot.signals?.audioOnsetsS?.length) {
        lines.push(`- Audio Onsets(OBSERVED): ${shot.signals.audioOnsetsS.map((t) => `${t}s`).join(', ')}`);
      }
      if (shot.signals?.outgoingTransition) {
        lines.push(`- Transition(INFERRED): linear fade/dissolve ${shot.signals.outgoingTransition.startS}–${shot.signals.outgoingTransition.endS}s`);
      }
      const cont = diffByTargetShot.get(shot.shotId);
      if (cont) {
        const cParts: string[] = [];
        if (cont.charactersAdded.length) cParts.push(`+${cont.charactersAdded.join(', ')}`);
        if (cont.charactersDropped.length) cParts.push(`-${cont.charactersDropped.join(', ')}`);
        if (cont.propsAdded.length) cParts.push(`소품+${cont.propsAdded.join(', ')}`);
        if (cont.propsDropped.length) cParts.push(`소품-${cont.propsDropped.join(', ')}`);
        if (cont.screenDirectionFlipped) cParts.push('화면방향 반전');
        lines.push(`- Continuity(${cont.severity}): ${cParts.join(' · ')}`);
      }
      if (shot.dialogue.length > 0) {
        lines.push(`- Dialogue: 대사 큐 ${shot.dialogue.length}개 (참고용, 원문 복제 금지)`);
      }
      const noteParts = joinPresent([label?.directionNotes, label?.location, label?.lightingType], ' · ');
      if (noteParts) lines.push(`- Notes: ${noteParts}`);
      lines.push('');
    }
  }

  if (data.actionLintSummary && data.actionLintSummary.findings.length > 0) {
    lines.push('## 3. DES-12 액션 린트 참고', '');
    for (const finding of data.actionLintSummary.findings) {
      lines.push(`- [${finding.code}] ${finding.target}: ${finding.message}`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
};

/** Writes the timeline files into `dir` and returns their absolute paths. */
export const writeTimelineExports = (dir: string, data: TimelineExportData, exports: TimelineExportKind[]): string[] => {
  fs.mkdirSync(dir, { recursive: true });
  const paths: string[] = [];
  const target = (name: string): string => {
    const filePath = path.join(dir, name);
    paths.push(filePath);
    return filePath;
  };
  writeTimelineCsv(target('timeline.csv'), data.shots);
  writeBeatsCsv(target('beats.csv'), data.shots);
  writeDialogueCsv(target('dialogue.csv'), data.shots, data.dialogueSource);
  fs.writeFileSync(target('timeline.md'), buildTimelineMarkdown(data), 'utf8');
  if (exports.includes('action-shots')) writeActionShotsCsv(target('action_shots.csv'), data.shots);
  if (exports.includes('prompt-blocks')) fs.writeFileSync(target('prompt_blocks.md'), buildPromptBlocksMarkdown(data.shots), 'utf8');
  if (exports.includes('vpr-draft')) fs.writeFileSync(target('vpr_draft.md'), buildVprDraftMarkdown(data), 'utf8');
  return paths;
};

/** Builds the viewer model; beats are the ones merge accepted, each with its offset from the shot start. */
export const buildTimelineModel = (data: TimelineJsonData): TimelineModel => {
  const shots: ViewerShot[] = data.shots.map((shot) => {
    const { label } = shot;
    let timelineLabel: TimelineShotLabel | null = null;
    if (label) {
      const { beats, ...rest } = label;
      timelineLabel = beats ? { ...rest, beats: [...beats].sort((x, y) => x.t - y.t).map((beat) => ({ ...beat, tRel: round3(beat.t - shot.startS) })) } : rest;
    }
    return {
      shotId: shot.shotId,
      sceneId: shot.sceneId,
      startS: shot.startS,
      endS: shot.endS,
      label: timelineLabel,
      dialogue: shot.dialogue,
      camera: shot.camera,
    };
  });
  const shotById = new Map(shots.map((shot) => [shot.shotId, shot]));
  const scenes: TimelineScene[] = data.scenes.map((scene) => {
    const members = scene.shotIds.map((shotId) => shotById.get(shotId)).filter((shot): shot is ViewerShot => shot !== undefined);
    return {
      sceneId: scene.sceneId,
      startS: Math.min(...members.map((shot) => shot.startS)),
      endS: Math.max(...members.map((shot) => shot.endS)),
      shotIds: scene.shotIds,
      location: scene.location ?? null,
      summary: scene.summary ?? null,
      rationale: scene.rationale ?? null,
      fallback: data.fallbackSceneIds.has(scene.sceneId),
    };
  });
  return {
    version: 1,
    source: data.source,
    segmentationMode: data.segmentation,
    dialogueSource: data.dialogueSource ?? { kind: 'none', language: null, automatic: null },
    labeledBy: data.labeledBy,
    evidence: TIMELINE_EVIDENCE,
    scenes,
    shots,
  };
};

/** Writes timeline.json (the only file the viewer reads) into `dir` and returns its path. */
export const writeTimelineJson = (dir: string, data: TimelineJsonData): string => {
  const model = buildTimelineModel(data);
  // A model the viewer would reject is a bug in this writer, not bad input.
  const check = parseTimelineJson(model);
  if (!check.ok) throw new Error(`${TIMELINE_JSON_FILE} would be invalid: ${check.errors.join('; ')}`);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, TIMELINE_JSON_FILE);
  fs.writeFileSync(filePath, `${JSON.stringify(model, null, 2)}\n`, 'utf8');
  return filePath;
};
