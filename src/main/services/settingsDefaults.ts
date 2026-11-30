import type { DownloadQualityPreferences, TranscriptNetworkSettings, TranscriptSettings, UpdateSettings, XSessionSettings } from '../../shared/types.js';

export const defaultUpdateSettings: UpdateSettings = {
  autoUpdate: true,
  checkInterval: 86400000,
  notifyOnUpdateReady: true,
};

export const defaultQualityPreferences: DownloadQualityPreferences = {
  video: '1080p',
  audio: '320kbps',
};

export const defaultTranscriptSettings: TranscriptSettings = {
  language: 'en',
  includeTimestamps: true,
  includeMetadata: true,
  paragraphGapSeconds: 3,
  saveMarkdownFile: true,
  copyMarkdownToClipboard: false,
  network: null,
};

export const defaultTranscriptNetworkSettings: TranscriptNetworkSettings = {
  cookiesPath: null,
  cookiesFromBrowser: null,
  proxy: null,
  impersonate: null,
};

export const getUpdateSettingsDefaults = (): UpdateSettings => ({
  ...defaultUpdateSettings,
});

export const getDownloadSettingsDefaults = () => ({
  downloadsDirectory: null as string | null,
  qualityPreferences: { ...defaultQualityPreferences },
  formatOverrides: {
    videoFormatId: null as string | null,
    audioFormatId: null as string | null,
  },
  notifyPerItemInBatch: false,
});

export const getTranscriptSettingsDefaults = (): TranscriptSettings => ({
  ...defaultTranscriptSettings,
});

export const isQualityPreferences = (value: unknown): value is DownloadQualityPreferences => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.video === 'string' &&
    typeof candidate.audio === 'string'
  );
};

export const isUpdateSettings = (value: unknown): value is UpdateSettings => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.autoUpdate === 'boolean' &&
    typeof candidate.checkInterval === 'number' &&
    Number.isInteger(candidate.checkInterval) &&
    candidate.checkInterval > 0 &&
    typeof candidate.notifyOnUpdateReady === 'boolean'
  );
};

export const defaultXSessionSettings: XSessionSettings = {
  cookiesPath: null,
  useForSearch: false,
  useForDownload: false,
};

export const getXSessionSettingsDefaults = (): XSessionSettings => ({ ...defaultXSessionSettings });

export const isXSessionSettings = (value: unknown): value is XSessionSettings => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.cookiesPath === null || typeof candidate.cookiesPath === 'string') &&
    typeof candidate.useForSearch === 'boolean' &&
    typeof candidate.useForDownload === 'boolean'
  );
};

export const isTranscriptNetworkSettings = (value: unknown): value is TranscriptNetworkSettings => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.cookiesPath === null || typeof candidate.cookiesPath === 'string') &&
    (candidate.cookiesFromBrowser === null || typeof candidate.cookiesFromBrowser === 'string') &&
    (candidate.proxy === null || typeof candidate.proxy === 'string') &&
    (candidate.impersonate === null || typeof candidate.impersonate === 'string')
  );
};

export const isTranscriptSettings = (value: unknown): value is TranscriptSettings => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.language === null || typeof candidate.language === 'string') &&
    typeof candidate.includeTimestamps === 'boolean' &&
    typeof candidate.includeMetadata === 'boolean' &&
    typeof candidate.paragraphGapSeconds === 'number' &&
    Number.isFinite(candidate.paragraphGapSeconds) &&
    candidate.paragraphGapSeconds >= 0 &&
    typeof candidate.saveMarkdownFile === 'boolean' &&
    typeof candidate.copyMarkdownToClipboard === 'boolean' &&
    (candidate.network === undefined || candidate.network === null || isTranscriptNetworkSettings(candidate.network))
  );
};
