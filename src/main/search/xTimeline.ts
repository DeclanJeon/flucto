import type { VideoInfo } from '../../shared/types.js';
import { execa } from '../spawn.js';

// Anonymous X handle timelines. Keyword search needs a login, but X's public
// embed timeline (used by "embedded timeline" widgets) serves a handle's recent
// posts without auth. Flucto uses it only when the query is a handle, so the
// user still gets real X results anonymously for the query shape X allows.

const TIMELINE_URL = 'https://syndication.twitter.com/srv/timeline-profile/screen-name';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_LIMIT = 50;
const TIMELINE_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export interface XTimelineDeps {
  /** Inject the HTML loader (tests); defaults to the shared headless browser. */
  loadHtml?: (url: string) => Promise<string>;
  /** Plain fetch loader, used only when explicitly provided. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class XTimelineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XTimelineError';
  }
}

interface XTimelineMedia {
  type?: string;
  media_url_https?: string;
  video_info?: {
    duration_millis?: number;
    variants?: Array<{ url?: string; content_type?: string; bit_rate?: number }>;
  };
}

interface XTimelineTweet {
  id_str?: string;
  full_text?: string;
  created_at?: string;
  user?: { screen_name?: string };
  extended_entities?: { media?: XTimelineMedia[] };
}

/**
 * Only `@handle` and x.com/twitter.com profile URLs select the timeline path.
 * A bare word stays a keyword query, so single-word searches never hit X's
 * timeline endpoint by accident.
 */
export const parseXHandleQuery = (query: string): string | null => {
  const trimmed = query.trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/i);
  if (urlMatch) return urlMatch[1];
  const handleMatch = trimmed.match(/^@([A-Za-z0-9_]{1,15})$/);
  return handleMatch ? handleMatch[1] : null;
};

/** Serialized-free JSON walk: the embed payload nests tweets under entries. */
export const collectXTimelineTweets = (payload: unknown): XTimelineTweet[] => {
  const tweets: XTimelineTweet[] = [];
  const seen = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const candidate = node as XTimelineTweet;
    if (typeof candidate.full_text === 'string' && typeof candidate.id_str === 'string' && !seen.has(candidate.id_str)) {
      seen.add(candidate.id_str);
      tweets.push(candidate);
    }
    for (const value of Object.values(node as Record<string, unknown>)) walk(value);
  };
  walk(payload);
  return tweets;
};

export const xTimelinePayload = (html: string): unknown => {
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) throw new XTimelineError('X timeline response had no embedded timeline data.');
  try {
    return JSON.parse(match[1]);
  } catch {
    throw new XTimelineError('X timeline data was not valid JSON.');
  }
};

const bestVideoVariant = (media: XTimelineMedia): string | null => {
  const variants = media.video_info?.variants ?? [];
  const mp4s = variants
    .filter((variant) => variant.url?.startsWith('https://') && (variant.content_type ?? '').includes('mp4'))
    .map((variant) => ({ url: variant.url as string, bitrate: variant.bit_rate ?? 0 }))
    .sort((left, right) => right.bitrate - left.bitrate);
  return mp4s[0]?.url ?? null;
};

/** Maps embed payload tweets to canonical status URLs; drops non-video posts. */
export const xTimelineVideos = (tweets: XTimelineTweet[], handle: string, limit: number): VideoInfo[] => {
  const videos = new Map<string, { video: VideoInfo; createdAt: number }>();
  for (const tweet of tweets) {
    const id = tweet.id_str;
    if (!id) continue;
    const mediaList = tweet.extended_entities?.media ?? [];
    const videoMedia = mediaList.find((media) => media.type === 'video' && bestVideoVariant(media));
    if (!videoMedia) continue;
    const author = tweet.user?.screen_name || handle;
    const createdAt = tweet.created_at ? Date.parse(tweet.created_at) : 0;
    const thumbnail = videoMedia.media_url_https ?? '';
    videos.set(id, {
      createdAt: Number.isFinite(createdAt) ? createdAt : 0,
      video: {
        id,
        title: (tweet.full_text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) || `Post by @${author}`,
        thumbnail: thumbnail.startsWith('https://') ? `${thumbnail.split('?')[0]}?name=small` : '',
        duration: videoMedia.video_info?.duration_millis
          ? Math.round(videoMedia.video_info.duration_millis / 1000)
          : 0,
        uploader: `@${author}`,
        originalUrl: `https://x.com/${author}/status/${id}`,
      },
    });
  }
  return Array.from(videos.values())
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, limit)
    .map((entry) => entry.video);
};

