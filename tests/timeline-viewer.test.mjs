import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTimelineJob, isUsableVideoPath, resolveUsableVideoPath, VIDEO_FILE_EXTENSIONS } from '../dist-electron/main/timelineViewer/timelineJob.js';
import { MEDIA_SCHEME, MEDIA_SCHEME_PRIVILEGES, createMediaTokenRegistry, planMediaResponse, respondToMediaRequest } from '../dist-electron/main/timelineViewer/mediaProtocol.js';

const timelineModel = (videoPath) => ({
  version: 1,
  source: { videoPath, videoName: path.basename(videoPath), durationS: 10, sourceUrl: null },
  segmentationMode: { mode: 'full', reason: null },
  dialogueSource: { kind: 'none', language: null, automatic: null },
  labeledBy: [{ agent: 'pi', model: 'test-vision' }],
  evidence: { labels: 'INFERRED', dialogue: 'SOURCE_CONFIRMED', cameraMotion: 'OBSERVED' },
  scenes: [{ sceneId: 'SC-A001', startS: 0, endS: 10, shotIds: ['S001'], location: null, summary: null, rationale: null, fallback: false }],
  shots: [{ shotId: 'S001', sceneId: 'SC-A001', startS: 0, endS: 10, label: null, dialogue: [], camera: null }],
});

const makeJobDir = (t, { videoName = 'input.mp4', writeVideo = true, model } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-job-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const videoPath = path.join(dir, videoName);
  if (writeVideo) fs.writeFileSync(videoPath, 'video-bytes');
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(model ?? timelineModel(videoPath)));
  return { dir, videoPath };
};

const statFileFake = (entries) => (filePath) => entries.get(filePath) ?? null;
const regularFile = { isFile: () => true, size: 1000 };
const directoryEntry = { isFile: () => false, size: 0 };

const planFor = (registry, url, range, statFile) => planMediaResponse(
  { url, headers: new Headers(range === undefined ? {} : { Range: range }) },
  registry,
  statFile ?? statFileFake(new Map([['/videos/input.mp4', regularFile]])),
);

test('createMediaTokenRegistry issues a flucto-media url that resolves back to the one file path', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/input.mp4');
  assert.match(url, /^flucto-media:\/\/video\/[0-9a-f]{32}$/);
  assert.equal(registry.resolve(url), '/videos/input.mp4');
});

test('createMediaTokenRegistry rejects tampered, foreign and extended token urls', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/input.mp4');
  const token = url.slice(url.lastIndexOf('/') + 1);
  const tamperedToken = `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}`;
  assert.equal(registry.resolve(`flucto-media://video/${token.toUpperCase()}`), null, 'token comparison must be case-sensitive');
  assert.equal(registry.resolve(`flucto-media://video/${tamperedToken}`), null);
  assert.equal(registry.resolve(`flucto-media://file/${token}`), null, 'only the video host is served');
  assert.equal(registry.resolve(`flucto-media://video/${token}/../../etc/passwd`), null);
  assert.equal(registry.resolve(`flucto-media://video/${token}/extra`), null);
  assert.equal(registry.resolve(`flucto-media://video/${token}?path=/etc/passwd`), null);
  assert.equal(registry.resolve(`flucto-media://video/${token}#frag`), null);
  assert.equal(registry.resolve(`file:///videos/input.mp4`), null);
  assert.equal(registry.resolve('flucto-media://video/'), null);
  assert.equal(registry.resolve('not a url'), null);
});

test('createMediaTokenRegistry revokes every earlier token when a new url is issued or revokeAll runs', () => {
  const registry = createMediaTokenRegistry();
  const first = registry.issue('/videos/first.mp4');
  const second = registry.issue('/videos/second.mp4');
  assert.notEqual(first, second);
  assert.equal(registry.resolve(first), null, 'issuing a new url revokes the previous token');
  assert.equal(registry.resolve(second), '/videos/second.mp4');
  registry.revokeAll();
  assert.equal(registry.resolve(second), null);
});

test('MEDIA_SCHEME_PRIVILEGES registers the viewer scheme as standard, secure, streaming and fetchable', () => {
  assert.equal(MEDIA_SCHEME, 'flucto-media');
  assert.deepEqual(MEDIA_SCHEME_PRIVILEGES, {
    scheme: 'flucto-media',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
  });
});

test('planMediaResponse serves the whole file when the request carries no Range', () => {
  const registry = createMediaTokenRegistry();
  const plan = planFor(registry, registry.issue('/videos/input.mp4'));
  assert.deepEqual(plan, {
    kind: 'body',
    status: 200,
    filePath: '/videos/input.mp4',
    start: 0,
    end: 999,
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': '1000', 'Accept-Ranges': 'bytes' },
  });
});

