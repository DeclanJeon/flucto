/**
 * `flucto-media://` lets the sandboxed renderer play one local video without opening `file://`
 * to it. The main process hands out an opaque token for the video the user opened or picked,
 * and the handler serves that single path — every other URL is a 404.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { net, protocol } from 'electron';

export const MEDIA_SCHEME = 'flucto-media';
const MEDIA_HOST = 'video';
const TOKEN_PATTERN = /^[0-9a-f]{32}$/;

/** `registerSchemesAsPrivileged` input; the scheme needs `stream` so <video> can seek with Range. */
export const MEDIA_SCHEME_PRIVILEGES = {
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
} as const;

export interface MediaTokenRegistry {
  /** Issues `flucto-media://video/<token>` for one file and revokes every earlier token. */
  issue(filePath: string): string;
  revokeAll(): void;
  /** The file path behind an exact, still-valid token URL, else null. */
  resolve(url: string): string | null;
}

export const createMediaTokenRegistry = (): MediaTokenRegistry => {
  let tokens = new Map<string, string>();
  return {
    issue(filePath: string): string {
      tokens = new Map();
      const token = randomBytes(16).toString('hex');
      tokens.set(token, filePath);
      return `${MEDIA_SCHEME}://${MEDIA_HOST}/${token}`;
    },
    revokeAll(): void {
      tokens = new Map();
    },
    resolve(url: string): string | null {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return null;
      }
      if (parsed.protocol !== `${MEDIA_SCHEME}:` || parsed.host !== MEDIA_HOST) return null;
      if (parsed.search !== '' || parsed.hash !== '' || parsed.username !== '' || parsed.password !== '') return null;
      const token = parsed.pathname.slice(1);
      if (!TOKEN_PATTERN.test(token)) return null;
      return tokens.get(token) ?? null;
    },
  };
};

/** The registry the viewer IPC issues from and the installed protocol handler serves. */
export const timelineMediaTokens = createMediaTokenRegistry();

export interface MediaFetchPlan {
  fileUrl: string;
  headers: Headers;
}

type StatFile = (filePath: string) => { isFile(): boolean } | null;

const statFileOrNull: StatFile = (filePath) => {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
};

/**
 * Decides what a `flucto-media://` request may read: the token has to be live and the file has
 * to still be a regular file at request time. Range and the other request headers go through.
 */
export const planMediaFetch = (
  request: { url: string; headers: Headers },
  registry: Pick<MediaTokenRegistry, 'resolve'>,
  statFile: StatFile,
): MediaFetchPlan | null => {
  const filePath = registry.resolve(request.url);
  if (filePath === null) return null;
  if (statFile(filePath)?.isFile() !== true) return null;
  return { fileUrl: pathToFileURL(filePath).toString(), headers: request.headers };
};

/** Must run at module load, before `app.ready`. */
export const registerMediaScheme = (): void => {
  protocol.registerSchemesAsPrivileged([{ ...MEDIA_SCHEME_PRIVILEGES, privileges: { ...MEDIA_SCHEME_PRIVILEGES.privileges } }]);
};

/** Must run after `app.ready`. */
export const installMediaProtocol = (): void => {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const plan = planMediaFetch(request, timelineMediaTokens, statFileOrNull);
    if (!plan) return new Response(null, { status: 404 });
    return net.fetch(plan.fileUrl, { headers: plan.headers });
  });
};
