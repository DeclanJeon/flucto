import type { SegmentationMode, ShotSignals, TransitionRefinementSummary } from './analysisTypes.js';

export type BeatRole = 'anticipation' | 'launch' | 'contact' | 'reaction' | 'trace' | 'release' | 'other';
export type ShotSegment = 'action' | 'release' | 'setpiece' | 'dialogue' | 'establishing' | 'other';

/**
 * Closed label vocabularies. They must stay identical to the enums in
 * schemas/agent-labels.v1.schema.json, which is what actually rejects a batch file.
 */
export const SHOT_SIZES = ['macro', 'ecu', 'cu', 'mcu', 'ms', 'fs', 'ws', 'ews', 'topdown', 'other'] as const;
export const SHOT_ANGLES = ['low', 'eye', 'high', 'top', 'pov', 'ots', 'dutch', 'other'] as const;
export const CAMERA_MOTIONS = ['static', 'track', 'handheld', 'whip', 'push', 'pull', 'orbit', 'crane', 'tilt', 'pan', 'zoom', 'other'] as const;

/** DES-12 threat-in-frame levels: whether the threat appears none / as a shadow / partly / fully. */
export const THREAT_LEVELS = ['none', 'shadow', 'part', 'full'] as const;
/** DES-12 role of this cut in the call-and-response round (shot level; AgentBeat.role is the per-beat role). */
export const SHOT_BEAT_ROLES = ['setup', 'attack', 'crisis', 'counter', 'reaction', 'aftermath', 'emotion'] as const;

export type ShotSize = typeof SHOT_SIZES[number];
export type ShotAngle = typeof SHOT_ANGLES[number];
export type CameraMotion = typeof CAMERA_MOTIONS[number];
export type ThreatLevel = typeof THREAT_LEVELS[number];
export type ShotBeatRole = typeof SHOT_BEAT_ROLES[number];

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
  shotSize?: ShotSize | null;
  angle?: ShotAngle | null;
  composition?: string | null;
  cameraMotion?: CameraMotion | null;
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
  segment?: ShotSegment | null;
  threatInFrame?: ThreatLevel | null;
  beatRole?: ShotBeatRole | null;
  lineup?: boolean | null;
  beats?: AgentBeat[];
  /** 0–1 as the agent reported it; null when it could not judge. */
  confidence?: number | null;
  unseen?: string[];
  splitAt?: number[];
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
 * Measured global image motion of one shot, in the 480 px-wide analysis frame
 * the signal passes use. `method` says which pass produced it: `vidstabdetect`
 * when the ffmpeg build carries vid.stab (GPL), `frame-estimate` when the
 * bundled LGPL ffmpeg only handed over decoded frames and Flucto matched them.
 *
 * These are camera-motion ESTIMATES: neither pass can tell a camera move from a
 * large subject crossing the frame, so a pan and a big moving object look the same.
 * Never report them as a confirmed camera move on their own.
 */
export interface CameraMotionMeasure {
  /** Horizontal rate in px/s at the analysis width; > 0 means the image content moves left, i.e. the camera pans right. */
  panPxPerS: number;
  /** Vertical rate in px/s at the analysis width; > 0 means the image content moves up, i.e. the camera tilts down. */
  tiltPxPerS: number;
  /** Dimensionless scale change per second; > 0 means zooming in. A fast pan leaks a little into this value. null when the video's frame size is unknown. */
  zoomTrend: number | null;
  method: 'vidstabdetect' | 'frame-estimate';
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
  transitions?: TransitionRefinementSummary;
  dialogueSource: { kind: 'subs-file' | 'platform-captions' | 'none'; language: string | null; automatic: boolean | null };
  batches: Array<{ batchId: string; shotIds: string[] }>;
  shots: LabelingRequestShot[];
}
