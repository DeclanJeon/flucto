import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dialog, registeredIpcHandlers } from 'electron';
import '../dist-electron/main/handlers.js';
import { timelineMediaTokens } from '../dist-electron/main/timelineViewer/mediaProtocol.js';

const TRUSTED_EVENT = { senderFrame: { url: 'file:///app/dist/index.html' } };
const invoke = (channel, ...args) => registeredIpcHandlers.get(channel)(TRUSTED_EVENT, ...args);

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

const makeJobDir = (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flucto-timeline-ipc-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const videoPath = path.join(dir, 'input.mp4');
  fs.writeFileSync(videoPath, 'video-bytes');
  fs.writeFileSync(path.join(dir, 'timeline.json'), JSON.stringify(timelineModel(videoPath)));
  return { dir, videoPath };
};

test('load-timeline-job only opens the folder pick-timeline-job-directory returned', async (t) => {
  const picked = makeJobDir(t);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked.dir] });
  assert.equal(await invoke('pick-timeline-job-directory'), picked.dir);

  const job = invoke('load-timeline-job', picked.dir);
  assert.equal(job.videoMissing, false);
  assert.equal(job.model.shots.length, 1);
  assert.match(job.videoUrl, /^flucto-media:\/\/video\/[0-9a-f]{32}$/);
  assert.equal(timelineMediaTokens.resolve(job.videoUrl), picked.videoPath);
});

test('load-timeline-job refuses every path the user did not pick with the same generic message', async (t) => {
  const picked = makeJobDir(t);
  const other = makeJobDir(t);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked.dir] });
  await invoke('pick-timeline-job-directory');

  const refusal = /먼저 작업 폴더를 선택하세요/;
  const sameMessage = [];
  for (const target of [other.dir, path.join(other.dir, 'timeline.json'), path.join(os.tmpdir(), 'flucto-does-not-exist-9ba1'), '/etc', '', 42]) {
    assert.throws(() => invoke('load-timeline-job', target), (error) => {
      assert.match(error.message, refusal);
      sameMessage.push(error.message);
      return true;
    }, `expected ${String(target)} to be refused`);
  }
  assert.equal(new Set(sameMessage).size, 1, 'the refusal must not say whether the path exists');
});

test('load-timeline-job reloads the picked folder and revokes the token it issued before', async (t) => {
  const picked = makeJobDir(t);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked.dir] });
  await invoke('pick-timeline-job-directory');

  const first = invoke('load-timeline-job', picked.dir);
  const second = invoke('load-timeline-job', `${picked.dir}${path.sep}`);
  assert.notEqual(second.videoUrl, first.videoUrl);
  assert.equal(timelineMediaTokens.resolve(first.videoUrl), null, 'the previous video must no longer be reachable');
  assert.equal(timelineMediaTokens.resolve(second.videoUrl), picked.videoPath);
});

test('a cancelled pick keeps the folder already picked, so reload still works', async (t) => {
  const picked = makeJobDir(t);
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked.dir] });
  await invoke('pick-timeline-job-directory');
  dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  assert.equal(await invoke('pick-timeline-job-directory'), null);
  assert.equal(invoke('load-timeline-job', picked.dir).model.shots.length, 1);
});
