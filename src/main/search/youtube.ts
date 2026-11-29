import type { VideoInfo, VideoSearchProviderResult } from '../../shared/types.js';
import { VIDEO_SEARCH_SITES } from '../../shared/videoSearchPlatforms.js';
import { searchWebIndex } from './webIndexSearch.js';

// Anonymous YouTube keyword search, no API key or yt-dlp required. Tiers:
//   1. Innertube JSON search API with a built-in WEB context (survives /results throttling).
//   2. Public results page (`ytInitialData` + fresh Innertube key/context).
//   3. Shared web video index fallback.
// Both native tiers parse the classic `videoRenderer` and the newer `lockupViewModel`
// layouts, and an unparsable non-empty page is an error, never a silent zero.

const RESULTS_BASE = 'https://www.youtube.com/results';
const WATCH_BASE = 'https://www.youtube.com/watch?v=';
const INNERTUBE_SEARCH = 'https://www.youtube.com/youtubei/v1/search';
const THUMBNAIL_BASE = 'https://i.ytimg.com/vi/';
const REQUEST_TIMEOUT_MS = 10_000;
/** Network-level failures (DNS hiccup, socket reset) are retried before giving up on the native path. */
const NATIVE_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 400;
/** Pre-answers YouTube's cookie consent wall (same approach as yt-dlp) so EU networks get results, not a gate. */
const CONSENT_COOKIE = 'SOCS=CAI';
/**
 * Anonymous WEB client context for direct Innertube search. YouTube accepts older client
 * versions for a long time; the HTML path supplies a fresh context if this one is ever refused.
 */
const INNERTUBE_WEB_CONTEXT: JsonObject = {
  client: { clientName: 'WEB', clientVersion: '2.20251120.01.00', hl: 'en', gl: 'US' },
};
const MAX_PAGES = 5;
const MAX_LIMIT = 50;
const VIEW_COUNT_MULTIPLIERS: Record<string, number> = { K: 1_000, M: 1_000_000, B: 1_000_000_000 };
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

type JsonObject = Record<string, unknown>;

const getYoutubeSearchUrl = VIDEO_SEARCH_SITES.youtube.searchUrl;

/** Extracts the first balanced JSON object appearing after `marker`. */
function extractJsonObject(source: string, marker: string): JsonObject | null {
  const markerAt = source.indexOf(marker);
  if (markerAt === -1) return null;
  const openAt = source.indexOf('{', markerAt);
  if (openAt === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openAt; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(openAt, i + 1)) as JsonObject;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Reads YouTube's `{ runs: [{text}] }` or `{ simpleText }` text nodes. */
function readText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const obj = node as JsonObject;
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (Array.isArray(obj.runs)) {
    return (obj.runs as JsonObject[])
      .map(run => (typeof run?.text === 'string' ? run.text : ''))
      .join('')
      .trim();
  }
  return '';
}

