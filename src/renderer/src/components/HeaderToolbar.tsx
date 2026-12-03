import React from 'react';
import { Activity, FolderOpen, History, Settings2 } from 'lucide-react';
import { GitHubStarButton } from './GitHubStarButton';
import { CraftAnalysisPanel } from './CraftAnalysisPanel';
import { TimelineViewer } from './TimelineViewer';
import { CodexVisionSettings } from './CodexVisionSettings';
import { UpdateSettings } from './UpdateSettings';

interface HeaderToolbarProps {
  showStatusPanel: boolean;
  onReviewWrite: () => void;
  onToggleHistory: () => void;
  onToggleSettings: () => void;
  onOpenDownloadsFolder: () => void;
  onToggleStatusPanel: () => void;
}

const BrandMark = () => (
  <svg
    width="36"
    height="36"
    viewBox="0 0 64 64"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="shrink-0"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="brandMarkGradient" x1="0" y1="0" x2="64" y2="64">
        <stop offset="0%" stopColor="#6d5bff" />
        <stop offset="50%" stopColor="#44c3ff" />
        <stop offset="100%" stopColor="#14d6b2" />
      </linearGradient>
    </defs>
    <rect x="7" y="7" width="50" height="50" rx="16" fill="url(#brandMarkGradient)" />
    <path
      d="M20 18L20 48L31 48L31 28L38 28L38 48L49 48L49 18L38 18L32 18L26 18L20 18Z"
      fill="#11182b"
    />
    <path
      d="M24.5 34.5C24.5 28.4 29.6 23.8 36 23.8H39V28.5H36C33.1 28.5 31 30.7 31 33.5C31 36.4 33.4 38 36 38H46V46H36C29.6 46 24.5 40.6 24.5 34.5Z"
      fill="#f3f5ff"
    />
  </svg>
);

export const HeaderToolbar: React.FC<HeaderToolbarProps> = ({
  showStatusPanel,
  onReviewWrite,
  onToggleHistory,
  onToggleSettings,
  onOpenDownloadsFolder,
  onToggleStatusPanel,
}) => {
  return (
    <header className="fixed top-0 left-0 right-0 z-50 px-6 py-4 flex flex-wrap items-center justify-between gap-3 bg-[#0d0d0d]/80 backdrop-blur-md border-b border-white/5">
      <div className="flex items-center gap-2">
        <BrandMark />
        <div>
          <div className="font-bold text-lg tracking-tight">Flucto</div>
          <div className="text-xs text-gray-400">Creator-First Media Downloader</div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onReviewWrite}
          className="px-3 py-1.5 rounded-full border border-white/10 bg-[#1c1c1e] text-sm text-gray-300 hover:text-white hover:bg-white/10 transition-all"
          title="리뷰작성"
        >
          리뷰작성
        </button>
        <button
          type="button"
          onClick={onToggleHistory}
          className="p-2 hover:bg-white/10 rounded-full transition-colors text-gray-400 hover:text-white"
          title="Toggle Download History"
          aria-label="Toggle Download History"
        >
          <History size={20} aria-hidden="true" />
        </button>
        <GitHubStarButton owner="DeclanJeon" repo="flucto" />
        <CraftAnalysisPanel inline />
        <TimelineViewer inline />
        <CodexVisionSettings inline />
        <UpdateSettings inline />
        <button
          type="button"
          onClick={onToggleSettings}
          className="p-2 hover:bg-white/10 rounded-full transition-colors text-gray-400 hover:text-white"
          title="Open Download Settings"
          aria-label="Open Download Settings"
        >
          <Settings2 size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onOpenDownloadsFolder}
          className="p-2 hover:bg-white/10 rounded-full transition-colors text-gray-400 hover:text-white"
          title="Open Downloads Folder"
          aria-label="Open Downloads Folder"
        >
          <FolderOpen size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onToggleStatusPanel}
          className="p-2 hover:bg-white/10 rounded-full transition-colors text-gray-400 hover:text-white"
          title={showStatusPanel ? 'Hide Download Status' : 'Show Download Status'}
          aria-label={showStatusPanel ? 'Hide Download Status' : 'Show Download Status'}
        >
          <Activity size={20} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
};
