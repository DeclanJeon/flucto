import { randomInt } from 'node:crypto';
import type { VideoInfo, VideoSearchProviderResult } from '../../shared/types.js';
import { VIDEO_SEARCH_SITES } from '../../shared/videoSearchPlatforms.js';
import { signTikTokQuery, type TikTokSignDeps } from './tiktokSign.js';

const HOST = 'https://www.tiktok.com';
const BOOT_URL = `${HOST}/@tiktok`;
const ITEM_SEARCH_PATH = '/api/search/item/full/';
const GENERAL_SEARCH_PATH = '/api/search/general/full/';
const PAGE_SIZE = 20;
const MAX_PAGES = 3;
const LOGIN_WALL_STATUS = 2483;
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TikTokSearchDeps extends TikTokSignDeps {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  userAgent?: string;
  deviceId?: string;
  /** Disable the one-page cookie bootstrap in tests or tightly controlled callers. */
  bootstrap?: boolean;
}

const asRecord = (value: unknown): Record<string, unknown> | null => (
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
);

const asString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value.trim() : undefined
);

const asNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
};

const asArray = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

const firstLine = (text: string | undefined): string | undefined => {
  if (!text) return undefined;
  const compact = text.split(/\r?\n/, 1)[0].replace(/\s+/g, ' ').trim();
  return compact || undefined;
};

const truthy = (value: unknown): boolean => value === true || asNumber(value) === 1;

const statusOf = (payload: Record<string, unknown>): number => (
  asNumber(payload.statusCode) ?? asNumber(payload.status_code) ?? asNumber(payload.code) ?? 0
);

const statusMessage = (payload: Record<string, unknown>): string => (
  asString(payload.statusMsg) ?? asString(payload.status_msg) ?? asString(payload.msg) ?? ''
);

const defaultDeviceId = (): string => `72${Array.from({ length: 17 }, () => randomInt(0, 10)).join('')}`;

const baseParams = (deviceId: string, userAgent: string, bornSeconds: number): Record<string, string> => ({
  WebIdLastTime: String(bornSeconds),
  aid: '1988',
  app_language: 'en',
  app_name: 'tiktok_web',
  browser_language: 'en-US',
  browser_name: 'Mozilla',
  browser_online: 'true',
  browser_platform: 'MacIntel',
  browser_version: userAgent.replace(/^Mozilla\//, ''),
  channel: 'tiktok_web',
  cookie_enabled: 'true',
  data_collection_enabled: 'false',
  device_id: deviceId,
  device_platform: 'web_pc',
  focus_state: 'true',
  from_page: 'search',
  history_len: '3',
  is_fullscreen: 'false',
  is_page_visible: 'true',
  language: 'en',
  os: 'mac',
  priority_region: '',
  referer: '',
  region: 'US',
  screen_height: '1080',
  screen_width: '1920',
  tz_name: 'America/New_York',
  user_is_login: 'false',
  webcast_language: 'en',
});

const cookieLine = (raw: string): string | undefined => {
  const first = raw.split(';', 1)[0].trim();
  return first.includes('=') ? first : undefined;
};

const setCookiesFrom = (headers: Headers): string[] => {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withGetSetCookie.getSetCookie === 'function') return withGetSetCookie.getSetCookie();
  const combined = headers.get('set-cookie');
  if (!combined) return [];
  return combined.split(/,(?=\s*[^;,\s=]+=[^;,\s]+)/);
};

