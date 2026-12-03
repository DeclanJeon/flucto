import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';
import { execa } from './spawn.js';
import { logger } from './logger.js';
import {
  checkForAppUpdates,
  downloadAppUpdate,
  getCurrentAppUpdateEvent,
  installDownloadedAppUpdate,
  onAppUpdateEvent,
} from './updater.js';
import { getBinaryPath } from './utils.js';
import { listCodexVisionModels } from './services/codexVisionRuntime.js';
import { runCraftAnalysis } from './services/cinematicAnalysis.js';
import type { AnalysisProgress, AnalysisRequest } from '../shared/analysisTypes.js';
import { getStoredDownloadSettings, getStoredUpdateSettings, isUpdateSettings, settingsStore } from './store.js';
import { runMediaDownload } from './services/mediaDownload.js';
import { createPlatformRegistry } from './platforms/createRegistry.js';
import { fetchRepoStarCount, isRepoStarred, starRepo } from './services/githubStar.js';
import {
  assertValidCodexBinaryPath,
  encodeGitHubTokenStrict,
  handleTrustedIpc,
  safeSend,
} from './security/ipcGuard.js';
import { loadTimelineJob, resolveUsableVideoPath, VIDEO_FILE_EXTENSIONS } from './timelineViewer/timelineJob.js';
import { timelineMediaTokens } from './timelineViewer/mediaProtocol.js';
import type { TimelineJobResult } from '../shared/timelineModel.js';
import type { AppUpdateEvent, GitHubStarResult, GitHubStarState, NetworkStatusEvent } from '../shared/types.js';

const NETWORK_STATUS_CHANNEL = 'network-status-change';
const APP_UPDATE_CHANNEL = 'app-update-event';
const FLUCTO_REPO = { owner: 'DeclanJeon', repo: 'flucto' } as const;
const PLAIN_TOKEN_PREFIX = 'plain:';

// Token storage uses OS keychain encryption via safeStorage. Legacy `plain:` entries
// from older builds are still readable until cleared, but new saves refuse plaintext.
const decodeGitHubToken = (): string | null => {
  const stored = settingsStore.get('githubTokenCipher');
  if (!stored) return null;
  if (stored.startsWith(PLAIN_TOKEN_PREFIX)) return stored.slice(PLAIN_TOKEN_PREFIX.length);
  try {
    if (!safeStorage.isEncryptionAvailable()) return null;
    return safeStorage.decryptString(Buffer.from(stored, 'base64'));
  } catch {
    return null;
  }
};

handleTrustedIpc('get-codex-vision-settings', () => {
  const value = settingsStore.get('codexVision');
  return {
    modelID: value && typeof value.modelID === 'string' ? value.modelID : '',
    binaryPath: value && typeof value.binaryPath === 'string' ? value.binaryPath : '',
  };
});

handleTrustedIpc('pick-codex-binary', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Select Codex CLI executable',
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return assertValidCodexBinaryPath(result.filePaths[0]);
});

handleTrustedIpc('save-codex-vision-settings', (_event, raw: unknown): void => {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid Codex vision settings.');
  const value = raw as Record<string, unknown>;
  const modelID = typeof value.modelID === 'string' ? value.modelID.trim() : '';
  const binaryPath = assertValidCodexBinaryPath(value.binaryPath);
  if (!modelID || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(modelID)) throw new Error('Select an image-capable Codex model.');
  settingsStore.set('codexVision', { modelID, binaryPath });
});

handleTrustedIpc('list-codex-vision-models', async (_event, rawPath?: unknown) => {
  const stored = settingsStore.get('codexVision');
  const candidate = typeof rawPath === 'string' ? rawPath : stored?.binaryPath ?? '';
  const binaryPath = assertValidCodexBinaryPath(candidate);
  return listCodexVisionModels(binaryPath ? { binaryPath } : {});
});

