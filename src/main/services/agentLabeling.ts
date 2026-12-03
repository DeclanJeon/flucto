/**
 * The agent-vision commands as one import surface: `analyze prepare` (agentPrepare.ts),
 * `analyze status` (agentStatus.ts) and `analyze merge` (agentMerge.ts) over the shared
 * job-dir layout and reads of agentLabelFiles.ts.
 */

export {
  FRAMES_DIR,
  LABELING_REQUEST_FILE,
  LABELS_DIR,
  PREPARE_STATE_FILE,
  listLabelFiles,
  reusablePreparedDownload,
  type LabelFileList,
  type PrepareOptions,
  type PrepareState,
} from './agentLabelFiles.js';
export {
  batchShotIds,
  capDetailSheets,
  clampFrameTimes,
  ensureDirReadyForPrepare,
  frameEofGuardS,
  prepareAgentLabeling,
  sha256OfFile,
  type PrepareAgentLabelingDeps,
  type PrepareAgentLabelingInput,
  type PrepareAgentLabelingResult,
} from './agentPrepare.js';
export {
  mergeAgentLabels,
  type AgentMergeResult,
  type MergeAgentLabelsDeps,
  type MergeAgentLabelsOptions,
} from './agentMerge.js';
export { labelingStatus, type LabelingStatus } from './agentStatus.js';
