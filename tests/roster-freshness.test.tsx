// @vitest-environment jsdom
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLivePage } from "@/app/_components/live-page";
import { requireRosterContract } from "@/src/lib/roster-contract";
import type { RosterStatus } from "@/src/lib/types";

const start = Date.parse("2026-12-03T05:00:00Z");
const roster = (until: number): RosterStatus => ({ version: 1, revision: "membership-1",
  observedAt: new Date(start).toISOString(), validUntil: new Date(until).toISOString(), lines: { default: "posting" } });
const sync = { revision: "1", state: "live" as const, stale: false, syncedAt: new Date(start).toISOString() };
function Table() {
  const root = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  const page = useLivePage("groups", { rows: [{ jid: "1@g.us", name: "Live group" }], revision: "1", sync,
    roster: roster(start + 90_000) }, "", row => row.jid, root);
  return <div ref={root}><input aria-label="Settings draft" value={draft} onChange={event => setDraft(event.target.value)} />
    {page.rows.map(row => <span key={row.jid}>{row.name}</span>)}<p>{page.error}</p></div>;
}
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it("expires unverified membership after its lease while keeping the operator's draft", async () => {
  vi.useFakeTimers(); vi.setSystemTime(start);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  render(<Table />);
  fireEvent.change(screen.getByLabelText("Settings draft"), { target: { value: "Keep my campaign choices" } });
  expect(screen.getByText("Live group")).toBeTruthy();
  await act(async () => { await vi.advanceTimersByTimeAsync(90_002); });
  expect(screen.queryByText("Live group")).toBeNull();
  expect((screen.getByLabelText("Settings draft") as HTMLInputElement).value).toBe("Keep my campaign choices");
  expect(screen.getByText(/discovery could not be verified/)).toBeTruthy();
});
it("renews the lease on unchanged polls without replacing group rows", async () => {
  vi.useFakeTimers(); vi.setSystemTime(start);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ groupRoster: 1, unchanged: true, revision: "1", sync,
    roster: roster(start + 180_000) })));
  render(<Table />);
  await act(async () => { await vi.advanceTimersByTimeAsync(95_000); });
  expect(screen.getByText("Live group")).toBeTruthy();
});
it("refuses a bot without the discovery roster protocol or a valid lease", () => {
  expect(() => requireRosterContract({ rows: [] })).toThrow(/companion bot/);
  expect(() => requireRosterContract({ groupRoster: 1, roster: { version: 1 } })).toThrow(/companion bot/);
  expect(() => requireRosterContract({ groupRoster: 1, roster: roster(start + 90_000) })).not.toThrow();
});
