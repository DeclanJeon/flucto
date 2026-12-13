import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { searchTikTok } from '../dist-electron/main/search/tiktok.js';
import { searchVideos } from '../dist-electron/main/services/videoSearch.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': 'application/json' },
});
const bootResponse = () => new Response('<html>boot</html>', {
  status: 200,
  headers: { 'content-type': 'text/html', 'set-cookie': 'ttwid=boot-cookie; Path=/; Domain=.tiktok.com' },
});
const deterministicBytes = () => {
  let n = 0;
  return (length) => Uint8Array.from({ length }, () => {
    n = (n + 1) % 256;
    return n;
  });
};
const deps = (fetchImpl) => ({
  fetchImpl,
  userAgent: UA,
  nowSeconds: 1718323200,
  randomBytes: deterministicBytes(),
  msTokenLength: 16,
  deviceId: '7250000000000000001',
});

const item = (id, overrides = {}) => ({
  id,
  desc: `Caption ${id}\nsecond line`,
  createTime: 1775837312,
  author: { uniqueId: `creator_${id}`, nickname: `Creator ${id}` },
  video: { duration: 35, cover: `https://cdn.example/${id}.jpg`, playAddr: `https://cdn.example/${id}.mp4` },
  stats: { diggCount: 10, shareCount: 2, commentCount: 3, playCount: 218900, collectCount: 4 },
  statsV2: { diggCount: '10', shareCount: '2', commentCount: '3', playCount: '218900', collectCount: '4' },
  ...overrides,
});

const itemPayload = (items, extra = {}) => ({
  status_code: 0,
  item_list: items,
  has_more: 0,
  cursor: 20,
  log_pb: { impr_id: 'SEARCH_ID_1' },
  ...extra,
});

const router = (handler) => async (url, init) => {
  const target = String(url);
  if (target === 'https://www.tiktok.com/@tiktok') return bootResponse();
  return handler(target, init);
};

test('TikTok native search maps item_search videos with canonical urls and metrics', async () => {
  const result = await searchTikTok('coffee', 5, deps(router(async (target) => {
    assert.ok(target.startsWith('https://www.tiktok.com/api/search/item/full/?'));
    return jsonResponse(itemPayload([
      item('7627163149396905238'),
      item('7627163149396905239', { desc: '', statsV2: undefined }),
      item('7627163149396905238'),
      item('photo1', { imagePost: { title: 'photo' } }),
    ]));
  })));

  assert.equal(result.method, 'native');
  assert.equal(result.session, 'anonymous');
  assert.equal(result.searchUrl, 'https://www.tiktok.com/search/video?q=coffee');
  assert.deepEqual(result.videos.map(video => video.id), ['7627163149396905238', '7627163149396905239']);
  assert.equal(result.videos[0].originalUrl, 'https://www.tiktok.com/@creator_7627163149396905238/video/7627163149396905238');
  assert.equal(result.videos[0].title, 'Caption 7627163149396905238');
  assert.equal(result.videos[0].uploader, '@creator_7627163149396905238');
  assert.equal(result.videos[0].thumbnail, 'https://cdn.example/7627163149396905238.jpg');
  assert.equal(result.videos[0].duration, 35);
  assert.equal(result.videos[0].view_count, 218900);
  assert.equal(result.videos[0].timestamp, 1775837312);
  assert.equal(result.videos[1].title, 'TikTok by @creator_7627163149396905239');
  assert.equal(result.videos[1].view_count, 218900);
});

