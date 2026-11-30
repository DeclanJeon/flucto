import type { VideoInfo } from '../../shared/types.js';

// Optional X API v2 provider. A bearer token is required (the free tier does
// not cover recent search usefully), so this layer only runs when the user
// configured one. It never participates in the anonymous default path.

const API_URL = 'https://api.x.com/2/tweets/search/recent';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_LIMIT = 50;

export interface XApiDeps {
  /** Bearer token; callers pass the user's stored token or env value. */
  token?: string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class XApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Epoch ms from x-rate-limit-reset, when present. */
    readonly resetAt?: number,
  ) {
    super(message);
    this.name = 'XApiError';
  }
}

interface XApiMedia {
  media_key?: string;
  type?: string;
  duration_ms?: number;
  preview_image_url?: string;
  variants?: Array<{ url?: string; content_type?: string; bit_rate?: number }>;
}

interface XApiUser {
  id?: string;
  username?: string;
}

interface XApiTweet {
  id?: string;
  text?: string;
  author_id?: string;
  attachments?: { media_keys?: string[] };
  public_metrics?: { like_count?: number; impression_count?: number };
}

interface XApiResponse {
  data?: XApiTweet[];
  includes?: { media?: XApiMedia[]; users?: XApiUser[] };
  errors?: Array<{ detail?: string; title?: string }>;
  meta?: { result_count?: number };
}

/** Builds the recent-search query. `has:videos` keeps image/text posts out. */
export const buildXApiQuery = (query: string): string => {
  const trimmed = query.trim();
  return `${trimmed} has:videos -is:retweet -is:reply`;
};

const bestVideoUrl = (media: XApiMedia): string | null => {
  const variants = Array.isArray(media.variants) ? media.variants : [];
  const mp4s = variants
    .filter((variant) => variant.url?.startsWith('https://') && (variant.content_type ?? '').includes('mp4'))
    .map((variant) => ({ url: variant.url as string, bitrate: variant.bit_rate ?? 0 }))
    .sort((left, right) => right.bitrate - left.bitrate);
  return mp4s[0]?.url ?? null;
};

/** Maps one v2 recent-search payload to VideoInfo rows (video media only). */
export const xApiResponseToVideos = (payload: XApiResponse, limit: number): VideoInfo[] => {
  const mediaByKey = new Map<string, XApiMedia>();
  for (const media of payload.includes?.media ?? []) {
    if (media.media_key) mediaByKey.set(media.media_key, media);
  }
  const usersById = new Map<string, string>();
  for (const user of payload.includes?.users ?? []) {
    if (user.id && user.username) usersById.set(user.id, user.username);
  }

  const videos = new Map<string, VideoInfo>();
  for (const tweet of payload.data ?? []) {
    if (!tweet.id) continue;
    const keys = tweet.attachments?.media_keys ?? [];
    const videoMedia = keys
      .map((key) => mediaByKey.get(key))
      .find((media) => media?.type === 'video' && bestVideoUrl(media));
    if (!videoMedia) continue;
    const mediaUrl = bestVideoUrl(videoMedia);
    if (!mediaUrl) continue;
    const username = usersById.get(tweet.author_id ?? '') ?? '';
    const handle = username || 'i';
    videos.set(tweet.id, {
      id: tweet.id,
      title: (tweet.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) || `Post by @${handle}`,
      thumbnail: videoMedia.preview_image_url?.startsWith('https://') ? videoMedia.preview_image_url : '',
      duration: videoMedia.duration_ms ? Math.round(videoMedia.duration_ms / 1000) : 0,
      uploader: `@${handle}`,
      originalUrl: `https://x.com/${handle}/status/${tweet.id}`,
      view_count: tweet.public_metrics?.impression_count ?? tweet.public_metrics?.like_count ?? 0,
    });
    if (videos.size >= limit) break;
  }
  return Array.from(videos.values());
};

/**
 * Runs one X API v2 recent search. Throws XApiError for missing tokens,
 * rate limits and API errors so the caller can fall back to the next layer.
 */
export async function searchXApi(query: string, limit: number, deps: XApiDeps = {}): Promise<VideoInfo[]> {
  const trimmed = query.trim();
  if (!trimmed) throw new XApiError('X API search needs a keyword.');
  const token = (deps.token ?? '').trim();
  if (!token) throw new XApiError('No X API bearer token is configured.');
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit) || 1, MAX_LIMIT));
  const maxResults = Math.max(10, Math.min(100, boundedLimit * 4));
  const url = `${API_URL}?query=${encodeURIComponent(buildXApiQuery(trimmed))}`
    + `&max_results=${maxResults}`
    + '&tweet.fields=attachments,author_id,public_metrics'
    + '&expansions=attachments.media_keys,author_id'
    + '&media.fields=duration_ms,preview_image_url,variants,type'
    + '&user.fields=username';
  const fetchImpl = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    throw new XApiError(`X API request failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!response.ok) {
    const resetHeader = Number(response.headers.get('x-rate-limit-reset'));
    const resetAt = Number.isFinite(resetHeader) && resetHeader > 0 ? resetHeader * 1000 : undefined;
    let detail = '';
    try {
      const body = await response.json() as XApiResponse;
      detail = body.errors?.map((item) => item.detail ?? item.title).filter(Boolean).join('; ') ?? '';
    } catch {
      // Non-JSON error body; the status is enough.
    }
    if (response.status === 429) {
      throw new XApiError('X API rate limit reached; try again after the reset window.', 429, resetAt);
    }
    throw new XApiError(
      `X API returned HTTP ${response.status}${detail ? `: ${detail}` : ''}. Check the bearer token and its access tier.`,
      response.status,
      resetAt,
    );
  }

  const payload = await response.json() as XApiResponse;
  const videos = xApiResponseToVideos(payload, boundedLimit);
  if (videos.length === 0) {
    const errorDetail = payload.errors?.map((item) => item.detail ?? item.title).filter(Boolean).join('; ');
    if (errorDetail) throw new XApiError(`X API returned no usable results: ${errorDetail}`);
  }
  return videos;
}