test('planMediaResponse answers a byte range with 206 and Content-Range', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/input.mp4');
  assert.deepEqual(planFor(registry, url, 'bytes=100-200'), {
    kind: 'body',
    status: 206,
    filePath: '/videos/input.mp4',
    start: 100,
    end: 200,
    headers: { 'Content-Type': 'video/mp4', 'Content-Length': '101', 'Content-Range': 'bytes 100-200/1000', 'Accept-Ranges': 'bytes' },
  });
  const openEnded = planFor(registry, url, 'bytes=500-');
  assert.equal(openEnded.start, 500);
  assert.equal(openEnded.end, 999);
  assert.equal(openEnded.headers['Content-Range'], 'bytes 500-999/1000');
  const suffix = planFor(registry, url, 'bytes=-200');
  assert.equal(suffix.start, 800);
  assert.equal(suffix.end, 999);
  assert.equal(suffix.headers['Content-Length'], '200');
  const pastEnd = planFor(registry, url, 'bytes=900-5000');
  assert.equal(pastEnd.end, 999, 'an end past the file is clamped to the last byte');
  assert.equal(pastEnd.headers['Content-Range'], 'bytes 900-999/1000');
});

test('planMediaResponse rejects unsatisfiable, multi and malformed ranges with 416', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/input.mp4');
  const unsatisfiable = { kind: 'unsatisfiable', status: 416, headers: { 'Content-Range': 'bytes */1000', 'Accept-Ranges': 'bytes' } };
  assert.deepEqual(planFor(registry, url, 'bytes=1000-'), unsatisfiable);
  assert.deepEqual(planFor(registry, url, 'bytes=200-100'), unsatisfiable);
  assert.deepEqual(planFor(registry, url, 'bytes=-0'), unsatisfiable);
  assert.deepEqual(planFor(registry, url, 'bytes=0-10,20-30'), unsatisfiable, 'multi-range requests are not served');
  assert.deepEqual(planFor(registry, url, 'items=0-10'), unsatisfiable);
  assert.deepEqual(planFor(registry, url, 'bytes=abc-'), unsatisfiable);
});

test('planMediaResponse handles an empty file without inventing a range', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/empty.mp4');
  const statFile = statFileFake(new Map([['/videos/empty.mp4', { isFile: () => true, size: 0 }]]));
  const whole = planMediaResponse({ url, headers: new Headers() }, registry, statFile);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers['Content-Length'], '0');
  assert.ok(whole.end < whole.start, 'an empty file has no byte to stream');
  const ranged = planMediaResponse({ url, headers: new Headers({ Range: 'bytes=0-' }) }, registry, statFile);
  assert.deepEqual(ranged, { kind: 'unsatisfiable', status: 416, headers: { 'Content-Range': 'bytes */0', 'Accept-Ranges': 'bytes' } });
});

test('planMediaResponse names the media type from the file extension', () => {
  const expected = new Map([
    ['/videos/a.mp4', 'video/mp4'],
    ['/videos/a.mov', 'video/quicktime'],
    ['/videos/a.mkv', 'video/x-matroska'],
    ['/videos/a.webm', 'video/webm'],
    ['/videos/a.m4v', 'video/x-m4v'],
    ['/videos/a.avi', 'video/x-msvideo'],
  ]);
  const statFile = statFileFake(new Map([...expected.keys()].map((filePath) => [filePath, regularFile])));
  for (const [filePath, contentType] of expected) {
    const registry = createMediaTokenRegistry();
    const plan = planMediaResponse({ url: registry.issue(filePath), headers: new Headers() }, registry, statFile);
    assert.equal(plan.headers['Content-Type'], contentType, filePath);
  }
});

test('planMediaResponse reports not-found for unknown, revoked and non-file targets', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/input.mp4');
  const statFile = statFileFake(new Map([['/videos/input.mp4', regularFile], ['/videos/folder', directoryEntry]]));
  const notFound = { kind: 'not-found' };
  assert.deepEqual(planFor(registry, 'flucto-media://video/deadbeef', undefined, statFile), notFound);
  assert.deepEqual(planFor(registry, 'flucto-media://video/../../etc/passwd', undefined, statFile), notFound);
  assert.equal(planFor(registry, url, undefined, statFile).kind, 'body');
  assert.deepEqual(planFor(registry, url, undefined, statFileFake(new Map())), notFound, 'a file deleted after issuing must 404');
  const folderUrl = registry.issue('/videos/folder');
  assert.deepEqual(planFor(registry, folderUrl, undefined, statFile), notFound, 'only regular files are served');
  registry.revokeAll();
  assert.deepEqual(planFor(registry, url, undefined, statFile), notFound);
});

