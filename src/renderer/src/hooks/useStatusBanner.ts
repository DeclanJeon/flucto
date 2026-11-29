import { useCallback, useEffect, useRef, useState } from 'react';

export function useStatusBanner() {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearStatus = useCallback(() => {
    clearTimer();
    setStatusMessage(null);
  }, [clearTimer]);

  const showStatus = useCallback((message: string, autoClearMs?: number) => {
    clearTimer();
    setStatusMessage(message);
    if (typeof autoClearMs === 'number' && autoClearMs > 0) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setStatusMessage(null);
      }, autoClearMs);
    }
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  return {
    statusMessage,
    showStatus,
    clearStatus,
  };
}
