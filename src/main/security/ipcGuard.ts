import { app, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import type {
  AudioQualityPreset,
  DownloadSettings,
  TranscriptNetworkSettings,
  VideoQualityPreset,
} from '../../shared/types.js';
import { assertSafeHttpUrl } from './urlGuard.js';

const VIDEO_QUALITY_PRESETS = new Set<VideoQualityPreset>(['4k', '1440p', '1080p', '720p', '480p', '360p', 'worst']);
const AUDIO_QUALITY_PRESETS = new Set<AudioQualityPreset>(['320kbps', '256kbps', '192kbps', '128kbps', '64kbps', 'worst']);
const FORMAT_ID_PATTERN = /^[A-Za-z0-9._+-]{1,64}$/;
const CODEX_BINARY_BASENAME = /^codex(?:\.(?:exe|cmd))?$/i;
const BROWSER_SPEC_PATTERN = /^[a-z0-9_-]+(?::[A-Za-z0-9._/ -]+)?$/i;
const IMPERSONATE_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks5:', 'socks5h:']);

const hasControlChars = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
};

const normalizeFileUrl = (rawUrl: string): string | null => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'file:') return null;
    parsed.hash = '';
    parsed.search = '';
    return parsed.href;
  } catch {
    return null;
  }
};

export function isTrustedIpcSender(
  event: { senderFrame?: { url?: string } | null },
  options: { mainFrame?: unknown; isPackaged: boolean; packagedHtmlUrl?: string },
): boolean {
  const frame = event.senderFrame;
  if (!frame || typeof frame.url !== 'string' || !frame.url) return false;
  if (options.mainFrame !== undefined && frame !== options.mainFrame) return false;

  let parsed: URL;
  try {
    parsed = new URL(frame.url);
  } catch {
    return false;
  }

  if (options.isPackaged) {
    if (parsed.protocol !== 'file:') return false;
    if (!options.packagedHtmlUrl) return true;
    const expected = normalizeFileUrl(options.packagedHtmlUrl);
    const actual = normalizeFileUrl(frame.url);
    return expected !== null && actual === expected;
  }

  if (parsed.protocol === 'file:') return true;
  return (
    parsed.protocol === 'http:'
    && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    && parsed.port === '5173'
  );
}

export async function openSafeExternalUrl(
  rawUrl: unknown,
  openExternal: (url: string) => Promise<void>,
): Promise<boolean> {
  let safeUrl: string;
  try {
    safeUrl = assertSafeHttpUrl(rawUrl, 'External URL');
  } catch {
    return false;
  }
  await openExternal(safeUrl);
  return true;
}

export function assertValidDownloadDirectory(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') {
    throw new Error('Download directory must be a string or null.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 4096 || hasControlChars(trimmed)) {
    throw new Error('Download directory path is invalid.');
  }
  const resolved = path.resolve(trimmed);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error('Download directory does not exist.');
  }
  if (!stat.isDirectory()) {
    throw new Error('Download directory must be an existing folder.');
  }
  return resolved;
}

const assertValidFormatId = (raw: unknown, label: string): string | null => {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') throw new Error(`${label} must be a string or null.`);
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!FORMAT_ID_PATTERN.test(trimmed)) {
    throw new Error(`${label} contains invalid format selector characters.`);
  }
  return trimmed;
};

export function assertValidFormatOverrides(
  raw: unknown,
): { videoFormatId: string | null; audioFormatId: string | null } {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid format overrides.');
  }
  const fo = raw as Record<string, unknown>;
  return {
    videoFormatId: assertValidFormatId(fo.videoFormatId, 'Video format ID'),
    audioFormatId: assertValidFormatId(fo.audioFormatId, 'Audio format ID'),
  };
}

