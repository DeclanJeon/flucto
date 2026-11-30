import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { searchYouTube } from '../dist-electron/main/search/youtube.js';
import { searchReddit } from '../dist-electron/main/search/reddit.js';

async function withFetch(handler, run) {
  const originalFetch = globalThis.fetch;
  const originalLaunch = chromium.launch;
  globalThis.fetch = handler;
  chromium.launch = async () => { throw new Error('Browser unavailable'); };
  try { await run(); } finally { globalThis.fetch = originalFetch; chromium.launch = originalLaunch; }
}

function htmlResponse(html, status = 200) {
  return new Response(html, { status });
}

/** Rejects the direct Innertube query so a test exercises the HTML results-page tier. */
function isDirectInnertubeQuery(url, init) {
  if (!String(url).includes('youtubei/v1/search') || !init?.body) return false;
  return typeof JSON.parse(init.body).query === 'string';
}

function htmlTier(handler) {
  return async (url, init) => (isDirectInnertubeQuery(url, init) ? new Response('blocked', { status: 403 }) : handler(url, init));
}

function ytRenderer(id, extra = {}) {
  return {
    videoRenderer: {
      videoId: id,
      title: { runs: [{ text: `Title ${id}` }] },
      lengthText: { simpleText: '1:02:03' },
      ownerText: { runs: [{ text: 'Some Channel' }] },
      viewCountText: { simpleText: '12,345 views' },
      thumbnail: { thumbnails: [{ url: `https://i.ytimg.com/vi/${id}/hq.jpg` }] },
      ...extra,
    },
  };
}

function ytHtml(payload) {
  return `<!doctype html><html><body><script>var ytInitialData = ${JSON.stringify(payload)};</script></body></html>`;
}

test('YouTube maps ytInitialData renderers, skips non-video entries and dedupes', async () => {
  const payload = { contents: { sections: [
    ytRenderer('aaa111', {}),
    ytRenderer('bbb222', { lengthText: { simpleText: '0:45' }, viewCountText: { simpleText: '1.2M views' } }),
    { playlistRenderer: { playlistId: 'PL9' } },
    ytRenderer('aaa111'), // duplicate id
    { videoRenderer: { title: { simpleText: 'Missing id' } } },
  ] } };
  await withFetch(() => htmlResponse(ytHtml(payload)), async () => {
    const { videos } = await searchYouTube('nature', 10);
    assert.equal(videos.length, 2);
    assert.equal(videos[0].originalUrl, 'https://www.youtube.com/watch?v=aaa111');
    assert.equal(videos[0].duration, 3723);
    assert.equal(videos[0].uploader, 'Some Channel');
    assert.equal(videos[0].view_count, 12345);
    assert.equal(videos[1].duration, 45);
    assert.equal(videos[1].view_count, 1_200_000);
  });
});

test('YouTube pages through the Innertube continuation for larger limits', async () => {
  const html = `<script>"INNERTUBE_API_KEY":"FAKEKEY123","INNERTUBE_CONTEXT":{"client":{"clientName":"WEB"}}</script>`
    + ytHtml({ contents: [ytRenderer('p1a'), { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'NEXT' } } } }] });
  await withFetch(htmlTier(async (url) => {
    const target = String(url);
    if (target.includes('youtubei/v1/search')) {
      assert.ok(target.includes('key=FAKEKEY123'));
      return new Response(JSON.stringify({ onResponseReceivedCommands: [ytRenderer('p2b')] }), { status: 200 });
    }
    return htmlResponse(html);
  }), async () => {
    const { videos } = await searchYouTube('nature', 30);
    assert.deepEqual(videos.map(v => v.id), ['p1a', 'p2b']);
  });
});

function ytLockup(id, { type = 'LOCKUP_CONTENT_TYPE_VIDEO', duration = '13:07', channel = 'Matt Wolfe', views = '65K', viewsLabel = '65 thousand views' } = {}) {
  return {
    lockupViewModel: {
      contentId: id,
      contentType: type,
      contentImage: { thumbnailViewModel: {
        image: { sources: [
          { url: `https://i.ytimg.com/vi/${id}/small.jpg`, width: 360 },
          { url: `https://i.ytimg.com/vi/${id}/large.jpg`, width: 720 },
        ] },
        overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: duration } }] } }],
      } },
      metadata: { lockupMetadataViewModel: {
        title: { content: `Lockup ${id}` },
        metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [
          { avatarStack: { avatarStackViewModel: { text: { content: channel } } } },
          { text: { content: views }, accessibilityLabel: viewsLabel },
          { text: { content: '1y ago' }, accessibilityLabel: '1 year ago' },
        ] }] } },
      } },
    },
  };
}

