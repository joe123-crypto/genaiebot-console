/**
 * The console's clock. Every five minutes it asks the deployed console to take
 * back the bots of workspaces that never finished setting up
 * (`app/api/internal/onboarding/sweep`), and every ten it also moves the fleet
 * rollout on by a step (`app/api/internal/fleet/tick`). The console does all of
 * the work and holds every credential; this holds only the tick token, which
 * opens those two routes and nothing else.
 *
 * GitHub's scheduled workflows were meant to be this clock and in practice ran
 * hours apart, which is a bill for every abandoned bot. The `fleet-tick`
 * workflow still runs as a fallback.
 *
 * The types are written out here rather than taken from
 * @cloudflare/workers-types, so the console's own typecheck, which covers every
 * .ts file in the repository, needs nothing installed for this folder.
 */

type Env = { CONSOLE_URL: string; FLEET_TICK_TOKEN: string };
type Controller = { scheduledTime: number; cron: string };
type Context = { waitUntil(promise: Promise<unknown>): void };

async function call(env: Env, path: string): Promise<void> {
  const url = new URL(path, env.CONSOLE_URL);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${env.FLEET_TICK_TOKEN}` },
      signal: AbortSignal.timeout(90_000),
    });
    const body = (await response.text()).slice(0, 2000);
    // A 409 from the fleet tick is a bot that failed its release; the console
    // has already paused the fleet, and the GitHub fallback mails about it.
    const log = response.ok ? console.log : console.error;
    log(`${path} answered ${response.status}`, body);
  } catch (error) {
    console.error(`${path} could not be reached`, error instanceof Error ? error.message : String(error));
  }
}

export default {
  async scheduled(controller: Controller, env: Env, context: Context): Promise<void> {
    if (!env.CONSOLE_URL || !env.FLEET_TICK_TOKEN) {
      console.error("CONSOLE_URL or FLEET_TICK_TOKEN is not set, so nothing was called.");
      return;
    }
    const calls = [call(env, "/api/internal/subscriptions/reconcile"), call(env, "/api/internal/onboarding/sweep")];
    if (new Date(controller.scheduledTime).getUTCMinutes() % 10 === 0) calls.push(call(env, "/api/internal/fleet/tick"));
    context.waitUntil(Promise.all(calls));
  },
};
