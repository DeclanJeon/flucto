import assert from 'node:assert/strict';
import test from 'node:test';
import { searchReddit } from '../dist-electron/main/search/reddit.js';
import { searchVimeo, VIMEO_INDEX_ONLY_NOTE } from '../dist-electron/main/search/vimeo.js';

// Reddit answers anonymous JSON with 403 on many networks. Reddit has no
// search RSS endpoint (verified live: www/old/rss.reddit.com all answer 404 or
// a login redirect), so the tiers are JSON search and then the public index.

const listing = {
  kind: 'Listing',
  data: {
    after: null,
    children: [
      {
        kind: 't3',
        data: {
          id: 'abc123',
          title: 'Harbour timelapse',
          permalink: '/r/videos/comments/abc123/harbour_timelapse/',
          is_video: true,
          author: 'maker',
          score: 42,
          secure_media: { reddit_video: { duration: 95 } },
        },
      },
      {
        kind: 't3',
        data: {
          id: 'def456',
          title: 'Just a question',
          permalink: '/r/ask/comments/def456/just_a_question/',
          is_self: true,
        },
      },
    ],
  },
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

test('Reddit JSON search keeps only video posts', async () => {
  const result = await searchReddit('coffee', 5, {
    fetchImpl: async (url) => {
      assert.match(String(url), /search\.json/);
      return jsonResponse(listing);
    },
  });
  assert.equal(result.method, 'native');
  assert.deepEqual(result.videos.map((video) => video.id), ['abc123']);
  assert.equal(result.videos[0].duration, 95);
  assert.equal(result.videos[0].originalUrl, 'https://www.reddit.com/r/videos/comments/abc123/harbour_timelapse/');
});

test('Reddit reports the block reason before falling back to the index', async () => {
  const result = await searchReddit('coffee', 5, {
    fetchImpl: async () => new Response('blocked', { status: 403 }),
    runPage: async (url) => ({
      pageUrl: String(url),
      state: 'none',
      servedPage: true,
      candidates: [],
    }),
  });
  assert.equal(result.method, 'web-index');
  assert.equal(result.videos.length, 0);
  assert.match(result.nativeError, /reddit search is blocked on this network/);
  assert.match(result.nativeError, /HTTP 403/);
});

test('Vimeo search states it is index-only', async () => {
  const result = await searchVimeo('coffee', 3, {
    runPage: async (url) => ({
      pageUrl: String(url),
      state: 'results',
      servedPage: true,
      candidates: [{
        href: 'https://vimeo.com/123456789',
        title: 'Coffee film',
        cardText: 'Coffee film',
        thumb: '',
      }],
    }),
  });
  assert.equal(result.method, 'web-index');
  assert.equal(result.videos.length, 1);
  assert.equal(result.nativeError, VIMEO_INDEX_ONLY_NOTE);
});