test('YouTube maps the lockupViewModel search layout instead of silently returning zero results', async () => {
  const payload = { contents: [
    ytLockup('lk1'),
    ytLockup('chan1', { type: 'LOCKUP_CONTENT_TYPE_CHANNEL' }),
    ytLockup('lk2', { duration: '0:58', views: '4.1M', viewsLabel: '4.1 million views', channel: 'OpenAI' }),
    ytRenderer('vr1'),
    ytLockup('lk1'),
  ] };
  await withFetch(() => htmlResponse(ytHtml(payload)), async () => {
    const { videos, method } = await searchYouTube('sora', 10);
    assert.equal(method, 'native');
    assert.deepEqual(videos.map(v => v.id), ['lk1', 'lk2', 'vr1']);
    assert.equal(videos[0].title, 'Lockup lk1');
    assert.equal(videos[0].originalUrl, 'https://www.youtube.com/watch?v=lk1');
    assert.equal(videos[0].duration, 787);
    assert.equal(videos[0].uploader, 'Matt Wolfe');
    assert.equal(videos[0].view_count, 65_000);
    assert.equal(videos[0].thumbnail, 'https://i.ytimg.com/vi/lk1/large.jpg');
    assert.equal(videos[1].duration, 58);
    assert.equal(videos[1].view_count, 4_100_000);
    assert.equal(videos[1].uploader, 'OpenAI');
  });
});

test('YouTube retries transient network failures before falling back to blocked web indexes', async () => {
  let calls = 0;
  await withFetch(htmlTier(async (url) => {
    if (!String(url).includes('youtube.com/results')) throw new Error(`unexpected fallback request: ${url}`);
    calls += 1;
    if (calls === 1) throw new TypeError('fetch failed');
    return htmlResponse(ytHtml({ contents: [ytRenderer('retry1')] }));
  }), async () => {
    const { videos, method } = await searchYouTube('nature', 5);
    assert.equal(method, 'native');
    assert.deepEqual(videos.map(v => v.id), ['retry1']);
    assert.equal(calls, 2);
  });
});

test('YouTube sends the consent cookie so EU consent walls do not block search', async () => {
  const cookies = [];
  await withFetch(htmlTier(async (_url, init) => {
    cookies.push(new Headers(init?.headers).get('cookie') ?? '');
    return htmlResponse(ytHtml({ contents: [ytRenderer('c1')] }));
  }), async () => {
    const { videos } = await searchYouTube('nature', 5);
    assert.equal(videos.length, 1);
    assert.ok(cookies.length > 0 && cookies.every(cookie => /SOCS=/.test(cookie)));
  });
});

test('YouTube reports an unrecognized layout instead of silently returning zero results', async () => {
  const payload = { estimatedResults: '7060366', contents: [{ futureVideoViewModel: { videoId: 'x1' } }] };
  await withFetch(htmlTier(() => htmlResponse(ytHtml(payload))),
    () => assert.rejects(searchYouTube('nature', 5), /unrecognized result layout/));
  const empty = { estimatedResults: '0', contents: [] };
  await withFetch(htmlTier(() => htmlResponse(ytHtml(empty))), async () => {
    const { videos } = await searchYouTube('zzqqxx-no-hits', 5);
    assert.equal(videos.length, 0);
  });
});

test('YouTube searches the Innertube API directly first, without needing the HTML page', async () => {
  const seen = [];
  await withFetch(async (url, init) => {
    const target = String(url);
    seen.push(target);
    assert.ok(target.startsWith('https://www.youtube.com/youtubei/v1/search'), `unexpected request ${target}`);
    const body = JSON.parse(init.body);
    assert.equal(body.query, 'sora');
    assert.equal(body.context.client.clientName, 'WEB');
    return new Response(JSON.stringify({ estimatedResults: '10', contents: [ytLockup('in1'), ytRenderer('in2')] }), { status: 200 });
  }, async () => {
    const { videos, method } = await searchYouTube('sora', 2);
    assert.equal(method, 'native');
    assert.deepEqual(videos.map(v => v.id), ['in1', 'in2']);
    assert.equal(seen.length, 1);
  });
});

test('YouTube falls back to the results page when Innertube is unavailable', async () => {
  await withFetch(async (url) => {
    const target = String(url);
    if (target.includes('youtubei/v1/search')) return new Response('nope', { status: 403 });
    return htmlResponse(ytHtml({ contents: [ytRenderer('html1')] }));
  }, async () => {
    const { videos, method } = await searchYouTube('sora', 5);
    assert.equal(method, 'native');
    assert.deepEqual(videos.map(v => v.id), ['html1']);
  });
});