/** Parses `M:SS` or `H:MM:SS` duration labels into seconds. */
function parseDuration(label: string): number {
  const parts = label.trim().split(':');
  if (parts.length < 2 || parts.length > 3 || parts.some(part => !/^\d+$/.test(part))) return 0;
  return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

function parseViewCount(label: string): number | undefined {
  const match = label.match(/^\s*([\d,]+(?:\.\d+)?)\s*([KMB])?\s+views?\s*$/i);
  if (!match) return undefined;
  return Math.round(Number(match[1].replace(/,/g, '')) * (VIEW_COUNT_MULTIPLIERS[match[2]?.toUpperCase()] ?? 1));
}

function mapVideoRenderer(renderer: JsonObject): VideoInfo | null {
  const id = typeof renderer.videoId === 'string' ? renderer.videoId.trim() : '';
  if (!id) return null;
  const thumbnails = renderer.thumbnail as JsonObject | undefined;
  const thumbList = thumbnails && Array.isArray(thumbnails.thumbnails)
    ? (thumbnails.thumbnails as JsonObject[])
    : undefined;
  const lastThumb = thumbList?.at(-1);
  const title = readText(renderer.title);
  return {
    id,
    title: title || id,
    thumbnail: typeof lastThumb?.url === 'string' && lastThumb.url
      ? lastThumb.url
      : `${THUMBNAIL_BASE}${id}/hqdefault.jpg`,
    duration: parseDuration(readText(renderer.lengthText)),
    uploader: readText(renderer.ownerText) || readText(renderer.shortBylineText) || 'unknown',
    view_count: parseViewCount(readText(renderer.viewCountText)),
    originalUrl: `${WATCH_BASE}${id}`,
  };
}

/** Reads the newer view-model `{ content }` text nodes. */
function readContent(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const content = (node as JsonObject).content;
  return typeof content === 'string' ? content.trim() : '';
}

function asObject(node: unknown): JsonObject | undefined {
  return node && typeof node === 'object' && !Array.isArray(node) ? (node as JsonObject) : undefined;
}

function asArray(node: unknown): JsonObject[] {
  return Array.isArray(node) ? (node.filter(item => item && typeof item === 'object') as JsonObject[]) : [];
}

/**
 * Maps the `lockupViewModel` layout YouTube A/B-serves for search results. Without this,
 * those responses contain no `videoRenderer` and the search silently returns zero hits.
 */
function mapLockupViewModel(lockup: JsonObject): VideoInfo | null {
  if (lockup.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
  const id = typeof lockup.contentId === 'string' ? lockup.contentId.trim() : '';
  if (!id) return null;

  const thumbnailView = asObject(asObject(lockup.contentImage)?.thumbnailViewModel);
  const sources = asArray(asObject(thumbnailView?.image)?.sources);
  const largest = sources.reduce<JsonObject | undefined>((best, source) =>
    (!best || Number(source.width ?? 0) >= Number(best.width ?? 0) ? source : best), undefined);
  const durationLabel = asArray(thumbnailView?.overlays)
    .flatMap(overlay => asArray(asObject(overlay.thumbnailBottomOverlayViewModel)?.badges))
    .map(badge => readContent({ content: asObject(badge.thumbnailBadgeViewModel)?.text }))
    .find(text => parseDuration(text) > 0) ?? '';

  const meta = asObject(asObject(lockup.metadata)?.lockupMetadataViewModel);
  const parts = asArray(asObject(asObject(meta?.metadata)?.contentMetadataViewModel)?.metadataRows)
    .flatMap(row => asArray(row.metadataParts));
  const uploader = parts
    .map(part => readContent(asObject(asObject(part.avatarStack)?.avatarStackViewModel)?.text))
    .find(Boolean)
    ?? parts.map(part => readContent(part.text)).find(Boolean)
    ?? '';
  const viewPart = parts.find(part =>
    typeof part.accessibilityLabel === 'string' && /\bviews?\s*$/i.test(part.accessibilityLabel));
  const viewText = viewPart ? readContent(viewPart.text) : '';
  const title = readContent(meta?.title);

  return {
    id,
    title: title || id,
    thumbnail: typeof largest?.url === 'string' && largest.url ? largest.url : `${THUMBNAIL_BASE}${id}/hqdefault.jpg`,
    duration: parseDuration(durationLabel),
    uploader: uploader || 'unknown',
    view_count: viewText ? parseViewCount(`${viewText} views`) : undefined,
    originalUrl: `${WATCH_BASE}${id}`,
  };
}

/** Video entries in document order, so ranking survives mixed videoRenderer/lockup pages. */
type WalkedItem = { kind: 'renderer' | 'lockup'; node: JsonObject };

interface WalkedPage {
  items: WalkedItem[];
  continuationToken: string | null;
}

const emptyPage = (): WalkedPage => ({ items: [], continuationToken: null });

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Collects videoRenderer/lockupViewModel objects and the next-page token anywhere in the response tree. */
function walkYoutubePayload(node: unknown, walked: WalkedPage): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkYoutubePayload(item, walked);
    return;
  }
  const obj = node as JsonObject;
  if (obj.videoRenderer && typeof obj.videoRenderer === 'object') {
    walked.items.push({ kind: 'renderer', node: obj.videoRenderer as JsonObject });
  }
  if (obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
    walked.items.push({ kind: 'lockup', node: obj.lockupViewModel as JsonObject });
  }
  const continuationItem = obj.continuationItemRenderer as JsonObject | undefined;
  const token = (continuationItem?.continuationEndpoint as JsonObject | undefined)
    ?.continuationCommand as JsonObject | undefined;
  if (!walked.continuationToken && typeof token?.token === 'string' && token.token) {
    walked.continuationToken = token.token;
  }
  for (const key in obj) walkYoutubePayload(obj[key], walked);
}

