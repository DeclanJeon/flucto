import type { SegmentationMode, ShotSignals } from './analysisTypes.js';

export type BeatRole = 'anticipation' | 'launch' | 'contact' | 'reaction' | 'trace' | 'release' | 'other';
export type ShotSegment = 'action' | 'release' | 'setpiece' | 'dialogue' | 'establishing' | 'other';

export interface AgentBeat {
  t: number;
  event: string;
  role: BeatRole;
}

export interface AgentCharacter {
  ref: string;
  role?: string | null;
  expression?: string | null;
  pose?: string | null;
  gazeDirection?: string | null;
  action?: string | null;
  speakerGuess?: boolean | null;
}

export interface AgentShotLabel {
  shotId: string;
  shotSize?: string | null;
  angle?: string | null;
  composition?: string | null;
  cameraMotion?: string | null;
  cameraAxis?: string | null;
  lensFeel?: string | null;
  transitionIn?: string | null;
  technique?: string[];
  lightingType?: string | null;
  lightDirection?: string | null;
  palette?: string | null;
  contrast?: string | null;
  characters?: AgentCharacter[];
  location?: string | null;
  environment?: string | null;
  timeOfDay?: string | null;
  background?: string | null;
  props?: string[];
  directionNotes?: string | null;
  narrativeFunction?: string | null;
  screenDirection?: string | null;
  zone?: string | null;
  segment?: ShotSegment;
  threatInFrame?: boolean | null;
  lineup?: boolean | null;
  beats?: AgentBeat[];
  confidence?: number;
  unseen?: string[];
}

export interface AgentSceneProposal {
  sceneId: string;
  shotIds: string[];
  location?: string | null;
  summary?: string | null;
  rationale: string;
}

export interface AgentLabelBatch {
  batchId: string;
  labeledBy: { agent: string; model: string };
  shots: AgentShotLabel[];
  scenes?: AgentSceneProposal[];
}

export interface DialogueCue {
  startS: number;
  endS: number;
  text: string;
}

export interface ShotDialogue extends DialogueCue {
  spansCut: boolean;
}

export interface SheetRef {
  path: string;
  tiles: Array<{ index: number; t: number }>;
  hasTimecodes: boolean;
}

/**
 * Measured global image motion of one shot (ffmpeg vidstabdetect), in the
 * 480 px-wide analysis frame the signal passes use.
 *
 * These are camera-motion ESTIMATES: vidstabdetect measures how the whole
 * image moved, so a pan and a large subject crossing the frame look the same.
 * Never report them as a confirmed camera move on their own.
 */
export interface CameraMotionMeasure {
  /** Horizontal rate in px/s at the analysis width; > 0 means the image content moves left, i.e. the camera pans right. */
  panPxPerS: number;
  /** Vertical rate in px/s at the analysis width; > 0 means the image content moves up, i.e. the camera tilts down. */
  tiltPxPerS: number;
  /** Dimensionless scale change per second; > 0 means zooming in. A fast pan leaks a little into this value. null when the video's frame size is unknown. */
  zoomTrend: number | null;
  method: 'vidstabdetect';
}

export interface LabelingRequestShot {
  shotId: string;
  startS: number;
  endS: number;
  startTimecode: string;
  endTimecode: string;
  sheets: SheetRef[];
  signals: ShotSignals;
  cameraMotionMeasured: CameraMotionMeasure | null;
  dialogue: ShotDialogue[];
}

export interface LabelingRequest {
  version: 1;
  instructions: string;
  schemaPath: string;
  labelsDir: string;
  batchSize: number;
  segmentationMode: SegmentationMode;
  dialogueSource: { kind: 'subs-file' | 'platform-captions' | 'none'; language: string | null; automatic: boolean | null };
  batches: Array<{ batchId: string; shotIds: string[] }>;
  shots: LabelingRequestShot[];
}
