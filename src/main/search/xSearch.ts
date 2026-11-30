import type { VideoInfo, VideoSearchProviderResult, XFailureReason } from '../../shared/types.js';
import { VIDEO_SEARCH_SITES } from '../../shared/videoSearchPlatforms.js';
import { runYtDlpJson } from '../media/ytDlp.js';
import { resolveCliBinaries, type BinaryResolver } from '../services/binaryResolver.js';
import { metadataToVideoInfo } from '../services/mediaInfo.js';
import { classifyXFailure, xFailureHint } from '../platforms/xStrategy.js';
import { searchXNative, type XSearchPageRun } from './xNative.js';
import { searchXApi } from './xApi.js';
import { parseXHandleQuery, searchXTimeline } from './xTimeline.js';
import { readXSessionCookies, type XSessionCookie } from './xSession.js';
import { searchWebIndex, WebIndexSearchError } from './webIndexSearch.js';
import type { WebIndexDeps } from './webIndexSearch.js';

// X keyword search is not available anonymously: x.com/search redirects to the
// login onboarding flow. Flucto therefore collects public-index candidates and
// asks yt-dlp which of them actually carry downloadable video. That keeps the
// default path anonymous while replacing "index says maybe" with verified posts.

const MAX_LIMIT = 50;
const MAX_CANDIDATES = 40;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_PROBE_TIMEOUT_MS = 8_000;
const DEFAULT_BUDGET_MS = 20_000;
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;

export type XProbeOutcome =
  | { status: 'video'; info: VideoInfo }
  | { status: 'no-video'; reason: XFailureReason | null }
  | { status: 'inconclusive'; message: string };

export type XProbeFn = (url: string) => Promise<XProbeOutcome>;

export interface XSearchDeps extends WebIndexDeps {
  /** Verification hook; defaults to yt-dlp metadata extraction. */
  probe?: XProbeFn;
  binaries?: BinaryResolver;
  candidateLimit?: number;
  concurrency?: number;
  probeTimeoutMs?: number;
  budgetMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  /** Session cookies (already parsed) — enables the opt-in native search. */
  xCookies?: XSessionCookie[];
  /** Netscape cookies.txt path — read only when cookies were not passed inline. */
  xCookiesPath?: string;
  /** Injectable native page runner (tests). */
  xRunPage?: (url: string, cookies: XSessionCookie[]) => Promise<XSearchPageRun>;
  /** X API v2 bearer token (user setting or FLUCTO_X_API_TOKEN). */
  xApiToken?: string | null;
  /** Injectable fetch for the X API layer (tests). */
  xApiFetch?: typeof fetch;
  /** Injectable fetch for the public handle-timeline layer (tests). */
  xTimelineFetch?: typeof fetch;
}

type SettledOutcome = Exclude<XProbeOutcome, { status: 'inconclusive' }>;

const probeCache = new Map<string, { outcome: SettledOutcome; at: number }>();

/** Testing helper: forget verified/no-video outcomes between runs. */
export const clearXProbeCache = (): void => {
  probeCache.clear();
};

const createProbe = (binaries: BinaryResolver, timeoutMs: number): XProbeFn => async (url) => {
  try {
    const metadata = await runYtDlpJson(url, ['--no-playlist', '--ignore-errors'], binaries.ytDlpPath, { timeoutMs });
    return { status: 'video', info: metadataToVideoInfo(metadata) };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = classifyXFailure(message);
    // Confirmed negatives are safe to drop: no video, deleted, or followers-only.
    if (reason === 'no-video' || reason === 'deleted' || reason === 'protected-account') {
      return { status: 'no-video', reason };
    }
    return { status: 'inconclusive', message };
  }
};

const mergeCandidate = (candidate: VideoInfo, probed: VideoInfo): VideoInfo => ({
  ...candidate,
  id: probed.id || candidate.id,
  title: probed.title && probed.title !== 'Untitled Media' ? probed.title : candidate.title,
  thumbnail: probed.thumbnail || candidate.thumbnail,
  duration: probed.duration || candidate.duration,
  uploader: probed.uploader && probed.uploader !== 'Unknown' ? probed.uploader : candidate.uploader,
  view_count: probed.view_count || candidate.view_count,
});

/**
 * Anonymous X search: public video index + per-candidate verification.
 * Returns `web-index` as the method and explains login limits in nativeError.
 */
