import path from 'path';
import fs from 'fs/promises';
import { randomUUID } from 'crypto';
import type { DownloadProgress, DownloadQualityPreferences, DownloadResponse, MediaDownloadFormat, SingleDownloadRequest } from '../../shared/types.js';
import { execa } from '../spawn.js';
import { getCommonYtDlpArgs, getRefererForUrl } from '../media/ytDlp.js';
import { createPlatformRegistry } from '../platforms/index.js';
import type { BinaryResolver } from './binaryResolver.js';
import { defaultQualityPreferences } from './settingsDefaults.js';
import { getCaptionNetworkArgs, type CaptionNetworkOptions } from '../net/captionNetwork.js';
import { assertSafeHttpUrl, fetchWithSafeRedirects, hostMatches, type DnsLookupFn } from '../security/urlGuard.js';
import { applyXApiMode, classifyXFailure, getXAttempt, isTerminalXFailure, isXUrl, xFailureHint, type XApiMode } from '../platforms/xStrategy.js';
import { downloadFailureHint, isTransientDownloadFailure } from '../platforms/downloadFailures.js';

const registry = createPlatformRegistry();

export interface MediaDownloadOptions {
  url: string;
  format: MediaDownloadFormat;
  outputDir: string;
  quality?: DownloadQualityPreferences;
  formatOverrides?: { videoFormatId: string | null; audioFormatId: string | null };
  requestId?: string;
  title?: string;
  forceOverwrite?: boolean;
  network?: CaptionNetworkOptions;
  /** X only: select specific videos from a multi-video post (1-based). */
  xPlaylistItems?: number[];
  signal?: AbortSignal;
}

export interface MediaDownloadDeps {
  binaries: BinaryResolver;
  onProgress?: (progress: DownloadProgress) => void;
  sleep?: (ms: number) => Promise<void>;
}

