import assert from 'node:assert/strict';
import test from 'node:test';
import { searchSocialVideos } from '../dist-electron/main/search/socialSearch.js';

// Threads feed cards can show a video player that belongs to another post, so
// search verifies each candidate against the post API (the download source).
// The verifier is injected here; no request leaves the test process.

const card = (id, duration = 0) => ({
  href: `https://www.threads.com/@maker/post/${id}`,
  title: `Clip ${id}`,
  cardText: `Clip ${id}`,
  thumb: '',
  hasVideo: true,
  duration,
});

const runPage = (cards) => async () => ({
  pageUrl: 'https://www.threads.com/search',
  state: 'results',
  servedPage: true,
  candidates: cards,
});

test('Threads search keeps only posts the post API confirms as video', async () => {
  const checked = [];
  const result = await searchSocialVideos('threads', 'coffee', 5, {
    runPage: runPage([card('A111'), card('B222'), card('C333')]),
    verifyThreadsPost: async (url) => {
      checked.push(url);
      if (url.includes('B222')) return { isVideo: false, username: 'maker', text: 'photo dump' };
      return { isVideo: true, username: 'maker', text: 'a video post' };
    },
  });
  assert.equal(result.method, 'native');
  assert.deepEqual(result.videos.map((video) => video.id), ['A111', 'C333']);
  assert.equal(checked.length, 3);
  assert.equal(result.videos[0].title, 'a video post');
  assert.equal(result.videos[0].uploader, '@maker');
});

test('Threads search falls back to the card duration when verification fails', async () => {
  const result = await searchSocialVideos('threads', 'coffee', 5, {
    runPage: runPage([card('D444', 12), card('E555', 0)]),
    verifyThreadsPost: async () => {
      throw new Error('post API unavailable');
    },
  });
  assert.deepEqual(result.videos.map((video) => video.id), ['D444']);
});

test('Threads search stops verifying once the limit is met', async () => {
  let calls = 0;
  const result = await searchSocialVideos('threads', 'coffee', 1, {
    runPage: runPage([card('F666'), card('G777'), card('H888')]),
    verifyThreadsPost: async () => {
      calls += 1;
      return { isVideo: true, username: 'maker', text: 'clip' };
    },
  });
  assert.equal(result.videos.length, 1);
  assert.ok(calls <= 3, `verification must be bounded, made ${calls} calls`);
});
