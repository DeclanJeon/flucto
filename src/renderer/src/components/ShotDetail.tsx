import { Info } from 'lucide-react';
import type { TimelineScene, TimelineShot } from '../../../shared/timelineModel';
import {
  BEAT_ROLE_MARKS,
  CAMERA_SIGN_HINT,
  MISSING_VALUE,
  cameraMeasureText,
  formatShotDuration,
  formatTimecode,
  shotLabelRows,
} from '../../../shared/timelineViewerFormat';

interface ShotDetailProps {
  shot: TimelineShot | null;
  scene: TimelineScene | null;
  onSeek: (seconds: number) => void;
}

const BADGE = 'rounded-full border px-2 py-0.5 text-[10px] font-medium';
const SECTION = 'rounded-xl border border-white/10 bg-black/25 p-3';
const FOCUS_RING = 'focus:outline-none focus:ring-2 focus:ring-violet-300 focus-visible:ring-2 focus-visible:ring-violet-300';

export function ShotDetail({ shot, scene, onSeek }: ShotDetailProps) {
  if (!shot) {
    return <p className={`${SECTION} text-xs text-gray-400`}>재생 위치에 해당하는 컷이 없습니다.</p>;
  }
  const label = shot.label;
  const characters = label?.characters ?? [];
  const beats = label?.beats ?? [];
  const unseen = label?.unseen ?? [];

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-base font-bold text-white">{shot.shotId}</h3>
        <span className="text-xs text-gray-300">{formatTimecode(shot.startS)}–{formatTimecode(shot.endS)}</span>
        <span className="text-xs text-gray-500">{formatShotDuration(shot.startS, shot.endS)}</span>
        <span className="text-xs text-gray-400">
          씬 {shot.sceneId}{scene?.fallback ? ' · 자동 묶음' : ''}{scene?.location ? ` · ${scene.location}` : ''}
        </span>
      </header>

      {!label && (
        <p className="rounded-xl border border-amber-300/25 bg-amber-300/5 p-3 text-xs text-amber-100">
          라벨 없음: 신호 정보만 있습니다.
        </p>
      )}

      <section className={SECTION}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-gray-200">라벨</h4>
          <span className={`${BADGE} border-violet-300/30 bg-violet-500/15 text-violet-100`}>에이전트 추정값 (INFERRED)</span>
        </div>
        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {shotLabelRows(label).map((row) => (
            <div key={row.key} className="min-w-0">
              <dt className="text-[10px] text-gray-400">{row.name}</dt>
              <dd className="text-xs break-words text-gray-100">{row.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className={SECTION}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-gray-200">측정 카메라 움직임</h4>
          <span className={`${BADGE} border-emerald-300/30 bg-emerald-400/10 text-emerald-100`}>측정값 (OBSERVED)</span>
        </div>
        <p className="flex items-start gap-1.5 text-xs text-gray-100" title={CAMERA_SIGN_HINT}>
          <Info size={13} className="mt-0.5 shrink-0 text-gray-400" aria-hidden="true" />
          <span className="break-words">{cameraMeasureText(shot.camera)}</span>
        </p>
        <p className="mt-1 text-[10px] leading-4 text-gray-400">{CAMERA_SIGN_HINT}</p>
      </section>

      <section className={SECTION}>
        <h4 className="mb-2 text-xs font-semibold text-gray-200">인물</h4>
        {characters.length === 0 ? (
          <p className="text-xs text-gray-400">{MISSING_VALUE}</p>
        ) : (
          <ul className="space-y-1.5">
            {characters.map((character, index) => (
              <li key={`${character.ref}-${index}`} className="text-xs text-gray-100">
                <span className="font-semibold">{character.ref || MISSING_VALUE}</span>
                <span className="text-gray-400"> · 표정 {character.expression?.trim() || MISSING_VALUE} · 동작 {character.action?.trim() || MISSING_VALUE}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={SECTION}>
        <h4 className="mb-2 text-xs font-semibold text-gray-200">비트</h4>
        {beats.length === 0 ? (
          <p className="text-xs text-gray-400">{MISSING_VALUE}</p>
        ) : (
          <ul className="space-y-1">
            {beats.map((beat, index) => (
              <li key={`${beat.t}-${index}`}>
                <button
                  type="button"
                  onClick={() => onSeek(beat.t)}
                  className={`flex w-full items-baseline gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-white/10 ${FOCUS_RING}`}
                >
                  <span className="shrink-0 rounded border border-white/15 px-1 text-[10px] text-gray-300">{(BEAT_ROLE_MARKS[beat.role] ?? BEAT_ROLE_MARKS.other).short}</span>
                  <span className="shrink-0 text-[11px] text-gray-400">{formatTimecode(beat.t)}</span>
                  <span className="min-w-0 break-words text-gray-100">{beat.event.trim() || MISSING_VALUE}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={SECTION}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-gray-200">대사</h4>
          <span className={`${BADGE} border-sky-300/30 bg-sky-400/10 text-sky-100`}>자막 (SOURCE_CONFIRMED)</span>
        </div>
        {shot.dialogue.length === 0 ? (
          <p className="text-xs text-gray-400">{MISSING_VALUE}</p>
        ) : (
          <ul className="space-y-1">
            {shot.dialogue.map((cue, index) => (
              <li key={`${cue.startS}-${index}`}>
                <button
                  type="button"
                  onClick={() => onSeek(cue.startS)}
                  className={`flex w-full items-baseline gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-white/10 ${FOCUS_RING}`}
                >
                  <span className="shrink-0 text-[11px] text-gray-400">{formatTimecode(cue.startS)}</span>
                  <span className="min-w-0 break-words text-gray-100">{cue.text.trim() || MISSING_VALUE}</span>
                  {cue.spansCut && <span className="shrink-0 text-[10px] text-amber-200">컷 걸침</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={SECTION}>
        <h4 className="mb-1 text-xs font-semibold text-gray-200">확인 못한 항목</h4>
        <p className="text-xs break-words text-gray-300">{unseen.length === 0 ? MISSING_VALUE : unseen.join(', ')}</p>
      </section>
    </div>
  );
}