export interface MediaDownloadResult extends DownloadResponse {
  requestId: string;
  title: string;
  url: string;
  format: MediaDownloadFormat;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const isInstagramUrl = (url: string): boolean => hostMatches(url, ['instagram.com']);

export const getVideoFormatSelector = (preset: DownloadQualityPreferences['video']): string => {
  const constrainedSelector = (height: number): string => {
    return `bestvideo[ext=mp4][height<=${height}]+bestaudio[ext=m4a]/bestvideo[ext=mp4][height<=${height}]+bestaudio/best[ext=mp4][height<=${height}][acodec!=none]/bestvideo[ext=mp4]+bestaudio/best[ext=mp4][acodec!=none]/bestvideo+bestaudio/best`;
  };

  switch (preset) {
    case '4k':
      return constrainedSelector(2160);
    case '1440p':
      return constrainedSelector(1440);
    case '1080p':
      return constrainedSelector(1080);
    case '720p':
      return constrainedSelector(720);
    case '480p':
      return constrainedSelector(480);
    case '360p':
      return constrainedSelector(360);
    case 'worst':
      return 'worstvideo[ext=mp4]+worstaudio[ext=m4a]/worstvideo[ext=mp4]+worstaudio/worst[ext=mp4][acodec!=none]/worstvideo+worstaudio/worst';
    default:
      return constrainedSelector(1080);
  }
};

export const getAudioQualityValue = (preset: DownloadQualityPreferences['audio']): string => {
  switch (preset) {
    case '320kbps':
      return '320K';
    case '256kbps':
      return '256K';
    case '192kbps':
      return '192K';
    case '128kbps':
      return '128K';
    case '64kbps':
    case 'worst':
      return '64K';
    default:
      return '320K';
  }
};

export const getOverrideVideoFormatSelector = (formatId: string): string => {
  return `${formatId}+bestaudio[ext=m4a]/${formatId}+bestaudio/${formatId}/best[ext=mp4][acodec!=none]/best`;
};

export const getResolvedVideoFormatSelector = (
  url: string,
  preset: DownloadQualityPreferences['video'],
  overrideFormatId?: string | null,
): string => {
  const adapter = registry.resolve(url);
  if (isInstagramUrl(url) || (adapter && (adapter.getStrategy(url) === 'custom-api' || adapter.getStrategy(url) === 'browser'))) {
    return 'best[ext=mp4]/best';
  }

  return overrideFormatId
    ? getOverrideVideoFormatSelector(overrideFormatId)
    : getVideoFormatSelector(preset);
};

export const parseDownloadProgress = (output: string): Pick<DownloadProgress, 'progress' | 'speed' | 'eta'> | null => {
  const progressMatch = output.match(/(\d+\.?\d*)%.*?(\d+\.?\d*\w+\/s).*?ETA\s+(\d+:\d+)/);
  if (!progressMatch) return null;
  return {
    progress: parseFloat(progressMatch[1]),
    speed: progressMatch[2],
    eta: progressMatch[3],
  };
};

export const parseFinalFilePath = (output: string): string | null => {
  let finalPath: string | null = null;
  for (const match of output.matchAll(/^__FLUCTO_FINAL__(".*")\r?$/gm)) {
    try {
      const value: unknown = JSON.parse(match[1]);
      if (typeof value === 'string' && value) finalPath = value;
    } catch {
      // A streaming chunk may end before the JSON path is complete.
    }
  }
  return finalPath;
};

export const buildDownloadArgs = (options: MediaDownloadOptions, binaries: BinaryResolver, extraArgs: string[] = [], xApi: XApiMode = 'graphql'): string[] => {
  const safeUrl = assertSafeHttpUrl(options.url, 'Download URL');
  const quality = options.quality ?? defaultQualityPreferences;
  const outputTemplate = path.join(options.outputDir, '%(title)s.%(ext)s');
  const adapter = registry.resolve(safeUrl);
  const referer = adapter?.getReferer?.(safeUrl) ?? getRefererForUrl(safeUrl) ?? '';
  const platformArgs = adapter?.getYtDlpArgs?.(safeUrl) ?? getCommonYtDlpArgs(safeUrl);
  const args = [
    '--output', outputTemplate,
    '--encoding', 'utf-8',
    '--no-warnings',
    '--newline',
    '--print', 'after_move:__FLUCTO_FINAL__%(filepath)j',
    '--no-simulate',
    '--no-quiet',
    '--progress',
    options.forceOverwrite === false ? '--no-overwrites' : '--force-overwrites',
    ...(referer ? ['--add-header', `referer:${referer}`] : []),
    '--ffmpeg-location', path.dirname(binaries.ffmpegPath),
    ...(isXUrl(safeUrl) && options.xPlaylistItems?.length
      ? ['--playlist-items', options.xPlaylistItems.join(',')]
      : ['--no-playlist']),
    ...(isXUrl(safeUrl) ? applyXApiMode(platformArgs, xApi) : platformArgs),
    ...getCaptionNetworkArgs(options.network),
  ];

  if (options.format === 'mp3') {
    const resolvedAudioOverrideId = isInstagramUrl(safeUrl) ? null : options.formatOverrides?.audioFormatId;
    if (resolvedAudioOverrideId) {
      args.push('--format', resolvedAudioOverrideId);
    }
    args.push(
      '--extract-audio',
      '--audio-format', 'mp3',
      '--audio-quality', getAudioQualityValue(quality.audio),
    );
  } else {
    args.push(
      '--format',
      getResolvedVideoFormatSelector(safeUrl, quality.video, options.formatOverrides?.videoFormatId),
      '--merge-output-format',
      'mp4',
    );
  }

  if (extraArgs.length > 0) {
    args.push(...extraArgs);
  }
  args.push('--', safeUrl);
  return args;
};

export const runMediaDownload = async (
  options: MediaDownloadOptions,
  deps: MediaDownloadDeps,
): Promise<MediaDownloadResult> => {
  const requestId = options.requestId || randomUUID();
  const title = options.title || 'Downloading...';
  const sleep = deps.sleep ?? defaultSleep;
  let finalFilePath: string | undefined;

  let safeUrl: string;
  try {
    safeUrl = assertSafeHttpUrl(options.url, 'Download URL');
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    deps.onProgress?.({ requestId, url: options.url, status: 'error', progress: 0, error: message, title });
    return { success: false, message, requestId, title, url: options.url, format: options.format };
  }

  const isCancelledError = (error: unknown): boolean =>
    Boolean(options.signal?.aborted || (error && typeof error === 'object' && 'cancelled' in error && (error as { cancelled?: unknown }).cancelled === true));

  if (options.signal?.aborted) {
    deps.onProgress?.({ requestId, url: safeUrl, status: 'cancelled', progress: 0, error: 'Download cancelled.', title });
    return { success: false, cancelled: true, message: 'Download cancelled.', requestId, title, url: safeUrl, format: options.format };
  }

  // Check if a custom adapter handles this URL (e.g. Threads)
  const adapter = registry.resolve(safeUrl);
  if (adapter) {
    const strategy = adapter.getStrategy(safeUrl);
    if ((strategy === 'custom-api' || strategy === 'browser') && adapter.download) {
      const result = await adapter.download(
        { url: safeUrl, outputDir: options.outputDir, format: options.format, requestId, title: options.title, signal: options.signal },
        deps.onProgress,
      );
      if (options.signal?.aborted) {
        deps.onProgress?.({ requestId, url: safeUrl, status: 'cancelled', progress: 0, error: 'Download cancelled.', title });
        return { success: false, cancelled: true, message: 'Download cancelled.', requestId, title, url: safeUrl, format: options.format };
      }
      return { ...result, requestId, title, url: safeUrl, format: options.format };
    }
  }

  const tryDownload = async (attempt = 0): Promise<void> => {
    if (options.signal?.aborted) {
      throw Object.assign(new Error('Download cancelled.'), { cancelled: true });
    }
    const hasXSession = isXUrl(options.url)
      && Boolean(options.network?.cookiesPath || options.network?.cookiesFromBrowser);
    const xAttempt = isXUrl(options.url) ? getXAttempt(attempt, hasXSession) : null;
    const args = buildDownloadArgs(options, deps.binaries, [], xAttempt?.api ?? 'graphql');

    deps.onProgress?.({
      requestId,
      url: options.url,
      status: 'downloading',
      progress: 0,
      title,
    });

    try {
      const subprocess = execa(deps.binaries.ytDlpPath, args, { signal: options.signal });
      subprocess.stdout?.on('data', (data) => {
        const output = data.toString();
        const progress = parseDownloadProgress(output);
        if (progress) {
          deps.onProgress?.({
            requestId,
            url: options.url,
            status: 'downloading',
            title,
            ...progress,
          });
        }
      });
      const result = await subprocess;
      finalFilePath = parseFinalFilePath(result.stdout) ?? undefined;
    } catch (error: unknown) {
      if (isCancelledError(error)) {
        throw Object.assign(new Error('Download cancelled.'), { cancelled: true });
      }
      const message = error instanceof Error ? error.message : String(error);
      const reason = isXUrl(options.url) ? classifyXFailure(message) : null;
      const hasXSession = isXUrl(options.url)
        && Boolean(options.network?.cookiesPath || options.network?.cookiesFromBrowser);
      const nextAttempt = isXUrl(options.url) ? getXAttempt(attempt + 1, hasXSession) : null;
      if (nextAttempt && !isTerminalXFailure(reason)) {
        await sleep(1000 * (attempt + 1));
        if (options.signal?.aborted) {
          throw Object.assign(new Error('Download cancelled.'), { cancelled: true });
        }
        return tryDownload(attempt + 1);
      }
      // Non-X platforms get one retry for transient network/5xx/player hiccups.
      if (!isXUrl(options.url) && attempt === 0 && isTransientDownloadFailure(message)) {
        await sleep(1500);
        if (options.signal?.aborted) {
          throw Object.assign(new Error('Download cancelled.'), { cancelled: true });
        }
        return tryDownload(attempt + 1);
      }
      const hint = xFailureHint(reason) ?? downloadFailureHint(options.url, message);
      throw hint ? new Error(`${message}\n${hint}`) : error;
    }
  };

  try {
    await tryDownload();
    if (!finalFilePath) throw new Error('yt-dlp completed without reporting the final output file.');
    const filePath = finalFilePath;
    deps.onProgress?.({
      requestId,
      url: options.url,
      status: 'completed',
      progress: 100,
      filePath,
      title,
    });
    return {
      success: true,
      message: 'Download Complete!',
      filePath,
      requestId,
      title,
      url: options.url,
      format: options.format,
    };
  } catch (error: unknown) {
    if (isCancelledError(error)) {
      deps.onProgress?.({
        requestId,
        url: safeUrl,
        status: 'cancelled',
        progress: 0,
        error: 'Download cancelled.',
        title,
      });
      return {
        success: false,
        cancelled: true,
        message: 'Download cancelled.',
        requestId,
        title,
        url: safeUrl,
        format: options.format,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    deps.onProgress?.({
      requestId,
      url: options.url,
      status: 'error',
      progress: 0,
      error: message,
      title,
    });
    return {
      success: false,
      message,
      requestId,
      title,
      url: options.url,
      format: options.format,
    };
  }
};

export const singleDownloadRequestToOptions = (
  request: SingleDownloadRequest,
  outputDir: string,
): MediaDownloadOptions => ({
  url: request.url,
  format: request.format,
  outputDir,
  quality: request.quality,
  formatOverrides: request.formatOverrides,
  requestId: request.requestId,
  title: request.title,
});


export interface ImageDownloadItem { url: string; filePath: string }
export interface ImageDownloadBatchResult { succeeded: ImageDownloadItem[]; failed: Array<{ url: string; message: string }> }

const unsafeImageStemChars = '\\\\/:*?"<>|';
const safeImageStem = (value: string): string => {
  const stem = Array.from(value.normalize('NFKC'))
    .map((char) => (char >= ' ' && !unsafeImageStemChars.includes(char) ? char : '_'))
    .join('')
    .replace(/ {2,}/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  return stem.slice(0, 100) || 'image';
};

const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

export interface ImageDownloadDeps {
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
  maxBytes?: number;
  timeoutMs?: number;
}

const imageExtension = (url: string, contentType: string | null): string => {
  const fromType = contentType?.toLowerCase().match(/^image\/([a-z0-9.+-]+)/)?.[1];
  if (fromType === 'svg+xml' || fromType === 'svg') {
    throw new Error('SVG images are unsupported for security reasons.');
  }
  const typeExtension = fromType === 'jpeg' ? 'jpg' : fromType;
  if (typeExtension && ['jpg', 'png', 'webp', 'gif', 'avif', 'bmp', 'tiff'].includes(typeExtension)) return typeExtension;
  try {
    const ext = path.extname(new URL(url).pathname).slice(1).toLowerCase();
    if (ext === 'svg') throw new Error('SVG images are unsupported for security reasons.');
    return ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'tiff'].includes(ext) ? (ext === 'jpeg' ? 'jpg' : ext) : 'jpg';
  } catch (error) {
    if (error instanceof Error && /svg/i.test(error.message)) throw error;
    return 'jpg';
  }
};

const readBoundedBytes = async (response: Response, maxBytes: number): Promise<Buffer> => {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`Image exceeds size limit (${maxBytes} bytes).`);
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`Image exceeds size limit (${maxBytes} bytes).`);
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Image exceeds size limit (${maxBytes} bytes).`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
};

export const downloadImageUrls = async (
  urls: string[],
  outputDir: string,
  title: string,
  deps: ImageDownloadDeps = {},
): Promise<ImageDownloadBatchResult> => {
  await fs.mkdir(outputDir, { recursive: true });
  const result: ImageDownloadBatchResult = { succeeded: [], failed: [] };
  const stem = safeImageStem(title);
  const maxBytes = deps.maxBytes ?? MAX_IMAGE_BYTES;
  for (const [index, url] of urls.entries()) {
    try {
      const safeUrl = assertSafeHttpUrl(url, 'Image URL');
      const response = await fetchWithSafeRedirects(safeUrl, {
        timeoutMs: deps.timeoutMs ?? 30_000,
        dnsLookup: deps.dnsLookup,
        fetchImpl: deps.fetchImpl,
      });
      if (!response.ok) throw new Error("Image request failed (" + response.status + " " + response.statusText + ").");
      const ext = imageExtension(safeUrl, response.headers.get('content-type'));
      const bytes = await readBoundedBytes(response, maxBytes);
      if (!bytes.length) throw new Error('Image response was empty.');
      const filePath = path.join(outputDir, stem + "-" + String(index + 1).padStart(2, "0") + "." + ext);
      await fs.writeFile(filePath, bytes, { flag: 'w' });
      result.succeeded.push({ url: safeUrl, filePath });
    } catch (error) {
      result.failed.push({ url, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
};
