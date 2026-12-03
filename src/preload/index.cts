import type { IpcRendererEvent } from 'electron';
import { contextBridge, ipcRenderer } from 'electron';
import type {
  AiVideoDiscoveryRequest,
  AppUpdateEvent,
  ImageDownloadSummary,
  DownloadProgress,
  TranscriptProgress,
  TranscriptRequest,
  TranscriptSettings,
  DownloadRequest,
  IElectronAPI,
  NetworkStatusEvent,
  UpdateSettings,
  XSessionInfo,
  XSessionSettings,
} from '../shared/types.js';

type EventListener<T> = (payload: T) => void;

function createChannelSubscription<T>(channel: string) {
  const callbacks = new Map<EventListener<T>, (event: IpcRendererEvent, payload: T) => void>();
  return {
    on(callback: EventListener<T>): () => void {
      const existing = callbacks.get(callback);
      if (existing) {
        ipcRenderer.off(channel, existing);
      }
      const wrapped = (_event: IpcRendererEvent, payload: T) => callback(payload);
      callbacks.set(callback, wrapped);
      ipcRenderer.on(channel, wrapped);

      let active = true;
      return () => {
        if (!active) return;
        active = false;
        ipcRenderer.off(channel, wrapped);
        if (callbacks.get(callback) === wrapped) {
          callbacks.delete(callback);
        }
      };
    },
    off(callback: EventListener<T>): void {
      const wrapped = callbacks.get(callback);
      if (wrapped) {
        ipcRenderer.off(channel, wrapped);
        callbacks.delete(callback);
      }
    },
  };
}

const downloadProgressSub = createChannelSubscription<DownloadProgress>('download-progress');
const transcriptProgressSub = createChannelSubscription<TranscriptProgress>('transcript-progress');
const craftAnalysisProgressSub = createChannelSubscription<import('../shared/analysisTypes.js').AnalysisProgress>('craft-analysis-progress');
const appUpdateSub = createChannelSubscription<AppUpdateEvent>('app-update-event');
const networkStatusSub = createChannelSubscription<NetworkStatusEvent>('network-status-change');