test('YouTube reports the google.com/sorry captcha redirect as rate limiting instead of a redirect loop', async () => {
  let resultsCalls = 0;
  await withFetch(async (url) => {
    const target = String(url);
    if (target.includes('youtubei/v1/search')) return new Response('nope', { status: 403 });
    if (target.includes('youtube.com/results')) {
      resultsCalls += 1;
      return new Response('', { status: 302, headers: { location: 'https://www.google.com/sorry/index?continue=x' } });
    }
    throw new Error(`unexpected ${target}`);
  }, async () => {
    await assert.rejects(searchYouTube('sora', 5), /rate-limited/);
    assert.equal(resultsCalls, 1, 'a captcha redirect must not be hammered with retries');
  });
});

test('YouTube rejects gated pages instead of returning zero results', async () => {
  await withFetch(htmlTier(() => htmlResponse('<html>Before you continue to YouTube</html>')),
    () => assert.rejects(searchYouTube('nature', 5), /consent/i));
  await withFetch(htmlTier(() => htmlResponse('<html><body>No initial data here</body></html>')),
    () => assert.rejects(searchYouTube('nature', 5), /embedded result data/));
});


function redditListing(children, after = null) {
  return new Response(JSON.stringify({ kind: 'Listing', data: { children, after } }), { status: 200 });
}

function redditChild(data) {
  return { kind: 't3', data };
}

test('Reddit keeps only posts that actually contain playable video', async () => {
  const children = [
    redditChild({ id: 'self1', is_self: true, title: 'discussion', permalink: '/r/x/comments/self1/t/', url: 'https://www.reddit.com/r/x/comments/self1/t/' }),
    redditChild({ id: 'img1', post_hint: 'image', title: 'photo', permalink: '/r/x/comments/img1/t/', url: 'https://i.redd.it/a.jpg' }),
    redditChild({ id: 'gal1', is_gallery: true, title: 'album', permalink: '/r/x/comments/gal1/t/', url: 'https://www.reddit.com/gallery/gal1' }),
    redditChild({ id: 'art1', post_hint: 'link', title: 'article', permalink: '/r/x/comments/art1/t/', url: 'https://blog.example.com/story' }),
    redditChild({ id: 'thr1', title: 'thread link', permalink: '/r/x/comments/thr1/t/', url: 'https://www.reddit.com/r/y/comments/thr1/t/' }),
    redditChild({
      id: 'vid1', is_video: true, title: 'real clip', author: 'uploader7',
      permalink: '/r/x/comments/vid1/t/', url: 'https://v.redd.it/abc', thumbnail: 'https://b.thumbs.redditmedia.com/t.jpg',
      secure_media: { reddit_video: { duration: 42 } }, score: 99,
    }),
    redditChild({ id: 'ext1', title: 'youtube link', permalink: '/r/x/comments/ext1/t/', url_overridden_by_dest: 'https://www.youtube.com/watch?v=zz9' }),
    redditChild({ id: 'vid1', is_video: true, title: 'dup clip', permalink: '/r/x/comments/vid1/t/' }), // duplicate id
  ];
  await withFetch(() => redditListing(children), async () => {
    const { videos } = await searchReddit('nature', 10);
    assert.deepEqual(videos.map(v => v.id), ['vid1', 'ext1']);
    const hosted = videos[0];
    assert.equal(hosted.originalUrl, 'https://www.reddit.com/r/x/comments/vid1/t/');
    assert.equal(hosted.duration, 42);
    assert.equal(hosted.uploader, 'uploader7');
    // external youtube post is still attributed to reddit via its permalink
    assert.equal(videos[1].originalUrl, 'https://www.reddit.com/r/x/comments/ext1/t/');
  });
});

test('Reddit reports malformed envelopes and HTTP blocks instead of zero hits', async () => {
  const emptyIndex = async (url) => ({ pageUrl: String(url), state: 'none', servedPage: true, candidates: [] });
  const malformed = await searchReddit('nature', 5, {
    fetchImpl: async () => redditListing(null),
    runPage: emptyIndex,
  });
  assert.equal(malformed.videos.length, 0);
  assert.match(malformed.nativeError, /unexpected response/);

  const notJson = await searchReddit('nature', 5, {
    fetchImpl: async () => new Response('{}', { status: 200 }),
    runPage: emptyIndex,
  });
  assert.match(notJson.nativeError, /unexpected response/);

  const blocked = await searchReddit('nature', 5, {
    fetchImpl: async () => new Response('<html>blocked</html>', { status: 403 }),
    runPage: emptyIndex,
  });
  assert.match(blocked.nativeError, /HTTP 403/);

  const empty = await searchReddit('no-match', 5, {
    fetchImpl: async () => redditListing([], null),
    runPage: emptyIndex,
  });
  assert.deepEqual(empty.videos, []);
});