const TIMELINE_NAV_TIMEOUT_MS = 25_000;
const TIMELINE_CACHE_TTL_MS = 10 * 60 * 1000;

// X rate limits its public embed endpoint per network; repeat queries inside
// the window reuse the parsed timeline instead of asking again.
const timelineCache = new Map<string, { videos: VideoInfo[]; at: number }>();

/** Testing helper: forget cached handle timelines. */
export const clearXTimelineCache = (): void => {
  timelineCache.clear();
};

/**
 * X's edge answers Node fetch and headless Chrome with 429 for this endpoint
 * while a plain curl-style request is served. The handle is validated before
 * this point, so the URL cannot smuggle curl options.
 */
const loadTimelineWithCurl = async (url: string): Promise<string> => {
  const result = await execa(
    'curl',
    [
      '-sL', '--max-time', String(Math.ceil(TIMELINE_NAV_TIMEOUT_MS / 1000)),
      '--compressed',
      '-A', TIMELINE_USER_AGENT,
      '-H', 'Accept-Language: en-US,en;q=0.9',
      '--url', url,
    ],
    { reject: false },
  );
  if (result.failed || !result.stdout.trim()) {
    const detail = result.stderr?.trim().slice(0, 160);
    throw new XTimelineError(`X timeline request failed${detail ? `: ${detail}` : ''}.`);
  }
  if (/rate limit exceeded/i.test(result.stdout)) {
    throw new XTimelineError('X is rate limiting its public timeline for this network; try again in a few minutes.');
  }
  return result.stdout;
};

async function loadTimelineHtml(url: string, deps: XTimelineDeps): Promise<string> {
  if (deps.loadHtml) return deps.loadHtml(url);
  if (deps.fetchImpl) {
    const fetchImpl = deps.fetchImpl;
    const response = await fetchImpl(url, {
      headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': TIMELINE_USER_AGENT },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    if (!response.ok) throw new XTimelineError(`X timeline returned HTTP ${response.status}.`);
    const body = await response.text();
    if (/rate limit exceeded/i.test(body)) {
      throw new XTimelineError('X is rate limiting its public timeline for this network; try again in a few minutes.');
    }
    return body;
  }
  return loadTimelineWithCurl(url);
}

/**
 * Fetches one public X handle timeline. Throws XTimelineError on blocks or
 * invalid payloads so the caller can fall back to the index path.
 */
export async function searchXTimeline(
  handle: string,
  limit: number,
  deps: XTimelineDeps = {},
): Promise<VideoInfo[]> {
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit) || 1, MAX_LIMIT));
  const url = `${TIMELINE_URL}/${encodeURIComponent(handle)}?showReplies=false&lang=en`;
  const cached = timelineCache.get(handle);
  if (cached && Date.now() - cached.at <= TIMELINE_CACHE_TTL_MS) return cached.videos.slice(0, boundedLimit);
  let html: string;
  try {
    html = await loadTimelineHtml(url, deps);
  } catch (error: unknown) {
    if (error instanceof XTimelineError) throw error;
    throw new XTimelineError(`X timeline request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (/rate limit exceeded/i.test(html)) {
    throw new XTimelineError('X is rate limiting its public timeline for this network; try again in a few minutes.');
  }
  const videos = xTimelineVideos(collectXTimelineTweets(xTimelinePayload(html)), handle, MAX_LIMIT);
  timelineCache.set(handle, { videos, at: Date.now() });
  return videos.slice(0, boundedLimit);
}
