import assert from 'node:assert/strict';
import test from 'node:test';
import { parseRedditRss, searchReddit } from '../dist-electron/main/search/reddit.js';
import { searchVimeo, VIMEO_INDEX_ONLY_NOTE } from '../dist-electron/main/search/vimeo.js';

// Reddit serves JSON to some networks and blocks it on others, so search tries
// JSON, then the Atom feed, then the public index. fetch is injected here.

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

const rss = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>Harbour &amp; pier clip</title>
    <link rel="alternate" href="https://www.reddit.com/r/videos/comments/abc123/harbour_and_pier/" />
    <content type="html">&lt;a href="https://v.redd.it/xyz"&gt;video&lt;/a&gt;</content>
  </entry>
  <entry>
    <title>An article</title>
    <link rel="alternate" href="https://www.reddit.com/r/news/comments/ghi789/an_article/" />
    <content type="html">&lt;a href="https://example.com/story"&gt;story&lt;/a&gt;</content>
  </entry>
</feed>`;

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});
const textResponse = (body, status = 200) => new Response(body, {
  status,
  headers: { 'content-type': 'application/atom+xml' },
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

test('Reddit falls back to the Atom feed when JSON is blocked', async () => {
  const result = await searchReddit('coffee', 5, {
    fetchImpl: async (url) => {
      if (String(url).includes('search.json')) return new Response('blocked', { status: 403 });
      return textResponse(rss);
    },
  });
  assert.equal(result.method, 'native');
  assert.deepEqual(result.videos.map((video) => video.id), ['abc123']);
  assert.equal(result.videos[0].title, 'Harbour & pier clip');
  assert.equal(result.videos[0].uploader, 'r/videos');
});

test('Reddit reports every native tier before using the index', async () => {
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
  assert.match(result.nativeError, /JSON search: reddit search API rejected/);
  assert.match(result.nativeError, /RSS search: reddit RSS search rejected/);
});

test('Reddit feed parsing decodes entities and ignores non-post links', () => {
  const entries = parseRedditRss(rss);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].title, 'Harbour & pier clip');
  assert.equal(entries[0].permalink, 'https://www.reddit.com/r/videos/comments/abc123/harbour_and_pier/');
  assert.equal(parseRedditRss('<feed><entry><title>x</title></entry></feed>').length, 0);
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
