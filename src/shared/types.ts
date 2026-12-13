import type { AnalysisProgress, AnalysisResult } from './analysisTypes.js';
import type { TimelineJobResult } from './timelineModel.js';

/**
 * Video quality presets for download
 */
export type VideoQualityPreset = '4k' | '1440p' | '1080p' | '720p' | '480p' | '360p' | 'worst';

/**
 * Audio quality presets for download
 */
export type AudioQualityPreset = '320kbps' | '256kbps' | '192kbps' | '128kbps' | '64kbps' | 'worst';

export type MediaDownloadFormat = 'mp4' | 'mp3';
export type MediaOutputMode = MediaDownloadFormat | 'md' | 'images';
export type HistoryOutputFormat = MediaOutputMode;

export type TranscriptErrorCode =
  | 'INVALID_URL'
  | 'TRANSCRIPT_UNAVAILABLE'
  | 'TRANSCRIPT_DISABLED'
  | 'VIDEO_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'UPSTREAM_ERROR'
  | 'INTERNAL_ERROR';

export interface CaptionLanguage {
  code: string;
  name: string;
  isAuto: boolean;
}

/**
 * Optional yt-dlp network overrides for caption extraction.
 * `null` fields fall back to FLUCTO_* environment variables.
 */
export interface TranscriptNetworkSettings {
  cookiesPath: string | null;
  cookiesFromBrowser: string | null;
  proxy: string | null;
  impersonate: string | null;
}

/**
 * Opt-in X/Twitter session. Only a cookies.txt path is stored; cookie values are
 * read at use time and never persisted by Flucto.
 */
export interface XSessionSettings {
  cookiesPath: string | null;
  /** Use the session for X keyword search (native results). */
  useForSearch: boolean;
  /** Use the session for X media downloads when anonymous extraction fails. */
  useForDownload: boolean;
}

/** Non-secret state of the stored X session cookie file. */
export interface XSessionInfo {
  cookiesPath: string | null;
  exists: boolean;
  cookieCount: number;
  authCookie: boolean;
  /** ISO expiry of X's auth_token, or null for a session cookie. */
  authExpiresAt: string | null;
  expired: boolean;
}

export interface TranscriptSettings {
  language: string | null;
  includeTimestamps: boolean;
  includeMetadata: boolean;
  paragraphGapSeconds: number;
  saveMarkdownFile: boolean;
  copyMarkdownToClipboard: boolean;
  network?: TranscriptNetworkSettings | null;
}

export interface TranscriptRequest {
  url: string;
  requestId?: string;
  title?: string;
  settings: TranscriptSettings;
}

export interface TranscriptMarkdownResponse {
  success: boolean;
  message: string;
  filePath?: string;
  markdown?: string;
  title?: string;
  language?: string;
  availableLanguages?: CaptionLanguage[];
  segmentCount?: number;
  wordCount?: number;
  errorCode?: TranscriptErrorCode;
}

export interface TranscriptBatchSummary {
  total: number;
  succeeded: number;
  failed: number;
  failedUrls?: string[];
}

export interface GitHubStarState {
  /** Whether the configured GitHub token has already starred the repo (null = unknown). */
  starred: boolean | null;
  hasToken: boolean;
  starCount: number | null;
}

export interface GitHubStarResult {
  starred: boolean;
  message: string;
  starCount?: number | null;
}

export interface TranscriptProgress {
  requestId: string;
  url: string;
  title?: string;
  status: 'pending' | 'analyzing' | 'extracting' | 'formatting' | 'saving' | 'completed' | 'error';
  progress: number;
  filePath?: string;
  error?: string;
}

/**
 * Quality preferences for downloads
 */
export interface DownloadQualityPreferences {
  video: VideoQualityPreset;
  audio: AudioQualityPreset;
}

/**
 * Request payload for initiating a download.
 */
export interface DownloadRequest {
  url: string;
  format: MediaDownloadFormat;
  cookiesPath?: string; // YouTube 쿠키 파일 경로 (옵션)
  quality?: DownloadQualityPreferences;
  formatOverrides?: {
    videoFormatId: string | null;
    audioFormatId: string | null;
  };
  requestId?: string; // Unique ID for tracking individual downloads
  title?: string;
}

/**
 * Single download request with all options
 */
export interface SingleDownloadRequest extends DownloadRequest {
  requestId: string;
}

/**
 * Response payload after download attempt.
 */
export interface DownloadResponse {
  success: boolean;
  message: string;
  filePath?: string;
  cancelled?: boolean;
}

export interface BatchDownloadItemResult {
  url: string;
  requestId: string;
  success: boolean;
  cancelled?: boolean;
  filePath?: string;
  message: string;
}

export interface BatchDownloadSummary {
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  results: BatchDownloadItemResult[];
}

