import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearXTimelineCache,
  parseXHandleQuery,
  searchXTimeline,
  xTimelinePayload,
  xTimelineVideos,
} from '../dist-electron/main/search/xTimeline.js';
import { clearXProbeCache, searchX } from '../dist-electron/main/search/xSearch.js';

// Handle timelines come from X's public embed payload. fetch is injected, so
// no request leaves the test process.

const tweet = (id, text, createdAt, media) => ({
  id_str: id,
  full_text: text,
  created_at: createdAt,
  user: { screen_name: 'NFL' },
  extended_entities: { media },
});

const videoMedia = (ms, thumb = 'https://pbs.twimg.com/amplify_video_thumb/1/img/x.jpg') => ({
  type: 'video',
  media_url_https: thumb,
  video_info: {
    duration_millis: ms,
    variants: [
      { url: 'https://video.twimg.com/low.mp4', content_type: 'video/mp4', bit_rate: 256_000 },
      { url: 'https://video.twimg.com/high.mp4', content_type: 'video/mp4', bit_rate: 1_500_000 },
      { url: 'https://video.twimg.com/hls.m3u8', content_type: 'application/x-mpegURL' },
    ],
  },
});

const tweets = [
  tweet('201', 'Older clip', 'Sun Nov 30 10:00:00 +0000 2026', [videoMedia(23_127)]),
  tweet('202', 'Photo only', 'Sun Nov 30 12:00:00 +0000 2026', [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/media/p.jpg' }]),
  tweet('203', 'Newest clip', 'Sun Nov 30 16:00:00 +0000 2026', [videoMedia(90_133)]),
];

const htmlWith = (nextData) =>
  `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;

test('handle queries are recognised without swallowing keywords', () => {
  assert.equal(parseXHandleQuery('@NFL'), 'NFL');
  assert.equal(parseXHandleQuery('nfl'), null, 'bare words stay keyword queries');
  assert.equal(parseXHandleQuery('https://x.com/NFL'), 'NFL');
  assert.equal(parseXHandleQuery('https://twitter.com/NFL/'), 'NFL');
  assert.equal(parseXHandleQuery('video'), null);
  assert.equal(parseXHandleQuery('quolls'), null);
  assert.equal(parseXHandleQuery('49ers seahawks'), null);
  assert.equal(parseXHandleQuery('@this_handle_is_too_long'), null);
});

test('timeline payload maps video posts newest first and drops photos', () => {
  const parsed = xTimelinePayload(htmlWith({ props: { pageProps: { timeline: { entries: tweets } } } }));
  const videos = xTimelineVideos(parsed.props.pageProps.timeline.entries, 'NFL', 5);
  assert.deepEqual(videos.map((video) => video.id), ['203', '201']);
  assert.equal(videos[0].duration, 90);
  assert.equal(videos[0].originalUrl, 'https://x.com/NFL/status/203');
  assert.equal(videos[0].thumbnail, 'https://pbs.twimg.com/amplify_video_thumb/1/img/x.jpg?name=small');
  assert.equal(videos[0].uploader, '@NFL');
});

test('timeline search fetches the embed endpoint and reports HTTP failures', async () => {
  clearXTimelineCache();
  const seen = [];
  const videos = await searchXTimeline('NFL', 5, {
    fetchImpl: async (url) => {
      seen.push(String(url));
      return new Response(htmlWith({ props: { pageProps: { tweets } } }), { status: 200 });
    },
  });
  assert.match(seen[0], /screen-name\/NFL/);
  assert.deepEqual(videos.map((video) => video.id), ['203', '201']);

  clearXTimelineCache();
  await assert.rejects(
    searchXTimeline('NFL', 5, { fetchImpl: async () => new Response('rate limited', { status: 429 }) }),
    /HTTP 429/,
  );
});

test('X handle search returns native timeline results without touching the index', async () => {
  clearXProbeCache();
  clearXTimelineCache();
  const result = await searchX('@NFL', 5, {
    xTimelineFetch: async () => new Response(htmlWith({ props: { pageProps: { timeline: { entries: tweets } } } }), { status: 200 }),
    runPage: async () => {
      throw new Error('index must not run for a handle query');
    },
    probe: async () => {
      throw new Error('probe must not run for a handle query');
    },
  });
  assert.equal(result.method, 'native');
  assert.equal(result.session, 'anonymous');
  assert.deepEqual(result.videos.map((video) => video.id), ['203', '201']);
});

test('a failing timeline falls back and keeps the timeline reason', async () => {
  clearXProbeCache();
  clearXTimelineCache();
  const result = await searchX('@NFL', 5, {
    xTimelineFetch: async () => new Response('rate limited', { status: 429 }),
    runPage: async () => ({
      pageUrl: 'https://index.example/',
      state: 'results',
      servedPage: true,
      candidates: [{
        href: 'https://x.com/NFL/status/301',
        title: 'Quoll clip',
        cardText: 'Quoll clip',
        thumb: '',
        hasVideo: true,
      }],
    }),
    probe: async () => ({
      status: 'video',
      info: { id: '301', title: 'Verified clip', thumbnail: '', duration: 12, uploader: 'NFL' },
    }),
  });
  assert.equal(result.method, 'web-index');
  assert.deepEqual(result.videos.map((video) => video.id), ['301']);
  assert.match(result.nativeError, /X timeline search failed: X timeline returned HTTP 429/);
});

test('a cached handle timeline avoids repeat requests and keeps its reason for limits', async () => {
  clearXTimelineCache();
  let calls = 0;
  const loadHtml = async () => {
    calls += 1;
    return htmlWith({ props: { pageProps: { timeline: { entries: tweets } } } });
  };
  const first = await searchXTimeline('NFL', 5, { loadHtml });
  const second = await searchXTimeline('NFL', 1, { loadHtml });
  assert.equal(calls, 1, 'the second query must reuse the cached timeline');
  assert.deepEqual(second.map((video) => video.id), ['203']);
  assert.equal(first.length, 2);

  await assert.rejects(
    searchXTimeline('ESPN', 5, {
      loadHtml: async () => 'Rate limit exceeded',
    }),
    /rate limiting its public timeline/,
  );
});
