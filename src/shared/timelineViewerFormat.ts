/**
 * Display formatting for the desktop timeline viewer. Pure and free of Node and DOM imports so
 * the renderer can use it and tests/timeline-viewer-format.test.mjs can check it directly.
 */

import type { BeatRole, CameraMotionMeasure } from './agentLabelTypes.js';
import type { TimelineShotLabel } from './timelineModel.js';

/** What a field with no value shows, so a row is never visually blank. */
export const MISSING_VALUE = '—';

/** Marker shapes available to beat markers; the shape and the short text carry the role, not colour alone. */
export type BeatShape = 'diamond' | 'triangle' | 'circle' | 'square' | 'bar' | 'ring' | 'cross';

export const BEAT_ROLE_MARKS: Record<BeatRole, { short: string; shape: BeatShape }> = {
  anticipation: { short: '예비', shape: 'diamond' },
  launch: { short: '발동', shape: 'triangle' },
  contact: { short: '접촉', shape: 'circle' },
  reaction: { short: '반응', shape: 'square' },
  trace: { short: '흔적', shape: 'bar' },
  release: { short: '해소', shape: 'ring' },
  other: { short: '기타', shape: 'cross' },
};

/** Explains what the sign of each measured camera value means; shown as the tooltip of the measured row. */
export const CAMERA_SIGN_HINT = '화면 전체의 움직임 측정값입니다. 팬 양수는 카메라가 오른쪽, 틸트 양수는 아래, 줌 양수는 들어가는 방향입니다. 큰 피사체가 지나가도 같은 값이 나올 수 있습니다.';

const pad = (value: number, size: number): string => String(Math.floor(value)).padStart(size, '0');

/** `HH:MM:SS.mmm`. Negative and non-finite input is clamped to zero so a label never shows NaN. */
export const formatTimecode = (seconds: number): string => {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const ms = Math.round((safe - Math.floor(safe)) * 1000);
  const whole = Math.floor(safe) + (ms === 1000 ? 1 : 0);
  return `${pad(whole / 3600, 2)}:${pad((whole % 3600) / 60, 2)}:${pad(whole % 60, 2)}.${String(ms === 1000 ? 0 : ms).padStart(3, '0')}`;
};

export const formatShotDuration = (startS: number, endS: number): string => `${Math.max(0, endS - startS).toFixed(2)}초`;

export const barAriaLabel = (kind: string, id: string, startS: number, endS: number): string =>
  `${kind} ${id}, ${formatTimecode(startS)}–${formatTimecode(endS)}`;

export const beatAriaLabel = (beat: { role: BeatRole; t: number; event: string }): string =>
  `비트 ${BEAT_ROLE_MARKS[beat.role]?.short ?? BEAT_ROLE_MARKS.other.short}, ${formatTimecode(beat.t)}, ${beat.event.trim() || MISSING_VALUE}`;

const axisText = (name: string, value: number, positive: string, negative: string): string =>
  Math.abs(value) < 0.5 ? `${name} 거의 없음` : `${name} ${value > 0 ? positive : negative} ${Math.abs(value).toFixed(1)}px/s`;

/** The measured camera motion as one line, with the direction each sign means written out. */
export const cameraMeasureText = (camera: CameraMotionMeasure | null): string => {
  if (!camera) return MISSING_VALUE;
  const zoom = camera.zoomTrend === null
    ? '줌 측정 없음'
    : Math.abs(camera.zoomTrend) < 0.001
      ? '줌 거의 없음'
      : `줌 ${camera.zoomTrend > 0 ? '인' : '아웃'} ${Math.abs(camera.zoomTrend).toFixed(3)}/s`;
  return `${axisText('팬', camera.panPxPerS, '오른쪽', '왼쪽')} · ${axisText('틸트', camera.tiltPxPerS, '아래', '위')} · ${zoom}`;
};

export interface LabelRow {
  key: string;
  name: string;
  value: string;
}

const text = (value: string | null | undefined): string => (value ?? '').trim() || MISSING_VALUE;
const list = (values: string[] | undefined): string => (values ?? []).map((value) => value.trim()).filter(Boolean).join(', ') || MISSING_VALUE;

/**
 * The label fields the detail panel lists, in display order. An unlabelled shot gets the same rows
 * with `MISSING_VALUE`, so the panel keeps its shape while the "라벨 없음" note explains why.
 */
export const shotLabelRows = (label: TimelineShotLabel | null): LabelRow[] => {
  const lighting = [label?.lightingType, label?.lightDirection].map((value) => (value ?? '').trim()).filter(Boolean).join(' · ');
  return [
    { key: 'segment', name: '구간', value: text(label?.segment) },
    { key: 'shotSize', name: '샷 크기', value: text(label?.shotSize) },
    { key: 'angle', name: '앵글', value: text(label?.angle) },
    { key: 'cameraMotion', name: '카메라 움직임', value: text(label?.cameraMotion) },
    { key: 'composition', name: '구도', value: text(label?.composition) },
    { key: 'lighting', name: '조명', value: lighting || MISSING_VALUE },
    { key: 'palette', name: '색감', value: text(label?.palette) },
    { key: 'location', name: '장소', value: text(label?.location) },
    { key: 'environment', name: '환경', value: text(label?.environment) },
    { key: 'background', name: '배경', value: text(label?.background) },
    { key: 'props', name: '소품', value: list(label?.props) },
    { key: 'directionNotes', name: '연출 메모', value: text(label?.directionNotes) },
    { key: 'narrativeFunction', name: '서사 기능', value: text(label?.narrativeFunction) },
  ];
};