class YoutubeRateLimitedError extends Error {}

/**
 * Fetches with retries for network-level failures and 429/5xx. A single dropped socket
 * must not push search onto the web-index fallback, which is frequently bot-gated.
 * Redirects are handled manually: YouTube answers throttled clients with a 302 to
 * google.com/sorry (captcha), which fetch would otherwise follow into a redirect loop.
 * That captcha is reported at once — retrying it only deepens the block.
 */
async function fetchWithRetry(url: string, init: RequestInit, label: string, query: string): Promise<Response> {
  let lastReason = 'unknown error';
  for (let attempt = 1; attempt <= NATIVE_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const location = response.headers.get('location') ?? '';
      if (response.status >= 300 && response.status < 400) {
        if (/google\.[^/]+\/sorry/i.test(location)) {
          throw new YoutubeRateLimitedError(`youtube search ${label} was rate-limited (redirected to a google.com/sorry captcha). Original search: ${getYoutubeSearchUrl(query)}`);
        }
        if (/consent\.youtube/i.test(location)) {
          throw new Error(`youtube search requires a consent check on this network. Original search: ${getYoutubeSearchUrl(query)}`);
        }
        lastReason = `unexpected redirect to ${location || 'an unknown location'}`;
      } else if ((response.status === 429 || response.status >= 500) && attempt < NATIVE_ATTEMPTS) {
        lastReason = `HTTP ${response.status}`;
      } else {
        return response;
      }
    } catch (error: unknown) {
      if (error instanceof YoutubeRateLimitedError || (error instanceof Error && /consent check/.test(error.message))) throw error;
      lastReason = error instanceof Error ? error.message : String(error);
    }
    if (attempt < NATIVE_ATTEMPTS) await sleep(RETRY_BASE_DELAY_MS * attempt);
  }
  throw new Error(`youtube search ${label} failed (${lastReason}) after ${NATIVE_ATTEMPTS} attempts. Original search: ${getYoutubeSearchUrl(query)}`);
}

async function fetchResultsPage(query: string): Promise<string> {
  const params = new URLSearchParams({ search_query: query, hl: 'en' });
  const response = await fetchWithRetry(`${RESULTS_BASE}?${params.toString()}`, {
    headers: { 'user-agent': USER_AGENT, 'accept-language': 'en-US,en;q=0.9', cookie: CONSENT_COOKIE },
  }, 'request', query);
  if (!response.ok) {
    throw new Error(`youtube search page rejected the request (HTTP ${response.status}). Original search: ${getYoutubeSearchUrl(query)}`);
  }
  const html = await response.text();
  if (/Before you continue/i.test(html.slice(0, 50_000))) {
    throw new Error(`youtube search requires a consent check on this network. Original search: ${getYoutubeSearchUrl(query)}`);
  }
  return html;
}

