import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { searchThreadsNativeGraphql } from '../dist-electron/main/search/threads.js';
import { searchVideos } from '../dist-electron/main/services/videoSearch.js';

const token = () => 't'.repeat(32);
const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
});

const post = (code, overrides = {}) => ({
  id: `3991018373156552725_37599454328`,
  pk: '3991018373156552725',
  code,
  caption: { text: `Caption for ${code}\nsecond line` },
  media_type: 2,
  video_versions: [{ type: 101, url: `https://cdn.example/${code}.mp4` }],
  image_versions2: { candidates: [{ url: `https://cdn.example/${code}.jpg`, width: 720, height: 1280 }] },
  like_count: 321,
  taken_at: 1789986243,
  user: { username: `user_${code.toLowerCase()}`, pk: '42' },
  ...overrides,
});

const edge = (posts) => ({
  node: {
    __typename: 'XDTSearchThread',
    thread: {
      id: 'thread-1',
      thread_items: posts.map(value => ({ parent_post_unavailable_reason: null, post: value })),
    },
  },
});

const payload = (edges) => ({
  data: {
    searchResults: {
      edges,
      page_info: { has_next_page: false, end_cursor: null },
    },
  },
});

test('Threads GraphQL search extracts video posts and filters image/text-only media', async () => {
  const result = await searchThreadsNativeGraphql('coffee', 10, {
    randomToken: token,
    fetchImpl: async () => jsonResponse(payload([
      edge([
        post('VID1'),
        post('TXT1', { media_type: 19, video_versions: null, image_versions2: null }),
        post('IMG1', { media_type: 1, video_versions: null }),
      ]),
      edge([post('VID1')]),
      edge([post('VID2', {
        media_type: 8,
        video_versions: null,
        carousel_media: [
          { media_type: 1, image_versions2: { candidates: [{ url: 'https://cdn.example/slide.jpg' }] } },
          { media_type: 2, video_versions: [{ type: 101, url: 'https://cdn.example/slide.mp4' }] },
        ],
      })]),
    ])),
  });

  assert.equal(result.method, 'native');
  assert.equal(result.session, 'anonymous');
  assert.equal(result.searchUrl, 'https://www.threads.com/search?q=coffee&serp_type=default');
  assert.deepEqual(result.videos.map(video => video.id), ['VID1', 'VID2']);
  assert.equal(result.videos[0].originalUrl, 'https://www.threads.com/@user_vid1/post/VID1');
  assert.equal(result.videos[0].title, 'Caption for VID1');
  assert.equal(result.videos[0].uploader, '@user_vid1');
  assert.equal(result.videos[0].thumbnail, 'https://cdn.example/VID1.jpg');
  assert.equal(result.videos[0].duration, 0);
  assert.equal(result.videos[0].view_count, undefined);
  assert.equal(result.videos[0].timestamp, 1789986243);
});

test('Threads GraphQL search sends the migrated logged-out persisted query contract', async () => {
  let seen;
  await searchThreadsNativeGraphql('제품 촬영', 5, {
    randomToken: token,
    fetchImpl: async (url, init) => {
      seen = { url: String(url), init, body: new URLSearchParams(init.body) };
      return jsonResponse(payload([]));
    },
  });

  assert.equal(seen.url, 'https://www.threads.com/graphql/query');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.body.get('doc_id'), '29139347539016873');
  assert.equal(seen.body.get('fb_api_req_friendly_name'), 'BarcelonaSearchResultsRefetchableQuery');
  assert.equal(seen.body.get('fb_api_caller_class'), 'RelayModern');
  assert.equal(seen.body.get('__comet_req'), '29');
  const variables = JSON.parse(seen.body.get('variables'));
  assert.equal(variables.query, '제품 촬영');
  assert.equal(variables.search_surface, 'default');
  assert.equal(variables.recent, 0);
  assert.equal(variables.first, 25);
  assert.equal(variables.__relay_internal__pv__BarcelonaIsLoggedOutrelayprovider, true);
  assert.equal(variables.__relay_internal__pv__BarcelonaIsLoggedInrelayprovider, false);
  assert.equal(variables.__relay_internal__pv__BarcelonaHasCommunitiesOrLoggedOutrelayprovider, true);
  const headers = new Headers(seen.init.headers);
  assert.equal(headers.get('x-logged-out-threads-migrated-request'), 'true');
  assert.equal(headers.get('x-ig-app-id'), '238260118697367');
  assert.equal(headers.get('x-asbd-id'), '359341');
  assert.equal(headers.get('x-csrftoken'), 't'.repeat(32));
  assert.equal(headers.get('x-fb-friendly-name'), 'BarcelonaSearchResultsRefetchableQuery');
  assert.match(headers.get('cookie') ?? '', /csrftoken=t+/);
});

test('Threads GraphQL search rejects execution errors and non-json blocks', async () => {
  await assert.rejects(
    searchThreadsNativeGraphql('coffee', 5, {
      randomToken: token,
      fetchImpl: async () => jsonResponse({ errors: [{ message: 'execution error' }], data: null }),
    }),
    /execution error|BarcelonaSearchResultsRefetchableQuery/,
  );
  await assert.rejects(
    searchThreadsNativeGraphql('coffee', 5, {
      randomToken: token,
      fetchImpl: async () => new Response('<html>login</html>', { status: 200 }),
    }),
    /non-JSON|JSON/,
  );
});

test('Threads GraphQL search treats media-bearing search hits without videos as native failure', async () => {
  await assert.rejects(
    searchThreadsNativeGraphql('coffee', 5, {
      randomToken: token,
      fetchImpl: async () => jsonResponse(payload([
        edge([post('TXT1', { media_type: 19, video_versions: null, image_versions2: null })]),
      ])),
    }),
    /no video-bearing posts/,
  );
  const empty = await searchThreadsNativeGraphql('zzqqxx-no-hits', 5, {
    randomToken: token,
    fetchImpl: async () => jsonResponse(payload([])),
  });
  assert.deepEqual(empty.videos, []);
});

test('videoSearch wires Threads to native GraphQL before browser or index fallback', async () => {
  const originalFetch = globalThis.fetch;
  const originalLaunch = chromium.launch;
  chromium.launch = async () => { throw new Error('browser must not be needed for Threads native search'); };
  globalThis.fetch = async (url) => {
    if (String(url) === 'https://www.threads.com/graphql/query') {
      return jsonResponse(payload([edge([post('WIRE1')])]));
    }
    throw new Error(`unexpected fallback request ${url}`);
  };
  try {
    const result = await searchVideos({ platform: 'threads', query: 'coffee', limit: 3 });
    assert.equal(result.sources[0].method, 'native');
    assert.equal(result.sources[0].error, undefined);
    assert.deepEqual(result.videos.map(video => [video.platform, video.id]), [['threads', 'WIRE1']]);
  } finally {
    globalThis.fetch = originalFetch;
    chromium.launch = originalLaunch;
  }
});