/**
 * Video information from yt-dlp
 */
export interface PostImageInfo { id: string; title: string; imageUrl: string; thumbnail: string; originalUrl: string; }

export interface ImageDownloadSummary { total: number; succeeded: Array<{ url: string; filePath: string }>; failed: Array<{ url: string; message: string }>; }

export interface VideoInfo {
  id: string;
  title: string;
  thumbnail: string;
  duration: number;
  uploader: string;
  view_count?: number;
  /** Unix epoch seconds when the platform exposes/implies publication time. */
  timestamp?: number;
  originalUrl?: string; // Store original URL with parameters
  aiDisclosures?: AiVideoDisclosure[];
  aiDisclosureMetadataAvailable?: boolean;
}

export type AiMediaStatus = 'confirmed' | 'likely' | 'uncertain' | 'not_ai' | 'unavailable';
export type AiAssistedStatus = 'indicated' | 'not_indicated' | 'unknown';
export type AiEvidenceGrade = 'direct' | 'indirect' | 'conflicting' | 'none' | 'unavailable';
export type AiDisclosureSource = 'platform_label' | 'creator_disclosure' | 'creator_title' | 'creator_description';
export type AiEvidenceReasonCode =
  | 'platform_ai_label'
  | 'creator_media_disclosure'
  | 'multiple_indirect_disclosures'
  | 'conflicting_media_disclosures'
  | 'indirect_media_disclosure'
  | 'no_media_disclosure'
  | 'ai_assisted_only'
  | 'ai_assistance_indicated'
  | 'metadata_unavailable';

export interface AiVideoDisclosure {
  source: AiDisclosureSource;
  text: string;
  url?: string;
}

export interface AiVideoEvidenceResult {
  aiMediaStatus: AiMediaStatus;
  aiAssistedStatus: AiAssistedStatus;
  evidence: AiVideoDisclosure[];
  reasonCodes: AiEvidenceReasonCode[];
  classificationMethod: 'public-metadata-rules-v1';
  evidenceGrade: AiEvidenceGrade;
}

export type AiVideoDiscoverySort = 'relevance' | 'popularity';

export interface AiVideoDiscoveryRequest {
  query?: string;
  platform?: VideoSearchScope;
  limit: number;
  status?: AiMediaStatus;
  sort?: AiVideoDiscoverySort;
}

export interface AiVideoDiscoveryCandidate extends VideoSearchVideo, AiVideoEvidenceResult {
  canonicalUrl: string;
  matchedQueries: string[];
  popularityScore?: number;
  popularityBasis: 'view_count_percentile' | 'unknown';
  discoveryRank: number;
}

export interface AiVideoDiscoverySourceReport extends VideoSearchSource {
  query: string;
}

export interface AiVideoDiscoveryResponse {
  query?: string;
  platform: VideoSearchScope;
  candidates: AiVideoDiscoveryCandidate[];
  sourceReports: AiVideoDiscoverySourceReport[];
  partialFailure: boolean;
  error?: string;
}
export type VideoSearchPlatform =
  | 'youtube' | 'twitter' | 'instagram' | 'reddit' | 'threads' | 'tiktok' | 'vimeo'
  | 'bilibili' | 'dailymotion' | 'nicovideo' | 'ok' | 'vkvideo';
export type VideoSearchScope = VideoSearchPlatform | 'all';
export type VideoSearchMethod = 'native' | 'native-auth' | 'web-index' | 'api';

/**
 * Why an X/Twitter item failed. Kept coarse on purpose: the UI shows a hint and
 * the retry ladder decides from it, without exposing raw yt-dlp output.
 */
export type XFailureReason =
  | 'login-wall'
  | 'sensitive-media'
  | 'protected-account'
  | 'rate-limited'
  | 'deleted'
  | 'geo-blocked'
  | 'no-video'
  | 'index-blocked'
  | 'chrome-missing';

export interface VideoSearchRequest {
  platform?: VideoSearchScope;
  query: string;
  /** Total number of returned results, including integrated searches. */
  limit?: number;
}

export interface VideoSearchProviderResult {
  videos: VideoInfo[];
  method: VideoSearchMethod;
  searchUrl: string;
  nativeError?: string;
  /** Which session produced these results, when the provider used one. */
  session?: 'anonymous' | 'user-cookies' | 'api-token';
}

export interface VideoSearchSource {
  platform: VideoSearchPlatform;
  method: VideoSearchMethod;
  searchUrl: string;
  count: number;
  error?: string;
  nativeError?: string;
  /** Which session produced these results. Never implies credentials were reused silently. */
  session?: 'anonymous' | 'user-cookies' | 'api-token';
}

