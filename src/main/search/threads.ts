import { randomBytes } from 'node:crypto';
import type { VideoInfo, VideoSearchProviderResult } from '../../shared/types.js';
import { VIDEO_SEARCH_SITES } from '../../shared/videoSearchPlatforms.js';

const GRAPHQL_URL = 'https://www.threads.com/graphql/query';
const SITE = 'https://www.threads.com';
const DOC_ID = '29139347539016873';
const QUERY_NAME = 'BarcelonaSearchResultsRefetchableQuery';
const ROOT_FIELD = 'xdt_api__v1__text_feed__search_results__connection_v2';
const APP_ID = '238260118697367';
const ASBD_ID = '359341';

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
type RandomToken = (length?: number) => string;

export interface ThreadsSearchDeps {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  randomToken?: RandomToken;
}

const defaultToken: RandomToken = (length = 32) => randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length);

const RELAY_PROVIDER_VARIABLES = {
  __relay_internal__pv__BarcelonaHasCommunitiesOrLoggedOutrelayprovider: true,
  __relay_internal__pv__BarcelonaHasCommunityGreenDotrelayprovider: false,
  __relay_internal__pv__BarcelonaHasWebFaviconsrelayprovider: false,
  __relay_internal__pv__BarcelonaMessagesHasLiveChatMessagingrelayprovider: false,
  __relay_internal__pv__BarcelonaHasSERPHeaderrelayprovider: false,
  __relay_internal__pv__BarcelonaHasCommunityTopContributorsrelayprovider: false,
  __relay_internal__pv__BarcelonaHasCommunityBobbleheadsrelayprovider: false,
  __relay_internal__pv__BarcelonaHasCommunityTrendingBadgingrelayprovider: false,
  __relay_internal__pv__BarcelonaIsLoggedInrelayprovider: false,
  __relay_internal__pv__BarcelonaIsLoggedOutrelayprovider: true,
  __relay_internal__pv__BarcelonaShouldFetchPostAuthorFullNamerelayprovider: false,
  __relay_internal__pv__BarcelonaHasDearAlgoConsumptionrelayprovider: true,
  __relay_internal__pv__BarcelonaHasMetaAiContentAttachmentsrelayprovider: false,
  __relay_internal__pv__BarcelonaHasEventBadgerelayprovider: false,
  __relay_internal__pv__BarcelonaHasBestOfThreadsrelayprovider: false,
  __relay_internal__pv__BarcelonaMessagingHasMetaAIBotrelayprovider: false,
  __relay_internal__pv__BarcelonaGenAIRepliesEnabledrelayprovider: false,
  __relay_internal__pv__BarcelonaIsSearchDiscoveryEnabledrelayprovider: false,
  __relay_internal__pv__BarcelonaHasCommunitiesrelayprovider: true,
  __relay_internal__pv__BarcelonaHasGameScoreSharerelayprovider: true,
  __relay_internal__pv__BarcelonaHasPublicViewCountCardrelayprovider: true,
  __relay_internal__pv__BarcelonaHasCommunityEmojiUpdateCardrelayprovider: true,
  __relay_internal__pv__BarcelonaHasCommunityEntityCardrelayprovider: false,
  __relay_internal__pv__BarcelonaHasScorecardCommunityrelayprovider: false,
  __relay_internal__pv__BarcelonaHasSportTeamAllegianceCardrelayprovider: false,
  __relay_internal__pv__BarcelonaHasNewspaperLinkStylerelayprovider: false,
  __relay_internal__pv__BarcelonaHasMessagingrelayprovider: false,
  __relay_internal__pv__BarcelonaHasPodcastV2Consumptionrelayprovider: true,
  __relay_internal__pv__BarcelonaHasPodcastTranscriptConsumptionrelayprovider: true,
  __relay_internal__pv__BarcelonaOptionalCookiesEnabledrelayprovider: true,
  __relay_internal__pv__BarcelonaShouldFulfillLightboxQueryrelayprovider: true,
  __relay_internal__pv__BarcelonaCanSeeSponsoredContentrelayprovider: false,
  __relay_internal__pv__BarcelonaIsCrawlerrelayprovider: false,
  __relay_internal__pv__BarcelonaHasDearAlgoWebProductionrelayprovider: false,
  __relay_internal__pv__BarcelonaHasUnseenRepliesrelayprovider: false,
  __relay_internal__pv__BarcelonaHasCustomLikesConsumptionrelayprovider: false,
  __relay_internal__pv__BarcelonaHasViewerRepliedrelayprovider: true,
  __relay_internal__pv__BarcelonaHasPrivateRepliesDeprecationrelayprovider: false,
  __relay_internal__pv__BarcelonaHasGhostPostEmojiActivationrelayprovider: false,
  __relay_internal__pv__BarcelonaHasGhostPostProductionrelayprovider: false,
  __relay_internal__pv__BarcelonaHasNewsletterLinkPreviewrelayprovider: false,
  __relay_internal__pv__BarcelonaShouldShowFediverseM075Featuresrelayprovider: false,
  __relay_internal__pv__BarcelonaIsInternalUserrelayprovider: false,
};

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

