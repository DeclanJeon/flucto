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
    videos: response.videos.map((video) =>
      video.platform === 'instagram' || video.platform === 'tiktok'
        // The current public index does not verify counts or publication dates.
        ? { ...video, metrics: { views: null, publishedAt: null } }
        : video),
  };
}
