import { Fragment, useMemo } from 'react';
import { barSegments, beatMarkers, layoutBeatLabels } from '../../../shared/timelineModel';
import type { TimelineModel } from '../../../shared/timelineModel';
import { BEAT_ROLE_MARKS, barAriaLabel, barLeftCss, beatAriaLabel, beatMarkerShiftCss, formatTimecode, sceneBarAriaLabel, sceneBarTitle } from '../../../shared/timelineViewerFormat';
import type { BeatShape } from '../../../shared/timelineViewerFormat';

interface TimelineBarsProps {
  model: TimelineModel;
  currentTime: number;
  activeShotId: string | null;
  onSeek: (seconds: number) => void;
}

/** Shape per beat role, so the roles stay distinguishable without relying on colour. */
const SHAPE_CLASS: Record<BeatShape, string> = {
  diamond: 'h-2.5 w-2.5 rotate-45 bg-amber-300',
  triangle: 'h-0 w-0 border-x-[5px] border-b-[9px] border-x-transparent border-b-sky-300',
  circle: 'h-2.5 w-2.5 rounded-full bg-rose-300',
  square: 'h-2.5 w-2.5 bg-emerald-300',
  bar: 'h-3 w-1 bg-violet-300',
  ring: 'h-2.5 w-2.5 rounded-full border-2 border-teal-200',
  cross: 'h-2.5 w-2.5 bg-gray-200 [clip-path:polygon(40%_0,60%_0,60%_40%,100%_40%,100%_60%,60%_60%,60%_100%,40%_100%,40%_60%,0_60%,0_40%,40%_40%)]',
};

/** The row label sits in the left gutter the wrapper reserves, outside the clipped track. */
const ROW_LABEL = 'absolute -left-11 top-1/2 w-10 -translate-y-1/2 text-right text-[10px] text-gray-400';
const TRACK = 'relative w-full overflow-hidden rounded-lg border border-white/5 bg-black/40';
/** Drawn inside the element: the tracks clip overflow, so an outward ring would be invisible. */
/** Beat labels share the track below the marker row, on two staggered lines. */
const BEAT_LABEL_TOP: Record<0 | 1, string> = { 0: 'top-[22px]', 1: 'top-[34px]' };
const BEAT_LABEL_MIN_GAP_PCT = 0.3;
const FOCUS_RING = 'focus:z-20 focus:outline-2 focus:-outline-offset-2 focus:outline-violet-200';