const mediaHasVideo = (media: Record<string, unknown>): boolean => (
  asNumber(media.media_type) === 2 || asArray(media.video_versions).length > 0
);

const postHasVideo = (post: Record<string, unknown>): boolean => {
  if (mediaHasVideo(post)) return true;
  return asArray(post.carousel_media)
    .map(asRecord)
    .some((item): item is Record<string, unknown> => Boolean(item && mediaHasVideo(item)));
};

const captionText = (post: Record<string, unknown>): string | undefined => {
  const caption = post.caption;
  if (typeof caption === 'string') return caption.trim() || undefined;
  return asString(asRecord(caption)?.text);
};

const firstLine = (text: string | undefined): string | undefined => {
  if (!text) return undefined;
  const compact = text.split(/\r?\n/, 1)[0].replace(/\s+/g, ' ').trim();
  return compact || undefined;
};

const bestImage = (post: Record<string, unknown>): string => {
  const candidates = asArray(asRecord(post.image_versions2)?.candidates);
  for (const candidate of candidates) {
    const url = asString(asRecord(candidate)?.url);
    if (url) return url;
  }
  const carousel = asArray(post.carousel_media);
  for (const item of carousel) {
    const media = asRecord(item);
    if (!media) continue;
    const itemCandidates = asArray(asRecord(media.image_versions2)?.candidates);
    for (const candidate of itemCandidates) {
      const url = asString(asRecord(candidate)?.url);
      if (url) return url;
    }
  }
  return '';
};

const toVideoInfo = (postValue: unknown): VideoInfo | null => {
  const post = asRecord(postValue);
  if (!post || !postHasVideo(post)) return null;
  const code = asString(post.code);
  const username = asString(asRecord(post.user)?.username);
  if (!code || !username) return null;
  const caption = captionText(post);
  return {
    id: code,
    title: firstLine(caption)?.slice(0, 180) || `Post by @${username}`,
    thumbnail: bestImage(post),
    duration: 0,
    uploader: `@${username}`,
    view_count: asNumber(post.view_count) ?? asNumber(post.play_count) ?? asNumber(post.like_count),
    timestamp: asNumber(post.taken_at),
    originalUrl: `${SITE}/@${username}/post/${code}`,
  };
};

const postsFromEdges = (edges: unknown[]): VideoInfo[] => {
  const videos = new Map<string, VideoInfo>();
  for (const edgeValue of edges) {
    const thread = asRecord(asRecord(asRecord(edgeValue)?.node)?.thread);
    for (const item of asArray(thread?.thread_items)) {
      const video = toVideoInfo(asRecord(item)?.post);
      if (video && !videos.has(video.id)) videos.set(video.id, video);
    }
  }
  return [...videos.values()];
};

