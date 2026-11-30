import Store from 'electron-store';
import type { DownloadQualityPreferences, TranscriptSettings, UpdateSettings, XSessionSettings } from '../shared/types.js';
import {
  getDownloadSettingsDefaults,
  getTranscriptSettingsDefaults,
  getUpdateSettingsDefaults,
  getXSessionSettingsDefaults,
  isQualityPreferences,
  isTranscriptSettings,
  isUpdateSettings,
  isXSessionSettings,
} from './services/settingsDefaults.js';

export {
  getDownloadSettingsDefaults,
  getTranscriptSettingsDefaults,
  getUpdateSettingsDefaults,
  getXSessionSettingsDefaults,
  isTranscriptSettings,
  isUpdateSettings,
  isXSessionSettings,
};

type FluctoSettingsStore = {
  updateSettings: UpdateSettings;
  lastAppUpdateCheckAt: number;
  /** safeStorage-encrypted GitHub token (or `plain:`-prefixed fallback) used to star the repo. */
  githubTokenCipher: string;
  codexVision: { modelID: string; binaryPath: string };
  /** Legacy keys are typed only so they can be removed during migration. */
  openCodeVision?: { providerID: string; modelID: string; variant: 'low' | 'medium' | 'high' };
  openCodeApiKeyCipher?: string;
  openCodeApiKeyProvider?: string;
  downloadSettings: {
    downloadsDirectory: string | null;
    qualityPreferences: DownloadQualityPreferences;
    formatOverrides: {
      videoFormatId: string | null;
      audioFormatId: string | null;
    };
    notifyPerItemInBatch: boolean;
  };
  transcriptSettings: TranscriptSettings;
  xSession: XSessionSettings;
  /** safeStorage-encrypted X API v2 bearer token (never stored in plaintext). */
  xApiTokenCipher?: string;
}

export const settingsStore = new Store<FluctoSettingsStore>({
  name: 'flucto-settings',
  defaults: {
    updateSettings: getUpdateSettingsDefaults(),
    lastAppUpdateCheckAt: 0,
    githubTokenCipher: '',
    codexVision: { modelID: '', binaryPath: '' },
    downloadSettings: getDownloadSettingsDefaults(),
    transcriptSettings: getTranscriptSettingsDefaults(),
    xSession: getXSessionSettingsDefaults(),
    xApiTokenCipher: '',
  },
});

// Remove credentials/settings from the retired OpenCode vision integration.
settingsStore.delete('openCodeVision');
settingsStore.delete('openCodeApiKeyCipher');
settingsStore.delete('openCodeApiKeyProvider');

const isLegacyUpdateSettings = (value: unknown): value is {
  autoUpdate: boolean;
  checkInterval: number;
  notifyOnStart: boolean;
} => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.autoUpdate === 'boolean' &&
    typeof candidate.checkInterval === 'number' &&
    Number.isInteger(candidate.checkInterval) &&
    candidate.checkInterval > 0 &&
    typeof candidate.notifyOnStart === 'boolean'
  );
};

export const getStoredUpdateSettings = (): UpdateSettings => {
  const stored: unknown = settingsStore.get('updateSettings');
  if (isUpdateSettings(stored)) {
    return {
      ...stored,
    };
  }

  if (isLegacyUpdateSettings(stored)) {
    const migrated: UpdateSettings = {
      autoUpdate: stored.autoUpdate,
      checkInterval: stored.checkInterval,
      notifyOnUpdateReady: stored.notifyOnStart,
    };
    settingsStore.set('updateSettings', migrated);
    return migrated;
  }

  const defaults = getUpdateSettingsDefaults();
  settingsStore.set('updateSettings', defaults);
  return defaults;
};

export const shouldRunAutoUpdateCheck = (): boolean => {
  const settings = getStoredUpdateSettings();
  if (!settings.autoUpdate) {
    return false;
  }

  const lastCheckAt = settingsStore.get('lastAppUpdateCheckAt') || 0;
  const elapsed = Date.now() - lastCheckAt;
  return elapsed >= settings.checkInterval;
};

export const markAutoUpdateCheckNow = (): void => {
  settingsStore.set('lastAppUpdateCheckAt', Date.now());
};


const isDownloadSettings = (value: unknown): value is { downloadsDirectory: string | null; qualityPreferences: DownloadQualityPreferences } => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.downloadsDirectory === null || typeof candidate.downloadsDirectory === 'string') &&
    typeof candidate.qualityPreferences === 'object' &&
    isQualityPreferences(candidate.qualityPreferences) &&
    typeof candidate.formatOverrides === 'object' &&
    candidate.formatOverrides !== null &&
    (candidate.formatOverrides as Record<string, unknown>).videoFormatId !== undefined &&
    (candidate.formatOverrides as Record<string, unknown>).audioFormatId !== undefined &&
    (((candidate.formatOverrides as Record<string, unknown>).videoFormatId === null) || typeof (candidate.formatOverrides as Record<string, unknown>).videoFormatId === 'string') &&
    (((candidate.formatOverrides as Record<string, unknown>).audioFormatId === null) || typeof (candidate.formatOverrides as Record<string, unknown>).audioFormatId === 'string') &&
    typeof candidate.notifyPerItemInBatch === 'boolean'
  );
};

export const getStoredDownloadSettings = (): {
  downloadsDirectory: string | null;
  qualityPreferences: DownloadQualityPreferences;
  formatOverrides: {
    videoFormatId: string | null;
    audioFormatId: string | null;
  };
  notifyPerItemInBatch: boolean;
} => {
  const stored = settingsStore.get('downloadSettings');
  if (isDownloadSettings(stored)) {
    return stored;
  }
  const defaults = getDownloadSettingsDefaults();
  settingsStore.set('downloadSettings', defaults);
  return defaults;
};


export const getStoredTranscriptSettings = (): TranscriptSettings => {
  const stored: unknown = settingsStore.get('transcriptSettings');
  if (isTranscriptSettings(stored)) {
    return { ...getTranscriptSettingsDefaults(), ...stored };
  }
  const defaults = getTranscriptSettingsDefaults();
  settingsStore.set('transcriptSettings', defaults);
  return defaults;
};

export const getStoredXSession = (): XSessionSettings => {
  const stored: unknown = settingsStore.get('xSession');
  if (isXSessionSettings(stored)) {
    return { ...getXSessionSettingsDefaults(), ...stored };
  }
  const defaults = getXSessionSettingsDefaults();
  settingsStore.set('xSession', defaults);
  return defaults;
};

export const setStoredXSession = (settings: XSessionSettings): void => {
  settingsStore.set('xSession', settings);
};
