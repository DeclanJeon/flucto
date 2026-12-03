import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BEAT_ROLE_MARKS,
  CAMERA_SIGN_HINT,
  EVIDENCE_BADGES,
  INFERRED_TAG,
  MISSING_VALUE,
  barAriaLabel,
  barLeftCss,
  beatMarkerShiftCss,
  focusTrapTarget,
  beatAriaLabel,
  cameraMeasureText,
  formatShotDuration,
  formatTimecode,
  sceneBarAriaLabel,
  sceneBarTitle,
  videoFallbackNotice,
  shotLabelRows,
} from '../dist-electron/shared/timelineViewerFormat.js';

test('formatTimecode prints hours, minutes, seconds and milliseconds', () => {
  assert.equal(formatTimecode(0), '00:00:00.000');
  assert.equal(formatTimecode(4), '00:00:04.000');
  assert.equal(formatTimecode(6.5), '00:00:06.500');
  assert.equal(formatTimecode(65.25), '00:01:05.250');
  assert.equal(formatTimecode(3671.004), '01:01:11.004');
});

test('formatTimecode clamps negative and non-finite input to zero', () => {
  assert.equal(formatTimecode(-3), '00:00:00.000');
  assert.equal(formatTimecode(Number.NaN), '00:00:00.000');
  assert.equal(formatTimecode(Number.POSITIVE_INFINITY), '00:00:00.000');
});

test('formatShotDuration reports the length in seconds', () => {
  assert.equal(formatShotDuration(4, 6.5), '2.50초');
  assert.equal(formatShotDuration(6.5, 4), '0.00초');
});

test('barAriaLabel names the kind, the id and the time range', () => {
  assert.equal(barAriaLabel('컷', 'S003', 4, 6.5), '컷 S003, 00:00:04.000–00:00:06.500');
  assert.equal(barAriaLabel('씬', 'SC-A002', 0, 12), '씬 SC-A002, 00:00:00.000–00:00:12.000');
});

test('beatAriaLabel names the role in Korean, the time and the event', () => {
  assert.equal(beatAriaLabel({ role: 'contact', t: 4.2, event: '주먹이 턱에 닿음' }), '비트 접촉, 00:00:04.200, 주먹이 턱에 닿음');
  assert.equal(beatAriaLabel({ role: 'other', t: 0, event: '' }), `비트 기타, 00:00:00.000, ${MISSING_VALUE}`);
});

test('every beat role has a distinct shape and short text so colour is not the only cue', () => {
  const roles = ['anticipation', 'launch', 'contact', 'reaction', 'trace', 'release', 'other'];
  assert.deepEqual(Object.keys(BEAT_ROLE_MARKS).sort(), [...roles].sort());
  const shorts = roles.map((role) => BEAT_ROLE_MARKS[role].short);
  const shapes = roles.map((role) => BEAT_ROLE_MARKS[role].shape);
  assert.equal(new Set(shorts).size, roles.length);
  assert.equal(new Set(shapes).size, roles.length);
});

test('cameraMeasureText spells out the direction each sign means', () => {
  assert.equal(cameraMeasureText(null), MISSING_VALUE);
  assert.equal(
    cameraMeasureText({ panPxPerS: 12.34, tiltPxPerS: -4, zoomTrend: 0.02 }),
    '팬 오른쪽 12.3px/s · 틸트 위 4.0px/s · 줌 인 0.020/s',
  );
  assert.equal(
    cameraMeasureText({ panPxPerS: -8, tiltPxPerS: 3, zoomTrend: -0.5 }),
    '팬 왼쪽 8.0px/s · 틸트 아래 3.0px/s · 줌 아웃 0.500/s',
  );
  assert.equal(
    cameraMeasureText({ panPxPerS: 0.1, tiltPxPerS: 0, zoomTrend: null }),
    '팬 거의 없음 · 틸트 거의 없음 · 줌 측정 없음',
  );
  assert.match(CAMERA_SIGN_HINT, /오른쪽/);
});

test('every evidence badge names its kind in words, and inferred scene text carries the 추정 tag', () => {
  assert.match(EVIDENCE_BADGES.inferred, /INFERRED/);
  assert.match(EVIDENCE_BADGES.inferred, new RegExp(INFERRED_TAG));
  assert.match(EVIDENCE_BADGES.observed, /OBSERVED/);
  assert.match(EVIDENCE_BADGES.sourceConfirmed, /SOURCE_CONFIRMED/);
  assert.equal(new Set(Object.values(EVIDENCE_BADGES)).size, 3);

  const scene = { sceneId: 'SC-A001', startS: 0, endS: 12, fallback: false, location: '골목', summary: '추격' };
  assert.equal(sceneBarTitle(scene), `SC-A001 · ${INFERRED_TAG} 장소 골목 · ${INFERRED_TAG} 요약 추격`);
  assert.equal(
    sceneBarAriaLabel(scene),
    `씬 SC-A001, 00:00:00.000–00:00:12.000, ${INFERRED_TAG} 장소 골목, ${INFERRED_TAG} 요약 추격`,
  );

  const bare = { sceneId: 'SC-U001', startS: 12, endS: 14, fallback: true, location: null, summary: null };
  assert.equal(sceneBarTitle(bare), 'SC-U001 · 자동 묶음');
  assert.equal(sceneBarAriaLabel(bare), '씬 SC-U001, 00:00:12.000–00:00:14.000, 자동 묶음');
});

