'use client';

import { useCallback, useEffect, useRef } from 'react';
import { usePolling } from '@/app/_components/use-polling';

/** Delay after a completed read, so changing backoff never restarts an in-flight poll. */
export function usePairingPolling(read: () => Promise<boolean>, sessionId: string | undefined, enabled: boolean) {
  const failures = useRef(0);
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  useEffect(() => { failures.current = 0; }, [sessionId]);
  const poll = useCallback(async () => {
    const succeeded = await read();
    if (currentSession.current === sessionId) failures.current = succeeded ? 0 : Math.min(failures.current + 1, 3);
  }, [read, sessionId]);
  const delay = useCallback(() => [2000, 4000, 8000, 15_000][failures.current], []);
  usePolling(poll, delay, enabled);
}
