import { clipboard, dialog } from 'electron';
import path from 'path';
import { config } from '../config.js';
import { appendHistoryEntry } from '../historyStore.js';
import { logger } from '../logger.js';
import { getStoredDownloadSettings, getStoredTranscriptSettings, settingsStore } from '../store.js';
import { getBinaryPath } from '../utils.js';
import type { TranscriptBatchSummary, TranscriptProgress, TranscriptRequest, TranscriptSettings } from '../../shared/types.js';
import { resolveCaptionNetworkOptions, type CaptionNetworkOptions } from '../net/captionNetwork.js';
import {
  convertMultipleTranscriptsToMarkdown,
  convertTranscriptToMarkdown,
  listTranscriptLanguages,
  normalizeTranscriptSettings,
} from '../services/transcriptMarkdown.js';
import { checkAndRefreshBinaries } from '../services/binaryRefresh.js';
import { assertValidTranscriptNetwork, handleTrustedIpc, safeSend } from '../security/ipcGuard.js';
import { TranscriptError, toTranscriptError } from './transcriptError.js';

let pickedCookiesPath: string | null = null;

const TRANSCRIPT_PROGRESS_CHANNEL = 'transcript-progress';
const TRANSCRIPT_BATCH_CONCURRENCY = 2;

const emitTranscriptProgress = (sender: Electron.WebContents, progress: TranscriptProgress): void => {
  safeSend(sender, TRANSCRIPT_PROGRESS_CHANNEL, progress);
};

const getTranscriptOutputDir = (): string => {
  const settings = getStoredDownloadSettings();
  return settings.downloadsDirectory || config.paths.downloads;
};

const getTranscriptBinaries = () => ({
  ytDlpPath: getBinaryPath('yt-dlp'),
  ffmpegPath: getBinaryPath('ffmpeg'),
});

// UI values take precedence; unset fields fall back to FLUCTO_* env vars
// via resolveCaptionNetworkOptions.
const getTranscriptNetwork = (): CaptionNetworkOptions =>
  resolveCaptionNetworkOptions(getStoredTranscriptSettings().network ?? {});

// A rate-limited caption run usually means the effective yt-dlp is stale. Force a
// managed refresh (bypassing the daily throttle) and hand back the fresh path so
// the conversion can retry once.
const refreshTranscriptYtDlp = async (): Promise<string | null> => {
  try {
    const result = await checkAndRefreshBinaries({ force: true });
    if (!result.refreshed) return null;
    const path = getBinaryPath('yt-dlp');
    logger.info('yt-dlp refreshed after rate-limited caption extraction', { path });
    return path;
  } catch (error: unknown) {
    logger.warn('yt-dlp refresh after rate limit failed', { error: String(error) });
    return null;
  }
};

const transcriptConversionDeps = (sender: Electron.WebContents) => ({
  defaults: getStoredTranscriptSettings(),
  binaries: getTranscriptBinaries(),
  outputDir: getTranscriptOutputDir(),
  network: getTranscriptNetwork(),
  onProgress: (progress: TranscriptProgress) => emitTranscriptProgress(sender, progress),
  writeClipboard: (markdown: string) => clipboard.writeText(markdown),
  appendHistory: appendHistoryEntry,
  refreshYtDlp: refreshTranscriptYtDlp,
});

handleTrustedIpc('get-transcript-languages', async (_event, url: string) => {
  try {
    return await listTranscriptLanguages(url, getTranscriptBinaries(), getTranscriptNetwork());
  } catch (error: unknown) {
    const transcriptError = error instanceof TranscriptError ? error : toTranscriptError(error);
    throw new Error(transcriptError.message);
  }
});

handleTrustedIpc('get-transcript-settings', () => {
  return getStoredTranscriptSettings();
});

handleTrustedIpc('set-transcript-settings', (_event, settings: TranscriptSettings) => {
  const current = getStoredTranscriptSettings();
  const allowedCookies = new Set<string>();
  if (pickedCookiesPath) allowedCookies.add(path.resolve(pickedCookiesPath));
  if (current.network?.cookiesPath) allowedCookies.add(path.resolve(current.network.cookiesPath));
  const validatedNetwork = settings?.network === undefined
    ? current.network ?? null
    : assertValidTranscriptNetwork(settings.network, allowedCookies);
  settingsStore.set(
    'transcriptSettings',
    normalizeTranscriptSettings({ ...settings, network: validatedNetwork }, current),
  );
});

handleTrustedIpc('pick-cookies-file', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Select cookies.txt',
    properties: ['openFile'],
    filters: [{ name: 'Cookies file', extensions: ['txt'] }],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  pickedCookiesPath = path.resolve(result.filePaths[0]);
  return pickedCookiesPath;
});

handleTrustedIpc('convert-transcript-to-markdown', async (event, request: TranscriptRequest) => {
  const response = await convertTranscriptToMarkdown(request, transcriptConversionDeps(event.sender));

  if (!response.success) {
    logger.error('Transcript conversion failed', {
      url: request.url,
      code: response.errorCode,
      message: response.message,
    });
  }

  return response;
});

handleTrustedIpc('convert-multiple-transcripts-to-markdown', async (event, requests: TranscriptRequest[]): Promise<TranscriptBatchSummary> => {
  return convertMultipleTranscriptsToMarkdown(
    requests,
    transcriptConversionDeps(event.sender),
    TRANSCRIPT_BATCH_CONCURRENCY,
  );
});