const updateCookieJar = (jar: Map<string, string>, headers: Headers): void => {
  for (const raw of setCookiesFrom(headers)) {
    const line = cookieLine(raw);
    if (!line) continue;
    const separator = line.indexOf('=');
    jar.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
};

const cookieHeader = (jar: Map<string, string>): string | undefined => {
  const value = [...jar.entries()].map(([key, cookieValue]) => `${key}=${cookieValue}`).join('; ');
  return value || undefined;
};

const parseMetric = (item: Record<string, unknown>, camel: string, snake: string): number | undefined => {
  const statsV2 = asRecord(item.statsV2);
  const stats = asRecord(item.stats);
  return asNumber(statsV2?.[camel]) ?? asNumber(statsV2?.[snake]) ?? asNumber(stats?.[camel]) ?? asNumber(stats?.[snake]);
};

const imageUrl = (value: unknown): string | undefined => {
  const direct = asString(value);
  if (direct) return direct;
  const record = asRecord(value);
  if (!record) return undefined;
  for (const key of ['url_list', 'urlList', 'uri']) {
    const nested = record[key];
    if (Array.isArray(nested)) {
      const url = nested.map(asString).find(Boolean);
      if (url) return url;
    } else {
      const url = asString(nested);
      if (url) return url;
    }
  }
  return undefined;
};

const toVideoInfo = (value: unknown): VideoInfo | null => {
  const item = asRecord(value);
  if (!item || item.imagePost || item.image_post) return null;
  const video = asRecord(item.video);
  if (!video) return null;
  const id = asString(item.id) ?? asString(item.aweme_id) ?? asString(item.awemeId);
  const author = asRecord(item.author);
  const username = asString(author?.uniqueId) ?? asString(author?.unique_id) ?? asString(author?.uid);
  if (!id || !username) return null;
  const title = firstLine(asString(item.desc))?.slice(0, 180);
  return {
    id,
    title: title || `TikTok by @${username}`,
    thumbnail: imageUrl(video.cover) ?? imageUrl(video.originCover) ?? imageUrl(video.origin_cover) ?? imageUrl(video.dynamicCover) ?? '',
    duration: asNumber(video.duration) ?? 0,
    uploader: `@${username}`,
    view_count: parseMetric(item, 'playCount', 'play_count'),
    timestamp: asNumber(item.createTime) ?? asNumber(item.create_time),
    originalUrl: `${HOST}/@${encodeURIComponent(username)}/video/${id}`,
  };
};

const searchIdOf = (payload: Record<string, unknown>): string | undefined => (
  asString(asRecord(payload.log_pb)?.impr_id)
  ?? asString(asRecord(payload.extra)?.logid)
  ?? asString(payload.rid)
);

/** Search TikTok through the signed logged-out web API, with an honest failure on WAF/login refusal. */
export const searchTikTok = async (
  query: string,
  limit: number,
  deps: TikTokSearchDeps = {},
): Promise<VideoSearchProviderResult> => {
  const trimmed = query.trim();
  if (!trimmed) throw new Error('TikTok search requires a non-empty query.');
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 18_000;
  const userAgent = deps.userAgent ?? USER_AGENT;
  const deviceId = deps.deviceId ?? defaultDeviceId();
  const wanted = Math.max(1, Math.min(50, Math.floor(limit) || 1));
  const bornSeconds = deps.nowSeconds ?? Math.floor(Date.now() / 1000);
  const jar = new Map<string, string>();

  const commonHeaders = {
    accept: '*/*',
    'accept-language': 'en-US,en;q=0.9',
    'user-agent': userAgent,
  };

  if (deps.bootstrap !== false) {
    try {
      const boot = await fetchImpl(BOOT_URL, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          ...commonHeaders,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        },
      });
      updateCookieJar(jar, boot.headers);
    } catch {
      // Search can still work from a clean IP without bootstrap cookies; do not
      // turn a boot-page WAF response into the primary failure before trying.
    }
  }

  const callApi = async (path: string, businessParams: Record<string, string | number>): Promise<Record<string, unknown>> => {
    const params = {
      ...baseParams(deviceId, userAgent, bornSeconds),
      ...Object.fromEntries(Object.entries(businessParams).map(([key, value]) => [key, String(value)])),
    };
    const msToken = jar.get('msToken');
    const signed = signTikTokQuery(new URLSearchParams(params).toString(), userAgent, {
      ...deps,
      msToken,
    });
    const headers: Record<string, string> = {
      ...commonHeaders,
      referer: `${HOST}/search`,
      'x-bogus': signed.headers['X-Bogus'],
    };
    const cookies = cookieHeader(jar);
    if (cookies) headers.cookie = cookies;
    const response = await fetchImpl(`${HOST}${path}?${signed.query}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers,
    });
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      throw new Error(`TikTok WAF/search gate returned HTTP ${response.status}.`);
    }
    if (!response.ok) throw new Error(`TikTok search returned HTTP ${response.status}.`);
    const text = await response.text();
    if (!text.trim()) throw new Error('TikTok WAF answered the signed search with an empty body.');
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error('TikTok search returned a non-JSON body, likely a WAF challenge.');
    }
    const root = asRecord(payload);
    if (!root) throw new Error('TikTok search returned an invalid JSON shape.');
    const status = statusOf(root);
    if (status === LOGIN_WALL_STATUS) throw new Error('TikTok search requires a login/session accepted by the web API.');
    if (status !== 0) {
      const message = statusMessage(root);
      throw new Error(`TikTok search returned status ${status}${message ? `: ${message}` : ''}.`);
    }
    updateCookieJar(jar, response.headers);
    return root;
  };

  const searchItems = async (): Promise<VideoInfo[]> => {
    const videos = new Map<string, VideoInfo>();
    let offset = 0;
    let searchId: string | undefined;
    for (let page = 0; page < MAX_PAGES && videos.size < wanted; page += 1) {
      const business: Record<string, string | number> = {
        keyword: trimmed,
        offset,
        from_page: 'search',
        count: PAGE_SIZE,
      };
      if (searchId) business.search_id = searchId;
      const payload = await callApi(ITEM_SEARCH_PATH, business);
      searchId ??= searchIdOf(payload);
      const rows = asArray(payload.item_list ?? payload.itemList);
      for (const row of rows) {
        const video = toVideoInfo(row);
        if (!video) continue;
        const key = video.originalUrl ?? video.id;
        if (!videos.has(key)) videos.set(key, video);
        if (videos.size >= wanted) break;
      }
      if (!truthy(payload.has_more ?? payload.hasMore) || rows.length === 0) break;
      offset = asNumber(payload.cursor) ?? offset + rows.length;
    }
    return [...videos.values()].slice(0, wanted);
  };

  const searchGeneral = async (): Promise<VideoInfo[]> => {
    const payload = await callApi(GENERAL_SEARCH_PATH, {
      keyword: trimmed,
      offset: 0,
      from_page: 'search',
    });
    const videos = new Map<string, VideoInfo>();
    for (const row of asArray(payload.data)) {
      const record = asRecord(row);
      const candidate = record?.item ?? record?.aweme ?? asRecord(record?.card)?.aweme;
      const video = toVideoInfo(candidate);
      if (!video) continue;
      const key = video.originalUrl ?? video.id;
      if (!videos.has(key)) videos.set(key, video);
      if (videos.size >= wanted) break;
    }
    return [...videos.values()].slice(0, wanted);
  };

  let itemError: Error | undefined;
  let videos: VideoInfo[] = [];
  try {
    videos = await searchItems();
  } catch (error) {
    itemError = error instanceof Error ? error : new Error(String(error));
  }

  if (videos.length === 0) {
    try {
      videos = await searchGeneral();
    } catch (error) {
      if (itemError) throw itemError;
      throw error;
    }
  }

  return {
    videos,
    method: 'native',
    session: 'anonymous',
    searchUrl: VIDEO_SEARCH_SITES.tiktok.searchUrl(trimmed),
  };
};
