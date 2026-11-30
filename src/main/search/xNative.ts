import type { VideoInfo } from '../../shared/types.js';
import { VIDEO_SEARCH_SITES } from '../../shared/videoSearchPlatforms.js';
import { withAnonymousPage } from './webIndexSearch.js';
import type { XSessionCookie } from './xSession.js';

// Native X keyword search. Only used when the user supplies an explicit X
// session (cookie file) — anonymous sessions land on the login onboarding flow.
// The page is opened in a fresh isolated context seeded with those cookies, the
// result cards are read from the DOM, and everything is closed afterwards.

const NAV_TIMEOUT_MS = 25_000;
const RESULT_WAIT_MS = 20_000;
const RESULT_POLL_MS = 1_000;
const MAX_LIMIT = 50;
const DEFAULT_MAX_SCROLLS = 3;

export interface XSearchCard {
  href: string;
  text: string;
  hasVideo: boolean;
  thumb: string;
  duration: number;
}

export interface XSearchPageRun {
  pageUrl: string;
  state: 'results' | 'none' | 'login-wall' | 'challenge' | 'timeout';
  cards: XSearchCard[];
}

export interface XSearchPageDeps {
  /** Injectable page runner (tests); receives the search URL and session cookies. */
  runPage?: (url: string, cookies: XSessionCookie[]) => Promise<XSearchPageRun>;
  maxScrolls?: number;
}

export class XSessionError extends Error {
  constructor(message: string, readonly state: XSearchPageRun['state']) {
    super(message);
    this.name = 'XSessionError';
  }
}

/**
 * X redirects logged-out sessions to several different walls, including
 * `/i/jf/onboarding/web?...&mode=login` (verified live in 2026-12).
 */
export const isXLoginWallUrl = (rawUrl: string): boolean => {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return false; }
  if (/^\/(?:i\/flow\/login|i\/flow\/signup|i\/jf\/onboarding|login|signup)\b/.test(url.pathname)) return true;
  return url.searchParams.get('mode') === 'login';
};

/**
 * Longest `m:ss` / `h:mm:ss` in a label, in seconds. X shows player positions
 * like "0:01 / 0:20", so the longest match is the clip length, not the
 * current position. Kept in sync with the in-page helper below.
 */
export const xDurationSeconds = (text: string): number => {
  let longest = 0;
  for (const match of text.matchAll(/(?:^|\s)(\d{1,2}:\d{2}(?::\d{2})?)(?=\s|$)/g)) {
    const seconds = match[1].split(':').reduce((total, part) => total * 60 + Number(part), 0);
    if (seconds > longest) longest = seconds;
  }
  return longest;
};

