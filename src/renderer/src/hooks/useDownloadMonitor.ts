import { useCallback, useEffect, useState } from 'react';
import type { DownloadProgress as DownloadProgressType } from '../../../shared/types';

export const useDownloadMonitor = () => {
  const [downloadProgress, setDownloadProgress] = useState<Record<string, DownloadProgressType>>({});

  useEffect(() => {
    if (!window.api?.onDownloadProgress) {
      console.warn('window.api.onDownloadProgress is not available');
      return;
    }

    const handleProgress = (progress: DownloadProgressType) => {
      setDownloadProgress((prev) => ({
        ...prev,
        [progress.requestId]: progress,
      }));
    };

    const unsubscribe = window.api.onDownloadProgress(handleProgress);
    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      } else {
        window.api.offDownloadProgress?.(handleProgress);
      }
    };
  }, []);

  const dismissProgress = useCallback((requestId: string) => {
    setDownloadProgress((prev) => {
      if (!(requestId in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[requestId];
      return next;
    });
  }, []);

  const clearFinishedProgress = useCallback(() => {
    setDownloadProgress((prev) => {
      const next: Record<string, DownloadProgressType> = {};
      for (const [key, item] of Object.entries(prev)) {
        if (item.status === 'downloading' || item.status === 'pending') {
          next[key] = item;
        }
      }
      return next;
    });
  }, []);

  return {
    downloadProgress,
    dismissProgress,
    clearFinishedProgress,
  };
};