const CRAFT_ANALYSIS_PROGRESS_CHANNEL = 'craft-analysis-progress';
let pickedVideoPath: string | null = null;
let pickedCraftDir: string | null = null;
let pickedOutputBaseDir: string | null = null;
const VIDEO_FILE_FILTERS = [{ name: 'Video', extensions: [...VIDEO_FILE_EXTENSIONS] }];
handleTrustedIpc('pick-analysis-video', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: VIDEO_FILE_FILTERS });
  pickedVideoPath = result.canceled ? null : result.filePaths[0] ?? null;
  return pickedVideoPath;
});
handleTrustedIpc('pick-analysis-craft-directory', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  pickedCraftDir = result.canceled ? null : result.filePaths[0] ?? null;
  return pickedCraftDir;
});
const defaultAnalysisOutputDirectory = (): string => path.join(app.getPath('documents'), 'flucto');
handleTrustedIpc('get-default-analysis-output-directory', () => {
  const outputDir = defaultAnalysisOutputDirectory();
  fs.mkdirSync(outputDir, { recursive: true });
  pickedOutputBaseDir = outputDir;
  return outputDir;
});
handleTrustedIpc('pick-analysis-output-directory', async () => {
  const defaultPath = pickedOutputBaseDir ?? defaultAnalysisOutputDirectory();
  fs.mkdirSync(defaultPath, { recursive: true });
  const result = await dialog.showOpenDialog({ defaultPath, properties: ['openDirectory', 'createDirectory'] });
  if (!result.canceled) pickedOutputBaseDir = result.filePaths[0] ?? pickedOutputBaseDir;
  return result.canceled ? null : pickedOutputBaseDir;
});
handleTrustedIpc('start-craft-analysis', async (event, raw: unknown) => {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid analysis request.');
  const value = raw as Record<string, unknown>;
  if ((typeof value.videoPath !== 'string' && typeof value.videoUrl !== 'string') || typeof value.craftDir !== 'string' || typeof value.outputBaseDir !== 'string') throw new Error('Select a video or enter a supported URL, craft taxonomy folder, and output folder.');
  if (typeof value.allowVision !== 'boolean' || typeof value.maxApiCalls !== 'number' || !Number.isInteger(value.maxApiCalls) || value.maxApiCalls < 0 || value.maxApiCalls > 1000) throw new Error('Invalid analysis budget or consent.');
  const videoUrl = typeof value.videoUrl === 'string' ? value.videoUrl.trim() : '';
  const videoPath = typeof value.videoPath === 'string' && value.videoPath.trim() ? path.resolve(value.videoPath) : '';
  const craftDir = path.resolve(value.craftDir);
  const outputBaseDir = path.resolve(value.outputBaseDir);
  if (videoUrl ? (value.confirmDownload !== true || videoPath !== '') : (videoPath !== pickedVideoPath)) {
    throw new Error('Choose a video with Flucto or confirm downloading the supplied URL.');
  }
  if (craftDir !== pickedCraftDir || outputBaseDir !== pickedOutputBaseDir) throw new Error('Choose taxonomy and output folders using the Flucto file pickers.');
  if (!videoUrl) {
    const videoStat = fs.statSync(videoPath);
    if (!videoStat.isFile()) throw new Error('Analysis input must be a video file.');
  }
  if (!fs.statSync(craftDir).isDirectory()) throw new Error('Craft taxonomy path must be a directory.');
  if (!fs.statSync(outputBaseDir).isDirectory()) throw new Error('Output path must be a directory.');

  const visionProvider: AnalysisRequest['vision']['provider'] = value.allowVision
    ? await (async () => {
        const selection = settingsStore.get('codexVision');
        if (!selection?.modelID) throw new Error('Install and sign in to Codex CLI, then choose an image-capable model in Codex Vision settings.');
        const models = await listCodexVisionModels(selection.binaryPath ? { binaryPath: selection.binaryPath } : {});
        if (!models.some((model) => model.id === selection.modelID)) throw new Error('Selected Codex model is unavailable or no longer supports image input. Refresh the model list.');
        return {
          provider: 'codex-cli' as const,
          model: selection.modelID,
          baseURL: '',
          apiKey: '',
          ...(selection.binaryPath ? { codexPath: selection.binaryPath } : {}),
        };
      })()
    : null;

  const sourceName = videoPath ? path.basename(videoPath, path.extname(videoPath)) : (() => {
    try { return new URL(videoUrl).hostname; } catch { return 'video'; }
  })();
  const baseName = sourceName.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'video';
  const outputDir = path.join(outputBaseDir, `flucto-analysis-${baseName}-${Date.now()}`);
  let analyzedVideoPath = videoPath;
  if (videoUrl) {
    let parsedUrl: URL;
    try { parsedUrl = new URL(videoUrl); } catch { throw new Error('Enter a valid video URL.'); }
    if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) throw new Error('Video URL must be a public HTTPS URL without embedded credentials.');
    const adapter = createPlatformRegistry().resolve(videoUrl);
    if (!adapter || adapter.id === 'generic') throw new Error('This video platform is not supported for direct analyze-and-download.');
    fs.mkdirSync(outputDir, { recursive: true });
    const downloaded = await runMediaDownload({
      url: videoUrl,
      format: 'mp4',
      outputDir: path.join(outputDir, 'source'),
      quality: getStoredDownloadSettings().qualityPreferences,
    }, {
      binaries: { ytDlpPath: getBinaryPath('yt-dlp'), ffmpegPath: getBinaryPath('ffmpeg') },
      onProgress: (downloadProgress) => {
        safeSend(event.sender, CRAFT_ANALYSIS_PROGRESS_CHANNEL, {
          stage: 'download', shotsTotal: 0, shotsDone: 0, status: 'running',
          message: downloadProgress.error ?? `${downloadProgress.status} ${Math.round(downloadProgress.progress)}%`,
        } satisfies AnalysisProgress);
      },
    });
    if (!downloaded.success || !downloaded.filePath) throw new Error(`Video download failed: ${downloaded.message}`);
    analyzedVideoPath = downloaded.filePath;
  } else {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  return await runCraftAnalysis({
    videoPath: analyzedVideoPath,
    ...(videoUrl ? { sourceUrl: videoUrl } : {}),
    craftDir,
    outputDir,
    budget: { maxFramesPerShot: 3, maxApiCalls: value.allowVision ? value.maxApiCalls : 0 },
    vision: { enabled: value.allowVision, provider: visionProvider },
    sceneThreshold: 0.3,
  }, {
    ffmpegPath: getBinaryPath('ffmpeg'),
    onProgress: (progress: AnalysisProgress) => {
      safeSend(event.sender, CRAFT_ANALYSIS_PROGRESS_CHANNEL, progress);
    },
  });
});

