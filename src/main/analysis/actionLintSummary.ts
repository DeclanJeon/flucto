/**
 * DES-12 action_lint.py compatible summary metrics, causal chain formatting,
 * and segment mapping for `action_shots.csv` and `analyze merge`.
 */

import type { AgentBeat, BeatRole } from '../../shared/agentLabelTypes.js';
import { CAMERA_MOTIONS, SHOT_ANGLES, SHOT_BEAT_ROLES, SHOT_SIZES, THREAT_LEVELS } from '../../shared/agentLabelTypes.js';

export interface ActionShotRow {
  cut: string;
  t_start: number;
  t_end: number;
  segment: string;
  zone: string;
  screen_dir: string;
  shot_size: string;
  angle: string;
  camera_move: string;
  threat_in_frame: string;
  beat_role: string;
  cause_chain: string;
  lineup: string;
}

export interface ActionLintFinding {
  code: string;
  target: string;
  message: string;
}

export interface ActionLintMetrics {
  totalCuts: number;
  actionCuts: number;
  setpieceCuts: number;
  releaseCuts: number;
  actionAslS: number | null;
  macroEcuRatio: number | null;
  dynamicAngleRatio: number | null;
  threatRatio: number | null;
  movingCameraRatio: number | null;
  lineupCount: number;
}

export interface ActionLintSummary {
  passed: boolean;
  metrics: ActionLintMetrics;
  findings: ActionLintFinding[];
}

const UNKNOWN = 'UNKNOWN';
const DES12_SHOT_SIZES = new Set<string>(SHOT_SIZES.filter((value) => value !== 'other'));
const DES12_ANGLES = new Set<string>(SHOT_ANGLES.filter((value) => value !== 'other'));
const DES12_CAMERA_MOVES = new Set<string>(CAMERA_MOTIONS.filter((value) => value !== 'other' && value !== 'zoom'));
const DES12_MOVING_MOVES = new Set<string>(CAMERA_MOTIONS.filter((value) => value !== 'other' && value !== 'zoom' && value !== 'static'));
const DES12_THREAT_LEVELS = new Set<string>(THREAT_LEVELS);
const DES12_ACTIVE_THREAT = new Set<string>(['shadow', 'part', 'full']);
const DES12_BEAT_ROLES = new Set<string>(SHOT_BEAT_ROLES);
const DES12_SEGMENTS = new Set<string>(['action', 'setpiece', 'release']);
const DES12_CLOSE_INSERTS = new Set<string>(['macro', 'ecu', 'cu']);
const DES12_MACRO_ECU = new Set<string>(['macro', 'ecu']);
const DES12_DYNAMIC_ANGLES = new Set<string>(['low', 'top', 'pov']);
const DES12_WIDE_SPACE = new Set<string>(['ws', 'ews', 'fs', 'topdown']);
const CHAINED_ROLES = new Set<string>(['attack', 'counter']);

const BEAT_ROLE_ORDER: Record<BeatRole, number> = {
  anticipation: 0,
  launch: 1,
  contact: 2,
  reaction: 3,
  trace: 4,
  release: 5,
  other: 6,
};

const round3 = (value: number): number => Math.round(value * 1000) / 1000;
const share = (rows: ActionShotRow[], test: Set<string>, field: keyof ActionShotRow): number =>
  rows.length > 0 ? rows.filter((row) => test.has(String(row[field]))).length / rows.length : 1;

/** Maps agent segment labels into DES-12 action_lint segments (`dialogue` and `establishing` -> `release`). */
export const mapActionSegment = (value: string | null | undefined): string => {
  if (value === 'dialogue' || value === 'establishing') return 'release';
  return value && DES12_SEGMENTS.has(value) ? value : UNKNOWN;
};

/**
 * Formats shot beats into a `cause_chain` string (`a > b > c > d`).
 * Sorts chronologically by `t` and tie-breaks equal timestamps by DES-12 causal role order.
 */
export const formatCauseChain = (beats: AgentBeat[]): string => {
  const ordered = [...beats]
    .filter((beat) => beat.event.trim().length > 0)
    .sort((left, right) => left.t - right.t || (BEAT_ROLE_ORDER[left.role] ?? 6) - (BEAT_ROLE_ORDER[right.role] ?? 6));
  return ordered.length > 0 ? ordered.map((beat) => beat.event.trim()).join(' > ') : UNKNOWN;
};

const DEFAULT_LIMITS = {
  maxAsl: 2.5,
  minInsert: 0.2,
  minDynamicAngle: 0.2,
  minThreat: 0.6,
  minMoving: 0.4,
  maxAslSetpiece: 2.2,
  minMovingSetpiece: 0.6,
} as const;

