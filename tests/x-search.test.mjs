import assert from 'node:assert/strict';
import test from 'node:test';
import { clearXProbeCache, searchX, xSearchFailureHint } from '../dist-electron/main/search/xSearch.js';

// The X search path is: public video index -> per-candidate verification.
// The index page layer and the verification probe are both injected here, so
// no browser or yt-dlp process is started.

clearXProbeCache();

const candidate = (id, title, duration = 0) => ({
  href: `https://x.com/nature/status/${id}`,
  title,
  cardText: title,
  thumb: `https://pbs.twimg.com/${id}.jpg`,
  hasVideo: true,
  duration,
});

const runPage = (candidates) => async () => ({
  pageUrl: 'https://index.example/x',
  state: 'results',
  servedPage: true,
  candidates,
});

const videoInfo = (id, title) => ({
  id,
  title,
  thumbnail: `https://pbs.twimg.com/${id}-full.jpg`,
  duration: 47,
  uploader: 'NatureInFocus',
});

test('X search keeps verified video posts first and enriches their metadata', async () => {
  clearXProbeCache();
  const probed = [];
  const result = await searchX('quolls', 5, {
    runPage: runPage([
      candidate('101', 'Quolls hunt at night'),
      candidate('102', 'Photo thread about quolls'),
      candidate('103', 'Quoll encounter clip'),
    ]),
    probe: async (url) => {
      probed.push(url);
      if (url.endsWith('/102')) return { status: 'no-video', reason: 'no-video' };
      return { status: 'video', info: videoInfo(url.split('/').pop(), 'Verified quoll clip') };
    },
  });

  assert.equal(result.method, 'web-index');
  assert.equal(probed.length, 3);
  assert.deepEqual(result.videos.map((video) => video.id), ['101', '103']);
  assert.equal(result.videos[0].title, 'Verified quoll clip');
  assert.equal(result.videos[0].duration, 47);
  assert.equal(result.videos[0].uploader, 'NatureInFocus');
  assert.equal(result.videos[0].thumbnail, 'https://pbs.twimg.com/101-full.jpg');
  assert.match(result.nativeError, /login session/);
  assert.match(result.nativeError, /2 carried video/);
});

test('X search drops post-only results when no candidate carries video', async () => {
  clearXProbeCache();
  const result = await searchX('quolls', 5, {
    runPage: runPage([candidate('201', 'Text post'), candidate('202', 'Image post')]),
    probe: async () => ({ status: 'no-video', reason: 'deleted' }),
  });
  assert.equal(result.videos.length, 0);
  assert.match(result.nativeError, /none of 2 public-index candidate/);
});

test('X search keeps inconclusive candidates but ranks them after verified videos', async () => {
  clearXProbeCache();
  const result = await searchX('quolls', 5, {
    runPage: runPage([candidate('301', 'Slow candidate'), candidate('302', 'Fast candidate')]),
    probe: async (url) => {
      if (url.endsWith('/301')) return { status: 'inconclusive', message: 'timed out' };
      return { status: 'video', info: videoInfo('302', 'Real clip') };
    },
  });
  assert.deepEqual(result.videos.map((video) => video.id), ['302', '301']);
});

test('X search stops probing once the limit is satisfied and reuses cached verdicts', async () => {
  clearXProbeCache();
  let calls = 0;
  const probe = async (url) => {
    calls += 1;
    return { status: 'video', info: videoInfo(url.split('/').pop(), 'clip') };
  };
  const pages = runPage([
    candidate('401', 'one'),
    candidate('402', 'two'),
    candidate('403', 'three'),
    candidate('404', 'four'),
  ]);

  const first = await searchX('quolls', 2, { runPage: pages, probe, concurrency: 1, candidateLimit: 4 });
  assert.equal(first.videos.length, 2);
  assert.ok(calls <= 3, `expected to stop probing early, made ${calls} calls`);

  const callsAfterFirst = calls;
  const second = await searchX('quolls', 2, { runPage: pages, probe, concurrency: 1, candidateLimit: 4 });
  assert.equal(second.videos.length, 2);
  assert.equal(calls, callsAfterFirst, 'cached verdicts must not re-spawn yt-dlp');
});

test('X search reports an empty index clearly instead of pretending success', async () => {
  clearXProbeCache();
  await assert.rejects(
    searchX('quolls', 5, {
      runPage: runPage([]),
      probe: async () => {
        throw new Error('probe must not run without candidates');
      },
    }),
    /could not serve X/,
  );
  // The source report turns this into a login/index explanation for the user.
  const hint = xSearchFailureHint(new Error('Public video indexes could not serve X / Twitter results.'));
  assert.match(hint, /login/);
});

test('X search propagates index failures so the source report can explain them', async () => {
  clearXProbeCache();
  await assert.rejects(
    searchX('quolls', 5, {
      runPage: async () => ({ pageUrl: 'https://index.example/', state: 'challenge', servedPage: false, candidates: [] }),
      probe: async () => ({ status: 'no-video', reason: null }),
    }),
  );
});
