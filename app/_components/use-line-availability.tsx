"use client";
import { useEffect, useState } from "react";
import { authFetch } from "@/src/lib/auth-browser";
import { LIVE_INTERVAL, useLivePoll, liveFetch } from "@/app/_components/use-live";
import { batchingEnabled } from "./live-batch";
import {
  NO_LINE_AVAILABILITY, lineAvailabilities, type LineAvailabilityMap,
} from "@/src/domains/line-availability";
import type { AccountsPayload } from "@/src/lib/account-types";
import { useRosterFreshness } from "./live-page";
import type { RosterStatus } from "@/src/lib/types";
import type { LineSummary } from "@/src/domains/console";

/**
 * One reader of the gateway's account state, shared by every screen that shows
 * groups.
 *
 * It is a module-level store rather than a hook's own state because the Groups
 * table, its unassigned panel and a campaign's assignments can all be mounted
 * at once, and the bot's console bridge takes two concurrent requests in total
 * (`src/lib/remote-read.ts`). One read per interval serves all of them.
 *
 * `summaries` is the `lines` view beside it: it carries each line's exact
 * `groupCount`, which is the only honest way to say how many groups a stopped
 * line holds when the table itself pages as you scroll.
 */
export type ReadHealth = "loading" | "live" | "stale" | "error";

export type LineAvailabilityState = {
  roster?: RosterStatus;
  accountsHealth: ReadHealth;
  summariesHealth: ReadHealth;
  map: LineAvailabilityMap;
  summaries: { id: string; groupCount: number }[] | null;
};

const EMPTY: LineAvailabilityState = { map: NO_LINE_AVAILABILITY, summaries: null, accountsHealth: "loading", summariesHealth: "loading" };

let state: LineAvailabilityState = EMPTY;
let readAt = 0;
let inFlight: Promise<void> | null = null;
let controller: AbortController | null = null;
const listeners = new Set<() => void>();

/** Tests only: the store outlives a render, so a case that wants a cold
 *  console has to say so. */
export function resetLineAvailability() {
  state = EMPTY;
  readAt = 0;
  inFlight = null;
  controller?.abort();
  controller = null;
}

async function json(path: string, signal: AbortSignal) {
  const response = await authFetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Unavailable.");
  return await response.json() as unknown;
}

/**
 * Checked in the browser as well as on the route, because this payload now
 * decides whether rows disappear. Anything unrecognised reads as "could not
 * tell", which changes no screen -- never as a line being down.
 */
function accountsOf(value: unknown): AccountsPayload | null {
  const payload = value as AccountsPayload | null;
  if (!payload || typeof payload.observedAt !== "string" || !Array.isArray(payload.accounts)) return null;
  const sound = payload.accounts.every((account) => account && typeof account.id === "string" &&
    typeof account.enabled === "boolean" &&
    [null, true, false].includes(account.linked) &&
    [null, true, false].includes(account.running) &&
    [null, true, false].includes(account.connected));
  return sound ? payload : null;
}

function summariesOf(value: unknown) {
  const payload = value as { lines?: LineSummary[] } | null;
  if (!payload || !Array.isArray(payload.lines)) return null;
  if (payload.lines.some(line => !line || typeof line.id !== "string" || !Number.isSafeInteger(line.groupCount) || line.groupCount < 0)) return null;
  return payload.lines
    .map((line) => ({ id: line.id, groupCount: line.groupCount }));
}

async function read(force = false) {
  if (document.visibilityState !== "visible" || !navigator.onLine) return;
  if (inFlight) {
    if (!force) return inFlight;
    controller?.abort();
  }
  // Half an interval, so each consumer's own 30-second poll always gets
  // through while two consumers polling close together share one read.
  if (!force && Date.now() - readAt < LIVE_INTERVAL / 2) return;
  controller = new AbortController();
  const { signal } = controller;
  const work = (async () => {
    const [accounts, lines] = await Promise.allSettled([
      batchingEnabled() ? liveFetch("accounts", new URLSearchParams(), signal) : json("/api/accounts", signal),
      batchingEnabled() ? liveFetch("lines", new URLSearchParams(), signal) : json("/api/account-membership", signal),
    ]);
    if (signal.aborted) return;
    readAt = Date.now();
    const payload = accounts.status === "fulfilled" ? accountsOf(accounts.value) : null;
    const membership = lines.status === "fulfilled" ? lines.value as { roster?: RosterStatus; sync?: { stale?: boolean } } : null;
    const summaries = summariesOf(membership);
    // A failed or unreadable read keeps the last good map. The gateway answers
    // 409 while another line action runs and sleeps overnight, so a single bad
    // answer must not make rows flicker between available and not.
    state = {
      map: payload ? lineAvailabilities(payload, summaries ?? state.summaries) : state.map,
      summaries: summaries ?? state.summaries,
      roster: summaries ? membership?.roster : state.roster,
      accountsHealth: payload ? "live" : state.map.readable ? "stale" : "error",
      summariesHealth: summaries ? (membership?.sync?.stale ? "stale" : "live") : state.summaries ? "stale" : "error",
    };
    for (const listener of listeners) listener();
  })().finally(() => { if (inFlight === work) { inFlight = null; controller = null; } });
  inFlight = work;
  return work;
}

function readChanged() { void read(true); }

export function useLineAvailability(): LineAvailabilityState {
  const [snapshot, setSnapshot] = useState(state);
  const rosterExpired = useRosterFreshness(snapshot.roster);
  useEffect(() => {
    const update = () => setSnapshot(state);
    listeners.add(update);
    update();
    void read();
    if (listeners.size === 1) window.addEventListener("genaie:changed", readChanged);
    return () => {
      listeners.delete(update);
      if (listeners.size === 0) {
        window.removeEventListener("genaie:changed", readChanged);
        controller?.abort(); inFlight = null;
      }
    };
  }, []);
  useLivePoll(() => read());
  return rosterExpired ? { ...snapshot, summariesHealth: snapshot.summaries ? "stale" : "error" } : snapshot;
}