export interface VideoSearchVideo extends VideoInfo {
  platform: VideoSearchPlatform;
  searchMethod: VideoSearchMethod;
}

export interface VideoSearchResponse {
  platform: VideoSearchScope;
  query: string;
  videos: VideoSearchVideo[];
  sources: VideoSearchSource[];
  searchUrl?: string;
  error?: string;
}

export type SearchSourceStatus = 'ok' | 'empty' | 'failed';
export type SearchJsonStatus = 'ok' | 'empty' | 'partial' | 'failed';

export interface SearchCandidateMetrics {
  views: number | null;
  publishedAt: string | null;
}

export interface SearchJsonSource extends VideoSearchSource {
  status: SearchSourceStatus;
}

export interface SearchJsonVideo extends VideoSearchVideo {
  metrics?: SearchCandidateMetrics;
}

export interface SearchJsonResponse extends Omit<VideoSearchResponse, 'videos' | 'sources'> {
  status: SearchJsonStatus;
  sources: SearchJsonSource[];
  videos: SearchJsonVideo[];
}

/**
 * Download progress update
 */
export interface DownloadProgress {
  requestId: string;
  url: string;
  status: 'pending' | 'downloading' | 'completed' | 'error' | 'cancelled';
  progress: number;
  speed?: string;
  eta?: string;
  error?: string;
  title?: string;
  filePath?: string;
}



export interface CodexVisionModel {
  id: string;
  name: string;
  description: string;
  acceptsImages: true;
  defaultReasoningEffort: string;
}

export interface CodexVisionSettings {
  modelID: string;
  binaryPath: string;
}

export interface UpdateSettings {
  autoUpdate: boolean;
  checkInterval: number;
  notifyOnUpdateReady: boolean;
}

export type AppUpdateEventType =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'download-progress'
  | 'downloaded'
  | 'error';

export interface AppUpdateEvent {
  type: AppUpdateEventType;
  version?: string;
  releaseDate?: string;
  downloadedFile?: string;
  percent?: number;
  bytesPerSecond?: number;
  transferred?: number;
  total?: number;
  message?: string;
  stack?: string;
  /**
   * How the downloaded update is applied. 'restart' means electron-updater
   * installs on restart (Windows NSIS, Linux AppImage). 'installer' means the
   * downloaded file is a manual installer (unsigned macOS DMG) the user opens
   * and installs by hand — a restart alone never applies it.
   */
  installationMode?: 'restart' | 'installer';
}

export interface NetworkStatusEvent {
  online: boolean;
  message: string;
}

/**
 * Download settings stored in electron-store
 */
export interface DownloadSettings {
  downloadsDirectory: string | null;
  qualityPreferences: DownloadQualityPreferences;
  formatOverrides: {
    videoFormatId: string | null;
    audioFormatId: string | null;
  };
  notifyPerItemInBatch: boolean;
}

/**
 * Download history entry
 */
export interface DownloadHistoryEntry {
  id: string;
  url: string;
  title: string;
  timestamp: number;
  status: 'success' | 'error';
  filePath: string | null;
  errorMessage?: string;
  format: HistoryOutputFormat;
}

/**
 * Available format option from yt-dlp -F
 */
export interface FormatOption {
  formatId: string;
  ext?: string;
  resolution?: string;
  width?: number;
  height?: number;
  fps?: number;
  vcodec?: string;
  acodec?: string;
  abrKbps?: number;
  tbrKbps?: number;
  filesizeBytes?: number;
  filesizeApproxBytes?: number;
  note?: string;
}

/**
 * Available formats response
 */
export interface AvailableFormats {
  video: FormatOption[];
  audio: FormatOption[];
}

/**
 * Type definition for window.api object exposed via preload script.
 */
