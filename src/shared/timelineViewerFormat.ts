/**
 * Display formatting for the desktop timeline viewer. Pure and free of Node and DOM imports so
 * the renderer can use it and tests/timeline-viewer-format.test.mjs can check it directly.
 */

import type { BeatRole, CameraMotionMeasure } from './agentLabelTypes.js';
import type { TimelineShotLabel } from './timelineModel.js';

/** What a field with no value shows, so a row is never visually blank. */
export const MISSING_VALUE = '—';

/** Short word that marks one inferred value inside a line of text; whole sections carry EVIDENCE_BADGES.inferred. */
export const INFERRED_TAG = '추정';

/** How each kind of evidence is named in the panel. Every agent-written value must carry the inferred badge. */
export const EVIDENCE_BADGES = {
  inferred: `에이전트 ${INFERRED_TAG}값 (INFERRED)`,
  observed: '측정값 (OBSERVED)',
  sourceConfirmed: '자막 (SOURCE_CONFIRMED)',
} as const;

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

/**
 * What the viewer shows in place of the player. A file it cannot decode is a different problem
 * from a file that moved, and saying so keeps the user from re-picking the same file in a loop.
 */
export const videoFallbackNotice = (playbackFailed: boolean): { title: string; detail: string } => (playbackFailed
  ? {
    title: '영상을 재생할 수 없습니다(코덱/형식)',
    detail: '파일은 있지만 이 형식을 재생할 수 없습니다. mp4(H.264)로 변환한 파일을 골라 주세요. 타임라인과 라벨은 그대로 볼 수 있습니다.',
  }
  : {
    title: '원본 영상을 찾을 수 없습니다',
    detail: '타임라인과 라벨은 그대로 볼 수 있고, 클릭하면 재생 위치만 움직입니다.',
  });

export const formatShotDuration = (startS: number, endS: number): string => `${Math.max(0, endS - startS).toFixed(2)}초`;

export const barAriaLabel = (kind: string, id: string, startS: number, endS: number): string =>
  `${kind} ${id}, ${formatTimecode(startS)}–${formatTimecode(endS)}`;

interface SceneBarText {
  sceneId: string;
  startS: number;
  endS: number;
  fallback: boolean;
  location: string | null;
  summary: string | null;
}

/** The scene's location and summary come from the agent, so both are tagged inferred wherever they are shown. */
const sceneInferredParts = (scene: SceneBarText): string[] => [
  ...(scene.fallback ? ['자동 묶음'] : []),
  ...(scene.location?.trim() ? [`${INFERRED_TAG} 장소 ${scene.location.trim()}`] : []),
  ...(scene.summary?.trim() ? [`${INFERRED_TAG} 요약 ${scene.summary.trim()}`] : []),
];

export const sceneBarTitle = (scene: SceneBarText): string => [scene.sceneId, ...sceneInferredParts(scene)].join(' · ');

export const sceneBarAriaLabel = (scene: SceneBarText): string =>
  [barAriaLabel('씬', scene.sceneId, scene.startS, scene.endS), ...sceneInferredParts(scene)].join(', ');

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
const yesNo = (value: boolean | null | undefined): string => (value === null || value === undefined ? MISSING_VALUE : value ? '예' : '아니오');
/** The agent's own number, which nothing calibrated it against; the row says so instead of letting it read as accuracy. */
const confidenceText = (value: number | null | undefined): string =>
  typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(2)} (보정 안 된 자기 보고)` : MISSING_VALUE;

/**
 * The label fields the detail panel lists, in display order. An unlabelled shot gets the same rows
 * with `MISSING_VALUE`, so the panel keeps its shape while the "라벨 없음" note explains why.
 */
export const shotLabelRows = (label: TimelineShotLabel | null): LabelRow[] => {
  const lighting = [label?.lightingType, label?.lightDirection].map((value) => (value ?? '').trim()).filter(Boolean).join(' · ');
  return [
    { key: 'segment', name: '구간', value: text(label?.segment) },
    { key: 'beatRole', name: '컷 역할', value: text(label?.beatRole) },
    { key: 'threatInFrame', name: '위협 노출', value: text(label?.threatInFrame) },
    { key: 'shotSize', name: '샷 크기', value: text(label?.shotSize) },
    { key: 'angle', name: '앵글', value: text(label?.angle) },
    { key: 'cameraMotion', name: '카메라 움직임', value: text(label?.cameraMotion) },
    { key: 'composition', name: '구도', value: text(label?.composition) },
    { key: 'screenDirection', name: '화면 방향', value: text(label?.screenDirection) },
    { key: 'zone', name: '구역', value: text(label?.zone) },
    { key: 'lineup', name: '정면 정렬 구도', value: yesNo(label?.lineup) },
    { key: 'lighting', name: '조명', value: lighting || MISSING_VALUE },
    { key: 'palette', name: '색감', value: text(label?.palette) },
    { key: 'location', name: '장소', value: text(label?.location) },
    { key: 'environment', name: '환경', value: text(label?.environment) },
    { key: 'background', name: '배경', value: text(label?.background) },
    { key: 'props', name: '소품', value: list(label?.props) },
    { key: 'directionNotes', name: '연출 메모', value: text(label?.directionNotes) },
    { key: 'narrativeFunction', name: '서사 기능', value: text(label?.narrativeFunction) },
    { key: 'confidence', name: '모델 보고 신뢰도', value: confidenceText(label?.confidence) },
  ];
};

/**
 * Where Tab should go to stay inside a dialog: the first element when Tab leaves the last one,
 * the last when Shift+Tab leaves the first (or the dialog itself), the dialog when nothing inside
 * can take focus, and null when the browser's own Tab order is fine.
 */
export const focusTrapTarget = <T>(focusable: T[], active: unknown, dialog: T, shiftKey: boolean): T | null => {
  if (focusable.length === 0) return dialog;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (shiftKey && (active === first || active === dialog)) return last;
  if (!shiftKey && active === last) return first;
  return null;
};

/** Narrowest a bar may draw; a zero-length cut still shows as a marker this wide. */
export const BAR_MIN_WIDTH_PX = 3;

/** Left edge of a bar, pulled back so a minimum-width item at the very end stays inside the clipped track. */
export const barLeftCss = (leftPct: number): string => `min(${leftPct}%, calc(100% - ${BAR_MIN_WIDTH_PX}px))`;

/**
 * Horizontal shift for a beat marker, which sits at its exact time and is normally centred on it.
 * The track clips overflow, so a marker on the first or last frame is pulled inside by its own width
 * instead of being drawn half outside; every other marker stays centred.
 */
export const beatMarkerShiftCss = (leftPct: number): string => {
  if (Number.isFinite(leftPct) && leftPct <= 0) return 'translateX(0)';
  if (Number.isFinite(leftPct) && leftPct >= 100) return 'translateX(-100%)';
  return 'translateX(-50%)';
};