let pickedTimelineJobDir: string | null = null;
// One message for every refused path: the renderer must not learn from it whether a path exists.
const TIMELINE_JOB_NOT_PICKED = '먼저 작업 폴더를 선택하세요.';
handleTrustedIpc('pick-timeline-job-directory', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory'] });
  const picked = result.canceled ? null : result.filePaths[0] ?? null;
  // A cancelled pick keeps the folder already open, so "다시 불러오기" still works.
  if (picked) pickedTimelineJobDir = path.resolve(picked);
  return picked;
});
handleTrustedIpc('load-timeline-job', (_event, raw: unknown): TimelineJobResult => {
  if (typeof raw !== 'string' || !raw.trim() || pickedTimelineJobDir === null || path.resolve(raw) !== pickedTimelineJobDir) {
    throw new Error(TIMELINE_JOB_NOT_PICKED);
  }
  // Opening another job must take the previous video away from the renderer.
  timelineMediaTokens.revokeAll();
  const job = loadTimelineJob(pickedTimelineJobDir);
  return {
    model: job.model,
    videoUrl: job.videoPath ? timelineMediaTokens.issue(job.videoPath) : null,
    videoMissing: job.videoMissing,
  };
});
handleTrustedIpc('select-timeline-video', async (): Promise<string | null> => {
  const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: VIDEO_FILE_FILTERS });
  const picked = result.canceled ? null : result.filePaths[0] ?? null;
  const videoPath = picked ? resolveUsableVideoPath(picked) : null;
  if (!videoPath) return null;
  return timelineMediaTokens.issue(videoPath);
});

