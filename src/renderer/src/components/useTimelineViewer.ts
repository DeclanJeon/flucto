import { useCallback, useEffect, useRef, useState } from 'react';
import { adjacentShot, shotAt } from '../../../shared/timelineModel';
import type { TimelineJobResult } from '../../../shared/timelineModel';
import { formatTimecode } from '../../../shared/timelineViewerFormat';

/** How far the picked video's length may differ from the analysed length before the viewer warns. */
const DURATION_TOLERANCE_S = 1;

const errorMessage = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause));

/**
 * Job loading, video binding and playhead state for TimelineViewer. The playhead follows the video
 * with requestAnimationFrame while it plays and with `timeupdate` otherwise; without a playable
 * video the same state acts as a virtual playhead that clicks and the arrow keys move.
 */
export const useTimelineViewer = () => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [jobDir, setJobDir] = useState('');
  const [job, setJob] = useState<TimelineJobResult | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoFailed, setVideoFailed] = useState(false);
  const [durationWarning, setDurationWarning] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);

  const model = job?.model ?? null;
  const videoAvailable = Boolean(videoUrl) && !videoFailed;
  const currentShot = model ? shotAt(model, currentTime) : null;

  useEffect(() => {
    const video = videoRef.current;
    if (!playing || !video) return;
    let frame = requestAnimationFrame(function tick() {
      setCurrentTime(video.currentTime);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const loadJob = useCallback(async (dir: string) => {
    setLoading(true);
    setError('');
    try {
      const result = await window.api.loadTimelineJob(dir);
      setJob(result);
      setVideoUrl(result.videoUrl);
      setVideoFailed(false);
      setDurationWarning('');
      setCurrentTime(0);
      setPlaying(false);
    } catch (cause) {
      setJob(null);
      setVideoUrl(null);
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  const pickJob = useCallback(async () => {
    setError('');
    try {
      const dir = await window.api.pickTimelineJobDirectory();
      if (!dir) return;
      setJobDir(dir);
      await loadJob(dir);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, [loadJob]);

  const reloadJob = useCallback(() => {
    if (jobDir) void loadJob(jobDir);
  }, [jobDir, loadJob]);

  const seek = useCallback((seconds: number) => {
    const limit = job?.model.source.durationS ?? 0;
    const target = Math.min(Math.max(0, seconds), limit);
    setCurrentTime(target);
    const video = videoRef.current;
    if (video && videoAvailable) video.currentTime = target;
  }, [job, videoAvailable]);

  const stepShot = useCallback((delta: -1 | 1) => {
    if (!model || !currentShot) return;
    const next = adjacentShot(model, currentShot.shotId, delta);
    if (next) seek(next.startS);
  }, [currentShot, model, seek]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !videoAvailable) return;
    if (video.paused) void video.play().catch(() => setVideoFailed(true));
    else video.pause();
  }, [videoAvailable]);

  const selectVideo = useCallback(async () => {
    setError('');
    try {
      const url = await window.api.selectTimelineVideo();
      if (!url) return;
      setVideoUrl(url);
      setVideoFailed(false);
      setDurationWarning('');
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  /** Warns instead of refusing: a different length usually means a re-encode of the same video. */
  const checkVideoDuration = useCallback(() => {
    const video = videoRef.current;
    const expected = job?.model.source.durationS;
    if (!video || expected === undefined || !Number.isFinite(video.duration)) return;
    const gap = Math.abs(video.duration - expected);
    setDurationWarning(gap > DURATION_TOLERANCE_S
      ? `선택한 영상 길이(${formatTimecode(video.duration)})가 분석 당시 길이(${formatTimecode(expected)})와 ${gap.toFixed(1)}초 다릅니다. 다른 영상일 수 있습니다.`
      : '');
  }, [job]);

  const reset = useCallback(() => {
    setPlaying(false);
    setCurrentTime(0);
  }, []);

  return {
    videoRef,
    jobDir,
    job,
    model,
    videoUrl,
    videoAvailable,
    videoFailed,
    durationWarning,
    error,
    loading,
    currentTime,
    playing,
    currentShot,
    pickJob,
    reloadJob,
    seek,
    stepShot,
    togglePlay,
    selectVideo,
    checkVideoDuration,
    reset,
    setCurrentTime,
    setPlaying,
    setVideoFailed,
  };
};
