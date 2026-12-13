import type { VideoInfo, VideoSearchProviderResult } from '../../shared/types.js';
import { VIDEO_SEARCH_SITES } from '../../shared/videoSearchPlatforms.js';
import {
  canonicalMediaLink,
  cleanIndexTitle,
  searchWebIndex,
  withAnonymousPage,
  WebIndexSearchError,
} from './webIndexSearch.js';
import type { IndexPageCandidate, IndexPageRun, WebIndexDeps } from './webIndexSearch.js';
import { probeThreadsPost } from '../platforms/threads.js';

// Anonymous native-search boundaries, verified with live probes (headless
// Chrome + plain HTTP): X redirects to the login onboarding flow, Instagram to
// /accounts/login/, and TikTok renders a server-error page demanding login.
// Threads anonymous search is inconsistent — it served real results in some
// sessions and a login-only wall in others — so it tries native first and
// falls back to the public video index.

export type SocialSearchPlatform = 'twitter' | 'instagram' | 'threads' | 'tiktok';

const NAV_TIMEOUT_MS = 20_000;
const WAIT_TIMEOUT_MS = 15_000;
const MAX_LIMIT = 50;

const NATIVE_SEARCH_BOUNDARY: Record<Exclude<SocialSearchPlatform, 'threads'>, string> = {
  twitter: 'X keyword search redirects anonymous sessions to the login onboarding page; Flucto verifies public-index candidates instead',
  instagram: 'Instagram keyword search redirects anonymous sessions to /accounts/login/',
  tiktok: 'TikTok video search answers anonymous sessions with a server-error page that requires login',
};

// Serialized into page.evaluate; keep it free of Node-side references.
function readThreadsSearchPage({ hosts, mediaPath }: { hosts: string[]; mediaPath: string }): IndexPageCandidate[] | 'none' | false {
  const pattern = new RegExp(mediaPath);
  const candidates: IndexPageCandidate[] = [];
  const seen = new Set<string>();
  for (const anchor of Array.from(document.querySelectorAll('a[href]'))) {
    let url: URL;
    try { url = new URL(anchor.getAttribute('href') ?? '', location.href); } catch { continue; }
    const host = url.hostname.toLowerCase().replace(/^(?:www|m)\./, '');
    if (!hosts.some(h => host === h || host.endsWith(`.${h}`)) || !pattern.test(url.pathname) || /\/media\/?$/.test(url.pathname)) continue;
    const card = anchor.closest('[data-pressable-container="true"]');
    const video = card?.querySelector('video');
    if (!card || !video || seen.has(url.href)) continue;
    seen.add(url.href);
    const title = Array.from(card.querySelectorAll('[dir="auto"]'))
      .filter(element => !element.contains(anchor) && !element.closest('a, button, [role="button"]') && !element.querySelector('[dir="auto"]'))
      .map(element => element.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    candidates.push({
      href: url.href, title, cardText: title, thumb: video.poster, hasVideo: true,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
    });
  }
  if (candidates.length) return candidates;
  if (/no results|결과 없음|검색 결과가 없습니다|일치하는 결과가 없습니다/i.test(document.body?.innerText ?? '')) return 'none';
  return false;
}

async function scrapeSearchPage(url: string, site: { hosts: string[]; mediaPath: string }): Promise<IndexPageRun> {
  return withAnonymousPage(async page => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    const result = await page.waitForFunction(
      readThreadsSearchPage,
      { hosts: site.hosts, mediaPath: site.mediaPath },
      { timeout: WAIT_TIMEOUT_MS, polling: 500 },
    )
      .then(handle => handle.jsonValue())
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'TimeoutError') return 'timeout';
        throw error;
      });
    return {
      pageUrl: page.url(),
      state: Array.isArray(result) ? 'results' : String(result),
      candidates: Array.isArray(result) ? result : [],
    };
  });
}

const THREADS_VERIFY_CONCURRENCY = 3;
const THREADS_MAX_CANDIDATES = 12;

interface ThreadsCandidate {
  id: string;
  canonicalUrl: string;
  title: string;
  thumb: string;
  duration: number;
}

/**
 * Turns Threads cards into video posts. Feed cards can show a player that does
 * not belong to the linked post, so each candidate is verified against the post
 * API (the same source the download path uses). When verification is
 * unavailable, a real card duration is the only remaining signal.
 */