test('isUsableVideoPath accepts the supported video extensions on regular files only', (t) => {
  const { dir, videoPath } = makeJobDir(t);
  assert.deepEqual([...VIDEO_FILE_EXTENSIONS], ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi']);
  assert.equal(isUsableVideoPath(videoPath), true);
  assert.equal(isUsableVideoPath(path.join(dir, 'timeline.json')), false);
  assert.equal(isUsableVideoPath(dir), false);
  assert.equal(isUsableVideoPath(path.join(dir, 'missing.mp4')), false);
  assert.equal(isUsableVideoPath(''), false);
});

test('a video extension on a symlink is judged on the real file it points at', (t) => {
  const { dir, videoPath } = makeJobDir(t);
  const notVideo = path.join(dir, 'payload.sqlite');
  fs.writeFileSync(notVideo, 'secret-bytes');
  const disguised = path.join(dir, 'disguised.mp4');
  fs.symlinkSync(notVideo, disguised);
  assert.equal(isUsableVideoPath(disguised), false, 'a symlink named .mp4 must not make a non-video file playable');
  assert.equal(resolveUsableVideoPath(disguised), null);

  const alias = path.join(dir, 'alias.mp4');
  fs.symlinkSync(videoPath, alias);
  assert.equal(isUsableVideoPath(alias), true);
  assert.equal(resolveUsableVideoPath(alias), fs.realpathSync(videoPath), 'the served path is the real file, not the link');
  assert.equal(resolveUsableVideoPath(path.join(dir, 'missing.mp4')), null);
});

test('respondToMediaRequest streams the requested bytes, answers HEAD without a body and 404s a revoked token', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-media-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'clip.mp4');
  const bytes = Buffer.from('0123456789abcdef');
  fs.writeFileSync(filePath, bytes);
  const registry = createMediaTokenRegistry();
  const url = registry.issue(filePath);

  const whole = await respondToMediaRequest({ url, method: 'GET', headers: new Headers() }, registry);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get('content-length'), '16');
  assert.equal(Buffer.from(await whole.arrayBuffer()).toString(), bytes.toString());

  const ranged = await respondToMediaRequest({ url, method: 'GET', headers: new Headers({ Range: 'bytes=4-7' }) }, registry);
  assert.equal(ranged.status, 206);
  assert.equal(ranged.headers.get('content-range'), 'bytes 4-7/16');
  assert.equal(Buffer.from(await ranged.arrayBuffer()).toString(), '4567');

  const head = await respondToMediaRequest({ url, method: 'HEAD', headers: new Headers() }, registry);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '16');
  assert.equal((await head.arrayBuffer()).byteLength, 0, 'HEAD must not carry a body');

  const unsatisfiable = await respondToMediaRequest({ url, method: 'GET', headers: new Headers({ Range: 'bytes=99-' }) }, registry);
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers.get('content-range'), 'bytes */16');

  registry.revokeAll();
  const revoked = await respondToMediaRequest({ url, method: 'GET', headers: new Headers() }, registry);
  assert.equal(revoked.status, 404);
  assert.equal((await revoked.arrayBuffer()).byteLength, 0);
});

test('loadTimelineJob reads timeline.json and reports the source video when it is still there', (t) => {
  const { dir, videoPath } = makeJobDir(t, { videoName: 'clip.mov' });
  const job = loadTimelineJob(dir);
  assert.equal(job.videoMissing, false);
  assert.equal(job.videoPath, fs.realpathSync(videoPath), 'the viewer serves the resolved real path (macOS /var -> /private/var)');
  assert.equal(job.model.source.videoName, 'clip.mov');
  assert.equal(job.model.shots.length, 1);
});

test('loadTimelineJob reports a moved, deleted or non-video source as missing but still returns the model', (t) => {
  const moved = makeJobDir(t, { writeVideo: false });
  const movedJob = loadTimelineJob(moved.dir);
  assert.equal(movedJob.videoMissing, true);
  assert.equal(movedJob.videoPath, null);
  assert.equal(movedJob.model.scenes.length, 1);

  const wrongExtension = makeJobDir(t, { videoName: 'input.txt' });
  const wrongJob = loadTimelineJob(wrongExtension.dir);
  assert.equal(wrongJob.videoMissing, true);
  assert.equal(wrongJob.videoPath, null);

  const empty = makeJobDir(t, { writeVideo: false, model: timelineModel('') });
  assert.equal(loadTimelineJob(empty.dir).videoMissing, true);

  const folderSource = makeJobDir(t, { writeVideo: false });
  fs.writeFileSync(path.join(folderSource.dir, 'timeline.json'), JSON.stringify(timelineModel(folderSource.dir)));
  assert.equal(loadTimelineJob(folderSource.dir).videoMissing, true);
});

test('loadTimelineJob tells the user to re-run analyze merge when timeline.json is absent', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-empty-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => loadTimelineJob(dir), (error) => {
    assert.match(error.message, /timeline\.json/);
    assert.match(error.message, /flucto analyze merge/);
    return true;
  });
});

test('loadTimelineJob rejects a missing directory, a file path and invalid timeline.json', (t) => {
  const { dir } = makeJobDir(t);
  assert.throws(() => loadTimelineJob(path.join(dir, 'missing-folder')), /폴더/);
  assert.throws(() => loadTimelineJob(path.join(dir, 'timeline.json')), /폴더/);

  const brokenJson = fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-broken-'));
  t.after(() => fs.rmSync(brokenJson, { recursive: true, force: true }));
  fs.writeFileSync(path.join(brokenJson, 'timeline.json'), '{ not json');
  assert.throws(() => loadTimelineJob(brokenJson), /timeline\.json/);

  const invalidModel = makeJobDir(t, { model: { version: 2 } });
  assert.throws(() => loadTimelineJob(invalidModel.dir), /version/);
});
