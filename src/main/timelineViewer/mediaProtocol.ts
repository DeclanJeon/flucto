/**
 * `flucto-media://` lets the sandboxed renderer play one local video without opening `file://`
 * to it. The main process hands out an opaque token for the video the user opened or picked,
 * and the handler serves that single path — every other URL is a 404.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';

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

/** The viewer only ever serves these; `isUsableVideoPath` rejects every other extension first. */
const CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.m4v': 'video/x-m4v',
  '.avi': 'video/x-msvideo',
};

export type MediaResponsePlan =
  | { kind: 'not-found' }
  | { kind: 'unsatisfiable'; status: 416; headers: Record<string, string> }
  | { kind: 'body'; status: 200 | 206; filePath: string; start: number; end: number; headers: Record<string, string> };

type StatFile = (filePath: string) => { isFile(): boolean; size: number } | null;

const statFileOrNull: StatFile = (filePath) => {
  try {
    return fs.statSync(filePath);
  } catch {
    return null;
  }
};

/** One `bytes=a-b` / `bytes=a-` / `bytes=-n` range; anything else (including multi-range) is rejected. */
const parseByteRange = (value: string | null, size: number): { start: number; end: number } | 'none' | 'reject' => {
  if (value === null) return 'none';
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match) return 'reject';
  const [, startText, endText] = match;
  if (startText === '') {
    const suffixLength = Number(endText);
    if (endText === '' || suffixLength === 0 || size === 0) return 'reject';
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  const start = Number(startText);
  if (start >= size) return 'reject';
  const end = endText === '' ? size - 1 : Math.min(Number(endText), size - 1);
  return end < start ? 'reject' : { start, end };
};

/**
 * Decides what a `flucto-media://` request may read: the token has to be live and the file has
 * to still be a regular file at request time. `<video>` seeking needs real Range answers, which
 * `net.fetch` does not give for a `file:` URL, so the byte range is resolved here instead.
 */
export const planMediaResponse = (
  request: Pick<MediaRequest, 'url' | 'headers'>,
  registry: Pick<MediaTokenRegistry, 'resolve'>,
  statFile: StatFile,
): MediaResponsePlan => {
  const filePath = registry.resolve(request.url);
  if (filePath === null) return { kind: 'not-found' };
  const stat = statFile(filePath);
  if (stat?.isFile() !== true) return { kind: 'not-found' };
  const { size } = stat;
  const contentType = CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  const range = parseByteRange(request.headers.get('Range'), size);
  if (range === 'reject') {
    return { kind: 'unsatisfiable', status: 416, headers: { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' } };
  }
  if (range === 'none') {
    return {
      kind: 'body',
      status: 200,
      filePath,
      start: 0,
      end: size - 1,
      headers: { 'Content-Type': contentType, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' },
    };
  }
  return {
    kind: 'body',
    status: 206,
    filePath,
    start: range.start,
    end: range.end,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(range.end - range.start + 1),
      'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      'Accept-Ranges': 'bytes',
    },
  };
};

export interface MediaRequest {
  url: string;
  method?: string;
  headers: Headers;
}

export interface MediaResponseDeps {
  statFile: StatFile;
  createReadStream: (filePath: string, options: { start: number; end: number }) => Readable;
}

const defaultMediaResponseDeps: MediaResponseDeps = { statFile: statFileOrNull, createReadStream: fs.createReadStream };

/** The whole `protocol.handle` answer for one `flucto-media://` request, so tests can drive it without Electron. */
export const respondToMediaRequest = (
  request: MediaRequest,
  registry: Pick<MediaTokenRegistry, 'resolve'>,
  deps: MediaResponseDeps = defaultMediaResponseDeps,
): Response => {
  const plan = planMediaResponse(request, registry, deps.statFile);
  if (plan.kind === 'not-found') return new Response(null, { status: 404 });
  if (plan.kind === 'unsatisfiable') return new Response(null, { status: plan.status, headers: plan.headers });
  if (request.method === 'HEAD' || plan.end < plan.start) return new Response(null, { status: plan.status, headers: plan.headers });
  const body = Readable.toWeb(deps.createReadStream(plan.filePath, { start: plan.start, end: plan.end })) as ReadableStream<Uint8Array>;
  return new Response(body, { status: plan.status, headers: plan.headers });
};

/** Must run at module load, before `app.ready`. */
export const registerMediaScheme = (): void => {
  protocol.registerSchemesAsPrivileged([{ ...MEDIA_SCHEME_PRIVILEGES, privileges: { ...MEDIA_SCHEME_PRIVILEGES.privileges } }]);
};

/** Must run after `app.ready`. */
export const installMediaProtocol = (): void => {
  protocol.handle(MEDIA_SCHEME, (request) => respondToMediaRequest(request, timelineMediaTokens));
};
