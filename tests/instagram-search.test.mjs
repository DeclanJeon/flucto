import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { instagramMediaIdTimestamp, searchInstagram } from '../dist-electron/main/search/instagram.js';
import { searchVideos } from '../dist-electron/main/services/videoSearch.js';

const token = () => 'x'.repeat(32);
const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
});

const reel = (pk, code, overrides = {}) => ({
  node: {
    __typename: 'XIGPolarisVideoMedia',
    pk,
    code,
    caption: { text: `Caption for ${code}\nsecond line` },
    display_uri: `https://cdn.example/${code}.jpg`,
    play_count: 1234,
    video_versions: [{ url: `https://cdn.example/${code}.mp4`, width: 720, height: 1280 }],
    user: { username: `user_${code.toLowerCase()}`, pk: '99' },
    ...overrides,
  },
});

const payload = (edges, pageInfo = {}) => ({
  data: {
    xig_logged_out_popular_search_media_info: {
      edges,
      page_info: { has_next_page: false, end_cursor: null, ...pageInfo },
    },
  },
});

test('Instagram native search maps ranked reels with canonical urls and metrics', async () => {
  const result = await searchInstagram('coffee', 5, {
    randomToken: token,
    fetchImpl: async () => jsonResponse(payload([
      reel('2384288897814875714', 'ABC123'),
      reel('2384288897814875715', 'DEF456', { caption: null, play_count: undefined }),
      reel('2384288897814875714', 'ABC123'),
    ])),
  });

  assert.equal(result.method, 'native');
  assert.equal(result.session, 'anonymous');
  assert.equal(result.searchUrl, 'https://www.instagram.com/popular/coffee/');
  assert.deepEqual(result.videos.map(video => video.id), ['ABC123', 'DEF456']);
  assert.equal(result.videos[0].originalUrl, 'https://www.instagram.com/reel/ABC123/');
  assert.equal(result.videos[0].title, 'Caption for ABC123');
  assert.equal(result.videos[0].uploader, '@user_abc123');
  assert.equal(result.videos[0].thumbnail, 'https://cdn.example/ABC123.jpg');
  assert.equal(result.videos[0].duration, 0);
  assert.equal(result.videos[0].view_count, 1234);
  assert.equal(result.videos[0].timestamp, Date.UTC(2020, 7, 26, 13, 43, 27) / 1000);
  assert.equal(result.videos[1].title, 'Reel by @user_def456');
  assert.equal(result.videos[1].view_count, undefined);
});

test('Instagram media id timestamp decoding uses exact 64-bit integer math', () => {
  assert.equal(
    instagramMediaIdTimestamp('2384288897814875714'),
    Date.UTC(2020, 7, 26, 13, 43, 27) / 1000,
  );
  assert.equal(instagramMediaIdTimestamp('not-a-number'), undefined);
});

test('Instagram native search follows end_cursor pagination until the requested limit', async () => {
  const variablesSeen = [];
  const fetchImpl = async (_url, init) => {
    const body = new URLSearchParams(init.body);
    const variables = JSON.parse(body.get('variables'));
    variablesSeen.push(variables);
    if (!variables.after) {
      return jsonResponse(payload(
        Array.from({ length: 12 }, (_, index) => reel(String(2384288897814875714n + BigInt(index)), `P1_${index}`)),
        { has_next_page: true, end_cursor: 'CURSOR_2' },
      ));
    }
    assert.equal(variables.after, 'CURSOR_2');
    return jsonResponse(payload([
      reel('2384288897814875727', 'P2_0'),
      reel('2384288897814875728', 'P2_1'),
    ]));
  };

  const result = await searchInstagram('coffee', 14, { randomToken: token, fetchImpl });
  assert.equal(variablesSeen.length, 2);
  assert.equal(variablesSeen[0].after, null);
  assert.equal(variablesSeen[1].after, 'CURSOR_2');
  assert.equal(result.videos.length, 14);
  assert.equal(result.videos.at(-1).id, 'P2_1');
});

