import type { XFailureReason } from '../../shared/types.js';
import { hostMatches } from '../security/urlGuard.js';

// Single source of truth for X/Twitter yt-dlp behavior. yt-dlp's twitter
// extractor documents `api` as one of graphql (default), legacy or syndication;
// `legacy` is deprecated and `video=true` is not an extractor argument at all.
// Search probes, metadata lookups and downloads all go through this module so
// a retry never sends a made-up value.

export const X_HOSTS = ['x.com', 'twitter.com'] as const;

export const isXUrl = (url: string): boolean => hostMatches(url, X_HOSTS);

export type XApiMode = 'graphql' | 'syndication';

const X_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/** Headers shared by download, metadata and transcript paths for X. */
export const getXArgs = (mode: XApiMode = 'graphql'): string[] => [
  '--user-agent',
  X_USER_AGENT,
  '--add-header',
  'Accept-Language: en-US,en;q=0.9',
  '--extractor-args',
  `twitter:api=${mode}`,
];

/**
 * Replaces any existing twitter extractor-args with a single, valid `api` value.
 * Later `--extractor-args` values for the same key are easy to get wrong, so the
 * attempt ladder rewrites them explicitly instead of appending a duplicate.
 */
export const applyXApiMode = (args: string[], mode: XApiMode): string[] => {
  const rewritten: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const next = args[index + 1];
    if (arg === '--extractor-args' && typeof next === 'string' && next.includes('twitter:')) {
      const kept = next
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part && !part.startsWith('twitter:api=') && part !== 'twitter:video=true');
      if (kept.length > 0) rewritten.push('--extractor-args', kept.join(';'));
      index += 1;
      continue;
    }
    rewritten.push(arg);
  }
  rewritten.push('--extractor-args', `twitter:api=${mode}`);
  return rewritten;
};

export interface XAttempt {
  api: XApiMode;
  /** True only when a user-provided session is available for this attempt. */
  useSession: boolean;
}

/**
 * Attempt ladder for one X media request.
 * 0: graphql (default), anonymous
 * 1: syndication, anonymous (covers a broken graphql path)
 * 2: graphql with the user's session, only when a session exists
 * Returns null when there is nothing left to try.
 */
export const getXAttempt = (attempt: number, hasSession = false): XAttempt | null => {
  if (attempt === 0) return { api: 'graphql', useSession: false };
  if (attempt === 1) return { api: 'syndication', useSession: false };
  if (attempt === 2 && hasSession) return { api: 'graphql', useSession: true };
  return null;
};

/** Failures where another extractor/session attempt cannot help. */
const TERMINAL_FAILURES: ReadonlySet<XFailureReason> = new Set<XFailureReason>([
  'deleted',
  'no-video',
  'protected-account',
]);

export const isTerminalXFailure = (reason: XFailureReason | null): boolean =>
  reason !== null && TERMINAL_FAILURES.has(reason);

const FAILURE_PATTERNS: ReadonlyArray<readonly [XFailureReason, RegExp]> = [
  ['no-video', /no video could be found|there is no video|no video in this/i],
  ['protected-account', /protected (?:account|tweet|post)|private account|not authorized to view/i],
  ['sensitive-media', /sensitive|nsfw|age[- ]restricted|age assurance|adult content/i],
  ['login-wall', /authentication|authenticate|log ?in|sign ?in|guest token|consent|requires? (?:a )?login/i],
  ['rate-limited', /rate.?limit|too many requests|\b429\b/i],
  ['deleted', /deleted|no longer (?:exists|available)|not found|\b404\b/i],
  ['geo-blocked', /not available in your (?:country|region)|geo.?block|region[- ]locked/i],
  ['index-blocked', /public video indexes could not serve|could not serve .* results|results served but none scoped/i],
];

export const classifyXFailure = (message: string): XFailureReason | null => {
  for (const [reason, pattern] of FAILURE_PATTERNS) {
    if (pattern.test(message)) return reason;
  }
  return null;
};

const FAILURE_HINTS: Record<XFailureReason, string> = {
  'no-video': 'This post has no downloadable video (it may be an image or text post).',
  'protected-account': "Only the account's followers can view this post, so it cannot be downloaded.",
  'sensitive-media': 'This post is marked sensitive; a logged-in X session with media settings may be required.',
  'login-wall': 'X may require a logged-in session for this post.',
  'rate-limited': 'X is rate limiting requests. Wait a few minutes and try again.',
  deleted: 'The post is deleted or no longer public.',
  'geo-blocked': 'This post is not available from your region.',
  'index-blocked': 'The public video index could not serve X posts for this query, and X keyword search needs a login. Try another query or paste a post URL directly.',
  'chrome-missing': 'Indexed X search needs locally installed Google Chrome, or set FLUCTO_CHROME_PATH.',
};

export const xFailureHint = (reason: XFailureReason | null): string | null =>
  reason ? FAILURE_HINTS[reason] : null;
