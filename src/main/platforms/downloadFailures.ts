import { hostMatches } from '../security/urlGuard.js';

// Download failures that are worth one automatic retry, separate from the X
// extractor ladder. Observed live: OK.ru and VK Video intermittently answer
// "No video formats found" and succeed on a second attempt.

const TRANSIENT_FAILURE = /timed out|timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN|Temporary failure|HTTP Error 5\d\d|Incomplete read|Connection reset|Remote end closed/i;

export const isTransientDownloadFailure = (message: string): boolean => TRANSIENT_FAILURE.test(message);

/**
 * User-facing explanation for failures the user cannot fix by re-running the
 * same request. Kept short: it is appended to the raw yt-dlp message.
 */
export const downloadFailureHint = (url: string, message: string): string | null => {
  if (hostMatches(url, ['bilibili.com', 'b23.tv'])) {
    if (/567/.test(message)) {
      return 'Bilibili is throttling this network (HTTP 567). Wait a few minutes and retry, or pass a logged-in cookies.txt.';
    }
    if (/premium|大会员|1080P/i.test(message) && /login|cookie|member/i.test(message)) {
      return 'That Bilibili quality needs a logged-in session; pick a lower quality or pass cookies.txt.';
    }
  }
  if (/Unable to extract player/i.test(message)) {
    return hostMatches(url, ['ok.ru', 'odnoklassniki.ru'])
      ? 'OK.ru did not return a player for this video; it may be region-locked or private.'
      : 'The site did not return a player for this video; it may be region-locked or private.';
  }
  if (/No video formats found/i.test(message)) {
    return hostMatches(url, ['vk.com', 'vk.ru', 'vkvideo.ru'])
      ? 'VK returned no playable formats; the video may be region-locked, private, or need a session.'
      : 'The site returned no playable formats; the video may be region-locked or need a session.';
  }
  if (/Requested format is not available/i.test(message)) {
    return 'No format matched the selected quality; try another quality.';
  }
  return null;
};