test('videoFallbackNotice separates a file that cannot be decoded from a file that is gone', () => {
  const missing = videoFallbackNotice(false);
  const unplayable = videoFallbackNotice(true);
  assert.match(missing.title, /찾을 수 없습니다/);
  assert.match(unplayable.title, /재생할 수 없습니다/);
  assert.match(unplayable.title, /코덱/, 'a decode failure must not read as a missing file');
  assert.notEqual(missing.title, unplayable.title);
  assert.ok(missing.detail.length > 0 && unplayable.detail.length > 0);
});

test('shotLabelRows shows the DES-12 fields and marks confidence as an uncalibrated self-report', () => {
  const rows = shotLabelRows({
    shotId: 'S003',
    beatRole: 'counter',
    threatInFrame: 'full',
    lineup: false,
    zone: 'near',
    screenDirection: 'left-to-right',
    confidence: 0.8,
  });
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  for (const key of ['beatRole', 'threatInFrame', 'lineup', 'zone', 'screenDirection', 'confidence']) {
    assert.ok(key in byKey, `the detail panel must show ${key}`);
  }
  assert.equal(byKey.beatRole, 'counter');
  assert.equal(byKey.threatInFrame, 'full');
  assert.equal(byKey.lineup, '아니오');
  assert.equal(byKey.zone, 'near');
  assert.equal(byKey.screenDirection, 'left-to-right');
  assert.match(byKey.confidence, /0\.80/);
  assert.match(byKey.confidence, /보정/, 'the model-reported confidence must say it is not calibrated');
  assert.match(rows.find((row) => row.key === 'confidence').name, /신뢰도/);
  assert.equal(shotLabelRows({ shotId: 'S004', lineup: true }).find((row) => row.key === 'lineup').value, '예');
  assert.equal(shotLabelRows({ shotId: 'S004', confidence: null }).find((row) => row.key === 'confidence').value, MISSING_VALUE);
});

test('shotLabelRows keeps one row per field and fills missing values with a dash', () => {
  const rows = shotLabelRows({
    shotId: 'S003',
    segment: 'action',
    shotSize: 'mcu',
    angle: 'low',
    cameraMotion: 'push',
    composition: '중앙 1/3',
    lightingType: 'hard',
    lightDirection: 'back',
    palette: '차가운 청색',
    location: null,
    environment: 'interior',
    background: null,
    props: ['칼', '등불'],
    directionNotes: '주먹이 닿는 순간 컷',
    narrativeFunction: '위기 고조',
  });
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  assert.deepEqual(rows.map((row) => row.key), [
    'segment', 'beatRole', 'threatInFrame', 'shotSize', 'angle', 'cameraMotion', 'composition',
    'screenDirection', 'zone', 'lineup', 'lighting', 'palette',
    'location', 'environment', 'background', 'props', 'directionNotes', 'narrativeFunction', 'confidence',
  ]);
  assert.equal(byKey.shotSize, 'mcu');
  assert.equal(byKey.lighting, 'hard · back');
  assert.equal(byKey.props, '칼, 등불');
  assert.equal(byKey.location, MISSING_VALUE);
  assert.equal(byKey.background, MISSING_VALUE);
  assert.ok(rows.every((row) => row.name.length > 0 && row.value.length > 0));
});

test('shotLabelRows returns the same rows with dashes for an unlabelled shot', () => {
  const rows = shotLabelRows(null);
  assert.equal(rows.length, 19);
  assert.ok(rows.every((row) => row.value === MISSING_VALUE));
});

test('focusTrapTarget wraps Tab inside the dialog and leaves the middle alone', () => {
  const dialog = { name: 'dialog' };
  const [first, middle, last] = [{ name: 'first' }, { name: 'middle' }, { name: 'last' }];
  const list = [first, middle, last];
  assert.equal(focusTrapTarget(list, last, dialog, false), first);
  assert.equal(focusTrapTarget(list, first, dialog, true), last);
  assert.equal(focusTrapTarget(list, dialog, dialog, true), last);
  assert.equal(focusTrapTarget(list, middle, dialog, false), null);
  assert.equal(focusTrapTarget(list, middle, dialog, true), null);
  assert.equal(focusTrapTarget(list, first, dialog, false), null);
  assert.equal(focusTrapTarget([], first, dialog, false), dialog);
});

test('beatMarkerShiftCss pulls a marker on the first or last frame fully inside the clipped track', () => {
  assert.equal(beatMarkerShiftCss(0), 'translateX(0)');
  assert.equal(beatMarkerShiftCss(100), 'translateX(-100%)');
  assert.equal(beatMarkerShiftCss(0.6), 'translateX(-50%)');
  assert.equal(beatMarkerShiftCss(99.4), 'translateX(-50%)');
  assert.equal(beatMarkerShiftCss(50), 'translateX(-50%)');
  assert.equal(beatMarkerShiftCss(Number.NaN), 'translateX(-50%)');
});

test('barLeftCss keeps a minimum-width item inside the track, even a zero-length cut at the very end', () => {
  assert.equal(barLeftCss(0), 'min(0%, calc(100% - 3px))');
  assert.equal(barLeftCss(42.5), 'min(42.5%, calc(100% - 3px))');
  assert.equal(barLeftCss(100), 'min(100%, calc(100% - 3px))');
});