const api: IElectronAPI = {
  downloadVideo: (data: DownloadRequest) => ipcRenderer.invoke('download-video', data),
  downloadMultiple: (urls, format, quality, titles, formatOverrides, notifyPerItemInBatch) => ipcRenderer.invoke('download-multiple', {
    urls,
    format,
    quality,
    titles,
    formatOverrides,
    notifyPerItemInBatch,
  }),
  downloadSingle: (data) => ipcRenderer.invoke('download-single', data),
  cancelDownload: (requestId?: string) => ipcRenderer.invoke('cancel-download', requestId),
  notifyRendererReady: () => {
    ipcRenderer.send('render-ready');
  },
  getVideoInfo: (url: string) => ipcRenderer.invoke('get-video-info', url),
  getPostImages: (url: string) => ipcRenderer.invoke('get-post-images', url),
  downloadImages: (items) => ipcRenderer.invoke('download-images', items) as Promise<ImageDownloadSummary>,
  getPlaylistInfo: (url: string) => ipcRenderer.invoke('get-playlist-info', url),
  searchVideos: (request) => ipcRenderer.invoke('search-videos', request),
  discoverAiVideos: (request: AiVideoDiscoveryRequest) => ipcRenderer.invoke('discover-ai-videos', request),
  openDownloadsFolder: () => ipcRenderer.invoke('open-downloads-folder'),
  readBatchFile: () => ipcRenderer.invoke('read-batch-file'),
  onDownloadProgress: (callback) => downloadProgressSub.on(callback),
  offDownloadProgress: (callback) => downloadProgressSub.off(callback),
  getTranscriptLanguages: (url: string) => ipcRenderer.invoke('get-transcript-languages', url),
  getGitHubStarState: () => ipcRenderer.invoke('get-github-star-state'),
  starFluctoRepo: () => ipcRenderer.invoke('star-flucto-repo'),
  saveGitHubToken: (token: string) => ipcRenderer.invoke('save-github-token', token),
  getTranscriptSettings: () => ipcRenderer.invoke('get-transcript-settings'),
  setTranscriptSettings: (settings: TranscriptSettings) => ipcRenderer.invoke('set-transcript-settings', settings),
  pickCookiesFile: () => ipcRenderer.invoke('pick-cookies-file'),
  getXSession: (): Promise<XSessionSettings> => ipcRenderer.invoke('get-x-session'),
  getXSessionInfo: (): Promise<XSessionInfo> => ipcRenderer.invoke('get-x-session-info'),
  setXSession: (settings: XSessionSettings): Promise<XSessionSettings> => ipcRenderer.invoke('set-x-session', settings),
  pickXCookiesFile: (): Promise<string | null> => ipcRenderer.invoke('pick-x-cookies-file'),
  openXLogin: (): Promise<{ cookieCount: number; authExpiresAt: string | null }> => ipcRenderer.invoke('open-x-login'),
  clearXSession: (): Promise<XSessionSettings> => ipcRenderer.invoke('clear-x-session'),
  getXApiStatus: (): Promise<{ configured: boolean; source: 'stored' | 'env' | null }> => ipcRenderer.invoke('get-x-api-status'),
  setXApiToken: (token: string): Promise<{ configured: boolean }> => ipcRenderer.invoke('set-x-api-token', token),
  convertTranscriptToMarkdown: (request: TranscriptRequest) => ipcRenderer.invoke('convert-transcript-to-markdown', request),
  convertMultipleTranscriptsToMarkdown: (requests: TranscriptRequest[]) => ipcRenderer.invoke('convert-multiple-transcripts-to-markdown', requests),
  onTranscriptProgress: (callback) => transcriptProgressSub.on(callback),
  offTranscriptProgress: (callback) => transcriptProgressSub.off(callback),
  getCodexVisionSettings: () => ipcRenderer.invoke('get-codex-vision-settings'),
  saveCodexVisionSettings: (settings) => ipcRenderer.invoke('save-codex-vision-settings', settings),
  listCodexVisionModels: (binaryPath) => ipcRenderer.invoke('list-codex-vision-models', binaryPath),
  pickCodexBinary: () => ipcRenderer.invoke('pick-codex-binary'),
  pickAnalysisVideo: () => ipcRenderer.invoke('pick-analysis-video'),
  pickTimelineJobDirectory: () => ipcRenderer.invoke('pick-timeline-job-directory'),
  loadTimelineJob: (dir: string) => ipcRenderer.invoke('load-timeline-job', dir),
  selectTimelineVideo: () => ipcRenderer.invoke('select-timeline-video'),
  pickAnalysisCraftDirectory: () => ipcRenderer.invoke('pick-analysis-craft-directory'),
  getDefaultAnalysisOutputDirectory: () => ipcRenderer.invoke('get-default-analysis-output-directory'),
  pickAnalysisOutputDirectory: () => ipcRenderer.invoke('pick-analysis-output-directory'),
  startCraftAnalysis: (request) => ipcRenderer.invoke('start-craft-analysis', request),
  onCraftAnalysisProgress: (callback) => craftAnalysisProgressSub.on(callback),
  offCraftAnalysisProgress: (callback) => craftAnalysisProgressSub.off(callback),
  getUpdateSettings: () => ipcRenderer.invoke('get-update-settings'),
  saveUpdateSettings: (settings: UpdateSettings) => ipcRenderer.invoke('save-update-settings', settings),
  getAppUpdateState: () => ipcRenderer.invoke('get-app-update-state'),
  checkAppUpdates: (force = false) => ipcRenderer.invoke('check-app-updates', force),
  downloadAppUpdate: () => ipcRenderer.invoke('download-app-update'),
  installAppUpdate: () => ipcRenderer.invoke('install-app-update'),
  onAppUpdateEvent: (callback) => appUpdateSub.on(callback),
  offAppUpdateEvent: (callback) => appUpdateSub.off(callback),
  checkBinaryUpdates: () => ipcRenderer.invoke('check-binary-updates'),
  onNetworkStatusChange: (callback) => networkStatusSub.on(callback),
  offNetworkStatusChange: (callback) => networkStatusSub.off(callback),
  getDownloadSettings: () => ipcRenderer.invoke('get-download-settings'),
  setDownloadSettings: (settings) => ipcRenderer.invoke('set-download-settings', settings),
  setDownloadDirectory: (path: string | null) => ipcRenderer.invoke('set-download-directory', path),
  selectDownloadDirectory: () => ipcRenderer.invoke('select-download-directory'),
  getDownloadHistory: () => ipcRenderer.invoke('get-download-history'),
  clearDownloadHistory: () => ipcRenderer.invoke('clear-download-history'),
  getAvailableFormats: (url: string) => ipcRenderer.invoke('get-available-formats', url),
};

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('api', api);
} else {
  (window as typeof window & { api: IElectronAPI }).api = api;
}