/** Evaluates DES-12 `action_lint.py` rules (`AL00`–`AL13`) and returns summary metrics + findings. */
export const summarizeActionShots = (rows: ActionShotRow[]): ActionLintSummary => {
  const findings: ActionLintFinding[] = [];
  const allowed: Array<[keyof ActionShotRow, Set<string>]> = [
    ['shot_size', DES12_SHOT_SIZES],
    ['angle', DES12_ANGLES],
    ['camera_move', DES12_CAMERA_MOVES],
    ['threat_in_frame', DES12_THREAT_LEVELS],
    ['beat_role', DES12_BEAT_ROLES],
    ['segment', DES12_SEGMENTS],
  ];

  let previousEnd: number | null = null;
  let previousLook: string | null = null;

  for (const row of rows) {
    const cut = row.cut || '?';
    for (const [field, valid] of allowed) {
      const value = String(row[field]);
      if (!valid.has(value)) {
        findings.push({ code: 'AL00', target: cut, message: `${String(field)}=${value} not in DES-12 vocabulary` });
      }
    }
    if (!Number.isFinite(row.t_start) || !Number.isFinite(row.t_end)) {
      findings.push({ code: 'AL00', target: cut, message: 'non-numeric time' });
      continue;
    }
    if (row.t_end <= row.t_start || (previousEnd !== null && Math.abs(row.t_start - previousEnd) > 1e-6)) {
      findings.push({ code: 'AL10', target: cut, message: `cut ${row.t_start}-${row.t_end} does not continue from ${previousEnd}` });
    }
    previousEnd = row.t_end;

    if (!row.zone.trim() || !row.screen_dir.trim()) {
      findings.push({ code: 'AL07', target: cut, message: 'zone and screen_dir are required for spatial continuity' });
    }
    if (row.segment === 'release') {
      previousLook = null;
      continue;
    }
    if (row.lineup === 'yes') {
      findings.push({
        code: 'AL06',
        target: cut,
        message: row.segment === 'setpiece'
          ? 'frontal lineup tableau inside the set-piece'
          : 'frontal lineup tableau inside the action segment',
      });
    }
    if (CHAINED_ROLES.has(row.beat_role) && (row.cause_chain.match(/>/g)?.length ?? 0) < 3) {
      findings.push({ code: 'AL08', target: cut, message: 'attack/counter needs wind-up>launch>contact>reaction(>trace)' });
    }
    const look = `${row.shot_size}|${row.angle}|${row.camera_move}`;
    if (look === previousLook) {
      findings.push({ code: 'AL09', target: cut, message: `same size/angle/move as previous action cut: ${look}` });
    }
    previousLook = look;
  }

  const piece = rows.filter((row) => row.segment === 'setpiece');
  if (piece.length > 0) {
    const pasl = piece.reduce((sum, row) => sum + Math.max(0, row.t_end - row.t_start), 0) / piece.length;
    if (pasl > DEFAULT_LIMITS.maxAslSetpiece) {
      findings.push({ code: 'AL11', target: 'setpiece', message: `set-piece ASL ${pasl.toFixed(2)}s > ${DEFAULT_LIMITS.maxAslSetpiece}s` });
    }
    if (share(piece, DES12_MOVING_MOVES, 'camera_move') < DEFAULT_LIMITS.minMovingSetpiece) {
      findings.push({ code: 'AL12', target: 'setpiece', message: `moving camera in < ${Math.round(DEFAULT_LIMITS.minMovingSetpiece * 100)}% of set-piece cuts` });
    }
    if (share(piece, DES12_CLOSE_INSERTS, 'shot_size') < 0.3 || share(piece, DES12_WIDE_SPACE, 'shot_size') < 0.15) {
      findings.push({ code: 'AL13', target: 'setpiece', message: 'set-piece needs both close inserts (>=30%) and wide space shots (>=15%)' });
    }
  }

  const action = rows.filter((row) => row.segment === 'action');
  const actionAslS = action.length > 0
    ? round3(action.reduce((sum, row) => sum + Math.max(0, row.t_end - row.t_start), 0) / action.length)
    : null;
  const macroEcuRatio = action.length > 0 ? round3(share(action, DES12_MACRO_ECU, 'shot_size')) : null;
  const dynamicAngleRatio = action.length > 0 ? round3(share(action, DES12_DYNAMIC_ANGLES, 'angle')) : null;
  const threatRatio = action.length > 0 ? round3(share(action, DES12_ACTIVE_THREAT, 'threat_in_frame')) : null;
  const movingCameraRatio = action.length > 0 ? round3(share(action, DES12_MOVING_MOVES, 'camera_move')) : null;

  if (action.length > 0 && actionAslS !== null && macroEcuRatio !== null && dynamicAngleRatio !== null && threatRatio !== null && movingCameraRatio !== null) {
    if (actionAslS > DEFAULT_LIMITS.maxAsl) {
      findings.push({ code: 'AL01', target: 'action', message: `action ASL ${actionAslS.toFixed(2)}s > ${DEFAULT_LIMITS.maxAsl}s` });
    }
    if (macroEcuRatio < DEFAULT_LIMITS.minInsert) {
      findings.push({ code: 'AL02', target: 'action', message: `macro/ECU inserts < ${Math.round(DEFAULT_LIMITS.minInsert * 100)}%` });
    }
    if (dynamicAngleRatio < DEFAULT_LIMITS.minDynamicAngle) {
      findings.push({ code: 'AL03', target: 'action', message: `low/top/POV angles < ${Math.round(DEFAULT_LIMITS.minDynamicAngle * 100)}%` });
    }
    if (threatRatio < DEFAULT_LIMITS.minThreat) {
      findings.push({ code: 'AL04', target: 'action', message: `threat visible in < ${Math.round(DEFAULT_LIMITS.minThreat * 100)}% of action cuts` });
    }
    if (movingCameraRatio < DEFAULT_LIMITS.minMoving) {
      findings.push({ code: 'AL05', target: 'action', message: `moving camera in < ${Math.round(DEFAULT_LIMITS.minMoving * 100)}% of action cuts` });
    }
  }

  return {
    passed: findings.length === 0,
    metrics: {
      totalCuts: rows.length,
      actionCuts: action.length,
      setpieceCuts: piece.length,
      releaseCuts: rows.filter((row) => row.segment === 'release').length,
      actionAslS,
      macroEcuRatio,
      dynamicAngleRatio,
      threatRatio,
      movingCameraRatio,
      lineupCount: rows.filter((row) => row.lineup === 'yes').length,
    },
    findings,
  };
};
