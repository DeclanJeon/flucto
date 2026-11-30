import type { PlatformAdapter } from './types.js';
import { createYtDlpAdapter } from './yt-dlp-adapter.js';
import { getXArgs } from './xStrategy.js';

// X/Twitter is a yt-dlp platform. Extractor arguments live in xStrategy.ts so
// preview, metadata and download retries all send a valid `twitter:api` value.
export function createTwitterAdapter(): PlatformAdapter {
  return createYtDlpAdapter({
    id: 'twitter',
    name: 'Twitter/X',
    priority: 10,
    urlPatterns: ['x.com', 'twitter.com'],
    referer: 'https://x.com/',
    extraArgs: getXArgs('graphql'),
  });
}
