/** Shared reads of a prepared job dir, outside the prepare/merge pipeline itself. */

import fs from 'node:fs';
import path from 'node:path';

export const PREPARE_STATE_FILE = 'prepare-state.json';

/** Path of the video a previous `analyze prepare` downloaded into `jobDir` for this URL, if it is still there. */
export const reusablePreparedDownload = (jobDir: string, sourceUrl: string): string | null => {
  try {
    const state = JSON.parse(fs.readFileSync(path.join(jobDir, PREPARE_STATE_FILE), 'utf8')) as { sourceUrl?: unknown; videoPath?: unknown };
    if (state.sourceUrl === sourceUrl && typeof state.videoPath === 'string' && fs.existsSync(state.videoPath)) return state.videoPath;
  } catch {
    // No usable earlier state: download again.
  }
  return null;
};
