import { app, BrowserWindow, shell, dialog, Notification, session } from "electron";
import { randomUUID } from "crypto";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { execa } from "./spawn.js";
import { getBinaryPath, checkSystemHealth } from "./utils.js";
import { logger } from "./logger.js";
import { config } from "./config.js";
import { initializeAutoUpdater } from "./updater.js";
import type {
  AiVideoDiscoveryRequest,
  BatchDownloadItemResult,
  BatchDownloadSummary,
  DownloadRequest,
  DownloadQualityPreferences,
  FormatOption,
  VideoSearchRequest,
} from "../shared/types.js";
import { settingsStore, getStoredDownloadSettings } from './store.js';
import { appendHistoryEntry, clearHistory, getHistoryEntries } from './historyStore.js';
import { getCommonYtDlpArgs, getRefererForUrl, parseLastJsonObjectFromStdout } from './media/ytDlp.js';
import { createPlatformRegistry } from './platforms/index.js';
import { runMediaDownload, downloadImageUrls } from './services/mediaDownload.js';
import { extractPostImages, getAvailableFormats, getMediaInfo } from './services/mediaInfo.js';
import { downloadTaskRegistry } from './services/downloadTaskRegistry.js';
import { setupUtilities, versionFor } from './services/binaryInstaller.js';
import { checkAndRefreshBinaries } from './services/binaryRefresh.js';
import type { BinaryResolver } from './services/binaryResolver.js';
import { searchVideos } from './services/videoSearch.js';
import { discoverAiVideos } from "./services/aiVideoDiscovery.js";
import { parseBatchFileContent, runWithConcurrency } from "./services/batch.js";
import { assertSafeHttpUrl, hostMatches } from "./security/urlGuard.js";
import {
  assertValidDownloadDirectory,
  assertValidDownloadSettings,
  assertValidFormatOverrides,
  handleTrustedIpc,
  openSafeExternalUrl,
  registerTrustedMainWindow,
  safeSend,
} from "./security/ipcGuard.js";
import { installMediaProtocol, registerMediaScheme } from './timelineViewer/mediaProtocol.js';
import './handlers.js';
import './transcript/transcriptHandlers.js';
import { getXDownloadCookiesPath, getXApiToken, getXSearchCookiesPath } from './search/xSessionHandlers.js';
// The timeline viewer's media scheme has to be privileged before app.ready.
registerMediaScheme();

const registry = createPlatformRegistry();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type YtDlpMetadata = Record<string, unknown>;

const toStringValue = (value: unknown): string | null => {
  return typeof value === "string" ? value : null;
};

const toNumberValue = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  return 0;
};

const toMetadata = (value: unknown): YtDlpMetadata | null => {
  return typeof value === "object" && value !== null ? (value as YtDlpMetadata) : null;
};

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);


const showDesktopNotification = (title: string, body: string): void => {
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body }).show();
    }
  } catch (error: unknown) {
    logger.warn('Notification failed', { error: getErrorMessage(error) });
  }
};

const getDesktopBinaries = (): BinaryResolver => ({
  ytDlpPath: getBinaryPath("yt-dlp"),
  ffmpegPath: getBinaryPath("ffmpeg"),
});

/** Pass the opt-in X session to yt-dlp only for X URLs and only when enabled. */
const xDownloadNetwork = (url: string): { cookiesPath: string } | undefined => {
  if (!hostMatches(url, ['x.com', 'twitter.com'])) return undefined;
  const cookiesPath = getXDownloadCookiesPath();
  return cookiesPath ? { cookiesPath } : undefined;
};

// 가비지 컬렉션 방지를 위한 전역 변수
let mainWindow: BrowserWindow | null = null;
registerTrustedMainWindow(() => mainWindow, path.join(__dirname, "../../dist/index.html"));

const DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' http://localhost:5173",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "img-src 'self' data: https:",
  "media-src 'self' flucto-media:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' http://localhost:5173 ws://localhost:5173 https://api.github.com",
].join('; ');

