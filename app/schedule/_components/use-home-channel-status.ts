"use client";
import { useEffect, useRef, useState } from "react";
import { loadFacebookLines } from "@/app/channels/facebook-actions";
import { loadTelegramLines } from "@/app/channels/telegram-actions";
import { useLineAvailability } from "@/app/_components/use-line-availability";
import { useLivePoll } from "@/app/_components/use-live";
import { EMPTY_CHANNEL, type ChannelReading, type HomeChannelStatus } from "@/src/domains/home-channel-status";
import type { FacebookLinesView } from "@/src/lib/facebook-types";
import type { TelegramLinesView } from "@/src/lib/telegram-types";

/**
 * Five minutes, not the live 30 s: each Facebook or Telegram account list is a
 * bot subprocess that reads the shared config from Firestore, whose free tier
 * allows 50,000 document reads a day. At 30 s one open Home tab used most of
 * that within hours. Changes made here, a return to the tab and coming back
 * online still read at once.
 */
export const CHANNEL_STATUS_INTERVAL = 300_000;

/** Account-list reads only: never check a sign-in or refresh discovered groups here. */
function useChannelReading(load: () => Promise<FacebookLinesView | TelegramLinesView>): ChannelReading {
  const [reading, setReading] = useState(EMPTY_CHANNEL);
  const pending = useRef<Promise<void> | null>(null);
  async function read(signal?: AbortSignal) {
    // Server actions cannot be cancelled. Wait for the previous one before a new read,
    // discarding its result if its consumer was cancelled or unmounted.
    while (pending.current) {
      const previous = pending.current;
      await previous;
      if (pending.current === previous) pending.current = null;
    }
    if (signal?.aborted || document.visibilityState !== "visible" || !navigator.onLine) return;
    const work = (async () => {
      try {
        const view = await load();
        if (signal?.aborted) return;
        if (view.availability === "error") throw new Error(view.detail);
        setReading({ health: view.availability === "on" && view.sync?.stale ? "stale" : "live",
          availability: view.availability, lines: view.lines });
      } catch {
        if (!signal?.aborted) setReading(previous => ({
          ...previous, health: previous.availability !== null ? "stale" : "error",
          // A failed read cannot confirm that a previously disabled platform is still disabled.
          availability: previous.availability === "on" ? "on" : null,
        }));
      }
    })();
    pending.current = work;
    await work;
    if (pending.current === work) pending.current = null;
  }
  useEffect(() => {
    const controller = new AbortController();
    if (document.visibilityState === "visible" && navigator.onLine) void read(controller.signal);
    return () => controller.abort();
  }, []);
  useLivePoll(read, true, CHANNEL_STATUS_INTERVAL);
  return reading;
}

export function useHomeChannelStatus(): HomeChannelStatus {
  const whatsapp = useLineAvailability();
  const facebook = useChannelReading(loadFacebookLines);
  const telegram = useChannelReading(loadTelegramLines);
  return { whatsapp, facebook, telegram };
}