export function TimelineBars({ model, currentTime, activeShotId, onSeek }: TimelineBarsProps) {
  const { durationS } = model.source;
  const scenes = useMemo(() => barSegments(model.scenes.map((scene) => ({ id: scene.sceneId, startS: scene.startS, endS: scene.endS })), durationS), [model, durationS]);
  const shots = useMemo(() => barSegments(model.shots.map((shot) => ({ id: shot.shotId, startS: shot.startS, endS: shot.endS })), durationS), [model, durationS]);
  const beats = useMemo(() => beatMarkers(model), [model]);
  const beatLabels = useMemo(
    () => layoutBeatLabels(beats.map((beat) => ({ leftPct: beat.leftPct, label: (BEAT_ROLE_MARKS[beat.role] ?? BEAT_ROLE_MARKS.other).short })), BEAT_LABEL_MIN_GAP_PCT),
    [beats],
  );
  const playheadPct = durationS > 0 ? Math.min(100, Math.max(0, (currentTime / durationS) * 100)) : 0;

  return (
    <div className="relative pl-11">
      <div className="space-y-1.5">
        <div className="relative">
          <span className={ROW_LABEL}>씬</span>
          <div className={`${TRACK} h-7`}>
            {model.scenes.map((scene, index) => (
              <button
                key={scene.sceneId}
                type="button"
                onClick={() => onSeek(scene.startS)}
                title={sceneBarTitle(scene)}
                aria-label={sceneBarAriaLabel(scene)}
                style={{ left: barLeftCss(scenes[index].leftPct), width: `${scenes[index].widthPct}%` }}
                className={`absolute inset-y-0 flex min-w-[3px] items-center overflow-hidden text-[10px] ${FOCUS_RING} ${
                  scene.fallback
                    ? 'border border-dashed border-amber-300/60 bg-amber-300/10 text-amber-100 hover:bg-amber-300/20'
                    : 'border border-violet-300/30 bg-violet-500/25 text-violet-50 hover:bg-violet-500/40'
                }`}
              >
                <span className="truncate px-1.5">{scene.sceneId}{scene.fallback ? ' · 자동 묶음' : ''}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <span className={ROW_LABEL}>컷</span>
          <div className={`${TRACK} h-7`}>
            {model.shots.map((shot, index) => {
              const active = shot.shotId === activeShotId;
              return (
                <button
                  key={shot.shotId}
                  type="button"
                  onClick={() => onSeek(shot.startS)}
                  title={`${shot.shotId} · ${formatTimecode(shot.startS)}`}
                  aria-label={barAriaLabel('컷', shot.shotId, shot.startS, shot.endS)}
                  aria-current={active ? 'true' : undefined}
                  style={{ left: barLeftCss(shots[index].leftPct), width: `${shots[index].widthPct}%` }}
                  className={`absolute inset-y-0 flex min-w-[3px] items-center justify-center overflow-hidden border text-[10px] font-medium ${FOCUS_RING} ${
                    active
                      ? 'border-sky-100 bg-sky-300 text-[#0b1020]'
                      : 'border-sky-300/25 bg-sky-500/20 text-sky-50 hover:bg-sky-500/40'
                  }`}
                >
                  <span className="truncate px-0.5">{shot.shotId}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="relative">
          <span className={ROW_LABEL}>비트</span>
          <div className={`${TRACK} h-[3.25rem]`}>
            {beats.length === 0 && <span className="absolute inset-0 flex items-center justify-center text-[10px] text-gray-600">비트 없음</span>}
            {beats.map((beat, index) => {
              const mark = BEAT_ROLE_MARKS[beat.role] ?? BEAT_ROLE_MARKS.other;
              const placement = beatLabels[index];
              return (
                <Fragment key={`${beat.shotId}-${beat.t}-${index}`}>
                  <button
                    type="button"
                    onClick={() => onSeek(beat.t)}
                    title={`${mark.short} · ${formatTimecode(beat.t)} · ${beat.event}`}
                    aria-label={beatAriaLabel(beat)}
                    style={{ left: `${beat.leftPct}%`, transform: beatMarkerShiftCss(beat.leftPct) }}
                    className={`absolute top-0 flex h-full flex-col items-center justify-start rounded px-1 pt-1.5 hover:bg-white/10 ${FOCUS_RING}`}
                  >
                    <span className={SHAPE_CLASS[mark.shape]} aria-hidden="true" />
                  </button>
                  {placement.showLabel && (
                    <span
                      className={`pointer-events-none absolute -translate-x-1/2 whitespace-nowrap text-[9px] leading-none text-gray-300 ${BEAT_LABEL_TOP[placement.lane]}`}
                      style={{ left: `${placement.centerPct}%` }}
                      aria-hidden="true"
                    >
                      {mark.short}
                    </span>
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>
      </div>

      <div
        className="pointer-events-none absolute inset-y-0 z-30 w-0.5 bg-white/90"
        style={{ left: `calc(2.75rem + (100% - 2.75rem) * ${playheadPct / 100})` }}
        aria-hidden="true"
      />

      <div className="mt-1.5 flex justify-between text-[10px] text-gray-400">
        <span>{formatTimecode(0)}</span>
        <span className="text-gray-300">재생 위치 {formatTimecode(currentTime)}</span>
        <span>{formatTimecode(durationS)}</span>
      </div>
    </div>
  );
}