export async function searchX(
  query: string,
  limit: number,
  deps: XSearchDeps = {},
): Promise<VideoSearchProviderResult> {
  const trimmed = query.trim();
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit) || 1, MAX_LIMIT));
  const now = deps.now ?? (() => Date.now());
  const candidateLimit = Math.max(
    boundedLimit,
    Math.min(deps.candidateLimit ?? boundedLimit * 3, MAX_CANDIDATES),
  );

  // Explicit providers run in accuracy order: API v2, then a user session, then
  // the anonymous index plus verification. Only user-enabled layers are tried.
  const attemptErrors: string[] = [];

  // A handle query is served by X's public embed timeline: real X data without
  // a login, which keyword search cannot offer anonymously.
  const handle = parseXHandleQuery(trimmed);
  if (handle) {
    try {
      const videos = await searchXTimeline(handle, boundedLimit, { fetchImpl: deps.xTimelineFetch });
      if (videos.length > 0) {
        return {
          videos,
          method: 'native',
          searchUrl: `https://x.com/${handle}`,
          session: 'anonymous',
        };
      }
      attemptErrors.push(`@${handle} has no recent video posts on the public timeline.`);
    } catch (error: unknown) {
      attemptErrors.push(`X timeline search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (deps.xApiToken) {
    try {
      const videos = await searchXApi(trimmed, boundedLimit, { token: deps.xApiToken, fetchImpl: deps.xApiFetch });
      if (videos.length > 0) {
        return {
          videos,
          method: 'api',
          searchUrl: VIDEO_SEARCH_SITES.twitter.searchUrl(trimmed),
          session: 'api-token',
        };
      }
      attemptErrors.push('The X API search reported no results.');
    } catch (error: unknown) {
      attemptErrors.push(`X API search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (deps.xCookies?.length || deps.xCookiesPath) {
    let cookies: XSessionCookie[] = deps.xCookies ?? [];
    if (cookies.length === 0 && deps.xCookiesPath) {
      try {
        cookies = readXSessionCookies(deps.xCookiesPath);
      } catch (error: unknown) {
        attemptErrors.push(`Could not read the X cookies file (${error instanceof Error ? error.message : String(error)}).`);
      }
    }
    if (cookies.length > 0) {
      try {
        const videos = await searchXNative(trimmed, boundedLimit, cookies, { runPage: deps.xRunPage });
        if (videos.length > 0) {
          return {
            videos,
            method: 'native-auth',
            searchUrl: VIDEO_SEARCH_SITES.twitter.searchUrl(trimmed),
            session: 'user-cookies',
          };
        }
        attemptErrors.push('The X session search reported no results.');
      } catch (error: unknown) {
        attemptErrors.push(`X session search failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
  const sessionError = attemptErrors.length > 0 ? attemptErrors.join(' ') : undefined;

  let index: VideoSearchProviderResult;
  try {
    index = await searchWebIndex('twitter', trimmed, candidateLimit, deps);
  } catch (error: unknown) {
    // Keep the session explanation even when the fallback index also fails.
    if (sessionError && error instanceof WebIndexSearchError) {
      error.nativeError = [sessionError, error.nativeError].filter(Boolean).join(' ');
    }
    throw error;
  }
  const candidates = index.videos.slice(0, candidateLimit);
  if (candidates.length === 0) {
    return {
      ...index,
      videos: [],
      nativeError: sessionError
        ? `${sessionError} The public index also returned no X posts for this query.`
        : 'X keyword search needs a login session and the public index returned no X posts for this query.',
    };
  }

  const probe = deps.probe
    ?? createProbe(deps.binaries ?? resolveCliBinaries(), deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
  const cacheTtlMs = deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const deadline = now() + (deps.budgetMs ?? DEFAULT_BUDGET_MS);
  const concurrency = Math.max(1, Math.min(deps.concurrency ?? DEFAULT_CONCURRENCY, candidates.length));
  const outcomes = new Map<string, XProbeOutcome>();
  let nextIndex = 0;
  let confirmed = 0;
  let checked = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const slot = nextIndex;
      nextIndex += 1;
      if (slot >= candidates.length || confirmed >= boundedLimit) return;
      const candidate = candidates[slot];
      const key = candidate.originalUrl ?? candidate.id;

      const cached = probeCache.get(key);
      if (cached && now() - cached.at <= cacheTtlMs) {
        outcomes.set(key, cached.outcome);
        if (cached.outcome.status === 'video') confirmed += 1;
        continue;
      }
      if (now() > deadline) {
        outcomes.set(key, { status: 'inconclusive', message: 'Verification budget expired.' });
        continue;
      }

      const outcome = await probe(key);
      checked += 1;
      if (outcome.status !== 'inconclusive') {
        probeCache.set(key, { outcome, at: now() });
      }
      outcomes.set(key, outcome);
      if (outcome.status === 'video') confirmed += 1;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, worker));

  const verified: VideoInfo[] = [];
  const unverified: VideoInfo[] = [];
  for (const candidate of candidates) {
    const outcome = outcomes.get(candidate.originalUrl ?? candidate.id);
    if (!outcome || outcome.status === 'no-video') continue;
    if (outcome.status === 'video') verified.push(mergeCandidate(candidate, outcome.info));
    else unverified.push(candidate);
  }

  const videos = [...verified, ...unverified].slice(0, boundedLimit);
  const verificationSummary = confirmed > 0
    ? `${checked} public-index candidate(s) were verified and ${confirmed} carried video.`
    : checked > 0
      ? `none of ${checked} public-index candidate(s) could be confirmed as video posts.`
      : 'no public-index candidate could be verified.';
  const nativeError = sessionError
    ? `${sessionError} Falling back to the public index; ${verificationSummary}`
    : `X keyword search needs a login session; ${verificationSummary}`;

  return {
    videos,
    method: index.method,
    searchUrl: index.searchUrl,
    ...(nativeError ? { nativeError } : {}),
  };
}

/** Search failures worth surfacing verbatim (index blocked, Chrome missing). */
export const xSearchFailureHint = (error: unknown): string | null => {
  const message = error instanceof Error ? error.message : String(error);
  return xFailureHint(classifyXFailure(message));
};