export function assertValidDownloadSettings(raw: unknown, current: DownloadSettings): DownloadSettings {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid download settings payload.');
  }
  const value = raw as Record<string, unknown>;

  const downloadsDirectory = 'downloadsDirectory' in value
    ? assertValidDownloadDirectory(value.downloadsDirectory)
    : current.downloadsDirectory;

  let qualityPreferences = current.qualityPreferences;
  if ('qualityPreferences' in value && value.qualityPreferences !== undefined) {
    if (!value.qualityPreferences || typeof value.qualityPreferences !== 'object') {
      throw new Error('Invalid quality preferences.');
    }
    const qp = value.qualityPreferences as Record<string, unknown>;
    const video = typeof qp.video === 'string' && VIDEO_QUALITY_PRESETS.has(qp.video as VideoQualityPreset)
      ? (qp.video as VideoQualityPreset)
      : null;
    const audio = typeof qp.audio === 'string' && AUDIO_QUALITY_PRESETS.has(qp.audio as AudioQualityPreset)
      ? (qp.audio as AudioQualityPreset)
      : null;
    if (!video || !audio) {
      throw new Error('Invalid video or audio quality preset.');
    }
    qualityPreferences = { video, audio };
  }

  let formatOverrides = current.formatOverrides;
  if ('formatOverrides' in value && value.formatOverrides !== undefined) {
    formatOverrides = assertValidFormatOverrides(value.formatOverrides);
  }

  let notifyPerItemInBatch = current.notifyPerItemInBatch;
  if ('notifyPerItemInBatch' in value && value.notifyPerItemInBatch !== undefined) {
    if (typeof value.notifyPerItemInBatch !== 'boolean') {
      throw new Error('notifyPerItemInBatch must be a boolean.');
    }
    notifyPerItemInBatch = value.notifyPerItemInBatch;
  }

  return {
    downloadsDirectory,
    qualityPreferences,
    formatOverrides,
    notifyPerItemInBatch,
  };
}

export function assertValidCodexBinaryPath(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw !== 'string') {
    throw new Error('Codex CLI path must be a string.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > 4096 || hasControlChars(trimmed)) {
    throw new Error('Codex CLI path is invalid.');
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error('Codex CLI path must be an absolute path to the codex executable.');
  }
  const resolved = path.resolve(trimmed);
  if (!CODEX_BINARY_BASENAME.test(path.basename(resolved))) {
    throw new Error('Codex CLI executable must be named codex (or codex.exe / codex.cmd).');
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error('Codex CLI executable was not found at the specified path.');
  }
  if (!stat.isFile()) {
    throw new Error('Codex CLI path must point to a regular executable file.');
  }
  return resolved;
}

