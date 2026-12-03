import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTimelineJob, isUsableVideoPath, VIDEO_FILE_EXTENSIONS } from '../dist-electron/main/timelineViewer/timelineJob.js';
import { MEDIA_SCHEME, MEDIA_SCHEME_PRIVILEGES, createMediaTokenRegistry, planMediaFetch } from '../dist-electron/main/timelineViewer/mediaProtocol.js';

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
const regularFile = { isFile: () => true };
const directoryEntry = { isFile: () => false };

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
  assert.equal(registry.resolve(`flucto-media://video/${token.toUpperCase()}`), null, 'token comparison must be case-sensitive');
  assert.equal(registry.resolve(`flucto-media://video/${token.slice(0, -1)}0`), null);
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

test('planMediaFetch serves the resolved file and forwards the request headers', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/input.mp4');
  const headers = new Headers({ Range: 'bytes=100-200' });
  const plan = planMediaFetch({ url, headers }, registry, statFileFake(new Map([['/videos/input.mp4', regularFile]])));
  assert.deepEqual(plan, { fileUrl: pathToFileURL('/videos/input.mp4').toString(), headers });
  assert.equal(plan.headers.get('Range'), 'bytes=100-200');
});

test('planMediaFetch returns null for unknown, revoked and non-file targets', () => {
  const registry = createMediaTokenRegistry();
  const url = registry.issue('/videos/input.mp4');
  const statFile = statFileFake(new Map([['/videos/input.mp4', regularFile], ['/videos/folder', directoryEntry]]));
  const request = { url, headers: new Headers() };
  assert.equal(planMediaFetch({ url: 'flucto-media://video/deadbeef', headers: new Headers() }, registry, statFile), null);
  assert.equal(planMediaFetch({ url: 'flucto-media://video/../../etc/passwd', headers: new Headers() }, registry, statFile), null);
  assert.notEqual(planMediaFetch(request, registry, statFile), null);
  assert.equal(planMediaFetch(request, registry, statFileFake(new Map())), null, 'a file deleted after issuing must 404');
  const folderUrl = registry.issue('/videos/folder');
  assert.equal(planMediaFetch({ url: folderUrl, headers: new Headers() }, registry, statFile), null, 'only regular files are served');
  registry.revokeAll();
  assert.equal(planMediaFetch(request, registry, statFile), null);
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

test('loadTimelineJob reads timeline.json and reports the source video when it is still there', (t) => {
  const { dir, videoPath } = makeJobDir(t, { videoName: 'clip.mov' });
  const job = loadTimelineJob(dir);
  assert.equal(job.videoMissing, false);
  assert.equal(job.videoPath, videoPath);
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
