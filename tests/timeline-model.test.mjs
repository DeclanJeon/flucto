import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adjacentShot,
  barSegments,
  beatMarkers,
  layoutBeatLabels,
  parseTimelineJson,
  shotAt,
} from '../dist-electron/shared/timelineModel.js';

const shot = (shotId, sceneId, startS, endS, label = null) => ({ shotId, sceneId, startS, endS, label, dialogue: [], camera: null });

const buildModel = (overrides = {}) => ({
  version: 1,
  source: { videoPath: '/videos/input.mp4', videoName: 'input.mp4', durationS: 10, sourceUrl: null },
  segmentationMode: { mode: 'full', reason: null },
  dialogueSource: { kind: 'none', language: null, automatic: null },
  labeledBy: [{ agent: 'pi', model: 'test-vision' }],
  evidence: { labels: 'INFERRED', dialogue: 'SOURCE_CONFIRMED', cameraMotion: 'OBSERVED' },
  scenes: [
    { sceneId: 'SC-A001', startS: 0, endS: 6, shotIds: ['S001', 'S002'], location: '골목', summary: null, rationale: '같은 장소', fallback: false },
    { sceneId: 'SC-U001', startS: 6, endS: 10, shotIds: ['S003'], location: null, summary: null, rationale: null, fallback: true },
  ],
  shots: [
    shot('S001', 'SC-A001', 0, 2, {
      shotId: 'S001',
      beats: [{ t: 1.5, tRel: 1.5, event: '타격', role: 'contact' }, { t: 0.5, tRel: 0.5, event: '준비', role: 'anticipation' }],
    }),
    shot('S002', 'SC-A001', 2, 6),
    shot('S003', 'SC-U001', 6, 10, {
      shotId: 'S003',
      beats: [{ t: 7, tRel: 1, event: '반응', role: 'reaction' }],
    }),
  ],
  ...overrides,
});

const parseErrors = (value) => {
  const result = parseTimelineJson(value);
  assert.equal(result.ok, false, 'expected the model to be rejected');
  return result.errors.join('\n');
};

test('parseTimelineJson accepts a well-formed version 1 model and returns it unchanged', () => {
  const input = buildModel();
  const result = parseTimelineJson(JSON.parse(JSON.stringify(input)));
  assert.equal(result.ok, true);
  assert.deepEqual(result.model, input);
});

test('parseTimelineJson accepts an empty model', () => {
  const result = parseTimelineJson(buildModel({ scenes: [], shots: [] }));
  assert.equal(result.ok, true);
});

test('parseTimelineJson rejects non-objects and the wrong version', () => {
  for (const value of [null, 'text', 3, [], undefined]) assert.equal(parseTimelineJson(value).ok, false);
  assert.match(parseErrors(buildModel({ version: 2 })), /version/);
});

test('parseTimelineJson rejects a label that is neither an object nor null', () => {
  const base = buildModel();
  for (const label of [undefined, 'text', 3, []]) {
    const result = parseTimelineJson({ ...base, shots: base.shots.map((entry, index) => (index === 0 ? { ...entry, label } : entry)) });
    assert.equal(result.ok, false, `label ${String(label)}`);
  }
  assert.match(parseErrors({ ...base, shots: base.shots.map((entry, index) => (index === 0 ? { ...entry, label: undefined } : entry)) }), /label must be an object or null/);
});

test('parseTimelineJson rejects non-finite numbers and inverted ranges', () => {
  assert.match(parseErrors(buildModel({ source: { ...buildModel().source, durationS: Number.NaN } })), /durationS/);
  const nonFinite = buildModel();
  nonFinite.shots[1] = { ...nonFinite.shots[1], endS: null };
  assert.match(parseErrors(nonFinite), /S002.*endS/);
  const inverted = buildModel();
  inverted.shots[1] = { ...inverted.shots[1], startS: 6, endS: 2 };
  assert.match(parseErrors(inverted), /S002.*startS/);
  const equal = buildModel();
  equal.scenes[0] = { ...equal.scenes[0], endS: 0 };
  assert.match(parseErrors(equal), /SC-A001/);
});

