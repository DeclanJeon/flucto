import type { DialogueCue, ShotDialogue } from '../../shared/agentLabelTypes.js';
import type { TranscriptSegment } from '../transcript/transcriptTypes.js';

export interface DialogueShotRange {
  shotId: string;
  startS: number;
  endS: number;
}

export const segmentsToCues = (segments: TranscriptSegment[]): DialogueCue[] => {
  const cues: DialogueCue[] = [];
  for (const segment of segments) {
    const text = segment.text.trim();
    if (!text) continue;
    cues.push({ startS: segment.start, endS: segment.start + segment.duration, text });
  }
  return cues;
};

const overlapS = (cue: DialogueCue, shot: DialogueShotRange): number =>
  Math.min(cue.endS, shot.endS) - Math.max(cue.startS, shot.startS);

export const alignCuesToShots = (
  cues: DialogueCue[],
  shots: DialogueShotRange[],
): Map<string, ShotDialogue[]> => {
  const byShot = new Map<string, ShotDialogue[]>();
  for (const cue of cues) {
    const overlapping = shots.filter((shot) => overlapS(cue, shot) > 0);
    const spansCut = overlapping.length > 1;
    for (const shot of overlapping) {
      const list = byShot.get(shot.shotId) ?? [];
      list.push({ startS: cue.startS, endS: cue.endS, text: cue.text, spansCut });
      byShot.set(shot.shotId, list);
    }
  }
  for (const list of byShot.values()) list.sort((a, b) => a.startS - b.startS);
  return byShot;
};