let devCspInstalled = false;

function createWindow(): void {
  if (!app.isPackaged && !devCspInstalled) {
    devCspInstalled = true;
    session.defaultSession.webRequest.onHeadersReceived(
      { urls: ["http://localhost:5173/*", "http://127.0.0.1:5173/*"] },
      (details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": [DEV_CSP],
          },
        });
      },
    );
  }

  mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    title: "Flucto",
    show: false, // 준비될 때까지 숨김 (깜빡임 방지)
    autoHideMenuBar: true,
    backgroundColor: "#111827", // 다크모드 배경색
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void openSafeExternalUrl(url, (safe) => shell.openExternal(safe)).then((allowed) => {
      if (!allowed) logger.warn("Blocked unsafe external window URL", { url });
    });
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    const currentUrl = mainWindow?.webContents.getURL();
    if (currentUrl && url !== currentUrl) {
      event.preventDefault();
      void openSafeExternalUrl(url, (safe) => shell.openExternal(safe)).then((allowed) => {
        if (!allowed) logger.warn("Blocked unsafe navigation URL", { url });
      });
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.on("ready-to-show", () => {
    mainWindow?.show();
  });

  // HMR for development or load production build
  // Use app.isPackaged for reliable environment detection
  if (!app.isPackaged && process.env.NODE_ENV === "development") {
    mainWindow.loadURL("http://localhost:5173");
    // mainWindow.webContents.openDevTools(); // 개발자 도구 필요시 주석 해제
  } else {
    // In production, load the built renderer from dist/
    mainWindow.loadFile(path.join(__dirname, "../../dist/index.html"));
  }
}