handleTrustedIpc('get-github-star-state', async (): Promise<GitHubStarState> => {
  const token = decodeGitHubToken();
  const starCount = await fetchRepoStarCount(FLUCTO_REPO);
  const starred = token ? await isRepoStarred(FLUCTO_REPO, token) : null;
  return { hasToken: Boolean(token), starred, starCount };
});

handleTrustedIpc('save-github-token', (_event, token: unknown): void => {
  const encoded = encodeGitHubTokenStrict(token, safeStorage);
  settingsStore.set('githubTokenCipher', encoded);
  if (encoded) {
    logger.info('GitHub token saved for repo starring.');
  }
});

handleTrustedIpc('star-flucto-repo', async (): Promise<GitHubStarResult> => {
  const token = decodeGitHubToken();
  if (!token) {
    return { starred: false, message: 'No GitHub token is configured. Add one for one-click starring.' };
  }
  try {
    await starRepo(FLUCTO_REPO, token);
    const starCount = await fetchRepoStarCount(FLUCTO_REPO);
    return { starred: true, message: 'Starred Flucto on GitHub. Thank you!', starCount };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('GitHub starring failed:', { error: message });
    return { starred: false, message };
  }
});

let networkStatus: NetworkStatusEvent = {
  online: true,
  message: '',
};

const emitNetworkStatus = (status: NetworkStatusEvent): void => {
  networkStatus = status;
  const windows = BrowserWindow.getAllWindows();
  windows.forEach((window) => {
    if (!window.isDestroyed()) {
      safeSend(window.webContents, NETWORK_STATUS_CHANNEL, status);
    }
  });
};

const emitAppUpdate = (event: AppUpdateEvent): void => {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach((window) => {
    if (!window.isDestroyed()) {
      safeSend(window.webContents, APP_UPDATE_CHANNEL, event);
    }
  });
};

onAppUpdateEvent((event) => {
  emitAppUpdate(event);
});

handleTrustedIpc('get-update-settings', () => {
  return getStoredUpdateSettings();
});

handleTrustedIpc('save-update-settings', (_event, settings: unknown): void => {
  if (!isUpdateSettings(settings)) {
    throw new Error('Invalid update settings payload');
  }

  settingsStore.set('updateSettings', settings);
});

handleTrustedIpc('get-app-update-state', () => {
  return getCurrentAppUpdateEvent();
});

handleTrustedIpc('check-app-updates', async (_event, force?: boolean) => {
  await checkForAppUpdates(Boolean(force));
});

handleTrustedIpc('download-app-update', async () => {
  await downloadAppUpdate();
});

handleTrustedIpc('install-app-update', async () => {
  await installDownloadedAppUpdate();
});

handleTrustedIpc('check-binary-updates', async () => {
  try {
    const ytDlpPath = getBinaryPath('yt-dlp');
    const ffmpegPath = getBinaryPath('ffmpeg');

    const binaryChecks = await Promise.allSettled([
      execa(ytDlpPath, ['--version']),
      execa(ffmpegPath, ['-version']),
    ]);

    const binaryFailures = binaryChecks.filter((result) => result.status === 'rejected');
    if (binaryFailures.length > 0) {
      const messages = binaryFailures
        .map((result) => (result.status === 'rejected' ? String(result.reason) : ''))
        .filter((value) => value.length > 0);
      throw new Error(messages.join(' | ') || 'Binary update check failed');
    }

    emitNetworkStatus({
      ...networkStatus,
      online: networkStatus.online,
      message: networkStatus.message,
    });
    logger.info('Binary update check passed', { ytDlpPath, ffmpegPath });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error('Check Binary Updates Error:', { error: errorMessage });
    emitNetworkStatus({
      online: false,
      message: '바이너리 업데이트를 확인할 수 없습니다.',
    });
    throw new Error(`Failed to check binary updates: ${errorMessage}`);
  }
});

ipcMain.on('render-ready', () => {
  emitNetworkStatus(networkStatus);
  emitAppUpdate(getCurrentAppUpdateEvent());
});
