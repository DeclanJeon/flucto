import type { VideoSearchProviderResult } from '../../shared/types.js';
import { searchWebIndex } from './webIndexSearch.js';
import type { WebIndexDeps } from './webIndexSearch.js';

// Vimeo has no anonymous keyword-search API: vimeo.com/search answers
// non-browser clients with a 403/Cloudflare page and api.vimeo.com requires a
// bearer token. Results therefore come from the public video index, and the
// source report says so instead of implying a native Vimeo search ran.
export const VIMEO_INDEX_ONLY_NOTE =
  'Vimeo has no anonymous keyword search: vimeo.com/search blocks automated clients and the API needs a token, so these results come from the public video index.';

export async function searchVimeo(
  query: string,
  limit: number,
  deps: WebIndexDeps = {},
): Promise<VideoSearchProviderResult> {
  const result = await searchWebIndex('vimeo', query, limit, deps);
  return { ...result, nativeError: VIMEO_INDEX_ONLY_NOTE };
}