export interface IElectronAPI {
  setCookiesPath?: (path: string) => Promise<void>;
  downloadVideo: (data: DownloadRequest) => Promise<DownloadResponse>;
  downloadMultiple: (
    urls: string[],
    format: 'mp4' | 'mp3',
    quality?: DownloadQualityPreferences,
    titles?: string[],
    formatOverrides?: { videoFormatId: string | null; audioFormatId: string | null },
    notifyPerItemInBatch?: boolean,
  ) => Promise<BatchDownloadSummary>;
  downloadSingle: (data: SingleDownloadRequest) => Promise<DownloadResponse>;
  cancelDownload?: (requestId?: string) => Promise<{ cancelledIds: string[] }>;
  notifyRendererReady?: () => void;
  getVideoInfo: (url: string) => Promise<VideoInfo>;
  getPostImages: (url: string) => Promise<PostImageInfo[]>;
  downloadImages: (items: Array<{ url: string; title: string }>) => Promise<ImageDownloadSummary>;
  getPlaylistInfo: (url: string) => Promise<VideoInfo[]>;
  searchVideos: (request: VideoSearchRequest) => Promise<VideoSearchResponse>;
  discoverAiVideos: (request: AiVideoDiscoveryRequest) => Promise<AiVideoDiscoveryResponse>;
  getAvailableFormats: (url: string) => Promise<FormatOption[]>;
  openDownloadsFolder: () => Promise<void>;
  onDownloadProgress: (callback: (progress: DownloadProgress) => void) => () => void;
  offDownloadProgress?: (callback: (progress: DownloadProgress) => void) => void;
  getTranscriptLanguages: (url: string) => Promise<CaptionLanguage[]>;
  getGitHubStarState: () => Promise<GitHubStarState>;
  starFluctoRepo: () => Promise<GitHubStarResult>;
  saveGitHubToken: (token: string) => Promise<void>;
  getTranscriptSettings: () => Promise<TranscriptSettings>;
  setTranscriptSettings: (settings: TranscriptSettings) => Promise<void>;
  getXSession: () => Promise<XSessionSettings>;
  getXSessionInfo: () => Promise<XSessionInfo>;
  setXSession: (settings: XSessionSettings) => Promise<XSessionSettings>;
  pickXCookiesFile: () => Promise<string | null>;
  openXLogin: () => Promise<{ cookieCount: number; authExpiresAt: string | null }>;
  clearXSession: () => Promise<XSessionSettings>;
  getXApiStatus: () => Promise<{ configured: boolean; source: 'stored' | 'env' | null }>;
  setXApiToken: (token: string) => Promise<{ configured: boolean }>;
  pickCookiesFile: () => Promise<string | null>;
  convertTranscriptToMarkdown: (request: TranscriptRequest) => Promise<TranscriptMarkdownResponse>;
  convertMultipleTranscriptsToMarkdown: (requests: TranscriptRequest[]) => Promise<TranscriptBatchSummary>;
  onTranscriptProgress: (callback: (progress: TranscriptProgress) => void) => () => void;
  offTranscriptProgress?: (callback: (progress: TranscriptProgress) => void) => void;
  readBatchFile: () => Promise<string[] | null>;
  getCodexVisionSettings: () => Promise<CodexVisionSettings>;
  saveCodexVisionSettings: (settings: CodexVisionSettings) => Promise<void>;
  listCodexVisionModels: (binaryPath?: string) => Promise<CodexVisionModel[]>;
  pickCodexBinary?: () => Promise<string | null>;
  pickAnalysisVideo: () => Promise<string | null>;
  pickTimelineJobDirectory: () => Promise<string | null>;
  loadTimelineJob: (dir: string) => Promise<TimelineJobResult>;
  /** A fresh `flucto-media://` URL for a video the user picks after the original moved. */
  selectTimelineVideo: () => Promise<string | null>;
  pickAnalysisCraftDirectory: () => Promise<string | null>;
  getDefaultAnalysisOutputDirectory: () => Promise<string>;
  pickAnalysisOutputDirectory: () => Promise<string | null>;
  startCraftAnalysis: (request: { videoPath?: string; videoUrl?: string; confirmDownload?: boolean; craftDir: string; outputBaseDir: string; allowVision: boolean; maxApiCalls: number }) => Promise<AnalysisResult>;
  onCraftAnalysisProgress: (callback: (progress: AnalysisProgress) => void) => () => void;
  offCraftAnalysisProgress: (callback: (progress: AnalysisProgress) => void) => void;
  getUpdateSettings: () => Promise<UpdateSettings>;
  saveUpdateSettings: (settings: UpdateSettings) => Promise<void>;
  getAppUpdateState: () => Promise<AppUpdateEvent>;
  checkAppUpdates: (force?: boolean) => Promise<void>;
  downloadAppUpdate: () => Promise<void>;
  installAppUpdate: () => Promise<void>;
  onAppUpdateEvent: (callback: (event: AppUpdateEvent) => void) => () => void;
  offAppUpdateEvent?: (callback: (event: AppUpdateEvent) => void) => void;
  checkBinaryUpdates: () => Promise<void>;
  onNetworkStatusChange: (callback: (status: NetworkStatusEvent) => void) => () => void;
  offNetworkStatusChange?: (callback: (status: NetworkStatusEvent) => void) => void;
  getDownloadSettings: () => Promise<DownloadSettings>;
  setDownloadSettings: (settings: DownloadSettings) => Promise<void>;
  setDownloadDirectory: (path: string | null) => Promise<void>;
  selectDownloadDirectory: () => Promise<string | null>;
  getDownloadHistory: () => Promise<DownloadHistoryEntry[]>;
  clearDownloadHistory: () => Promise<void>;
}

// Global window extension
declare global {
  interface Window {
    api: IElectronAPI;
  }
}
