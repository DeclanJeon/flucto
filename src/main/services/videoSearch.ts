import type { VideoInfo, VideoSearchPlatform, VideoSearchProviderResult, VideoSearchRequest, VideoSearchResponse, VideoSearchSource } from '../../shared/types.js';
import { VIDEO_SEARCH_PLATFORM_IDS, VIDEO_SEARCH_SITES } from '../../shared/videoSearchPlatforms.js';
import { searchBilibili } from '../search/bilibili.js';
import { searchDailymotion } from '../search/dailymotion.js';
import { searchNicovideo } from '../search/nicovideo.js';
import { searchOk } from '../search/ok.js';
import { searchVkvideo } from '../search/vkvideo.js';
import { searchYouTube } from '../search/youtube.js';
import { searchReddit } from '../search/reddit.js';
import { searchVimeo } from '../search/vimeo.js';
import { searchInstagram } from '../search/instagram.js';
import { searchSocialVideos } from '../search/socialSearch.js';
import { searchThreadsNativeGraphql } from '../search/threads.js';
import { searchTikTok } from '../search/tiktok.js';
import { searchX, xSearchFailureHint, type XProbeFn } from '../search/xSearch.js';
import type { BinaryResolver } from './binaryResolver.js';
import { WebIndexSearchError } from '../search/webIndexSearch.js';

export interface VideoSearchDeps {
  /** Injectable X verification hook (tests). */
  xProbe?: XProbeFn;
  /** Binaries used to verify X index candidates with yt-dlp. */
  binaries?: BinaryResolver;
  /** Opt-in X session (Netscape cookies.txt) for native X keyword search. */
  xCookiesPath?: string;
  /** Optional X API v2 bearer token (user setting or env). */
  xApiToken?: string | null;
  /** Injectable fetch for Reddit tier testing. */
  redditFetch?: typeof fetch;
}

type SearchProvider = (
  query: string,
  limit: number,
  deps: VideoSearchDeps,
) => Promise<VideoInfo[] | VideoSearchProviderResult>;

const providers: Record<VideoSearchPlatform, SearchProvider> = {
  youtube: searchYouTube,
  twitter: (query, limit, deps) => searchX(query, limit, {
    probe: deps.xProbe,
    binaries: deps.binaries,
    xCookiesPath: deps.xCookiesPath,
    xApiToken: deps.xApiToken,
  }),
  instagram: async (query, limit) => {
    try {
      return await searchInstagram(query, limit);
    } catch (error: unknown) {
      console.warn(`Instagram native ranked-reels search failed, falling back to public-index search: ${error instanceof Error ? error.message : String(error)}`);
      return searchSocialVideos('instagram', query, limit, {
        nativeError: error instanceof Error ? error.message : String(error),
      });
    }
  },
  reddit: (query, limit, deps) => searchReddit(query, limit, { fetchImpl: deps.redditFetch }),
  bilibili: searchBilibili,
  dailymotion: searchDailymotion,
  nicovideo: searchNicovideo,
  ok: searchOk,
  vkvideo: searchVkvideo,
  threads: async (query, limit) => {
    try {
      return await searchThreadsNativeGraphql(query, limit);
    } catch (error: unknown) {
      console.warn(`Threads native GraphQL search failed, falling back to browser/index search: ${error instanceof Error ? error.message : String(error)}`);
      return searchSocialVideos('threads', query, limit, {
        nativeError: error instanceof Error ? error.message : String(error),
      });
    }
  },
  tiktok: async (query, limit) => {
    try {
      return await searchTikTok(query, limit);
    } catch (error: unknown) {
      console.warn(`TikTok signed web search failed, falling back to public-index search: ${error instanceof Error ? error.message : String(error)}`);
      return searchSocialVideos('tiktok', query, limit, {
        nativeError: error instanceof Error ? error.message : String(error),
      });
    }
  },
  vimeo: (query, limit) => searchVimeo(query, limit),
};

export interface SearchSourceResult {
  source: VideoSearchSource;
  videos: VideoInfo[];
}

async function searchSource(
  platform: VideoSearchPlatform,
  query: string,
  limit: number,
  deps: VideoSearchDeps,
): Promise<SearchSourceResult> {
  const source: VideoSearchSource = {
    platform, method: 'native', searchUrl: VIDEO_SEARCH_SITES[platform].searchUrl(query), count: 0,
    session: 'anonymous',
  };
  try {
    const result = await providers[platform](query, limit, deps);
    const videos = Array.isArray(result) ? result : result.videos;
    if (!Array.isArray(result)) {
      source.method = result.method;
      source.searchUrl = result.searchUrl;
      source.nativeError = result.nativeError;
      if (result.session) source.session = result.session;
    }
    source.count = Math.min(videos.length, limit);
    return { source, videos };
  } catch (error: unknown) {
    if (error instanceof WebIndexSearchError) {
      source.method = 'web-index';
      source.searchUrl = error.searchUrl;
      source.nativeError = error.nativeError
        ?? (platform === 'twitter' ? xSearchFailureHint(error) ?? undefined : undefined);
    }
    source.error = error instanceof Error ? error.message : String(error);
    return { source, videos: [] };
  }
}

export async function searchVideos(
  request: VideoSearchRequest,
  deps: VideoSearchDeps = {},
): Promise<VideoSearchResponse> {
  const platform = request?.platform ?? 'all';
  if (!request || (platform !== 'all' && !Object.hasOwn(providers, platform))) {
    throw new Error(`Choose all or one of: ${VIDEO_SEARCH_PLATFORM_IDS.join(', ')}.`);
  }
  if (typeof request.query !== 'string' || !request.query.trim()) {
    throw new Error('Enter a video search keyword.');
  }
  const query = request.query.trim();
  const limit = request.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error('Search limit must be an integer from 1 to 50.');
  }
  const platforms = platform === 'all' ? VIDEO_SEARCH_PLATFORM_IDS : [platform];
  const results: SearchSourceResult[] = new Array(platforms.length);
  let next = 0;
  const workers: Promise<void>[] = [];
  for (let worker = 0; worker < Math.min(4, platforms.length); worker++) {
    workers.push((async () => {
      while (next < platforms.length) {
        const index = next++;
        results[index] = await searchSource(platforms[index], query, limit, deps);
      }
    })());
  }
  await Promise.all(workers);

  const response: VideoSearchResponse = {
    platform, query, videos: [], sources: results.map(result => result.source),
    searchUrl: platform === 'all' ? undefined : results[0].source.searchUrl,
  };
  const seen = new Set<string>();
  // Interleave source ranks, rather than exhausting the first site's results.
  for (let rank = 0; rank < limit && response.videos.length < limit; rank++) {
    for (const { source, videos } of results) {
      const video = videos[rank];
      if (!video?.originalUrl || seen.has(video.originalUrl)) continue;
      seen.add(video.originalUrl);
      response.videos.push({ ...video, platform: source.platform, searchMethod: source.method });
      if (response.videos.length === limit) break;
    }
  }
  if (response.sources.every(source => source.error)) {
    response.error = platform === 'all'
      ? 'Every search source failed. Check the source errors and original search links.'
      : response.sources[0].error;
  }
  return response;
}
