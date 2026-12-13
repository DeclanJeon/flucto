import type { SearchJsonResponse, SearchJsonSource, SearchJsonStatus, VideoSearchResponse } from '../shared/types.js';

export function searchJson(response: VideoSearchResponse): SearchJsonResponse {
  const sources: SearchJsonSource[] = response.sources.map((source) => ({
    ...source,
    status: source.error ? 'failed' : source.count > 0 ? 'ok' : 'empty',
  }));
  const failures = sources.filter((source) => source.status === 'failed').length;
  const status: SearchJsonStatus = response.error || (failures > 0 && failures === sources.length)
    ? 'failed'
    : failures > 0 ? 'partial' : response.videos.length > 0 ? 'ok' : 'empty';
  return {
    ...response,
    status,
    sources,
    videos: response.videos.map((video) => {
      const platform = video.platform;
      const social = platform === 'instagram' || platform === 'tiktok' || platform === 'threads';
      if (!social) return video;
      const native = sources.some((source) => source.platform === platform && source.method === 'native' && !source.error);
      if (native) {
        // Native providers read the platform's own payload, so counts and dates are first-party.
        const views = typeof video.view_count === 'number' && Number.isFinite(video.view_count) ? video.view_count : null;
        const publishedAt = typeof video.timestamp === 'number' && Number.isFinite(video.timestamp) && video.timestamp > 0
          ? new Date(video.timestamp * 1000).toISOString()
          : null;
        return { ...video, metrics: { views, publishedAt } };
      }
      // The public index does not verify counts or publication dates.
      return platform === 'threads' ? video : { ...video, metrics: { views: null, publishedAt: null } };
    }),
  };
}