export function assertValidTranscriptNetwork(
  raw: unknown,
  allowedCookiesPaths: ReadonlySet<string>,
): TranscriptNetworkSettings | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object') {
    throw new Error('Invalid transcript network settings.');
  }
  const value = raw as Record<string, unknown>;

  let cookiesPath: string | null = null;
  if (value.cookiesPath !== null && value.cookiesPath !== undefined) {
    if (typeof value.cookiesPath !== 'string') throw new Error('Cookies path must be a string or null.');
    const trimmed = value.cookiesPath.trim();
    if (trimmed) {
      if (trimmed.length > 4096 || hasControlChars(trimmed)) {
        throw new Error('Cookies path is invalid.');
      }
      const resolved = path.resolve(trimmed);
      if (!allowedCookiesPaths.has(resolved)) {
        throw new Error('Choose the cookies.txt file using the Browse picker.');
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(resolved);
      } catch {
        throw new Error('Selected cookies.txt file does not exist.');
      }
      if (!stat.isFile()) {
        throw new Error('Selected cookies path must be a regular file.');
      }
      cookiesPath = resolved;
    }
  }

  let cookiesFromBrowser: string | null = null;
  if (value.cookiesFromBrowser !== null && value.cookiesFromBrowser !== undefined) {
    if (typeof value.cookiesFromBrowser !== 'string') {
      throw new Error('cookiesFromBrowser must be a string or null.');
    }
    const trimmed = value.cookiesFromBrowser.trim();
    if (trimmed) {
      if (!BROWSER_SPEC_PATTERN.test(trimmed)) {
        throw new Error('Invalid browser cookie source specification.');
      }
      cookiesFromBrowser = trimmed;
    }
  }

  let proxy: string | null = null;
  if (value.proxy !== null && value.proxy !== undefined) {
    if (typeof value.proxy !== 'string') {
      throw new Error('Proxy must be a string or null.');
    }
    const trimmed = value.proxy.trim();
    if (trimmed) {
      if (trimmed.length > 2048 || hasControlChars(trimmed)) {
        throw new Error('Proxy URL is invalid.');
      }
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        throw new Error('Proxy must be a valid URL (http, https, or socks4/socks5).');
      }
      if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
        throw new Error('Proxy must use http, https, socks4, socks5, or socks5h.');
      }
      proxy = trimmed;
    }
  }

  let impersonate: string | null = null;
  if (value.impersonate !== null && value.impersonate !== undefined) {
    if (typeof value.impersonate !== 'string') {
      throw new Error('Impersonate target must be a string or null.');
    }
    const trimmed = value.impersonate.trim();
    if (trimmed) {
      if (!IMPERSONATE_PATTERN.test(trimmed)) {
        throw new Error('Impersonate target contains invalid characters.');
      }
      impersonate = trimmed;
    }
  }

  return {
    cookiesPath,
    cookiesFromBrowser,
    proxy,
    impersonate,
  };
}

export function encodeGitHubTokenStrict(
  rawToken: unknown,
  cryptoImpl: { isEncryptionAvailable(): boolean; encryptString(value: string): Buffer },
): string {
  const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!trimmed) return '';
  if (!cryptoImpl.isEncryptionAvailable()) {
    throw new Error('OS keychain encryption is unavailable; refusing to store GitHub token in plaintext.');
  }
  return cryptoImpl.encryptString(trimmed).toString('base64');
}

let getMainWindowRef: (() => Electron.BrowserWindow | null) | null = null;
let packagedHtmlFileUrl: string | undefined;

export function registerTrustedMainWindow(
  getter: () => Electron.BrowserWindow | null,
  packagedHtmlPath: string,
): void {
  getMainWindowRef = getter;
  packagedHtmlFileUrl = pathToFileURL(path.resolve(packagedHtmlPath)).href;
}

export function assertTrustedIpcEvent(event: Electron.IpcMainInvokeEvent): void {
  if (getMainWindowRef) {
    const mainWin = getMainWindowRef();
    if (!mainWin || mainWin.isDestroyed()) {
      throw new Error('Untrusted IPC sender.');
    }
    const trusted = isTrustedIpcSender(event, {
      mainFrame: mainWin.webContents.mainFrame,
      isPackaged: app.isPackaged,
      packagedHtmlUrl: packagedHtmlFileUrl,
    });
    if (!trusted) {
      throw new Error('Untrusted IPC sender.');
    }
    return;
  }
  const trusted = isTrustedIpcSender(event, {
    isPackaged: app.isPackaged,
    packagedHtmlUrl: packagedHtmlFileUrl,
  });
  if (!trusted) {
    throw new Error('Untrusted IPC sender.');
  }
}

export function handleTrustedIpc<Args extends unknown[], Result>(
  channel: string,
  handler: (event: Electron.IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertTrustedIpcEvent(event);
    return handler(event, ...(args as Args));
  });
}

export interface SafeSendTarget {
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

/**
 * Safely sends an IPC event to a WebContents target only if it is still alive.
 */
export function safeSend(
  sender: SafeSendTarget | null | undefined,
  channel: string,
  ...args: unknown[]
): boolean {
  if (!sender || sender.isDestroyed()) return false;
  sender.send(channel, ...args);
  return true;
}
