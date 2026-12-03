import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adjacentShot,
  barSegments,
  beatMarkers,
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
  assert.match(parseErrors(equal), /SC-A001.*startS/);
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

test('barSegments clamps to 0-100, keeps tiny cuts clickable and never exceeds 100 in total', () => {
  const clamped = barSegments([{ id: 'x', startS: -5, endS: 20 }], 10);
  assert.equal(clamped[0].leftPct, 0);
  assert.equal(clamped[0].widthPct, 100);

  const tiny = barSegments([
    { id: 'a', startS: 0, endS: 4.999 },
    { id: 'tiny', startS: 4.999, endS: 5 },
    { id: 'b', startS: 5, endS: 10 },
  ], 10);
  assert.ok(tiny[1].widthPct >= 0.4 - 1e-9, `tiny cut width ${tiny[1].widthPct}`);
  assert.ok(tiny.reduce((sum, segment) => sum + segment.widthPct, 0) <= 100 + 1e-9);

  const tail = barSegments([{ id: 'a', startS: 0, endS: 9.9999 }, { id: 'tail', startS: 9.9999, endS: 10 }], 10);
  assert.ok(tail[1].widthPct >= 0.4 - 1e-9);
  assert.ok(tail[1].leftPct + tail[1].widthPct <= 100 + 1e-9);

  const crowded = barSegments(Array.from({ length: 500 }, (_, index) => ({ id: `s${index}`, startS: index / 50, endS: (index + 1) / 50 })), 10);
  assert.ok(crowded.reduce((sum, segment) => sum + segment.widthPct, 0) <= 100 + 1e-9);
  for (const segment of crowded) assert.ok(segment.leftPct >= 0 && segment.leftPct + segment.widthPct <= 100 + 1e-9);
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
