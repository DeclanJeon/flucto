/**
 * Shared reads of a prepared job dir: `status` and `merge` must agree on which file
 * belongs to which batch, and the CLI asks the same prepare state whether a URL it is
 * about to download is already on disk.
 */

import fs from 'node:fs';
import path from 'node:path';

export const PREPARE_STATE_FILE = 'prepare-state.json';

export interface LabelFileList {
  /** batchId → labels/<batchId>.json; only an exact-case file name counts as that batch. */
  byBatch: Map<string, string>;
  /** Other JSON files in labels/, sorted; merge and status both ignore them. */
  unexpected: string[];
}

/**
 * `labels/<batchId>.json` is matched case-sensitively even on a case-insensitive
 * filesystem, so `b001.json` is an unexpected file for status and merge alike.
 */
export const listLabelFiles = (labelsDir: string, batchIds: string[]): LabelFileList => {
  let entries: string[];
  try {
    entries = fs.readdirSync(labelsDir);
  } catch {
    entries = [];
  }
  const batchIdByFileName = new Map(batchIds.map((batchId) => [`${batchId}.json`, batchId]));
  const byBatch = new Map<string, string>();
  const unexpected: string[] = [];
  // Sorted so merge reads B001 before B002 and a later batch wins a repeated shot.
  for (const name of entries.sort()) {
    const batchId = batchIdByFileName.get(name);
    if (batchId !== undefined) byBatch.set(batchId, path.join(labelsDir, name));
    else if (name.toLowerCase().endsWith('.json')) unexpected.push(name);
  }
  return { byBatch, unexpected };
};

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
