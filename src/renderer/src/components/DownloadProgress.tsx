import React from 'react';
import { Ban, CheckCircle, Loader2, Square, X, XCircle } from 'lucide-react';
import type { DownloadProgress as DownloadProgressType } from '../../../shared/types';

interface DownloadProgressProps {
  progress: DownloadProgressType;
  onCancel?: (requestId: string) => void;
  onDismiss?: (requestId: string) => void;
}

export const DownloadProgress: React.FC<DownloadProgressProps> = ({
  progress,
  onCancel,
  onDismiss,
}) => {
  const clampedProgress = Number.isFinite(progress.progress)
    ? Math.min(100, Math.max(0, progress.progress))
    : 0;

  const isTerminal =
    progress.status === 'completed' ||
    progress.status === 'error' ||
    progress.status === 'cancelled';

  const getStatusIcon = () => {
    switch (progress.status) {
      case 'downloading':
        return <Loader2 size={16} className="animate-spin text-blue-400" aria-hidden="true" />;
      case 'completed':
        return <CheckCircle size={16} className="text-green-400" aria-hidden="true" />;
      case 'error':
        return <XCircle size={16} className="text-red-400" aria-hidden="true" />;
      case 'cancelled':
        return <Ban size={16} className="text-amber-400" aria-hidden="true" />;
      default:
        return <div className="w-4 h-4 rounded-full border-2 border-gray-600" aria-hidden="true" />;
    }
  };

  return (
    <div className="bg-[#1c1c1e]/50 backdrop-blur-sm rounded-xl p-3 border border-white/10">
      <div className="flex items-center gap-3 mb-2">
        {getStatusIcon()}
        <div className="flex-1 min-w-0">
          <p className="text-xs text-gray-300 truncate">{progress.url}</p>
          {progress.status === 'downloading' && (
            <div className="flex gap-2 text-xs text-gray-500 mt-1">
              {progress.speed && <span>{progress.speed}</span>}
              {progress.eta && <span>ETA: {progress.eta}</span>}
            </div>
          )}
          {progress.status === 'error' && (
            <p className="text-xs text-red-400 mt-1">{progress.error}</p>
          )}
          {progress.status === 'cancelled' && (
            <p className="text-xs text-amber-300 mt-1">Cancelled</p>
          )}
        </div>
        <span className="text-xs font-semibold text-gray-400">
          {clampedProgress.toFixed(0)}%
        </span>
        {progress.status === 'downloading' && onCancel && (
          <button
            type="button"
            onClick={() => onCancel(progress.requestId)}
            aria-label={`Cancel download for ${progress.url}`}
            title="Cancel download"
            className="p-1 rounded-md text-gray-400 hover:text-amber-300 hover:bg-white/10 transition-colors"
          >
            <Square size={12} aria-hidden="true" />
          </button>
        )}
        {isTerminal && onDismiss && (
          <button
            type="button"
            onClick={() => onDismiss(progress.requestId)}
            aria-label={`Dismiss status for ${progress.url}`}
            title="Dismiss"
            className="p-1 rounded-md text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="w-full bg-gray-700/50 rounded-full h-1.5 overflow-hidden">
        <div
          className={`h-1.5 rounded-full transition-all ${
            progress.status === 'completed'
              ? 'bg-green-500'
              : progress.status === 'error'
                ? 'bg-red-500'
                : progress.status === 'cancelled'
                  ? 'bg-amber-500'
                  : 'bg-blue-500'
          }`}
          style={{ width: `${clampedProgress}%` }}
        />
      </div>
    </div>
  );
};