test('parseTimelineJson accepts a zero-length shot but still requires its scene to span it', () => {
  const zeroLength = buildModel();
  zeroLength.shots[2] = { ...zeroLength.shots[2], startS: 10, endS: 10 };
  zeroLength.scenes[1] = { ...zeroLength.scenes[1], startS: 10, endS: 10 };
  const parsed = parseTimelineJson(zeroLength);
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.errors.join('\n'));

  const tooShortScene = buildModel();
  tooShortScene.scenes[1] = { ...tooShortScene.scenes[1], endS: 8 };
  assert.match(parseErrors(tooShortScene), /SC-U001.*S003/);
});

test('parseTimelineJson rejects inconsistent shot and scene ids', () => {
  const unknownScene = buildModel();
  unknownScene.shots[1] = { ...unknownScene.shots[1], sceneId: 'SC-NOPE' };
  assert.match(parseErrors(unknownScene), /S002.*SC-NOPE/);
  const unknownShot = buildModel();
  unknownShot.scenes[0] = { ...unknownShot.scenes[0], shotIds: ['S001', 'S999'] };
  assert.match(parseErrors(unknownShot), /SC-A001.*S999/);
  const duplicate = buildModel();
  duplicate.shots[1] = { ...duplicate.shots[1], shotId: 'S001' };
  assert.match(parseErrors(duplicate), /S001.*duplicate|duplicate.*S001/i);
});

test('parseTimelineJson rejects every label field the detail panel would render wrongly', () => {
  const withLabel = (label) => {
    const model = buildModel();
    model.shots[1] = { ...model.shots[1], label: { shotId: 'S002', ...label } };
    return model;
  };
  assert.match(parseErrors(withLabel({ segment: 5 })), /S002.*segment/i);
  assert.match(parseErrors(withLabel({ shotSize: ['mcu'] })), /S002.*shotSize/i);
  assert.match(parseErrors(withLabel({ threatInFrame: 1 })), /S002.*threatInFrame/i);
  assert.match(parseErrors(withLabel({ beatRole: {} })), /S002.*beatRole/i);
  assert.match(parseErrors(withLabel({ lineup: 'yes' })), /S002.*lineup/i);
  assert.match(parseErrors(withLabel({ confidence: 2 })), /S002.*confidence/i);
  assert.match(parseErrors(withLabel({ confidence: Number.NaN })), /S002.*confidence/i);
  assert.match(parseErrors(withLabel({ props: 'x' })), /S002.*props/i);
  assert.match(parseErrors(withLabel({ unseen: [3] })), /S002.*unseen/i);
  assert.match(parseErrors(withLabel({ technique: {} })), /S002.*technique/i);
  assert.match(parseErrors(withLabel({ characters: {} })), /S002.*characters/i);
  assert.match(parseErrors(withLabel({ characters: ['주인공'] })), /S002.*characters/i);
  assert.match(parseErrors(withLabel({ characters: [{ ref: '주인공', expression: 7 }] })), /S002.*characters/i);

  const ok = parseTimelineJson(withLabel({
    segment: 'action', shotSize: 'mcu', threatInFrame: 'full', beatRole: 'attack', lineup: true, confidence: 0.8,
    props: ['칼'], unseen: ['배경'], technique: ['slow-motion'],
    characters: [{ ref: '주인공', expression: null, action: '직진', speakerGuess: false }],
  }));
  assert.equal(ok.ok, true, ok.ok ? '' : ok.errors.join('\n'));
});

test('parseTimelineJson rejects malformed labels, beats, dialogue and camera', () => {
  const badBeat = buildModel();
  badBeat.shots[0].label.beats[0] = { t: 'x', tRel: 1, event: '타격', role: 'contact' };
  assert.match(parseErrors(badBeat), /S001.*beat/i);
  const badDialogue = buildModel();
  badDialogue.shots[1] = { ...badDialogue.shots[1], dialogue: [{ startS: 2, endS: Number.POSITIVE_INFINITY, text: '대사', spansCut: false }] };
  assert.match(parseErrors(badDialogue), /S002.*dialogue/i);
  const badCamera = buildModel();
  badCamera.shots[1] = { ...badCamera.shots[1], camera: { panPxPerS: 'fast', tiltPxPerS: 0, zoomTrend: null, method: 'vidstabdetect' } };
  assert.match(parseErrors(badCamera), /S002.*camera/i);
});

