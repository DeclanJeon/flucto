/**
 * Cross-cut continuity drift summary computed across consecutive labeled shots
 * during `analyze merge`.
 */

import type { AgentShotLabel } from '../../shared/agentLabelTypes.js';

export interface ContinuityTransitionDiff {
  fromShotId: string;
  toShotId: string;
  sameScene: boolean;
  charactersAdded: string[];
  charactersDropped: string[];
  propsAdded: string[];
  propsDropped: string[];
  screenDirectionFlipped: boolean;
  severity: 'info' | 'warning';
}

export interface ContinuityDiffSummary {
  transitionsChecked: number;
  warningCount: number;
  changes: ContinuityTransitionDiff[];
}

const normalizeMap = (items: string[]): Map<string, string> => {
  const result = new Map<string, string>();
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!result.has(key)) result.set(key, trimmed);
  }
  return result;
};

const diffSets = (prev: Map<string, string>, curr: Map<string, string>): { added: string[]; dropped: string[] } => {
  const added: string[] = [];
  const dropped: string[] = [];
  for (const [key, display] of curr) {
    if (!prev.has(key)) added.push(display);
  }
  for (const [key, display] of prev) {
    if (!curr.has(key)) dropped.push(display);
  }
  return { added, dropped };
};

const normalizeDirection = (raw: string | null | undefined): 'L>R' | 'R>L' | null => {
  if (!raw) return null;
  const compact = raw.trim().toUpperCase().replace(/->|→/g, '>').replace(/\s+/g, '');
  if (compact === 'L>R' || compact === 'LEFT>RIGHT') return 'L>R';
  if (compact === 'R>L' || compact === 'RIGHT>LEFT') return 'R>L';
  return null;
};

export const computeContinuityDiff = (
  shots: Array<{ shotId: string; sceneId: string; label: AgentShotLabel | null }>,
): ContinuityDiffSummary => {
  let transitionsChecked = 0;
  let warningCount = 0;
  const changes: ContinuityTransitionDiff[] = [];

  for (let i = 1; i < shots.length; i += 1) {
    const prev = shots[i - 1];
    const curr = shots[i];
    if (!prev.label || !curr.label) continue;
    transitionsChecked += 1;

    const sameScene = prev.sceneId === curr.sceneId;
    const prevChars = normalizeMap((prev.label.characters ?? []).map((character) => character.ref));
    const currChars = normalizeMap((curr.label.characters ?? []).map((character) => character.ref));
    const charDiff = diffSets(prevChars, currChars);

    const prevProps = normalizeMap(prev.label.props ?? []);
    const currProps = normalizeMap(curr.label.props ?? []);
    const propDiff = diffSets(prevProps, currProps);

    const prevDir = normalizeDirection(prev.label.screenDirection);
    const currDir = normalizeDirection(curr.label.screenDirection);
    const screenDirectionFlipped = Boolean(sameScene && prevDir && currDir && prevDir !== currDir);

    if (
      charDiff.added.length === 0
      && charDiff.dropped.length === 0
      && propDiff.added.length === 0
      && propDiff.dropped.length === 0
      && !screenDirectionFlipped
    ) {
      continue;
    }

    const severity: 'info' | 'warning' = sameScene && (
      charDiff.dropped.length > 0
      || propDiff.dropped.length > 0
      || screenDirectionFlipped
    )
      ? 'warning'
      : 'info';

    if (severity === 'warning') warningCount += 1;

    changes.push({
      fromShotId: prev.shotId,
      toShotId: curr.shotId,
      sameScene,
      charactersAdded: charDiff.added,
      charactersDropped: charDiff.dropped,
      propsAdded: propDiff.added,
      propsDropped: propDiff.dropped,
      screenDirectionFlipped,
      severity,
    });
  }

  return { transitionsChecked, warningCount, changes };
};