// --- App Lifecycle ---
app.whenReady().then(async () => {
  installMediaProtocol();

  // 1. 시스템 무결성 검사
  const health = await checkSystemHealth();

  if (!health.valid) {
    logger.error("Missing required binaries:", { missing: health.missing });
    logger.info("Attempting to repair missing binaries in the managed Flucto bin directory.");
    const repair = await setupUtilities({ onStatus: (message) => logger.info(message) });
    const repairedHealth = repair.valid ? await checkSystemHealth() : repair;

    if (!repairedHealth.valid) {
      const missing = repairedHealth.missing.length > 0 ? repairedHealth.missing : health.missing;
      dialog.showMessageBoxSync({
        type: "error",
        title: "Flucto - System Error",
        message: "Required system components are missing.",
        detail: `The following binaries were not found or could not be repaired:\n${missing.join(", ")}\n\nRun flucto setup or reinstall the application.`,
        buttons: ["Exit"],
      });

      app.quit();
      return;
    }

    logger.info("Missing binaries repaired successfully.");
  }

  // 2. 윈도우 생성
  createWindow();

  await initializeAutoUpdater();

  // Packaged binaries are frozen at release time; refresh yt-dlp in the managed dir
  // without blocking startup. Failures are logged and retried on the next launch.
  void (async () => {
    const result = await checkAndRefreshBinaries({
      currentVersion: await versionFor(getBinaryPath('yt-dlp'), ['--version']),
      onStatus: (message) => logger.info(`[binary-refresh] ${message}`),
    });
    if (result.error) {
      logger.warn('Binary refresh skipped:', { error: result.error });
    } else if (result.refreshed) {
      logger.info('yt-dlp refreshed successfully:', { version: result.version });
    }
  })().catch((error: unknown) => {
    logger.warn('Binary refresh crashed:', { error: getErrorMessage(error) });
  });

  logger.info("Electron application is ready and healthy.");

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// --- IPC Handlers ---


// [추가] 최적의 썸네일 추출 헬퍼 함수
const extractBestThumbnail = (info: YtDlpMetadata): string | null => {
  // 1. 최우선: thumbnail 필드에 유효한 URL이 있는 경우
  if (
    info.thumbnail &&
    typeof info.thumbnail === "string" &&
    info.thumbnail.startsWith("http")
  ) {
    return info.thumbnail;
  }

  // 2. 차선: thumbnails 배열이 있는 경우 가장 마지막 항목(통상적으로 고화질) 선택
  if (
    info.thumbnails &&
    Array.isArray(info.thumbnails) &&
    info.thumbnails.length > 0
  ) {
    // url 필드가 있는 마지막 아이템을 찾음
    const validItems = info.thumbnails.filter((thumbnail): thumbnail is { url: string } => {
      if (typeof thumbnail !== "object" || thumbnail === null || !("url" in thumbnail)) {
        return false;
      }
      return typeof thumbnail.url === "string";
    });
    if (validItems.length > 0) {
      const candidate = validItems[validItems.length - 1];
      return candidate?.url ?? null;
    }
  }

  return null;
};

// 1. Get Playlist Info Handler [최종 수정]
handleTrustedIpc("get-playlist-info", async (_event, url: string) => {
  const safeUrl = assertSafeHttpUrl(url, "Playlist URL");
  const ytDlpPath = getBinaryPath("yt-dlp");

  try {
    logger.info(`Fetching playlist info for: ${safeUrl}`);

    const referer = getRefererForUrl(safeUrl) ?? "";

    // [보완 1] { reject: false } 추가: 일부 영상 다운 불가 에러로 인해 전체 프로세스가 멈추지 않도록 함
    const result = await execa(
      ytDlpPath,
      [
        "--flat-playlist",
        "--dump-json",
        "--no-warnings",
        "--skip-download",
        "--ignore-errors",
        "--compat-options",
        "no-youtube-unavailable-videos", // [보완 2] 삭제된 동영상 정보 제외
        ...(referer ? ["--add-header", `referer:${referer}`] : []), // 플랫폼별 Referer 추가
        ...getCommonYtDlpArgs(safeUrl), // [추가] 플랫폼별 특화 옵션 적용
        "--",
        safeUrl,
      ],
      { reject: false },
    ); // <-- 중요: 에러가 발생해도 멈추지 않고 결과 반환

    // stdout이 아예 비어있으면 진짜 에러
    if (result.failed && !result.stdout.trim()) {
      throw new Error(
        result.stderr || "Failed to fetch playlist info (No output)",
      );
    }

    const playlistItems = result.stdout
      .split(/\r?\n/) // [보완 3] 윈도우(\r\n)와 리눅스(\n) 줄바꿈 모두 대응하는 정규식 사용
      .filter((line) => line.trim() !== "")
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          // 파싱 실패한 줄은 경고 로그만 남기고 무시
          logger.warn("Skipping invalid JSON line");
          return null;
        }
      })
      .filter((item): item is YtDlpMetadata => {
        // [보완 4] 유효한 비디오 아이템인지 검증 (플레이리스트 자체 메타데이터 제외)
        const metadata = toMetadata(item);

        return (
          metadata !== null &&
          typeof metadata.id === "string" &&
          metadata._type !== "playlist"
        );
      });

    if (playlistItems.length === 0) {
      logger.warn("Playlist is empty or all items were filtered out", { url });
    }

    return playlistItems.map((item) => ({
      id: toStringValue(item.id) ?? "Unknown",
      title: toStringValue(item.title) ?? "Untitled Video",
      // [수정] 썸네일 추출 로직 강화
      thumbnail: extractBestThumbnail(item),
      duration: toNumberValue(item.duration),
      uploader:
        toStringValue(item.uploader) ??
        toStringValue(item.channel) ??
        "Unknown",
      view_count: toNumberValue(item.view_count),
      originalUrl:
        toStringValue(item.url) ??
        `https://www.youtube.com/watch?v=${toStringValue(item.id) ?? ""}`,
    }));
  } catch (error: unknown) {
    const errorMessage = getErrorMessage(error);
    logger.error("Get Playlist Info Error:", {
      url,
      error: errorMessage,
    });
    throw new Error(`Failed to fetch playlist info: ${errorMessage}`);
  }
});

