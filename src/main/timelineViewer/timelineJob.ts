/**
 * Reads a merged analysis job folder for the desktop timeline viewer. The viewer reads one
 * file per folder — `timeline.json` — and the only other path it may touch is the source video
 * that file names.
 */

import fs from 'node:fs';
import path from 'node:path';
import { TIMELINE_JSON_FILE, parseTimelineJson, type TimelineModel } from '../../shared/timelineModel.js';

/** Container extensions the viewer will hand to the media protocol and the video picker. */
export const VIDEO_FILE_EXTENSIONS = ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi'] as const;

export interface TimelineJob {
  model: TimelineModel;
  /** The source video, or null when it cannot be played; then `videoMissing` is true. */
  videoPath: string | null;
  videoMissing: boolean;
}

const statOrNull = (target: string): fs.Stats | null => {
  try {
    return fs.statSync(target);
  } catch {
    return null;
  }
};

const realPathOrNull = (target: string): string | null => {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
};

/**
 * The real file to serve for `filePath`, or null when it is not a playable video. The extension is
 * judged on the resolved path, so a symlink named `x.mp4` cannot pass a non-video file off as one.
 */
export const resolveUsableVideoPath = (filePath: string): string | null => {
  if (!filePath) return null;
  const real = realPathOrNull(path.resolve(filePath));
  if (real === null) return null;
  const extension = path.extname(real).slice(1).toLowerCase();
  if (!(VIDEO_FILE_EXTENSIONS as readonly string[]).includes(extension)) return null;
  return statOrNull(real)?.isFile() === true ? real : null;
};

/** True only for an existing regular file with a supported video extension. */
export const isUsableVideoPath = (filePath: string): boolean => resolveUsableVideoPath(filePath) !== null;

/** Loads `<dir>/timeline.json`; a moved or unplayable source video is reported, not an error. */
export const loadTimelineJob = (dir: string): TimelineJob => {
  const resolved = path.resolve(dir);
  const dirStat = statOrNull(resolved);
  if (!dirStat) throw new Error(`폴더를 찾을 수 없습니다: ${resolved}`);
  if (!dirStat.isDirectory()) throw new Error(`분석 작업 폴더를 선택하세요. 폴더가 아닙니다: ${resolved}`);

  const timelinePath = path.join(resolved, TIMELINE_JSON_FILE);
  if (statOrNull(timelinePath)?.isFile() !== true) {
    throw new Error(`이 폴더에 ${TIMELINE_JSON_FILE}이 없습니다. \`flucto analyze merge ${resolved}\`를 다시 실행한 뒤 열어 주세요.`);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(timelinePath, 'utf8'));
  } catch (error: unknown) {
    throw new Error(`${TIMELINE_JSON_FILE}을 읽을 수 없습니다: ${error instanceof Error ? error.message : String(error)}`);
  }

  const parsed = parseTimelineJson(raw);
  if (!parsed.ok) throw new Error(`${TIMELINE_JSON_FILE} 형식이 올바르지 않습니다:\n${parsed.errors.join('\n')}`);

  const videoPath = resolveUsableVideoPath(parsed.model.source.videoPath);
  return { model: parsed.model, videoPath, videoMissing: videoPath === null };
};
