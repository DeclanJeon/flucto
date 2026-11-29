import React, { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  BellRing,
  Download,
  Plus,
  Loader2,
  Settings2,
  Youtube,
  FileText,
  ListVideo,
  Globe,
  Grid3X3,
  List,
  Square,
  X,
} from 'lucide-react';
import { VideoPreview } from './VideoPreview';
import { VideoPreviewList } from './VideoPreviewList';
import { DownloadProgress } from './DownloadProgress';
import { DownloadSettings } from './DownloadSettings';
import { DownloadHistory } from './DownloadHistory';
import { TranscriptProgress } from './TranscriptProgress';
import { TranscriptSettings } from './TranscriptSettings';
import { HeaderToolbar } from './HeaderToolbar';
import { useDownloadMonitor } from '../hooks/useDownloadMonitor';
import { useStatusBanner } from '../hooks/useStatusBanner';
import { VideoSearch } from './VideoSearch';
import { AiVideoDiscovery } from './AiVideoDiscovery';
import type { AppUpdateEvent, DownloadSettings as DownloadSettingsType, FormatOption, MediaOutputMode, TranscriptProgress as TranscriptProgressType, TranscriptSettings as TranscriptSettingsType, VideoInfo } from '../../../shared/types';

// [수정] 범용 URL 클리너 (YouTube ID 추출 로직 제거 및 범용화)
const cleanMediaUrl = (url: string): string | null => {
  try {
    const trimmed = url.trim();
    if (!trimmed) return null;

    // 기본적으로 http/https로 시작하는지 확인
    if (!trimmed.startsWith('http')) {
        return `https://${trimmed}`;
    }
    return trimmed;
  } catch {
    return null;
  }
};

// [수정] 플랫폼 아이콘 도우미 (TikTok 제거, Reddit/Bilibili 추가)
const getPlatformIcon = (url: string) => {
    if (url.includes('youtube') || url.includes('youtu.be')) return <Youtube size={18} className="text-red-500" />;
    if (url.includes('twitter') || url.includes('x.com')) return <span className="text-white font-bold text-xs">𝕏</span>;
    if (url.includes('instagram')) return <span className="text-purple-500 font-bold text-xs">IG</span>;
    // [추가] Reddit
    if (url.includes('reddit.com') || url.includes('redd.it')) return <span className="text-orange-500 font-bold text-xs">Reddit</span>;
    // [추가] Bilibili
    if (url.includes('bilibili.com')) return <span className="text-sky-400 font-bold text-xs">Bili</span>;

    return <Globe size={18} className="text-blue-400" />;
};

