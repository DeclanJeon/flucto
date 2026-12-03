import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BEAT_ROLE_MARKS,
  CAMERA_SIGN_HINT,
  MISSING_VALUE,
  barAriaLabel,
  beatAriaLabel,
  cameraMeasureText,
  formatShotDuration,
  formatTimecode,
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
    'segment', 'shotSize', 'angle', 'cameraMotion', 'composition', 'lighting', 'palette',
    'location', 'environment', 'background', 'props', 'directionNotes', 'narrativeFunction',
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
  assert.equal(rows.length, 13);
  assert.ok(rows.every((row) => row.value === MISSING_VALUE));
});