handleTrustedIpc('get-post-images', async (_event, url: string) => {
  const safeUrl = assertSafeHttpUrl(url, 'Post URL');
  const adapter = registry.resolve(safeUrl);
  if (!adapter || adapter.id === 'generic') throw new Error('Image extraction is not available for this platform.');
  if (adapter?.extractImages) {
    const images = await adapter.extractImages(safeUrl);
    if (!images.length) throw new Error('No downloadable images were found in this post.');
    return images;
  }
  if (adapter && adapter.getStrategy(safeUrl) !== 'yt-dlp') throw new Error('Image extraction is not available for this platform.');
  const args = ['--dump-single-json', '--no-warnings', '--skip-download', '--ignore-errors', ...(adapter?.getYtDlpArgs?.(safeUrl) ?? getCommonYtDlpArgs(safeUrl)), '--', safeUrl];
  const result = await execa(getBinaryPath('yt-dlp'), args, { reject: false });
  if (result.failed && !result.stdout.trim()) throw new Error(result.stderr || 'Could not read images from this post.');
  const metadata = parseLastJsonObjectFromStdout(result.stdout) as YtDlpMetadata;
  const images = extractPostImages(metadata);
  if (!images.length) throw new Error('No downloadable images were found in this post.');
  return images.map((image, index) => ({ id: String(index), title: image.title + ' (' + (index + 1) + ')', imageUrl: image.url, thumbnail: image.url, originalUrl: image.url }));
});

handleTrustedIpc('download-images', async (_event, items: Array<{ url: string; title: string }>) => {
  if (!Array.isArray(items) || !items.length) throw new Error('No images to download.');
  const settings = getStoredDownloadSettings();
  const outputDir = settings.downloadsDirectory || config.paths.downloads;
  const titleByUrl = new Map<string, string>();
  for (const item of items) {
    titleByUrl.set(item.url, item.title);
    try {
      titleByUrl.set(assertSafeHttpUrl(item.url, 'Image URL'), item.title);
    } catch {
      // Invalid URLs will be reported by downloadImageUrls and looked up via raw URL.
    }
  }
  const result = await downloadImageUrls(items.map((item) => item.url), outputDir, items[0]?.title || 'Post image');
  const now = Date.now();
  for (const item of result.succeeded) {
    appendHistoryEntry({
      id: randomUUID(),
      url: item.url,
      title: titleByUrl.get(item.url) || path.basename(item.filePath),
      timestamp: now,
      status: 'success',
      filePath: item.filePath,
      format: 'images',
    });
  }
  for (const item of result.failed) {
    appendHistoryEntry({
      id: randomUUID(),
      url: item.url,
      title: titleByUrl.get(item.url) || item.url,
      timestamp: now,
      status: 'error',
      filePath: null,
      errorMessage: item.message,
      format: 'images',
    });
  }
  if (!result.succeeded.length) throw new Error(result.failed.map((item) => item.message).join('; ') || 'No images were downloaded.');
  return { total: items.length, ...result };
});

handleTrustedIpc('search-videos', async (_event, request: VideoSearchRequest) =>
  searchVideos(request, {
    binaries: getDesktopBinaries(),
    xCookiesPath: getXSearchCookiesPath(),
    xApiToken: getXApiToken(),
  }));
handleTrustedIpc('discover-ai-videos', async (_event, request: AiVideoDiscoveryRequest) =>
  discoverAiVideos(request, {
    binaries: getDesktopBinaries(),
    xCookiesPath: getXSearchCookiesPath(),
    xApiToken: getXApiToken(),
  }));