export const MainDownloader: React.FC = () => {
  const [url, setUrl] = useState('');
  const [outputMode, setOutputMode] = useState<MediaOutputMode>('mp4');
  const [videos, setVideos] = useState<VideoInfo[]>([]);
  const [searchMode, setSearchMode] = useState<'search' | 'discovery'>('search');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('list');

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const cancelBatchRequestedRef = useRef(false);
  const [batchProgress, setBatchProgress] = useState<{current: number, total: number} | null>(null);

  const { downloadProgress, dismissProgress, clearFinishedProgress } = useDownloadMonitor();
  const [transcriptProgress, setTranscriptProgress] = useState<Record<string, TranscriptProgressType>>({});
  const { statusMessage, showStatus, clearStatus } = useStatusBanner();
  const [appliedSummary, setAppliedSummary] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showStatusPanel, setShowStatusPanel] = useState(true);
  const [appUpdateEvent, setAppUpdateEvent] = useState<AppUpdateEvent>({ type: 'idle' });
  const [updateActionBusy, setUpdateActionBusy] = useState(false);
  const [downloadSettings, setDownloadSettings] = useState<DownloadSettingsType>({
    downloadsDirectory: null,
    qualityPreferences: {
      video: '1080p',
      audio: '320kbps',
    },
    formatOverrides: {
      videoFormatId: null,
      audioFormatId: null,
    },
    notifyPerItemInBatch: false,
  });
  const [transcriptSettings, setTranscriptSettings] = useState<TranscriptSettingsType>({
    language: 'en',
    includeTimestamps: true,
    includeMetadata: true,
    paragraphGapSeconds: 3,
    saveMarkdownFile: true,
    copyMarkdownToClipboard: false,
  });

  const handleReviewWrite = () => {
    window.open('https://reviewlink.ponslink.online/write', '_blank', 'noopener,noreferrer');
  };

  useEffect(() => {
    const loadSettings = async () => {
      try {
        const saved = await window.api.getDownloadSettings();
        setDownloadSettings(saved);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        showStatus(`❌ Failed to load settings: ${message}`);
      }
    };
    void loadSettings();
  }, [showStatus]);

  useEffect(() => {
    const loadTranscriptSettings = async () => {
      try {
        const saved = await window.api.getTranscriptSettings();
        setTranscriptSettings(saved);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        showStatus(`❌ Failed to load transcript settings: ${message}`);
      }
    };
    void loadTranscriptSettings();
  }, [showStatus]);

  useEffect(() => {
    const handleTranscriptProgress = (progress: TranscriptProgressType) => {
      setTranscriptProgress((prev) => ({ ...prev, [progress.requestId]: progress }));
    };

    const unsubscribe = window.api.onTranscriptProgress(handleTranscriptProgress);
    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      } else {
        window.api.offTranscriptProgress?.(handleTranscriptProgress);
      }
    };
  }, []);

  useEffect(() => {
    const handleAppUpdateEvent = (event: AppUpdateEvent) => {
      setAppUpdateEvent(event);
    };

    const unsubscribe = window.api.onAppUpdateEvent(handleAppUpdateEvent);
    void window.api
      .getAppUpdateState()
      .then((event) => {
        setAppUpdateEvent(event);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        showStatus(`❌ Failed to load app update state: ${message}`);
      });

    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      } else {
        window.api.offAppUpdateEvent?.(handleAppUpdateEvent);
      }
    };
  }, [showStatus]);

  useEffect(() => {
    window.api.notifyRendererReady?.();
  }, []);

  const formatBytesLabel = (bytes?: number): string => {
    if (!bytes || bytes <= 0) {
      return 'size unknown';
    }
    const mb = bytes / (1024 * 1024);
    if (mb < 1024) {
      return `~${mb.toFixed(1)} MB`;
    }
    return `~${(mb / 1024).toFixed(2)} GB`;
  };

  const inferBytesFromAbr = (abrKbps?: number, durationSec?: number): number | undefined => {
    if (!abrKbps || !durationSec) {
      return undefined;
    }
    return (abrKbps * 1000 / 8) * durationSec;
  };

  const estimateAppliedSummary = async (targetUrl: string, durationSec?: number): Promise<string> => {
    const sourceVideo = downloadSettings.formatOverrides.videoFormatId
      ? `Format ID ${downloadSettings.formatOverrides.videoFormatId}`
      : `Preset ${downloadSettings.qualityPreferences.video}`;
    const sourceAudio = downloadSettings.formatOverrides.audioFormatId
      ? `Format ID ${downloadSettings.formatOverrides.audioFormatId}`
      : `Preset ${downloadSettings.qualityPreferences.audio}`;

    try {
      const formats = await window.api.getAvailableFormats(targetUrl);
      const videoFormats = formats.filter((format) => format.vcodec && format.vcodec !== 'none');
      const audioFormats = formats.filter((format) => format.acodec && format.acodec !== 'none');

      if (outputMode === 'mp4') {
        let selected: FormatOption | undefined;
        if (downloadSettings.formatOverrides.videoFormatId) {
          selected = videoFormats.find((f) => f.formatId === downloadSettings.formatOverrides.videoFormatId);
        } else {
          const targetHeight: Record<string, number> = {
            '4k': 2160,
            '1440p': 1440,
            '1080p': 1080,
            '720p': 720,
            '480p': 480,
            '360p': 360,
            worst: 0,
          };
          const sorted = [...videoFormats].sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
          if (downloadSettings.qualityPreferences.video === 'worst') {
            selected = [...sorted].reverse()[0];
          } else {
            const target = targetHeight[downloadSettings.qualityPreferences.video];
            selected = sorted.find((f) => (f.height ?? 0) <= target) ?? sorted[0];
          }
        }
        const bytes = selected?.filesizeBytes ?? selected?.filesizeApproxBytes;
        return `Applied (MP4): ${sourceVideo} | Estimated: ${formatBytesLabel(bytes)}`;
      }

      let selected: FormatOption | undefined;
      if (downloadSettings.formatOverrides.audioFormatId) {
        selected = audioFormats.find((f) => f.formatId === downloadSettings.formatOverrides.audioFormatId);
      } else {
        const targetAbr: Record<string, number> = {
          '320kbps': 320,
          '256kbps': 256,
          '192kbps': 192,
          '128kbps': 128,
          '64kbps': 64,
          worst: 0,
        };
        const sorted = [...audioFormats].sort((a, b) => (b.abrKbps ?? 0) - (a.abrKbps ?? 0));
        if (downloadSettings.qualityPreferences.audio === 'worst') {
          selected = [...sorted].reverse()[0];
        } else {
          const target = targetAbr[downloadSettings.qualityPreferences.audio];
          selected = sorted.find((f) => (f.abrKbps ?? 0) <= target) ?? sorted[0];
        }
      }
      const bytes = selected?.filesizeBytes ?? selected?.filesizeApproxBytes ?? inferBytesFromAbr(selected?.abrKbps, durationSec);
      return `Applied (MP3): ${sourceAudio} | Estimated: ${formatBytesLabel(bytes)}`;
    } catch {
      return `Applied (${outputMode.toUpperCase()}): ${outputMode === 'mp4' ? sourceVideo : sourceAudio} | Estimated: size unknown`;
    }
  };

  // [수정] URL 처리 로직 (YouTube Playlist 감지 로직만 유지하고 나머지는 범용 처리)
  const processUrl = async (rawUrl: string): Promise<VideoInfo[]> => {
    const cleanUrl = cleanMediaUrl(rawUrl);
    if (!cleanUrl) throw new Error('Invalid URL');

    if (outputMode === 'images') {
      const images = await window.api.getPostImages(cleanUrl);
      return images.map((image) => ({ id: image.imageUrl, title: image.title, thumbnail: image.thumbnail, duration: 0, uploader: '', originalUrl: image.imageUrl }));
    }

    // YouTube Playlist만 특별 취급 (list 파라미터 확인)
    const isYoutubePlaylist = (cleanUrl.includes('youtube.com') || cleanUrl.includes('youtu.be')) && cleanUrl.includes('list=');

    if (isYoutubePlaylist) {
      const playlistItems = await window.api.getPlaylistInfo(cleanUrl);
      return playlistItems;
    } else {
      // 그 외 모든 URL(Twitter, TikTok, Instagram, YouTube Single)은 단일 처리 시도
      const videoInfo = await window.api.getVideoInfo(cleanUrl);
      return [{ ...videoInfo, originalUrl: cleanUrl }];
    }
  };

  const handleAddVideo = async () => {
    const trimmedUrl = url.trim();
    if (!trimmedUrl) return;

    setIsAnalyzing(true);
    showStatus('🔍 Analyzing Media URL...');

    try {
      const newVideos = await processUrl(trimmedUrl);

      setVideos((prev) => {
        const existingIds = new Set(prev.map(v => v.id));
        const uniqueNewVideos = newVideos.filter(v => !existingIds.has(v.id));
        return [...prev, ...uniqueNewVideos];
      });

      showStatus(`✅ Added ${newVideos.length} media item(s)!`, 2000);
      setUrl('');
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Error: ${message}`, 4000);
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleAddSearchResult = (video: VideoInfo) => {
    setVideos((previous) => previous.some((item) => item.originalUrl === video.originalUrl)
      ? previous : [...previous, video]);
  };

  const handleBatchFile = async () => {
    try {
      const urls = await window.api.readBatchFile();
      if (!urls || urls.length === 0) return;

      setBatchProgress({ current: 0, total: urls.length });
      clearStatus();

      const seenIds = new Set(videos.map((v) => v.id));
      let totalAdded = 0;
      let failCount = 0;

      for (let i = 0; i < urls.length; i++) {
        const rawUrl = urls[i];
        setBatchProgress({ current: i + 1, total: urls.length });

        try {
          const newVideos = await processUrl(rawUrl);
          const uniqueNewVideos = newVideos.filter((v) => !seenIds.has(v.id));
          for (const item of uniqueNewVideos) {
            seenIds.add(item.id);
          }
          totalAdded += uniqueNewVideos.length;
          if (uniqueNewVideos.length > 0) {
            setVideos((prev) => {
              const existingIds = new Set(prev.map((v) => v.id));
              const additions = uniqueNewVideos.filter((v) => !existingIds.has(v.id));
              return additions.length > 0 ? [...prev, ...additions] : prev;
            });
          }
        } catch (error) {
          console.error(`Failed to load ${rawUrl}`, error);
          failCount++;
        }
      }
      setBatchProgress(null);
      showStatus(
        failCount > 0
          ? `✅ Batch complete: ${totalAdded} items added. ${failCount} failed.`
          : `✅ Batch complete: ${totalAdded} items added.`,
        4000,
      );
    } catch (error: unknown) {
      setBatchProgress(null);
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Batch File Error: ${message}`, 4000);
    }
  };

  const handleRemoveVideo = (index: number) => {
    setVideos((prev) => prev.filter((_, i) => i !== index));
  };

  const handleCancelDownload = async (requestId?: string) => {
    if (!requestId) {
      cancelBatchRequestedRef.current = true;
    }
    try {
      await window.api.cancelDownload?.(requestId);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Failed to cancel download: ${message}`, 4000);
    }
  };

  const handleOpenDownloadsFolder = async () => {
    try {
      await window.api.openDownloadsFolder();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Failed to open downloads folder: ${message}`, 4000);
    }
  };

  const handleDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (videos.length === 0) return;

    cancelBatchRequestedRef.current = false;
    setIsDownloading(true);
    showStatus(outputMode === 'md' ? '📝 Initializing Markdown conversion...' : outputMode === 'images' ? '🖼️ Downloading images...' : '🚀 Initializing downloads...');

    try {
      // id가 없는 경우(일부 사이트) 대비 안전장치
      const downloadUrls = videos.map((v) => v.originalUrl || `https://www.youtube.com/watch?v=${v.id}`);
      const downloadTitles = videos.map((v) => v.title || (v.originalUrl || v.id));
      if (outputMode === 'images') {
        const result = await window.api.downloadImages(videos.map((video) => ({ url: video.originalUrl || '', title: video.title })));
        setAppliedSummary('Images saved: ' + result.succeeded.length + '/' + result.total + '; ' + result.failed.length + ' failed.');
        if (result.failed.length) {
          const failedUrls = new Set(result.failed.map((item) => item.url));
          setVideos((items) => items.filter((item) => failedUrls.has(item.originalUrl || '')));
          showStatus('Saved ' + result.succeeded.length + '/' + result.total + ' images; failures remain queued.', 4000);
        } else {
          setVideos([]);
          showStatus('Saved all ' + result.succeeded.length + ' images.', 3000);
        }
      } else if (outputMode === 'md') {
        const summary = await window.api.convertMultipleTranscriptsToMarkdown(
          videos.map((video) => ({
            url: video.originalUrl || `https://www.youtube.com/watch?v=${video.id}`,
            requestId: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            title: video.title,
            settings: transcriptSettings,
          })),
        );
        setAppliedSummary(
          summary.failed > 0
            ? `Markdown conversion finished: ${summary.succeeded}/${summary.total} ok · ${summary.failed} failed. See status panel for details.`
            : `Markdown conversion finished: ${summary.succeeded}/${summary.total} ok. See status panel for per-item results.`,
        );
        if (summary.failed > 0) {
          if (summary.failedUrls && summary.failedUrls.length > 0) {
            const failedUrlSet = new Set(summary.failedUrls);
            setVideos((items) =>
              items.filter((item) => failedUrlSet.has(item.originalUrl || `https://www.youtube.com/watch?v=${item.id}`)),
            );
          }
          showStatus(`⚠️ Markdown finished: ${summary.succeeded}/${summary.total} ok, ${summary.failed} failed remain queued.`, 4000);
        } else {
          setVideos([]);
          showStatus(`✅ Markdown conversion complete (${summary.succeeded}/${summary.total})!`, 3000);
        }
      } else {
        const summary = await estimateAppliedSummary(downloadUrls[0], videos[0]?.duration);
        if (cancelBatchRequestedRef.current) {
          showStatus('⏹️ Download cancelled.', 3000);
          return;
        }
        setAppliedSummary(summary);
        const batchSummary = await window.api.downloadMultiple(
          downloadUrls,
          outputMode,
          downloadSettings.qualityPreferences,
          downloadTitles,
          downloadSettings.formatOverrides,
          downloadSettings.notifyPerItemInBatch,
        );
        const retainUrls = new Set(
          batchSummary.results
            .filter((item) => !item.success)
            .map((item) => item.url),
        );
        if (retainUrls.size > 0) {
          setVideos((items) =>
            items.filter((item) => retainUrls.has(item.originalUrl || `https://www.youtube.com/watch?v=${item.id}`)),
          );
          const parts = [`${batchSummary.succeeded}/${batchSummary.total} completed`];
          if (batchSummary.failed > 0) parts.push(`${batchSummary.failed} failed`);
          if (batchSummary.cancelled > 0) parts.push(`${batchSummary.cancelled} cancelled`);
          showStatus(`⚠️ Download finished: ${parts.join(', ')}. Remaining items stayed in queue.`, 5000);
        } else {
          setVideos([]);
          showStatus(`✅ Downloaded ${batchSummary.succeeded}/${batchSummary.total} item(s)!`, 3000);
        }
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Download failed: ${message}`, 4000);
    } finally {
      setIsDownloading(false);
    }
  };

  const handleDownloadSettingsChange = async (settings: DownloadSettingsType) => {
    try {
      await window.api.setDownloadSettings(settings);
      setDownloadSettings(settings);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Failed to save download settings: ${message}`, 4000);
    }
  };

  const handleTranscriptSettingsChange = async (settings: TranscriptSettingsType) => {
    try {
      await window.api.setTranscriptSettings(settings);
      setTranscriptSettings(settings);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Failed to save transcript settings: ${message}`, 4000);
    }
  };

  const handleIndividualDownload = async (video: VideoInfo) => {
    const targetUrl = video.originalUrl || `https://www.youtube.com/watch?v=${video.id}`;
    const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    try {
      if (outputMode === 'images') {
        const response = await window.api.downloadImages([{ url: targetUrl, title: video.title }]);
        if (response.failed.length) throw new Error(response.failed[0].message);
        setAppliedSummary('Image saved: ' + (response.succeeded[0]?.filePath || 'download complete'));
        return;
      }
      if (outputMode === 'md') {
        const response = await window.api.convertTranscriptToMarkdown({
          url: targetUrl,
          requestId,
          title: video.title,
          settings: transcriptSettings,
        });
        setAppliedSummary(response.success ? `Markdown saved: ${response.filePath ?? 'clipboard only'}` : `Markdown failed: ${response.message}`);
        return;
      }

      const response = await window.api.downloadSingle({
        url: targetUrl,
        format: outputMode,
        requestId,
        quality: downloadSettings.qualityPreferences,
        formatOverrides: downloadSettings.formatOverrides,
        title: video.title,
      });
      if (!response.success) {
        if (response.cancelled) {
          showStatus('⏹️ Download cancelled.', 3000);
        } else {
          showStatus(`❌ Download failed: ${response.message || 'Unknown error'}`, 4000);
        }
        return;
      }
      const summary = await estimateAppliedSummary(targetUrl, video.duration);
      setAppliedSummary(summary);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Download failed: ${message}`, 4000);
    }
  };

  const handleCheckAppUpdates = async () => {
    setUpdateActionBusy(true);
    try {
      await window.api.checkAppUpdates(true);
      showStatus('🔍 Checking for app updates...', 2000);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Failed to check app updates: ${message}`, 4000);
    } finally {
      setUpdateActionBusy(false);
    }
  };

  const handleDownloadAppUpdate = async () => {
    setUpdateActionBusy(true);
    try {
      await window.api.downloadAppUpdate();
      showStatus('⬇️ Downloading app update...', 2000);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Failed to download app update: ${message}`, 4000);
    } finally {
      setUpdateActionBusy(false);
    }
  };

  const handleInstallAppUpdate = async () => {
    setUpdateActionBusy(true);
    try {
      await window.api.installAppUpdate();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      showStatus(`❌ Failed to install app update: ${message}`, 4000);
    } finally {
      setUpdateActionBusy(false);
    }
  };

  const updateSummaryLabel = (() => {
    switch (appUpdateEvent.type) {
      case 'checking':
        return 'Checking for app updates...';
      case 'available':
        return `Update available: v${appUpdateEvent.version ?? 'new version'}`;
      case 'not-available':
        return 'You are on the latest app version.';
      case 'download-progress': {
        const progress = typeof appUpdateEvent.percent === 'number' ? `${appUpdateEvent.percent.toFixed(1)}%` : 'starting';
        return `Downloading app update: ${progress}`;
      }
      case 'downloaded':
        return appUpdateEvent.installationMode === 'installer'
          ? `Update ready: v${appUpdateEvent.version ?? 'new version'}. Open the DMG and drag Flucto to Applications.`
          : `Update ready: v${appUpdateEvent.version ?? 'new version'}. Restart to apply.`;
      case 'error':
        return `App update error: ${appUpdateEvent.message ?? 'unknown error'}`;
      default:
        return 'Auto-update checks GitHub releases for newer app versions.';
    }
  })();

  const isLoading = isAnalyzing || (batchProgress !== null);
  const progressItems = Object.values(downloadProgress);
  const hasFinishedDownloads = progressItems.some(
    (item) => item.status === 'completed' || item.status === 'error' || item.status === 'cancelled',
  );
  const hasStatusContent = Boolean(statusMessage || batchProgress || progressItems.length > 0 || Object.keys(transcriptProgress).length > 0 || appliedSummary);

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#0d0d0d] text-gray-100 font-sans selection:bg-blue-500/30">
      <div className="bg-noise" />
      <HeaderToolbar
        showStatusPanel={showStatusPanel}
        onReviewWrite={handleReviewWrite}
        onToggleHistory={() => setShowHistory((prev) => !prev)}
        onToggleSettings={() => setShowSettings((prev) => !prev)}
        onOpenDownloadsFolder={() => void handleOpenDownloadsFolder()}
        onToggleStatusPanel={() => setShowStatusPanel((prev) => !prev)}
      />

      {/* Main Content */}
      <main className="pt-32 pb-24 px-6 max-w-5xl mx-auto flex flex-col items-center">

        {/* Hero Section */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8 }}
          className="text-center mb-12 space-y-4"
        >
          <h2 className="text-blue-500 font-semibold tracking-wide text-sm uppercase">
            Signal-to-Signal Media Flow
          </h2>
          <h1 className="text-5xl md:text-7xl font-bold tracking-tight text-white leading-[1.1]">
            Any Platform.<br />
            <span className="text-transparent bg-clip-text bg-gradient-to-r from-gray-200 to-gray-500">
              One Downloader.
            </span>
          </h1>
          <p className="text-gray-500 text-sm mt-2">
            Download by URL, or search across 12 sites including YouTube, Threads, X, and Instagram.
          </p>
          <p className="text-gray-400 text-xs md:text-sm max-w-2xl mx-auto">
            Flucto keeps each request auditable and visible: batch queueing, resilient format checks,
            and clean handoff into your download folder.
          </p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="w-full max-w-2xl mb-6 rounded-2xl border border-white/10 bg-[#1c1c1e]/85 px-4 py-4"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 rounded-lg bg-blue-500/20 p-2 text-blue-300">
                <BellRing size={16} />
              </div>
              <div className="space-y-1">
                <p className="text-xs uppercase tracking-wide text-blue-300">App Updates</p>
                <p className="text-sm text-gray-200">{updateSummaryLabel}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCheckAppUpdates}
                disabled={updateActionBusy || appUpdateEvent.type === 'checking'}
                className="rounded-full border border-white/15 px-3 py-1.5 text-xs text-gray-200 hover:border-white/35 hover:text-white disabled:opacity-50"
              >
                Check now
              </button>

              {(appUpdateEvent.type === 'available' || appUpdateEvent.type === 'download-progress') && (
                <button
                  type="button"
                  onClick={handleDownloadAppUpdate}
                  disabled={updateActionBusy || appUpdateEvent.type === 'download-progress'}
                  className="rounded-full bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {appUpdateEvent.type === 'download-progress' ? 'Downloading...' : 'Download update'}
                </button>
              )}

              {appUpdateEvent.type === 'downloaded' && (
                <button
                  type="button"
                  onClick={handleInstallAppUpdate}
                  disabled={updateActionBusy}
                  className="rounded-full bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {appUpdateEvent.installationMode === 'installer' ? 'Open installer' : 'Restart to update'}
                </button>
              )}
            </div>
          </div>
        </motion.div>

        {/* Input Section */}
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: 0.2 }}
          className="w-full max-w-2xl relative z-20"
        >
          <div className="relative group flex gap-3">
            <div className="relative flex-1">
                <input
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddVideo()}
                  placeholder="Paste a video URL from any supported platform"
                  className="w-full bg-[#1c1c1e] text-lg text-white placeholder-gray-500 px-6 py-4 rounded-full border border-white/10 focus:border-blue-500/50 focus:ring-4 focus:ring-blue-500/20 outline-none transition-all shadow-2xl disabled:opacity-50"
                  disabled={isLoading || isDownloading}
                />
                <button
                  type="button"
                  onClick={handleAddVideo}
                  disabled={!url.trim() || isLoading || isDownloading}
                  aria-label="Add media URL"
                  className="absolute right-2 top-2 bottom-2 bg-blue-600 hover:bg-blue-500 text-white rounded-full px-4 aspect-square flex items-center justify-center transition-all disabled:opacity-0 disabled:scale-75"
                >
                  {isAnalyzing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
                </button>
            </div>

            {/* Batch Load Button */}
            <button
                type="button"
                onClick={handleBatchFile}
                disabled={isLoading || isDownloading}
                title="Load URL list (.txt)"
                aria-label="Load URL list (.txt)"
                className="bg-[#1c1c1e] border border-white/10 text-gray-400 hover:text-white hover:border-white/30 rounded-full w-14 h-auto flex items-center justify-center transition-all active:scale-95 disabled:opacity-50"
            >
                {batchProgress ? <Loader2 className="animate-spin text-blue-500" aria-hidden="true" /> : <FileText size={20} aria-hidden="true" />}
            </button>
          </div>

          {/* Format Selection */}
          <div className="flex justify-center mt-6 gap-4">
             <div className="bg-[#1c1c1e] p-1 rounded-full border border-white/10 flex items-center">
                {(['mp4', 'mp3', 'images', 'md'] as const).map((mode) => (
                  <button
                    type="button"
                    key={mode}
                    onClick={() => setOutputMode(mode)}
                    className={`px-6 py-1.5 rounded-full text-sm font-medium transition-all ${
                      outputMode === mode
                        ? 'bg-gray-700 text-white shadow-sm'
                        : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    {mode === 'images' ? 'Images' : mode.toUpperCase()}
                  </button>
                ))}
             </div>
             <div className="flex items-center gap-2 text-xs text-gray-500 px-2">
                <Settings2 size={14} />
                <span>{outputMode === 'md' ? 'Captions → Markdown' : outputMode === 'images' ? 'All post images' : 'Best Quality'}</span>
             </div>
          </div>
        </motion.div>

        <div className="w-full max-w-2xl">
          <div className="mt-6 flex gap-2" role="tablist" aria-label="Video search mode">
            <button type="button" role="tab" aria-selected={searchMode === 'search'} onClick={() => setSearchMode('search')}
              className={`rounded-lg px-3 py-2 text-sm ${searchMode === 'search' ? 'bg-blue-600 text-white' : 'bg-white/10 text-gray-300'}`}>
              Search videos
            </button>
            <button type="button" role="tab" aria-selected={searchMode === 'discovery'} onClick={() => setSearchMode('discovery')}
              className={`rounded-lg px-3 py-2 text-sm ${searchMode === 'discovery' ? 'bg-blue-600 text-white' : 'bg-white/10 text-gray-300'}`}>
              AI video discovery
            </button>
          </div>
          {searchMode === 'search' ? (
            <VideoSearch
              disabled={isLoading || isDownloading}
              queuedUrls={new Set(videos.map((video) => video.originalUrl ?? ''))}
              onAdd={handleAddSearchResult}
            />
          ) : (
            <AiVideoDiscovery
              disabled={isLoading || isDownloading}
              queuedUrls={new Set(videos.map((video) => video.originalUrl ?? ''))}
              onAdd={handleAddSearchResult}
            />
          )}
        </div>

        <div className="w-full max-w-2xl mt-6 space-y-4">
          <AnimatePresence>
            {showSettings && outputMode !== 'md' && (
              <DownloadSettings
                key="download-settings"
                settings={downloadSettings}
                onClose={() => setShowSettings(false)}
                onSettingsChange={handleDownloadSettingsChange}
                previewUrl={videos[0] ? (videos[0].originalUrl || `https://www.youtube.com/watch?v=${videos[0].id}`) : undefined}
                previewDurationSeconds={videos[0]?.duration}
                currentFormat={outputMode}
              />
            )}
            {showSettings && outputMode === 'md' && (
              <TranscriptSettings
                key="transcript-settings"
                settings={transcriptSettings}
                onSettingsChange={handleTranscriptSettingsChange}
                previewUrl={videos[0]
                  ? (videos[0].originalUrl || `https://www.youtube.com/watch?v=${videos[0].id}`)
                  : (url || undefined)}
              />
            )}
          </AnimatePresence>

          <AnimatePresence>
            {showHistory && <DownloadHistory />}
          </AnimatePresence>
        </div>

        {/* Download List Section */}
        <div className="w-full mt-16">
          <AnimatePresence>
            {videos.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 20 }}
                className="space-y-8"
              >
                <div className="flex items-center justify-between px-2">
                  <div className="flex items-center gap-4">
                    <div className="flex items-center gap-2">
                      <ListVideo className="text-blue-500" size={24} />
                      <h3 className="text-xl font-semibold text-white">
                        Download List <span className="text-gray-500 text-lg font-normal ml-1">({videos.length})</span>
                      </h3>
                    </div>

                    {/* 뷰어 모드 전환 버튼 */}
                    <div className="bg-[#1c1c1e] p-1 rounded-full border border-white/10 flex items-center">
                      <button
                        type="button"
                        onClick={() => setViewMode('grid')}
                        className={`p-2 rounded-full transition-all ${
                          viewMode === 'grid'
                            ? 'bg-gray-700 text-white shadow-sm'
                            : 'text-gray-400 hover:text-white'
                        }`}
                        title="Grid View"
                        aria-label="Grid View"
                      >
                        <Grid3X3 size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewMode('list')}
                        className={`p-2 rounded-full transition-all ${
                          viewMode === 'list'
                            ? 'bg-gray-700 text-white shadow-sm'
                            : 'text-gray-400 hover:text-white'
                        }`}
                        title="List View"
                        aria-label="List View"
                      >
                        <List size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {isDownloading && (outputMode === 'mp4' || outputMode === 'mp3') && (
                      <button
                        type="button"
                        onClick={() => void handleCancelDownload()}
                        className="rounded-full border border-amber-400/40 bg-amber-500/15 px-5 py-2.5 text-sm font-semibold text-amber-200 hover:bg-amber-500/25 flex items-center gap-2 transition-colors"
                      >
                        <Square size={14} aria-hidden="true" />
                        Cancel All
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleDownload}
                      disabled={isDownloading}
                      className="bg-white text-black hover:bg-gray-200 px-8 py-2.5 rounded-full font-semibold flex items-center gap-2 transition-transform active:scale-95 disabled:opacity-50"
                    >
                      {isDownloading ? (
                        <>
                          <Loader2 className="animate-spin" size={18} aria-hidden="true" />
                          Starting...
                        </>
                      ) : (
                        <>
                          {outputMode === 'md' ? <FileText size={18} aria-hidden="true" /> : <Download size={18} aria-hidden="true" />}
                          {outputMode === 'md' ? 'Convert All' : 'Download All'}
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* 뷰어 모드에 따른 렌더링 */}
                {viewMode === 'grid' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <AnimatePresence>
                      {videos.map((video) => {
                        const itemKey = video.originalUrl ?? `${video.id}-${video.title}`;
                        return (
                        <div key={itemKey} className="relative group">
                          {/* 플랫폼 아이콘 뱃지 */}
                          <div className="absolute top-3 left-3 z-10 bg-black/60 backdrop-blur-sm p-1.5 rounded-md border border-white/10">
                              {getPlatformIcon(video.originalUrl || '')}
                          </div>
                           <VideoPreview
                               info={video}
                               onDownload={handleIndividualDownload}
                                onRemove={() => {
                                  const index = videos.findIndex((item) => item === video);
                                  if (index >= 0) {
                                    handleRemoveVideo(index);
                                 }
                               }}
                           />
                        </div>
                      )})}
                    </AnimatePresence>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <AnimatePresence>
                      {videos.map((video) => {
                        const itemKey = video.originalUrl ?? `${video.id}-${video.title}`;
                        return (
                        <div key={itemKey} className="relative group">
                           <VideoPreviewList
                                info={video}
                                onDownload={handleIndividualDownload}
                                onRemove={() => {
                                  const index = videos.findIndex((item) => item === video);
                                  if (index >= 0) {
                                    handleRemoveVideo(index);
                                 }
                               }}
                           />
                          {/* 플랫폼 아이콘 뱃지 */}
                          <div className="absolute top-3 left-3 z-10 bg-black/60 backdrop-blur-sm p-1.5 rounded-md border border-white/10">
                              {getPlatformIcon(video.originalUrl || '')}
                          </div>
                        </div>
                      )})}
                    </AnimatePresence>
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </main>

      {/* Bottom Status Bar */}
      <AnimatePresence>
        {hasStatusContent && showStatusPanel && (
          <motion.div
            initial={{ y: 100 }}
            animate={{ y: 0 }}
            exit={{ y: 100 }}
            className="fixed bottom-0 left-0 right-0 bg-[#1c1c1e]/90 backdrop-blur-xl border-t border-white/10 p-4 z-50"
          >
            <div className="max-w-3xl mx-auto space-y-3">
              <div className="flex items-center justify-end gap-2">
                {hasFinishedDownloads && (
                  <button
                    type="button"
                    onClick={clearFinishedProgress}
                    className="px-2.5 py-1 rounded-md text-xs text-gray-300 hover:text-white hover:bg-white/10 transition-colors"
                  >
                    Clear finished
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowStatusPanel(false)}
                  className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-white/10"
                  title="Close status panel"
                  aria-label="Close status panel"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              {batchProgress && (
                <div className="space-y-2">
                  <div className="flex justify-between text-xs font-medium text-blue-400">
                    <span>Analyzing URLs...</span>
                    <span>{Math.round((batchProgress.current / batchProgress.total) * 100)}%</span>
                  </div>
                  <div className="w-full bg-gray-700/50 rounded-full h-1.5 overflow-hidden">
                    <motion.div
                      className="h-full bg-blue-500 rounded-full"
                      initial={{ width: 0 }}
                      animate={{ width: `${(batchProgress.current / batchProgress.total) * 100}%` }}
                      transition={{ duration: 0.3 }}
                    />
                  </div>
                  <div className="text-center text-xs text-gray-500">
                    Processing link {batchProgress.current} of {batchProgress.total}
                  </div>
                </div>
              )}

              {statusMessage && !batchProgress && (
                <div className="text-center text-sm font-medium text-gray-300 animate-pulse">
                  {statusMessage}
                </div>
              )}

              {appliedSummary && !batchProgress && (
                <div className="text-center text-xs font-medium text-blue-300 bg-blue-500/10 border border-blue-500/20 rounded-lg px-3 py-2">
                  {appliedSummary}
                </div>
              )}

               <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-h-32 overflow-y-auto custom-scrollbar">
                  {progressItems.map((progress) => (
                     <DownloadProgress
                       key={progress.requestId}
                       progress={progress}
                       onCancel={(id) => void handleCancelDownload(id)}
                       onDismiss={dismissProgress}
                     />
                  ))}
                  {Object.values(transcriptProgress).map((progress) => (
                     <TranscriptProgress key={progress.requestId} progress={progress} />
                  ))}
               </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
