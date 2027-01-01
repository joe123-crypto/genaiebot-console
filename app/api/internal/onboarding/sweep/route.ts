import { NextResponse } from "next/server";
import { RAILWAY_PROVISIONING } from "@/src/config";
import { sweepAbandonedBots } from "@/src/lib/abandoned-bots";
import { bearerMatches } from "@/src/lib/internal-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Take back the bots of workspaces that never finished setting up
 * (`src/lib/abandoned-bots.ts`). Called every five minutes by the cron worker
 * in `deploy/cron-worker`, and by the `fleet-tick` workflow as a fallback, with
 * the fleet tick's own token: both are the console's clock, and neither can do
 * anything a signed-in user can.
 *
 * 200 says what this call did. A bot that could not be taken back is in
 * `failed`, and the next call after its fence expires tries again.
 */

// Both cron sources can call the same function within minutes. A successful
// scan with no legacy candidates can suppress a duplicate on this warm
// instance. Keep the window shorter than the normal five-minute interval;
// fresh instances always scan. Never skip after a nonempty or failed sweep.
const EMPTY_SWEEP_TTL_MS = 4 * 60_000;
let emptySweepAt: number | undefined;
let sweepGeneration = 0;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  // The token first, so an unset one answers 401 like a wrong one.
  if (!bearerMatches(request, "FLEET_TICK_TOKEN")) return json({ error: "Unauthorized." }, 401);
  if (!RAILWAY_PROVISIONING) {
    return json({ error: "This console does not create bots, so it has none to take back." }, 503);
  }
  const now = Date.now();
  const age = emptySweepAt === undefined ? Infinity : now - emptySweepAt;
  if (age >= 0 && age < EMPTY_SWEEP_TTL_MS && new URL(request.url).searchParams.get("force") !== "1") {
    return json({ checked: 0, removed: [], activated: [], waiting: [], failed: [], skipped: "recent-empty-sweep" });
  }
  emptySweepAt = undefined;
  const generation = ++sweepGeneration;
  try {
    const summary = await sweepAbandonedBots();
    if (generation === sweepGeneration && summary.checked === 0 && !summary.removed.length && !summary.activated.length &&
        !summary.waiting.length && !summary.failed.length) emptySweepAt = now;
    return json(summary);
  } catch (error) {
    console.error("[abandoned-bots] sweep failed", { error: error instanceof Error ? error.message : "unknown" });
    return json({ error: "The sweep could not run. The next call tries again." }, 503);
  }
}
