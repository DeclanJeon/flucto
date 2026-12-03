/**
 * `analyze status`: what the agent still has to label in a prepared job dir. It reads the
 * same label files merge will read, so a file status counts is a file merge applies.
 */

import path from 'node:path';
import type { LabelingRequest } from '../../shared/agentLabelTypes.js';
import {
  LABELING_REQUEST_FILE,
  LABELS_DIR,
  listLabelFiles,
  readJsonFile,
  readLabelBatchFile,
} from './agentLabelFiles.js';

export interface LabelingStatus {
  shotCount: number;
  labeledShots: number;
  pendingBatches: string[];
  /** Batches whose file is valid but leaves some of their shots unlabeled; they still need work. */
  incompleteBatches: Array<{ batchId: string; missingShotIds: string[] }>;
  invalidBatches: Array<{ batchId: string; errors: string[] }>;
  /** JSON files in labels/ that are not labels/<batchId>.json; merge ignores them. */
  unexpectedFiles: string[];
}

/** Labeling progress of a prepared dir: which batches the agent still has to write or finish. */
export const labelingStatus = (dir: string): LabelingStatus => {
  const resolved = path.resolve(dir);
  const labelsDir = path.join(resolved, LABELS_DIR);
  const request = readJsonFile<LabelingRequest>(path.join(resolved, LABELING_REQUEST_FILE));
  if (!request) throw new Error(`${resolved} has no ${LABELING_REQUEST_FILE}; run analyze prepare on the source video first.`);
  const shotIds = new Set(request.shots.map((shot) => shot.shotId));
  const labeledShotIds = new Set<string>();
  const pendingBatches: string[] = [];
  const invalidBatches: LabelingStatus['invalidBatches'] = [];
  const validBatches: Array<{ batchId: string; shotIds: string[] }> = [];
  const labelFiles = listLabelFiles(labelsDir, request.batches.map((batch) => batch.batchId));
  for (const batch of request.batches) {
    const filePath = labelFiles.byBatch.get(batch.batchId);
    const read = filePath ? readLabelBatchFile(filePath) : null;
    if (!read) {
      pendingBatches.push(batch.batchId);
      continue;
    }
    if (!read.ok) {
      invalidBatches.push({ batchId: batch.batchId, errors: read.errors });
      continue;
    }
    validBatches.push(batch);
    for (const label of read.batch.shots) if (shotIds.has(label.shotId)) labeledShotIds.add(label.shotId);
  }
  // A shot another valid batch file labeled still counts as done, as it does in merge.
  const incompleteBatches = validBatches
    .map((batch) => ({ batchId: batch.batchId, missingShotIds: batch.shotIds.filter((shotId) => !labeledShotIds.has(shotId)) }))
    .filter((batch) => batch.missingShotIds.length > 0);
  return {
    shotCount: request.shots.length,
    labeledShots: labeledShotIds.size,
    pendingBatches,
    incompleteBatches,
    invalidBatches,
    unexpectedFiles: labelFiles.unexpected,
  };
};