test('parseTimelineJson rejects shots that are out of time order', () => {
  const model = buildModel();
  model.shots = [model.shots[1], model.shots[0], model.shots[2]];
  assert.match(parseErrors(model), /order/i);
});

test('shotAt resolves half-open ranges and clamps outside the timeline', () => {
  const { model } = parseTimelineJson(buildModel());
  assert.equal(shotAt(model, 0).shotId, 'S001');
  assert.equal(shotAt(model, 1.999).shotId, 'S001');
  assert.equal(shotAt(model, 2).shotId, 'S002', 'an exact boundary belongs to the later shot');
  assert.equal(shotAt(model, 9.999).shotId, 'S003');
  assert.equal(shotAt(model, 10).shotId, 'S003', 'at the last end the last shot stays selected');
  assert.equal(shotAt(model, 99).shotId, 'S003');
  assert.equal(shotAt(model, -1).shotId, 'S001');
  assert.equal(shotAt({ ...model, shots: [], scenes: [] }, 1), null);
});

test('shotAt stays on the last cut that already started when the time falls in a gap', () => {
  const gapped = buildModel();
  gapped.shots[1] = { ...gapped.shots[1], startS: 2, endS: 3 };
  gapped.scenes[0] = { ...gapped.scenes[0], endS: 3 };
  gapped.scenes[1] = { ...gapped.scenes[1], startS: 6 };
  const { model } = parseTimelineJson(gapped);
  assert.equal(shotAt(model, 4).shotId, 'S002', 'a time in the gap belongs to the cut before it, not to the last cut');
  assert.equal(shotAt(model, 5.99).shotId, 'S002');
  assert.equal(shotAt(model, 6).shotId, 'S003');
  assert.equal(shotAt(model, 99).shotId, 'S003');
});

test('adjacentShot steps by one and clamps at both ends', () => {
  const { model } = parseTimelineJson(buildModel());
  assert.equal(adjacentShot(model, 'S002', 1).shotId, 'S003');
  assert.equal(adjacentShot(model, 'S002', -1).shotId, 'S001');
  assert.equal(adjacentShot(model, 'S001', -1).shotId, 'S001');
  assert.equal(adjacentShot(model, 'S003', 1).shotId, 'S003');
  assert.equal(adjacentShot(model, 'S404', 1), null);
});

test('barSegments maps ranges to percentages of the duration', () => {
  const segments = barSegments([
    { id: 'a', startS: 0, endS: 2.5 },
    { id: 'b', startS: 2.5, endS: 10 },
  ], 10);
  assert.deepEqual(segments.map((segment) => segment.id), ['a', 'b']);
  assert.equal(segments[0].leftPct, 0);
  assert.ok(Math.abs(segments[0].widthPct - 25) < 1e-9);
  assert.ok(Math.abs(segments[1].leftPct - 25) < 1e-9);
  assert.ok(Math.abs(segments[1].widthPct - 75) < 1e-9);
});

test('barSegments places every bar at its true time position', () => {
  const segments = barSegments([
    { id: 'a', startS: 0, endS: 4.999 },
    { id: 'tiny', startS: 4.999, endS: 5 },
    { id: 'b', startS: 5, endS: 10 },
  ], 10);
  assert.ok(Math.abs(segments[0].leftPct - 0) < 1e-9);
  assert.ok(Math.abs(segments[1].leftPct - 49.99) < 1e-9);
  assert.ok(Math.abs(segments[1].widthPct - 0.01) < 1e-9, 'no minimum width in the model');
  assert.ok(Math.abs(segments[2].leftPct - 50) < 1e-9);
  assert.ok(Math.abs(segments[2].widthPct - 50) < 1e-9);
});