test('TikTok native search bootstraps cookies and sends signed web search params', async () => {
  const seen = [];
  await searchTikTok('coffee shop', 5, deps(router(async (target, init) => {
    seen.push({ target, init });
    return jsonResponse(itemPayload([item('shape1')]));
  })));

  assert.equal(seen.length, 1);
  const url = new URL(seen[0].target);
  assert.equal(url.pathname, '/api/search/item/full/');
  assert.equal(url.searchParams.get('keyword'), 'coffee shop');
  assert.equal(url.searchParams.get('aid'), '1988');
  assert.equal(url.searchParams.get('app_name'), 'tiktok_web');
  assert.equal(url.searchParams.get('device_id'), '7250000000000000001');
  assert.equal(url.searchParams.get('from_page'), 'search');
  assert.equal(url.searchParams.get('count'), '20');
  assert.equal(url.searchParams.get('msToken'), 'BCDEFGHIJKLMNOPQ');
  assert.ok(url.searchParams.get('X-Bogus'));
  const headers = new Headers(seen[0].init.headers);
  assert.equal(headers.get('x-bogus'), url.searchParams.get('X-Bogus'));
  assert.equal(headers.get('user-agent'), UA);
  assert.equal(headers.get('referer'), 'https://www.tiktok.com/search');
  assert.match(headers.get('cookie') ?? '', /ttwid=boot-cookie/);
});

test('TikTok native search pages item results with offset and the first search id', async () => {
  const urls = [];
  const firstPage = Array.from({ length: 20 }, (_, index) => item(String(1000000000000000000n + BigInt(index))));
  const result = await searchTikTok('coffee', 22, deps(router(async (target) => {
    urls.push(target);
    const offset = new URL(target).searchParams.get('offset');
    if (offset === '0') return jsonResponse(itemPayload(firstPage, { has_more: 1 }));
    return jsonResponse(itemPayload([item('page2a'), item('page2b')], { has_more: 0 }));
  })));

  assert.equal(result.videos.length, 22);
  assert.equal(urls.length, 2);
  const second = new URL(urls[1]);
  assert.equal(second.searchParams.get('offset'), '20');
  assert.equal(second.searchParams.get('search_id'), 'SEARCH_ID_1');
});

test('TikTok native search falls back to the mixed general search when item search is empty', async () => {
  const paths = [];
  const result = await searchTikTok('coffee', 5, deps(router(async (target) => {
    const url = new URL(target);
    paths.push(url.pathname);
    if (url.pathname === '/api/search/item/full/') return jsonResponse(itemPayload([]));
    if (url.pathname === '/api/search/general/full/') {
      return jsonResponse({
        status_code: 0,
        data: [
          { type: 100, user_info: { user: { uniqueId: 'creatorx' } } },
          { type: 1, item: item('general1') },
        ],
      });
    }
    throw new Error(`unexpected ${target}`);
  })));

  assert.deepEqual(paths, ['/api/search/item/full/', '/api/search/general/full/']);
  assert.deepEqual(result.videos.map(video => video.id), ['general1']);
});

test('TikTok native search classifies empty WAF bodies and login-required payloads as native failures', async () => {
  await assert.rejects(
    searchTikTok('coffee', 5, deps(router(async () => new Response('', { status: 200 })))),
    /WAF|empty body/i,
  );
  await assert.rejects(
    searchTikTok('coffee', 5, deps(router(async () => jsonResponse({ status_code: 2483, status_msg: 'Please login' })))),
    /login/i,
  );
});

test('videoSearch wires TikTok to signed native search before index fallback', async () => {
  const originalFetch = globalThis.fetch;
  const originalLaunch = chromium.launch;
  chromium.launch = async () => { throw new Error('browser must not be needed for TikTok native search'); };
  globalThis.fetch = async (url) => {
    const target = String(url);
    if (target === 'https://www.tiktok.com/@tiktok') return bootResponse();
    if (target.startsWith('https://www.tiktok.com/api/search/item/full/?')) {
      return jsonResponse(itemPayload([item('wire1')]));
    }
    throw new Error(`unexpected fallback request ${target}`);
  };
  try {
    const result = await searchVideos({ platform: 'tiktok', query: 'coffee', limit: 3 });
    assert.equal(result.sources[0].method, 'native');
    assert.equal(result.sources[0].error, undefined);
    assert.deepEqual(result.videos.map(video => [video.platform, video.id]), [['tiktok', 'wire1']]);
  } finally {
    globalThis.fetch = originalFetch;
    chromium.launch = originalLaunch;
  }
});
