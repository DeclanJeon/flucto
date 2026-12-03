import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { videoFallbackNotice } from '../../../shared/timelineViewerFormat';
import { createPortal } from 'react-dom';
import { AlertTriangle, FolderOpen, GanttChart, Loader2, RotateCcw, VideoOff } from 'lucide-react';
import { ShotDetail } from './ShotDetail';
import { TimelineBars } from './TimelineBars';
import { TimelineErrorBoundary } from './TimelineErrorBoundary';
import { useTimelineViewer } from './useTimelineViewer';

interface TimelineViewerProps {
  inline?: boolean;
}

const TOOLBAR_BUTTON = 'flex shrink-0 items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-xs text-gray-200 hover:bg-white/10 disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-violet-300';
const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])';

/** Reads a job folder's timeline.json and plays it back: video, three timeline rows and the shot detail. */
export function TimelineViewer({ inline = false }: TimelineViewerProps) {
  const [open, setOpen] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const {
    videoRef, jobDir, model, videoUrl, videoAvailable, videoFailed, durationWarning, error, loading,
    currentTime, playing, currentShot, pickJob, reloadJob, seek, stepShot, togglePlay, selectVideo,
    checkVideoDuration, reset, setCurrentTime, setPlaying, setVideoFailed,
  } = useTimelineViewer();

  useEffect(() => {
    if (!open) {
      reset();
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    dialogRef.current?.focus();
    // Closing must put the keyboard back where it came from, not at the top of the page.
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      triggerRef.current?.focus();
    };
  }, [open, reset]);

  useEffect(() => {
    if (open && model) bodyRef.current?.focus();
  }, [open, model]);

  /** Tab stays inside the dialog while it is open, so the keyboard cannot wander into the page behind it. */
  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab' || !dialogRef.current) return;
    const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((element) => element.offsetParent !== null);
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === dialogRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  /** Arrow keys move between cuts; Space plays only while the body itself has focus, so the native video controls keep theirs. */
  const onBodyKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const tag = target.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'video' || target.isContentEditable) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stepShot(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      stepShot(1);
    } else if (event.key === ' ' && target === event.currentTarget) {
      event.preventDefault();
      togglePlay();
    }
  };

  const scene = model && currentShot ? model.scenes.find((item) => item.sceneId === currentShot.sceneId) ?? null : null;
  // A video the picker accepted but Chromium cannot decode must not read as a missing file.
  const fallbackNotice = videoFallbackNotice(Boolean(videoUrl) && videoFailed);

  const modal = open ? (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="timeline-viewer-title"
        tabIndex={-1}
        onKeyDown={onDialogKeyDown}
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#151518] text-gray-100 shadow-2xl focus:outline-none"
      >
        <header className="flex shrink-0 flex-wrap items-start justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-[0.2em] text-violet-300">Timeline viewer</p>
            <h2 id="timeline-viewer-title" className="mt-1 text-lg font-bold">타임라인 뷰어</h2>
            <p className="mt-1 truncate text-[11px] text-gray-500" title={jobDir}>{jobDir || 'analyze merge로 만든 작업 폴더를 열어 주세요.'}</p>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => void pickJob()} disabled={loading} className={TOOLBAR_BUTTON}><FolderOpen size={14} aria-hidden="true" />작업 폴더 열기</button>
            {jobDir && <button type="button" onClick={reloadJob} disabled={loading} className={TOOLBAR_BUTTON} aria-label="다시 불러오기" title="다시 불러오기"><RotateCcw size={14} aria-hidden="true" /></button>}
            <button type="button" onClick={() => setOpen(false)} aria-label="닫기" className="rounded-full px-3 py-1 text-gray-400 hover:bg-white/10">✕</button>
          </div>
        </header>

        <div ref={bodyRef} tabIndex={-1} onKeyDown={onBodyKeyDown} className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden p-5 focus:outline-none">
          {error && (
            <p role="alert" className="flex gap-2 rounded-xl border border-red-400/30 bg-red-500/10 p-3 text-xs leading-5 text-red-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          )}
          {loading && <p className="flex items-center gap-2 text-xs text-gray-300"><Loader2 size={14} className="animate-spin text-violet-300" aria-hidden="true" />timeline.json을 읽는 중…</p>}

          {!model && !loading && (
            <div className="rounded-2xl border border-dashed border-white/15 bg-black/25 p-8 text-center text-xs leading-6 text-gray-400">
              <p><code className="rounded bg-white/10 px-1 py-0.5">flucto analyze merge</code>가 만든 작업 폴더를 열면 영상·컷·라벨을 함께 볼 수 있습니다.</p>
              <p className="mt-1 text-gray-500">폴더 안의 timeline.json만 읽습니다.</p>
            </div>
          )}

          {model && (
            <TimelineErrorBoundary resetKey={model}>
              {videoAvailable && videoUrl ? (
                <video
                  ref={videoRef}
                  src={videoUrl}
                  controls
                  className="max-h-[40vh] w-full rounded-xl bg-black"
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onTimeUpdate={(event) => { if (!playing) setCurrentTime(event.currentTarget.currentTime); }}
                  onLoadedMetadata={checkVideoDuration}
                  onError={() => setVideoFailed(true)}
                />
              ) : (
                <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-amber-300/40 bg-amber-300/5 px-4 py-6 text-center">
                  <VideoOff size={20} className="text-amber-200" aria-hidden="true" />
                  <p className="text-sm font-semibold text-amber-100">{fallbackNotice.title}</p>
                  <p className="text-[11px] leading-5 text-gray-400">{fallbackNotice.detail}</p>
                  <p className="max-w-full truncate text-[11px] text-gray-500" title={model.source.videoPath}>{model.source.videoPath}</p>
                  <button type="button" onClick={() => void selectVideo()} className={TOOLBAR_BUTTON}><FolderOpen size={14} aria-hidden="true" />영상 다시 선택</button>
                </div>
              )}

              {durationWarning && (
                <p className="flex gap-2 rounded-xl border border-amber-300/25 bg-amber-300/5 p-2.5 text-[11px] leading-5 text-amber-100">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">{durationWarning}</span>
                </p>
              )}

              <div className="rounded-2xl border border-white/10 bg-black/20 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-500">
                  <span className="truncate" title={model.source.videoName}>{model.source.videoName} · 컷 {model.shots.length}개 · 씬 {model.scenes.length}개</span>
                  <span>←/→ 이전·다음 컷 · Space 재생/일시정지</span>
                </div>
                <TimelineBars model={model} currentTime={currentTime} activeShotId={currentShot?.shotId ?? null} onSeek={seek} />
              </div>

              <ShotDetail shot={currentShot} scene={scene} onSeek={seek} />
            </TimelineErrorBoundary>
          )}
        </div>
      </section>
    </div>
  ) : null;

  const triggerButton = (
    <button
      ref={triggerRef}
      type="button"
      onClick={() => setOpen(true)}
      title="타임라인 뷰어"
      aria-label="타임라인 뷰어"
      className={
        inline
          ? 'p-2 hover:bg-white/10 rounded-full transition-colors text-gray-400 hover:text-white'
          : 'rounded-full border border-white/10 bg-[#1c1c1e]/90 p-2 text-gray-300 shadow-lg backdrop-blur-sm hover:bg-white/10 hover:text-white'
      }
    >
      <GanttChart className="h-5 w-5" aria-hidden="true" />
    </button>
  );

  return (
    <>
      {inline ? triggerButton : <div className="fixed right-40 top-4 z-50">{triggerButton}</div>}
      {modal && typeof document !== 'undefined' ? createPortal(modal, document.body) : modal}
    </>
  );
}