test('barSegments clamps to 0-100 and a bar never extends past 100', () => {
  const clamped = barSegments([{ id: 'x', startS: -5, endS: 20 }], 10);
  assert.equal(clamped[0].leftPct, 0);
  assert.equal(clamped[0].widthPct, 100);

  const late = barSegments([{ id: 'late', startS: 8, endS: 20 }, { id: 'beyond', startS: 15, endS: 20 }], 10);
  assert.ok(Math.abs(late[0].leftPct - 80) < 1e-9);
  assert.ok(Math.abs(late[0].widthPct - 20) < 1e-9);
  assert.equal(late[1].leftPct, 100);
  assert.equal(late[1].widthPct, 0);
});

test('barSegments gives zero-length items zero width at their own position', () => {
  const zero = barSegments([{ id: 'a', startS: 0, endS: 9 }, { id: 'zero', startS: 10, endS: 10 }, { id: 'mid', startS: 5, endS: 5 }], 10);
  assert.equal(zero[1].widthPct, 0);
  assert.equal(zero[1].leftPct, 100);
  assert.equal(zero[2].widthPct, 0);
  assert.equal(zero[2].leftPct, 50);
});

test('barSegments keeps contiguous bars sorted, non-overlapping and within 100 in total', () => {
  const crowded = barSegments(Array.from({ length: 500 }, (_, index) => ({ id: `s${index}`, startS: index / 50, endS: (index + 1) / 50 })), 10);
  assert.ok(crowded.reduce((sum, segment) => sum + segment.widthPct, 0) <= 100 + 1e-6);
  crowded.forEach((segment, index) => {
    assert.ok(segment.leftPct >= 0 && segment.leftPct + segment.widthPct <= 100 + 1e-6);
    const previous = crowded[index - 1];
    if (previous) assert.ok(previous.leftPct + previous.widthPct <= segment.leftPct + 1e-6, `${segment.id} overlaps ${previous.id}`);
  });
});

test('barSegments lines up with the playhead: fifty 1 s cuts then ten 55 s cuts in 600 s', () => {
  const durationS = 600;
  const items = [
    ...Array.from({ length: 50 }, (_, index) => ({ id: `short${index}`, startS: index, endS: index + 1 })),
    ...Array.from({ length: 10 }, (_, index) => ({ id: `long${index}`, startS: 50 + index * 55, endS: 50 + (index + 1) * 55 })),
  ];
  const segments = barSegments(items, durationS);
  const playheadPct = (50 / durationS) * 100;
  const containing = items.findIndex((item) => item.startS <= 50 && 50 < item.endS);
  assert.equal(items[containing].id, 'long0');
  assert.ok(Math.abs(segments[containing].leftPct - 8.3333333) < 1e-5, `left ${segments[containing].leftPct}`);
  assert.ok(Math.abs(segments[containing].leftPct - playheadPct) < 1e-9);
  items.forEach((item, index) => {
    assert.ok(Math.abs(segments[index].leftPct - (item.startS / durationS) * 100) < 1e-9, `${item.id} left`);
    assert.ok(Math.abs(segments[index].widthPct - ((item.endS - item.startS) / durationS) * 100) < 1e-9, `${item.id} width`);
  });
  assert.ok(segments.reduce((sum, segment) => sum + segment.widthPct, 0) <= 100 + 1e-6);
  segments.forEach((segment, index) => {
    const previous = segments[index - 1];
    if (previous) assert.ok(previous.leftPct + previous.widthPct <= segment.leftPct + 1e-9);
  });
});

test('barSegments keeps a bar after a gap at its real position', () => {
  const gapped = barSegments([{ id: 'a', startS: 0, endS: 1 }, { id: 'b', startS: 6, endS: 7 }], 10);
  assert.ok(Math.abs(gapped[1].leftPct - 60) < 1e-9);
});

test('barSegments tolerates a zero duration', () => {
  const segments = barSegments([{ id: 'a', startS: 0, endS: 1 }], 0);
  assert.deepEqual(segments, [{ id: 'a', leftPct: 0, widthPct: 0 }]);
});