/** POSTs to the Innertube search endpoint; `payload` carries either `query` or `continuation`. */
async function postInnertubeSearch(
  query: string,
  label: string,
  apiKey: string | null,
  payload: JsonObject,
): Promise<JsonObject> {
  const keyParam = apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
  const response = await fetchWithRetry(`${INNERTUBE_SEARCH}?prettyPrint=false${keyParam}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': USER_AGENT,
      origin: 'https://www.youtube.com',
      cookie: CONSENT_COOKIE,
    },
    body: JSON.stringify(payload),
  }, label, query);
  if (!response.ok) {
    throw new Error(`youtube search ${label} rejected the request (HTTP ${response.status}). Original search: ${getYoutubeSearchUrl(query)}`);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`youtube search ${label} returned a non-JSON response. Original search: ${getYoutubeSearchUrl(query)}`);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error(`youtube search ${label} returned an unexpected payload. Original search: ${getYoutubeSearchUrl(query)}`);
  }
  return body as JsonObject;
}

interface FirstPage {
  data: JsonObject;
  apiKey: string | null;
  context: JsonObject;
}

/**
 * Primary path: the Innertube JSON API. It is lighter than the HTML page and, in practice,
 * keeps answering while YouTube captcha-throttles `/results` for the same client.
 */
async function firstPageFromInnertube(query: string): Promise<FirstPage> {
  const context = INNERTUBE_WEB_CONTEXT;
  const data = await postInnertubeSearch(query, 'api', null, { context, query });
  return { data, apiKey: null, context };
}

/** Secondary path: the public results page, which embeds a current key/context. */
async function firstPageFromResultsPage(query: string): Promise<FirstPage> {
  const html = await fetchResultsPage(query);
  const data = extractJsonObject(html, 'ytInitialData = ') ?? extractJsonObject(html, '"ytInitialData"');
  if (!data) {
    throw new Error(`youtube search did not return embedded result data; the page may require verification or changed its markup. Original search: ${getYoutubeSearchUrl(query)}`);
  }
  return {
    data,
    apiKey: html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1] ?? null,
    context: extractJsonObject(html, '"INNERTUBE_CONTEXT"') ?? INNERTUBE_WEB_CONTEXT,
  };
}

async function collectVideos(query: string, limit: number, first: FirstPage): Promise<VideoInfo[]> {
  const videos: VideoInfo[] = [];
  const seen = new Set<string>();
  const collect = (walked: WalkedPage) => {
    for (const item of walked.items) {
      const video = item.kind === 'renderer' ? mapVideoRenderer(item.node) : mapLockupViewModel(item.node);
      if (video && !seen.has(video.id)) {
        seen.add(video.id);
        videos.push(video);
      }
    }
  };

  const firstPage = emptyPage();
  walkYoutubePayload(first.data, firstPage);
  collect(firstPage);
  const estimatedResults = Number(first.data.estimatedResults ?? 0);
  if (videos.length === 0 && Number.isFinite(estimatedResults) && estimatedResults > 0) {
    // YouTube says there are hits but none matched a known renderer: a markup change, not an empty search.
    throw new Error(`youtube search returned an unrecognized result layout (${estimatedResults} estimated results, 0 parsed). Original search: ${getYoutubeSearchUrl(query)}`);
  }

  let continuationToken = firstPage.continuationToken;
  for (let page = 2; page <= MAX_PAGES && videos.length < limit && continuationToken; page += 1) {
    let walked: WalkedPage;
    try {
      const body = await postInnertubeSearch(query, 'continuation', first.apiKey, { context: first.context, continuation: continuationToken });
      walked = emptyPage();
      walkYoutubePayload(body, walked);
    } catch (error: unknown) {
      // A failed extra page must not discard the results already in hand.
      if (videos.length > 0) break;
      throw error;
    }
    collect(walked);
    if (!walked.continuationToken || walked.continuationToken === continuationToken) break;
    continuationToken = walked.continuationToken;
  }
  return videos.slice(0, limit);
}

export async function searchYouTube(query: string, limit: number): Promise<VideoSearchProviderResult> {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  const searchUrl = getYoutubeSearchUrl(trimmed);
  if (!trimmed) return { videos: [], method: 'native', searchUrl };
  const effectiveLimit = Math.max(1, Math.min(Math.trunc(limit) || 1, MAX_LIMIT));
  const nativeErrors: string[] = [];
  for (const loadFirstPage of [firstPageFromInnertube, firstPageFromResultsPage]) {
    try {
      const videos = await collectVideos(trimmed, effectiveLimit, await loadFirstPage(trimmed));
      return { videos, method: 'native', searchUrl };
    } catch (error: unknown) {
      nativeErrors.push(error instanceof Error ? error.message : String(error));
    }
  }
  const nativeError = nativeErrors.join(' | ');
  try {
    const fallback = await searchWebIndex('youtube', trimmed, effectiveLimit);
    return { ...fallback, nativeError };
  } catch (fallbackError: unknown) {
    const reason = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
    throw new Error(`${nativeError} Web-index fallback also failed: ${reason}`);
  }
}