const buildVariables = (query: string) => ({
  query,
  search_surface: 'default',
  recent: 0,
  after: null,
  before: null,
  first: 25,
  last: null,
  meta_place_id: null,
  pinned_ids: null,
  power_search_info: null,
  tagID: null,
  trend_fbid: null,
  has_communities: false,
  has_community_green_dot: false,
  has_favicons: false,
  has_live_chats: false,
  has_serp_header: false,
  ...RELAY_PROVIDER_VARIABLES,
});

const parsePayload = (payload: unknown): { edges: unknown[]; videos: VideoInfo[] } => {
  const root = asRecord(payload);
  if (!root) throw new Error(`${QUERY_NAME} returned an invalid JSON shape`);
  const data = asRecord(root.data);
  if (!data) {
    const errors = asArray(root.errors)
      .map((entry) => asString(asRecord(entry)?.message))
      .filter((message): message is string => Boolean(message));
    const suffix = errors.length ? `: ${errors.join('; ')}` : '';
    throw new Error(`${QUERY_NAME} execution error${suffix}`);
  }
  const search = asRecord(data.searchResults);
  if (!search || !Array.isArray(search.edges)) {
    throw new Error(`${QUERY_NAME} returned an unexpected search shape`);
  }
  return { edges: search.edges, videos: postsFromEdges(search.edges) };
};

/** Search Threads through the same logged-out Relay surface the web search page uses. */
export const searchThreadsNativeGraphql = async (
  query: string,
  limit: number,
  deps: ThreadsSearchDeps = {},
): Promise<VideoSearchProviderResult> => {
  const trimmed = query.trim();
  if (!trimmed) throw new Error('Threads search requires a non-empty query.');
  const fetchImpl = deps.fetchImpl ?? fetch;
  const randomToken = deps.randomToken ?? defaultToken;
  const timeoutMs = deps.timeoutMs ?? 15_000;
  const wanted = Math.max(1, Math.min(50, Math.floor(limit) || 1));
  const csrfToken = randomToken(32);
  const lsdToken = `AV${randomToken(9)}`;

  const request = async (): Promise<{ edges: unknown[]; videos: VideoInfo[] }> => {
    const form = new URLSearchParams({
      lsd: lsdToken,
      doc_id: DOC_ID,
      variables: JSON.stringify(buildVariables(trimmed)),
      fb_api_req_friendly_name: QUERY_NAME,
      fb_api_caller_class: 'RelayModern',
      server_timestamps: 'true',
      __a: '1',
      __comet_req: '29',
      __user: '0',
      av: '0',
    });
    const response = await fetchImpl(GRAPHQL_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        accept: '*/*',
        'accept-language': 'en-US,en;q=0.9',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `csrftoken=${csrfToken}`,
        origin: SITE,
        referer: `${SITE}/`,
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
        'x-asbd-id': ASBD_ID,
        'x-csrftoken': csrfToken,
        'x-fb-friendly-name': QUERY_NAME,
        'x-fb-lsd': lsdToken,
        'x-ig-app-id': APP_ID,
        'x-logged-out-threads-migrated-request': 'true',
        'x-root-field-name': ROOT_FIELD,
      },
      body: form.toString(),
    });
    if (!response.ok) throw new Error(`Threads logged-out search returned HTTP ${response.status}.`);
    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error('Threads logged-out search returned non-JSON content.');
    }
    return parsePayload(payload);
  };

  let page;
  try {
    page = await request();
  } catch (error) {
    // Relay/provider drift and intermittent backend execution errors are worth
    // one immediate retry; persistent failures then use the browser/index chain.
    try {
      page = await request();
    } catch {
      throw error;
    }
  }
  if (page.edges.length > 0 && page.videos.length === 0) {
    throw new Error('Threads logged-out GraphQL search returned no video-bearing posts');
  }
  return {
    videos: page.videos.slice(0, wanted),
    method: 'native',
    session: 'anonymous',
    searchUrl: VIDEO_SEARCH_SITES.threads.searchUrl(trimmed),
  };
};