/** Serialized into page.evaluate; keep it free of Node-side references. */
export function collectXCards(): XSearchCard[] {
  const cards: XSearchCard[] = [];
  const seen = new Set<string>();
  const durationOf = (text: string): number => {
    let longest = 0;
    for (const match of text.matchAll(/(?:^|\s)(\d{1,2}:\d{2}(?::\d{2})?)(?=\s|$)/g)) {
      const seconds = match[1].split(':').reduce((total, part) => total * 60 + Number(part), 0);
      if (seconds > longest) longest = seconds;
    }
    return longest;
  };
  for (const article of Array.from(document.querySelectorAll('article[data-testid="tweet"], article'))) {
    // X attaches `placementTracking` to ordinary search results too, so judge
    // promoted posts by their visible label instead of that node.
    if (/(?:^|\n)\s*(?:Promoted|프로모션|広告|Реклама|Anzeige)\s*(?:\n|$)/i.test((article as HTMLElement).innerText ?? '')) continue;
    const anchor = Array.from(article.querySelectorAll('a[href*="/status/"]'))
      .find(link => /\/status\/\d+/.test(link.getAttribute('href') ?? ''));
    if (!anchor) continue;
    let url: URL;
    try { url = new URL(anchor.getAttribute('href') ?? '', location.href); } catch { continue; }
    if (!/(?:^|\.)(?:x\.com|twitter\.com)$/i.test(url.hostname)) continue;
    if (seen.has(url.pathname)) continue;
    seen.add(url.pathname);
    const text = (article.querySelector('[data-testid="tweetText"]')?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const image = article.querySelector('img[src*="pbs.twimg.com"]');
    const thumb = (image?.getAttribute('src') ?? '').trim();
    const timeSource = Array.from(article.querySelectorAll('div, span'))
      .map(element => element.textContent ?? '')
      .join(' ');
    // A video player node is the primary signal. When media loading is blocked
    // the node can be absent, but X still prints the player label ("0:01 / 0:20"),
    // which a text/image post never has.
    const hasVideo = article.querySelector('video, [data-testid="videoPlayer"], [data-testid="videoComponent"]') !== null
      || /(?:^|\s)\d{1,2}:\d{2}(?::\d{2})?(?=\s|$)/.test(timeSource);
    cards.push({ href: url.href, text, hasVideo, thumb, duration: durationOf(timeSource) });
  }
  return cards;
}

async function scrapeXSearchPage(
  url: string,
  cookies: XSessionCookie[],
  maxScrolls: number,
): Promise<XSearchPageRun> {
  return withAnonymousPage(async (page) => {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    } catch (error: unknown) {
      // X answers an expired/invalid session with a non-2xx search page, which
      // Playwright reports as a navigation error. Treat it as a session wall so
      // the caller can fall back instead of surfacing a raw page.goto message.
      const message = error instanceof Error ? error.message : String(error);
      const state = isXLoginWallUrl(page.url()) || /401|403|HTTP_RESPONSE_CODE_FAILURE|login/i.test(message)
        ? 'login-wall'
        : 'timeout';
      return { pageUrl: page.url(), state, cards: [] };
    }
    // X search is a SPA: results arrive after the initial DOM and keep loading
    // while scrolling. Poll on a time budget instead of a fixed scroll count so
    // a slow first render is not mistaken for an expired session.
    const deadline = Date.now() + RESULT_WAIT_MS;
    let cards: XSearchCard[] = [];
    let scrolls = 0;
    while (Date.now() <= deadline) {
      cards = await page.evaluate(collectXCards).catch(() => [] as XSearchCard[]);
      // Cards can appear before their player nodes; wait for one that already
      // looks like a video so the caller does not read a half-rendered page.
      if (cards.some(card => card.hasVideo)) break;
      if (isXLoginWallUrl(page.url())) break;
      if (scrolls < maxScrolls) {
        await page.evaluate(() => window.scrollBy(0, window.innerHeight * 2)).catch(() => {});
        scrolls += 1;
      }
      await page.waitForTimeout(RESULT_POLL_MS);
    }
    const pageUrl = page.url();
    if (cards.length > 0) return { pageUrl, state: 'results', cards };
    if (isXLoginWallUrl(pageUrl)) {
      return { pageUrl, state: 'login-wall', cards: [] };
    }
    const bodyText = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
    if (/something went wrong|try again|rate limit|too many requests/i.test(bodyText)) {
      return { pageUrl, state: 'challenge', cards: [] };
    }
    if (/no results|try searching for something else|검색 결과가 없습니다/i.test(bodyText)) {
      return { pageUrl, state: 'none', cards: [] };
    }
    return { pageUrl, state: 'timeout', cards: [] };
  }, { cookies });
}

/** Maps scraped cards to canonical status URLs, dropping non-video posts. */
export const xVideosFromCards = (cards: XSearchCard[], limit: number): VideoInfo[] => {
  const videos = new Map<string, VideoInfo>();
  for (const card of cards) {
    if (!card.hasVideo) continue;
    let url: URL;
    try { url = new URL(card.href); } catch { continue; }
    const match = url.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    if (!match) continue;
    const [, handle, statusId] = match;
    if (videos.has(statusId)) continue;
    const title = card.text.length > 0 ? card.text.slice(0, 160) : `Post by @${handle}`;
    videos.set(statusId, {
      id: statusId,
      title,
      thumbnail: card.thumb.startsWith('https://') ? card.thumb : '',
      duration: card.duration,
      uploader: `@${handle}`,
      originalUrl: `https://x.com/${handle}/status/${statusId}`,
    });
    if (videos.size >= limit) break;
  }
  return Array.from(videos.values());
};

/**
 * Runs one X keyword search with the user's session. Throws XSessionError when
 * the session is missing/expired, so the caller can fall back to the index.
 */
export async function searchXNative(
  query: string,
  limit: number,
  cookies: XSessionCookie[],
  deps: XSearchPageDeps = {},
): Promise<VideoInfo[]> {
  const trimmed = query.trim();
  if (!trimmed) throw new XSessionError('X session search needs a keyword.', 'none');
  if (cookies.length === 0) throw new XSessionError('No X session cookies were provided.', 'login-wall');
  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit) || 1, MAX_LIMIT));
  const url = VIDEO_SEARCH_SITES.twitter.searchUrl(trimmed);
  const run = deps.runPage
    ? await deps.runPage(url, cookies)
    : await scrapeXSearchPage(url, cookies, deps.maxScrolls ?? DEFAULT_MAX_SCROLLS);
  if (run.state === 'login-wall') {
    throw new XSessionError(
      'The X session is logged out or expired; export a fresh cookies.txt from a logged-in browser.',
      'login-wall',
    );
  }
  if (run.state === 'challenge') {
    throw new XSessionError('X answered the session search with a rate-limit or error page; try again later.', 'challenge');
  }
  if (run.state === 'timeout') {
    throw new XSessionError('The X session search page did not render results in time.', 'timeout');
  }
  if (run.state === 'none') return [];
  const videos = xVideosFromCards(run.cards, boundedLimit);
  if (videos.length === 0) {
    throw new XSessionError('The X session search returned no video posts.', 'none');
  }
  return videos;
}