// 2. Get Video Info Handler (delegated to shared mediaInfo service)
handleTrustedIpc("get-video-info", async (_event, url: string) => {
  const safeUrl = assertSafeHttpUrl(url, "Video URL");
  try {
    logger.info(`Fetching video info for: ${safeUrl}`);
    return await getMediaInfo(safeUrl, getDesktopBinaries());
  } catch (error: unknown) {
    const errorMessage = getErrorMessage(error);
    logger.error("Get Info Error:", { url, error: errorMessage });
    throw new Error(`Failed to fetch video info: ${errorMessage}`);
  }
});

handleTrustedIpc("get-available-formats", async (_event, url: string): Promise<FormatOption[]> => {
  const safeUrl = assertSafeHttpUrl(url, "Video URL");
  return getAvailableFormats(safeUrl, getDesktopBinaries());
});

const DESKTOP_BATCH_CONCURRENCY = 3;

handleTrustedIpc("cancel-download", (_event, requestId?: unknown) => {
  const target = typeof requestId === 'string' && requestId.trim() ? requestId.trim() : undefined;
  return { cancelledIds: downloadTaskRegistry.cancel(target) };
});

// 2. Download Multiple Videos Handler (bounded concurrency + cancellation + structured summary)
handleTrustedIpc(
  "download-multiple",
  async (
    event,
    {
      urls,
      format,
      quality,
      titles,
      formatOverrides,
      notifyPerItemInBatch,
    }: {
      urls: string[];
      format: "mp4" | "mp3";
      quality?: DownloadQualityPreferences;
      titles?: string[];
      formatOverrides?: { videoFormatId: string | null; audioFormatId: string | null };
      notifyPerItemInBatch?: boolean;
    },
  ): Promise<BatchDownloadSummary> => {
    const settings = getStoredDownloadSettings();
    const selectedQuality = quality ?? settings.qualityPreferences;
    const resolvedOverrides = formatOverrides !== undefined
      ? assertValidFormatOverrides(formatOverrides)
      : settings.formatOverrides;
    const shouldNotifyPerItem = notifyPerItemInBatch ?? settings.notifyPerItemInBatch;
    const outputDir = settings.downloadsDirectory || config.paths.downloads;
    const binaries = getDesktopBinaries();
    const batchId = `batch-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const batchController = downloadTaskRegistry.register(batchId);

    showDesktopNotification('Batch Download Started', `${urls.length} media item(s) started.`);

    const items = urls.map((url, index) => ({
      url,
      index,
      requestId: `${batchId}-${index}`,
      mediaTitle: titles?.[index] ?? url,
    }));

    try {
      const results: BatchDownloadItemResult[] = await runWithConcurrency(
        items,
        DESKTOP_BATCH_CONCURRENCY,
        async ({ url, requestId, mediaTitle }): Promise<BatchDownloadItemResult> => {
          if (batchController.signal.aborted) {
            safeSend(event.sender, 'download-progress', {
              requestId,
              url,
              status: 'cancelled',
              progress: 0,
              error: 'Download cancelled.',
              title: mediaTitle,
            });
            return { url, requestId, success: false, cancelled: true, message: 'Download cancelled.' };
          }
          const itemController = downloadTaskRegistry.register(requestId, batchId);
          const onBatchAbort = () => itemController.abort();
          batchController.signal.addEventListener('abort', onBatchAbort, { once: true });
          try {
            const response = await runMediaDownload(
              {
                url,
                format,
                outputDir,
                quality: selectedQuality,
                formatOverrides: resolvedOverrides,
                requestId,
                title: mediaTitle,
                signal: itemController.signal,
                network: xDownloadNetwork(url),
              },
              {
                binaries,
                onProgress: (progress) => { safeSend(event.sender, 'download-progress', progress); },
              },
            );
            if (!response.cancelled) {
              appendHistoryEntry({
                id: requestId,
                url,
                title: mediaTitle,
                timestamp: Date.now(),
                status: response.success ? 'success' : 'error',
                filePath: response.filePath ?? null,
                errorMessage: response.success ? undefined : response.message,
                format,
              });
              if (!response.success) logger.error(`Download Error for ${url}:`, { error: response.message });
              if (shouldNotifyPerItem) {
                showDesktopNotification(
                  response.success ? 'Download Complete' : 'Download Failed',
                  response.success ? mediaTitle : `${mediaTitle}: ${response.message}`,
                );
              }
            }
            return {
              url,
              requestId,
              success: response.success,
              cancelled: response.cancelled,
              filePath: response.filePath,
              message: response.message,
            };
          } catch (error: unknown) {
            const errorMessage = getErrorMessage(error);
            logger.error(`Download Error for ${url}:`, { error: errorMessage });
            appendHistoryEntry({
              id: requestId,
              url,
              title: mediaTitle,
              timestamp: Date.now(),
              status: 'error',
              filePath: null,
              errorMessage,
              format,
            });
            safeSend(event.sender, 'download-progress', {
              requestId,
              url,
              status: 'error',
              progress: 0,
              error: errorMessage,
              title: mediaTitle,
            });
            if (shouldNotifyPerItem) showDesktopNotification('Download Failed', `${mediaTitle}: ${errorMessage}`);
            return { url, requestId, success: false, message: errorMessage };
          } finally {
            batchController.signal.removeEventListener('abort', onBatchAbort);
            downloadTaskRegistry.complete(requestId, itemController);
          }
        },
      );

      const succeeded = results.filter((r) => r.success).length;
      const cancelled = results.filter((r) => r.cancelled).length;
      const failed = results.length - succeeded - cancelled;
      showDesktopNotification(
        cancelled > 0 ? 'Batch Download Cancelled' : 'Batch Download Finished',
        `${succeeded}/${results.length} succeeded${failed > 0 ? `, ${failed} failed` : ''}${cancelled > 0 ? `, ${cancelled} cancelled` : ''}.`,
      );
      return { total: results.length, succeeded, failed, cancelled, results };
    } finally {
      downloadTaskRegistry.complete(batchId, batchController);
    }
  },
);

// 3. Download Video Handler (single)
handleTrustedIpc("download-video", async (event, args: DownloadRequest) => {
  const settings = getStoredDownloadSettings();
  const requestId = args.requestId || randomUUID();
  const controller = downloadTaskRegistry.register(requestId);
  showDesktopNotification('Download Started', 'Download has started.');
  try {
    const response = await runMediaDownload(
      {
        url: args.url,
        format: args.format,
        outputDir: settings.downloadsDirectory || config.paths.downloads,
        quality: args.quality ?? settings.qualityPreferences,
        title: args.title,
        requestId,
        signal: controller.signal,
        network: xDownloadNetwork(args.url),
      },
      { binaries: getDesktopBinaries(), onProgress: (progress) => { safeSend(event.sender, 'download-progress', progress); } },
    );
    if (!response.cancelled) {
      appendHistoryEntry({
        id: response.requestId,
        url: args.url,
        title: args.title ?? 'Downloaded Media',
        timestamp: Date.now(),
        status: response.success ? 'success' : 'error',
        filePath: response.filePath ?? null,
        errorMessage: response.success ? undefined : response.message,
        format: args.format,
      });
      if (!response.success) {
        logger.error('Download Error:', { error: response.message });
        showDesktopNotification('Download Failed', response.message);
      }
    }
    return response;
  } finally {
    downloadTaskRegistry.complete(requestId, controller);
  }
});

// 4. Read Batch File Handler
handleTrustedIpc("read-batch-file", async () => {
  if (!mainWindow) return null;

  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: "Select Batch File (URL List)",
    properties: ["openFile"],
    filters: [{ name: "Text Files", extensions: ["txt", "list"] }],
  });

  if (canceled || filePaths.length === 0) {
    return null;
  }

  try {
    const content = fs.readFileSync(filePaths[0], "utf-8");
    return parseBatchFileContent(content);
  } catch (error: unknown) {
    const errorMessage = getErrorMessage(error);
    logger.error("Batch File Read Error:", { error: errorMessage });
    if (errorMessage.startsWith("Invalid batch entry")) {
      throw new Error(errorMessage);
    }
    throw new Error("Failed to read batch file");
  }
});

// 5. Open Folder Handler
handleTrustedIpc("open-downloads-folder", async () => {
  const settings = getStoredDownloadSettings();
  const downloadsPath = settings.downloadsDirectory || config.paths.downloads;
  const resolved = assertValidDownloadDirectory(downloadsPath);
  if (!resolved) throw new Error("Download folder is not configured.");
  await shell.openPath(resolved);
});

// 6. Download Settings Handlers
handleTrustedIpc("get-download-settings", async () => {
  return getStoredDownloadSettings();
});

handleTrustedIpc("set-download-settings", async (_event, settings: unknown) => {
  const current = getStoredDownloadSettings();
  const next = assertValidDownloadSettings(settings, current);
  settingsStore.set('downloadSettings', next);
});

handleTrustedIpc("set-download-directory", async (_event, targetPath: unknown) => {
  const settings = getStoredDownloadSettings();
  settings.downloadsDirectory = assertValidDownloadDirectory(targetPath);
  settingsStore.set('downloadSettings', settings);
});

handleTrustedIpc("select-download-directory", async () => {
  if (!mainWindow) return null;

  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    title: "Select Download Directory",
    properties: ["openDirectory"],
  });

  if (canceled || filePaths.length === 0) {
    return null;
  }

  const selectedPath = filePaths[0];
  const settings = getStoredDownloadSettings();
  settings.downloadsDirectory = selectedPath;
  settingsStore.set('downloadSettings', settings);
  
  return selectedPath;
});

handleTrustedIpc("get-download-history", async () => {
  return getHistoryEntries();
});

handleTrustedIpc("clear-download-history", async () => {
  clearHistory();
});

handleTrustedIpc("download-single", async (event, args: { url: string; format: 'mp4' | 'mp3'; requestId: string; title?: string; quality?: DownloadQualityPreferences; formatOverrides?: { videoFormatId: string | null; audioFormatId: string | null } }) => {
  const { url, format, title } = args;
  const requestId = args.requestId || randomUUID();
  const settings = getStoredDownloadSettings();
  const downloadsPath = settings.downloadsDirectory || config.paths.downloads;
  const quality = args.quality ?? settings.qualityPreferences;
  const formatOverrides = args.formatOverrides !== undefined
    ? assertValidFormatOverrides(args.formatOverrides)
    : settings.formatOverrides;
  const controller = downloadTaskRegistry.register(requestId);

  logger.info(`Starting single download: ${url} (Format: ${format}, RequestId: ${requestId})`);
  showDesktopNotification('Download Started', title || 'Download has started.');

  try {
    const response = await runMediaDownload(
      {
        url,
        format,
        outputDir: downloadsPath,
        quality,
        formatOverrides,
        requestId,
        title,
        signal: controller.signal,
        network: xDownloadNetwork(url),
      },
      {
        binaries: getDesktopBinaries(),
        onProgress: (progress) => {
          safeSend(event.sender, "download-progress", progress);
        },
      },
    );

    if (!response.cancelled) {
      appendHistoryEntry({
        id: requestId,
        url,
        title: title || (response.success ? "Downloaded Media" : "Failed Download"),
        timestamp: Date.now(),
        status: response.success ? "success" : "error",
        filePath: response.filePath ?? null,
        errorMessage: response.success ? undefined : response.message,
        format,
      });

      if (response.success) {
        showDesktopNotification('Download Complete', title || 'Your media has been downloaded successfully.');
      } else {
        logger.error("Download Single Error:", { error: response.message });
        showDesktopNotification('Download Failed', response.message);
      }
    }

    return {
      success: response.success,
      message: response.message,
      filePath: response.filePath,
      cancelled: response.cancelled,
    };
  } finally {
    downloadTaskRegistry.complete(requestId, controller);
  }
});
