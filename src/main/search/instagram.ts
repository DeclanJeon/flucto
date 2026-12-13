import { randomBytes } from 'node:crypto';
import type { VideoInfo, VideoSearchProviderResult } from '../../shared/types.js';

const GRAPHQL_URL = 'https://www.instagram.com/api/graphql';
const DOC_ID = '29032174876406682';
const QUERY_NAME = 'PolarisLoggedOutPopularSearchPageQuery';
const APP_ID = '936619743392459';
const ASBD_ID = '129477';
const INSTAGRAM_EPOCH_MS = 1_314_220_021_721n;
const MEDIA_ID_TIME_SHIFT = 23n;
const PAGE_SIZE = 12;
const MAX_PAGES = 5;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type RandomToken = (length?: number) => string;

export interface InstagramSearchDeps {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  randomToken?: RandomToken;
}

interface InstagramPageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

const defaultToken: RandomToken = (length = 32) => randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);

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

/** Decode the approximate media-id creation time using Instagram's documented 64-bit id layout. */
export const instagramMediaIdTimestamp = (mediaPk: string | undefined): number | undefined => {
  const raw = asString(mediaPk)?.split('_')[0];
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  try {
    const milliseconds = (BigInt(raw) >> MEDIA_ID_TIME_SHIFT) + INSTAGRAM_EPOCH_MS;
    return Number(milliseconds / 1000n);
  } catch {
    return undefined;
  }
};

const captionText = (node: Record<string, unknown>): string | undefined => {
  const caption = node.caption;
  if (typeof caption === 'string') return caption.trim() || undefined;
  const record = asRecord(caption);
  return asString(record?.text);
};

const hasVideoMedia = (node: Record<string, unknown>): boolean => {
  if (asNumber(node.media_type) === 2) return true;
  const typename = asString(node.__typename) ?? '';
  if (/video/i.test(typename)) return true;
  return asArray(node.video_versions).length > 0;
};

const firstLine = (text: string | undefined): string | undefined => {
  if (!text) return undefined;
  const compact = text.split(/\r?\n/, 1)[0].replace(/\s+/g, ' ').trim();
  return compact || undefined;
};

const toVideoInfo = (edge: unknown): VideoInfo | null => {
  const node = asRecord(asRecord(edge)?.node);
  if (!node || !hasVideoMedia(node)) return null;
  const code = asString(node.code);
  if (!code) return null;
  const user = asRecord(node.user);
  const username = asString(user?.username);
  const caption = captionText(node);
  return {
    id: code,
    title: firstLine(caption)?.slice(0, 180) || `Reel by ${username ? `@${username}` : 'Instagram creator'}`,
    thumbnail: asString(node.display_uri) ?? asString(node.thumbnail_src) ?? '',
    duration: 0,
    uploader: username ? `@${username}` : 'Unknown',
    view_count: asNumber(node.play_count),
    timestamp: instagramMediaIdTimestamp(asString(node.pk) ?? String(asNumber(node.pk) ?? '')),
    originalUrl: `https://www.instagram.com/reel/${code}/`,
  };
};

const parsePage = (payload: unknown): { videos: VideoInfo[]; pageInfo: InstagramPageInfo } => {
  const root = asRecord(payload);
  if (!root) throw new Error(`${QUERY_NAME} returned an invalid JSON shape`);
  const errors = asArray(root.errors)
    .map((entry) => asString(asRecord(entry)?.message))
    .filter((message): message is string => Boolean(message));
  const data = asRecord(root.data);
  if (!data) {
    const suffix = errors.length ? `: ${errors.join('; ')}` : '';
    throw new Error(`${QUERY_NAME} execution error${suffix}`);
  }
  const search = asRecord(data.xig_logged_out_popular_search_media_info);
  if (!search || !Array.isArray(search.edges)) {
    throw new Error(`${QUERY_NAME} returned an unexpected search shape`);
  }
  const pageInfo = asRecord(search.page_info);
  return {
    videos: search.edges.map(toVideoInfo).filter((video): video is VideoInfo => Boolean(video)),
    pageInfo: {
      hasNextPage: pageInfo?.has_next_page === true,
      endCursor: asString(pageInfo?.end_cursor) ?? null,
    },
  };
};

