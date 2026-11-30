import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildXApiQuery,
  searchXApi,
  xApiResponseToVideos,
  XApiError,
} from '../dist-electron/main/search/xApi.js';
import { clearXProbeCache, searchX } from '../dist-electron/main/search/xSearch.js';

// X API v2 layer: queries, media mapping, rate limits and the provider order.
// fetch is injected; nothing here talks to api.x.com.

const payload = {
  data: [
    { id: '101', text: 'Quoll  clip\nwith video', author_id: 'u1', attachments: { media_keys: ['v1'] } },
    { id: '102', text: 'Photo only', author_id: 'u2', attachments: { media_keys: ['p1'] } },
    { id: '103', text: 'No attachment', author_id: 'u1' },
  ],
  includes: {
    media: [
      {
        media_key: 'v1',
        type: 'video',
        duration_ms: 47_500,
        preview_image_url: 'https://pbs.twimg.com/preview.jpg',
        variants: [
          { url: 'https://video.twimg.com/low.mp4', content_type: 'video/mp4', bit_rate: 256_000 },
          { url: 'https://video.twimg.com/high.mp4', content_type: 'video/mp4', bit_rate: 2_176_000 },
          { url: 'https://video.twimg.com/playlist.m3u8', content_type: 'application/x-mpegURL' },
        ],
      },
      { media_key: 'p1', type: 'photo', url: 'https://pbs.twimg.com/photo.jpg' },
    ],
    users: [
      { id: 'u1', username: 'nature' },
      { id: 'u2', username: 'photos' },
    ],
  },
  meta: { result_count: 3 },
};

const jsonResponse = (body, init = {}) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'content-type': 'application/json' },
  ...init,
});

test('the API query keeps video posts only', () => {
  assert.equal(buildXApiQuery('  quoll  '), 'quoll has:videos -is:retweet -is:reply');
});

test('API payload maps video media, picks the best mp4 and drops photo posts', () => {
  const videos = xApiResponseToVideos(payload, 10);
  assert.deepEqual(videos.map((video) => video.id), ['101']);
  assert.equal(videos[0].title, 'Quoll clip with video');
  assert.equal(videos[0].originalUrl, 'https://x.com/nature/status/101');
  assert.equal(videos[0].duration, 48);
  assert.equal(videos[0].thumbnail, 'https://pbs.twimg.com/preview.jpg');
  assert.equal(videos[0].uploader, '@nature');
});

test('missing token and API errors are explicit', async () => {
  await assert.rejects(searchXApi('quoll', 5, { token: null, fetchImpl: async () => jsonResponse(payload) }), /No X API bearer token/);
  await assert.rejects(
    searchXApi('quoll', 5, {
      token: 'token-value',
      fetchImpl: async () => jsonResponse({ errors: [{ detail: 'Unauthorized' }] }, { status: 401 }),
    }),
    (error) => {
      assert.ok(error instanceof XApiError);
      assert.equal(error.status, 401);
      assert.match(error.message, /HTTP 401/);
      return true;
    },
  );
});

test('rate limits surface the reset window and succeed on a normal response', async () => {
  await assert.rejects(
    searchXApi('quoll', 5, {
      token: 'token-value',
      fetchImpl: async () => jsonResponse({ title: 'Too Many Requests' }, {
        status: 429,
        headers: { 'x-rate-limit-reset': '1890000000' },
      }),
    }),
    (error) => {
      assert.equal(error.status, 429);
      assert.equal(error.resetAt, 1890000000 * 1000);
      return true;
    },
  );

  const videos = await searchXApi('quoll', 5, {
    token: 'token-value',
    fetchImpl: async (url) => {
      assert.match(String(url), /query=quoll%20has%3Avideos/);
      return jsonResponse(payload);
    },
  });
  assert.deepEqual(videos.map((video) => video.id), ['101']);
});

test('X search prefers the API layer and labels it api/api-token', async () => {
  clearXProbeCache();
  const result = await searchX('quoll', 5, {
    xApiToken: 'token-value',
    xApiFetch: async () => jsonResponse(payload),
    runPage: async () => {
      throw new Error('index must not run when the API search succeeds');
    },
    probe: async () => {
      throw new Error('probe must not run when the API search succeeds');
    },
  });
  assert.equal(result.method, 'api');
  assert.equal(result.session, 'api-token');
  assert.deepEqual(result.videos.map((video) => video.id), ['101']);
});

test('a failing API layer falls through to the user session', async () => {
  clearXProbeCache();
  const result = await searchX('quoll', 5, {
    xApiToken: 'token-value',
    xApiFetch: async () => jsonResponse({ errors: [{ detail: 'Unauthorized' }] }, { status: 401 }),
    xCookies: [{
      name: 'auth_token', value: 'v', domain: '.x.com', path: '/', expires: -1,
      httpOnly: true, secure: true, sameSite: 'Lax',
    }],
    xRunPage: async () => ({
      pageUrl: 'https://x.com/search',
      state: 'results',
      cards: [{
        href: 'https://x.com/nature/status/201', text: 'clip', hasVideo: true,
        thumb: '', duration: 12,
      }],
    }),
    runPage: async () => {
      throw new Error('index must not run when the session search succeeds');
    },
    probe: async () => {
      throw new Error('probe must not run when the session search succeeds');
    },
  });
  assert.equal(result.method, 'native-auth');
  assert.deepEqual(result.videos.map((video) => video.id), ['201']);
});