async function threadsVideoPosts(
  candidates: IndexPageCandidate[],
  limit: number,
  verify?: WebIndexDeps['verifyThreadsPost'],
): Promise<VideoInfo[]> {
  const entries: ThreadsCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (/\/media\/?$/.test(candidate.href)) continue;
    const link = canonicalMediaLink('threads', candidate.href);
    if (!link || seen.has(link.id)) continue;
    seen.add(link.id);
    entries.push({
      id: link.id,
      canonicalUrl: link.canonicalUrl,
      title: cleanIndexTitle(candidate.title),
      thumb: candidate.thumb,
      duration: Number.isFinite(candidate.duration) ? (candidate.duration ?? 0) : 0,
    });
    if (entries.length >= THREADS_MAX_CANDIDATES) break;
  }

  const build = (entry: ThreadsCandidate, probe?: { username?: string; text?: string }): VideoInfo => {
    const uploader = probe?.username
      ? `@${probe.username}`
      : entry.canonicalUrl.match(/^https?:\/\/[^/]+\/(@[^/]+)/)?.[1] ?? '';
    const probeTitle = probe?.text ? cleanIndexTitle(probe.text) : '';
    return {
      id: entry.id,
      title: probeTitle || entry.title || (uploader ? `Post by ${uploader}` : 'Threads video'),
      thumbnail: entry.thumb.startsWith('http') ? entry.thumb : '',
      duration: entry.duration,
      uploader,
      originalUrl: entry.canonicalUrl,
    };
  };

  const videos: VideoInfo[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < entries.length && videos.length < limit) {
      const entry = entries[next];
      next += 1;
      if (!verify) {
        if (entry.duration > 0) videos.push(build(entry));
        continue;
      }
      try {
        const probe = await verify(entry.canonicalUrl);
        if (probe.isVideo) videos.push(build(entry, probe));
      } catch {
        // Verification failed (service down/blocked): fall back to the card.
        if (entry.duration > 0) videos.push(build(entry));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(THREADS_VERIFY_CONCURRENCY, entries.length) }, worker));
  return videos.slice(0, limit);
}

async function searchThreadsNative(query: string, limit: number, deps: WebIndexDeps): Promise<VideoInfo[]> {
  const site = VIDEO_SEARCH_SITES.threads;
  const run = deps.runPage
    ? await deps.runPage(site.searchUrl(query))
    : await scrapeSearchPage(site.searchUrl(query), site);
  if (run.state !== 'results') {
    throw new Error(run.state === 'none'
      ? 'Threads anonymous search reported no results'
      : 'Threads anonymous search did not render results (login wall or session-dependent block)');
  }
  const videos = await threadsVideoPosts(run.candidates, limit, deps.verifyThreadsPost ?? probeThreadsPost);
  if (videos.length === 0) {
    throw new Error('Threads anonymous search returned no video-bearing posts');
  }
  return videos;
}

export async function searchSocialVideos(platform: SocialSearchPlatform, query: string, limit: number, deps: WebIndexDeps = {}): Promise<VideoSearchProviderResult> {
  const site = VIDEO_SEARCH_SITES[platform];
  const trimmed = query.trim();
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit) || 1, MAX_LIMIT));

  let nativeError: string | undefined;
  if (platform === 'threads') {
    if (trimmed) {
      try {
        const videos = await searchThreadsNative(trimmed, boundedLimit, deps);
        return { videos, method: 'native', searchUrl: site.searchUrl(trimmed) };
      } catch (error: unknown) {
        nativeError = error instanceof Error ? error.message : String(error);
      }
    }
  } else if (trimmed) {
    nativeError = NATIVE_SEARCH_BOUNDARY[platform];
  }
  if (deps.nativeError) {
    nativeError = nativeError
      ? `${deps.nativeError}; browser-native fallback: ${nativeError}`
      : deps.nativeError;
  }

  try {
    const result = await searchWebIndex(platform, trimmed, boundedLimit, deps);
    return { ...result, nativeError };
  } catch (error: unknown) {
    if (error instanceof WebIndexSearchError) error.nativeError = nativeError;
    throw error;
  }
}