test('beatMarkers flattens the beats in time order with their position on the bar', () => {
  const { model } = parseTimelineJson(buildModel());
  const markers = beatMarkers(model);
  assert.deepEqual(markers.map((marker) => [marker.shotId, marker.t]), [['S001', 0.5], ['S001', 1.5], ['S003', 7]]);
  assert.deepEqual(markers.map((marker) => marker.leftPct), [5, 15, 70]);
  assert.deepEqual(markers[0], { shotId: 'S001', t: 0.5, tRel: 0.5, role: 'anticipation', event: '준비', leftPct: 5 });
  assert.deepEqual(beatMarkers({ ...model, shots: [], scenes: [] }), []);
});

const denseLabels = (count, stepPct, startPct = 0) => Array.from({ length: count }, (_, i) => ({ leftPct: startPct + i * stepPct, label: '접촉' }));

test('layoutBeatLabels keeps a single label in lane 0 and a far-apart pair in the same lane', () => {
  assert.deepEqual(layoutBeatLabels([], 0.3), []);
  const [only] = layoutBeatLabels([{ leftPct: 50, label: '접촉' }], 0.3);
  assert.equal(only.lane, 0);
  assert.equal(only.showLabel, true);
  const far = layoutBeatLabels([{ leftPct: 10, label: '접촉' }, { leftPct: 60, label: '반응' }], 0.3);
  assert.deepEqual(far.map((item) => item.lane), [0, 0]);
});

test('layoutBeatLabels staggers close markers onto the second lane', () => {
  const placed = layoutBeatLabels([{ leftPct: 50, label: '접촉' }, { leftPct: 51, label: '반응' }, { leftPct: 52.2, label: '해소' }], 0.3);
  assert.equal(placed[0].lane, 0);
  assert.equal(placed[1].lane, 1);
  assert.equal(placed[1].showLabel, true);
});

test('layoutBeatLabels never overlaps two shown labels in the same lane for dense input', () => {
  const markers = denseLabels(60, 0.9, 1);
  const placed = layoutBeatLabels(markers, 0.3);
  assert.equal(placed.length, markers.length);
  for (const lane of [0, 1]) {
    const shown = placed.filter((item) => item.lane === lane && item.showLabel).sort((a, b) => a.startPct - b.startPct);
    for (let i = 1; i < shown.length; i += 1) assert.ok(shown[i].startPct >= shown[i - 1].endPct, `lane ${lane} labels overlap`);
  }
  assert.ok(placed.some((item) => !item.showLabel), 'when both lanes are taken the label is hidden');
  assert.ok(placed.some((item) => item.lane === 1 && item.showLabel));
});

test('layoutBeatLabels is deterministic and keeps the caller order', () => {
  const markers = [{ leftPct: 40, label: '접촉' }, { leftPct: 10, label: '예비' }, { leftPct: 40.5, label: '반응' }];
  const first = layoutBeatLabels(markers, 0.3);
  assert.deepEqual(layoutBeatLabels(markers, 0.3), first);
  assert.deepEqual(layoutBeatLabels(markers.slice().reverse(), 0.3).reverse().map((item) => item.startPct), first.map((item) => item.startPct));
  assert.ok(first[1].startPct < first[0].startPct, 'results follow the input order, not the time order');
});

test('layoutBeatLabels clamps labels inside the track at both edges', () => {
  const [left, right] = layoutBeatLabels([{ leftPct: 0, label: '접촉' }, { leftPct: 100, label: '접촉' }], 0.3);
  assert.equal(left.startPct, 0);
  assert.ok(left.endPct > 0);
  assert.equal(right.endPct, 100);
  assert.ok(right.startPct < 100);
  assert.ok(Math.abs((left.endPct - left.startPct) - (right.endPct - right.startPct)) < 1e-9);
  assert.ok(left.centerPct > 0 && right.centerPct < 100);
});

test('layoutBeatLabels widens the label estimate with the text length', () => {
  const [short, long] = layoutBeatLabels([{ leftPct: 30, label: '가' }, { leftPct: 70, label: '가나다라마바' }], 0.3);
  assert.ok(long.endPct - long.startPct > short.endPct - short.startPct);
});