test('Instagram native search sends the logged-out persisted query contract', async () => {
  let seen;
  await searchInstagram('제품 촬영', 5, {
    randomToken: token,
    fetchImpl: async (url, init) => {
      seen = { url: String(url), init, body: new URLSearchParams(init.body) };
      return jsonResponse(payload([]));
    },
  });

  assert.equal(seen.url, 'https://www.instagram.com/api/graphql');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.body.get('doc_id'), '29032174876406682');
  assert.equal(seen.body.get('fb_api_req_friendly_name'), 'PolarisLoggedOutPopularSearchPageQuery');
  const variables = JSON.parse(seen.body.get('variables'));
  assert.equal(variables.keyword, '제품 촬영');
  assert.equal(variables.media_count, 12);
  assert.equal(variables.related_keywords_count, 10);
  assert.equal(variables.include_reel_experience_fields, true);
  assert.equal(variables.include_description, true);
  assert.equal(variables.debug, null);
  assert.equal(seen.body.get('lsd'), 'x'.repeat(32));
  assert.equal(seen.body.get('jazoest'), '2100');
  assert.equal(seen.body.get('__comet_req'), '7');
  assert.equal(seen.body.get('fb_api_caller_class'), 'RelayModern');
  const headers = new Headers(seen.init.headers);
  assert.equal(headers.get('x-ig-app-id'), '936619743392459');
  assert.equal(headers.get('x-asbd-id'), '129477');
  assert.equal(headers.get('x-csrftoken'), 'x'.repeat(32));
  assert.equal(headers.get('x-fb-friendly-name'), 'PolarisLoggedOutPopularSearchPageQuery');
  assert.equal(headers.get('origin'), 'https://www.instagram.com');
  assert.equal(headers.get('referer'), 'https://www.instagram.com/');
  assert.equal(headers.get('sec-fetch-site'), 'same-origin');
  assert.match(headers.get('cookie') ?? '', /csrftoken=x+/);
});


test('Instagram native search accepts the anti-XSSI prefix used by /api/graphql', async () => {
  const body = `for (;;);${JSON.stringify(payload([reel('2384288897814875714', 'XSSI1')]))}`;
  const result = await searchInstagram('coffee', 5, {
    randomToken: token,
    fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-type': 'application/x-javascript' } }),
  });
  assert.deepEqual(result.videos.map(video => video.id), ['XSSI1']);
});

test('Instagram native search treats execution errors and non-json blocks as native failures', async () => {
  await assert.rejects(
    searchInstagram('coffee', 5, {
      randomToken: token,
      fetchImpl: async () => jsonResponse({ errors: [{ message: 'execution error' }], data: null }),
    }),
    /execution error|PolarisLoggedOutPopularSearchPageQuery/,
  );
  await assert.rejects(
    searchInstagram('coffee', 5, {
      randomToken: token,
      fetchImpl: async () => new Response('<html>login</html>', { status: 200 }),
    }),
    /non-JSON|JSON/,
  );
});


test('videoSearch wires Instagram to the native ranked-reels provider before fallback', async () => {
  const originalFetch = globalThis.fetch;
  const originalLaunch = chromium.launch;
  chromium.launch = async () => { throw new Error('browser must not be needed for Instagram native search'); };
  globalThis.fetch = async (url) => {
    if (String(url) === 'https://www.instagram.com/api/graphql') {
      return jsonResponse(payload([reel('2384288897814875714', 'WIRE1')]));
    }
    throw new Error(`unexpected fallback request ${url}`);
  };
  try {
    const result = await searchVideos({ platform: 'instagram', query: 'coffee', limit: 3 });
    assert.equal(result.sources[0].method, 'native');
    assert.equal(result.sources[0].error, undefined);
    assert.deepEqual(result.videos.map(video => [video.platform, video.id]), [['instagram', 'WIRE1']]);
  } finally {
    globalThis.fetch = originalFetch;
    chromium.launch = originalLaunch;
  }
});
