'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChannelAccountsView } from '@/src/lib/channel-types';
import { useLivePoll } from '@/app/_components/use-live';

/** A failed display read says nothing about whether a saved sign-in exists. */
export function useChannelAccounts<Line>(initial: ChannelAccountsView<Line> | null,
  load: () => Promise<ChannelAccountsView<Line>>, failure: string) {
  const [view, setView] = useState(initial);
  const [loading, setLoading] = useState(false);
  const reading = useRef<Promise<void> | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const reload = useCallback(() => {
    if (reading.current) return reading.current;
    setLoading(true);
    const work = (async () => {
      let next: ChannelAccountsView<Line>;
      try { next = await load(); }
      catch { next = { availability: 'error', lines: [], detail: failure }; }
      if (!mounted.current) return;
      setView(previous => next.availability === 'error' ? { ...next, lines: previous?.lines ?? [] } : next);
    })().finally(() => {
      reading.current = null;
      if (mounted.current) setLoading(false);
    });
    reading.current = work;
    return work;
  }, [load, failure]);

  useEffect(() => { if (!initial) void reload(); }, [initial, reload]);
  const current = view?.availability === 'on' && !view.sync?.stale;
  // Recovery reads are slow, visibility-aware and never overlap. The shared
  // change event also lets the page's Refresh button check both channels.
  useLivePoll(reload, view?.availability === 'error' || (view?.availability === 'on' && Boolean(view.sync?.stale)), 60_000);
  return { view, reload, loading, current };
}