const searchUrlFor = (query: string): string => `https://www.instagram.com/popular/${encodeURIComponent(query)}/`;

const buildVariables = (query: string, after: string | null) => ({
  keyword: query,
  media_count: PAGE_SIZE,
  related_keywords_count: 10,
  include_reel_experience_fields: true,
  include_description: !after,
  include_trending_pills: false,
  debug: null,
  after,
});

/**
 * Search Instagram's logged-out ranked-reels surface. This is not the full
 * Instagram SERP: it is the same popular keyword reel shelf used without an
 * account, so ranked video discovery is available but stable dates/likes are not.
 */
export const searchInstagram = async (
  query: string,
  limit: number,
  deps: InstagramSearchDeps = {},
): Promise<VideoSearchProviderResult> => {
  const trimmed = query.trim();
  if (!trimmed) throw new Error('Instagram search requires a non-empty query.');
  const fetchImpl = deps.fetchImpl ?? fetch;
  const randomToken = deps.randomToken ?? defaultToken;
  const timeoutMs = deps.timeoutMs ?? 12_000;
  const wanted = Math.max(1, Math.min(50, Math.floor(limit) || 1));
  const csrfToken = randomToken(32);
  const lsdToken = randomToken(32);
  const videos = new Map<string, VideoInfo>();
  let after: string | null = null;

  const requestPage = async (cursor: string | null): Promise<{ videos: VideoInfo[]; pageInfo: InstagramPageInfo }> => {
    const form = new URLSearchParams({
      av: '0',
      __d: 'www',
      __user: '0',
      __a: '1',
      __comet_req: '7',
      lsd: lsdToken,
      jazoest: '2100',
      fb_api_caller_class: 'RelayModern',
      fb_api_req_friendly_name: QUERY_NAME,
      variables: JSON.stringify(buildVariables(trimmed, cursor)),
      server_timestamps: 'true',
      doc_id: DOC_ID,
    });
    const response = await fetchImpl(GRAPHQL_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        accept: '*/*',
        'accept-language': 'en-US,en;q=0.9',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `csrftoken=${csrfToken}`,
        origin: 'https://www.instagram.com',
        referer: 'https://www.instagram.com/',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
        'x-asbd-id': ASBD_ID,
        'x-csrftoken': csrfToken,
        'x-fb-friendly-name': QUERY_NAME,
        'x-fb-lsd': lsdToken,
        'x-ig-app-id': APP_ID,
      },
      body: form.toString(),
    });
    if (!response.ok) throw new Error(`Instagram logged-out popular search returned HTTP ${response.status}.`);
    const text = await response.text();
    const jsonText = text.startsWith('for (;;);') ? text.slice('for (;;);'.length) : text;
    let payload: unknown;
    try {
      payload = JSON.parse(jsonText);
    } catch {
      throw new Error('Instagram logged-out popular search returned non-JSON content.');
    }
    return parsePage(payload);
  };

  for (let page = 0; page < MAX_PAGES && videos.size < wanted; page += 1) {
    let pageResult;
    try {
      pageResult = await requestPage(after);
    } catch (error) {
      if (page !== 0) throw error;
      // Instagram intermittently answers the first logged-out Relay call with an
      // execution error; the open-source clients this mirrors retry once.
      pageResult = await requestPage(after);
    }
    for (const video of pageResult.videos) {
      if (!videos.has(video.originalUrl ?? video.id)) videos.set(video.originalUrl ?? video.id, video);
      if (videos.size >= wanted) break;
    }
    if (!pageResult.pageInfo.hasNextPage || !pageResult.pageInfo.endCursor) break;
    after = pageResult.pageInfo.endCursor;
  }

  return {
    videos: [...videos.values()].slice(0, wanted),
    method: 'native',
    session: 'anonymous',
    searchUrl: searchUrlFor(trimmed),
  };
};
