import { apiOperator } from "@/src/lib/auth";
import { loadWorkspace, targetForWorkspace } from "@/src/lib/workspace";
import { getLiveViewForTarget, LIVE_VIEWS } from "@/src/lib/live-client";
import { AccountApiError, accountRequest, checkAccounts } from "@/src/lib/account-client";
import { accountsFor } from "@/src/lib/line-registry";
import { BotUnavailableError } from "@/src/lib/bot-client";
import type { LiveBatchRequest, LiveBatchResult } from "@/src/lib/live-batch-types";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers });

/** POST carries read queries only. No actions, arbitrary paths or bot addresses. */
export async function POST(request: Request) {
  const operator = await apiOperator();
  if (operator instanceof Response) return operator;
  let queries: LiveBatchRequest[];
  try {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        Number(request.headers.get("content-length") ?? 0) > 16_384) return json({ error: "Invalid read batch." }, 400);
    const text = await request.text();
    if (text.length > 16_384) return json({ error: "Read batch is too large." }, 400);
    const body = JSON.parse(text);
    queries = body.requests;
    if (!Array.isArray(queries) || queries.length < 1 || queries.length > 20 ||
        queries.some(q => !q || typeof q.id !== "string" || !/^[a-zA-Z0-9_-]{1,48}$/.test(q.id) ||
          typeof q.view !== "string" || !(LIVE_VIEWS.has(q.view) || q.view === "accounts") ||
          typeof q.query !== "string" || q.query.length > 4096 ||
          q.view === "accounts" && q.query !== "" || Object.keys(q).some(k => !["id", "view", "query"].includes(k))) ||
        new Set(queries.map(q => q.id)).size !== queries.length) return json({ error: "Invalid read batch." }, 400);
  } catch { return json({ error: "Invalid read batch." }, 400); }
  try {
    const workspace = await loadWorkspace(operator, { fresh: true });
    const target = targetForWorkspace(workspace);
    const shared = new Map<string, Promise<unknown>>();
    const results = await Promise.all(queries.map(async (q): Promise<LiveBatchResult> => {
      const key = JSON.stringify([q.view, q.query]);
      try {
        let work = shared.get(key);
        if (!work) {
          work = q.view === "accounts"
            ? accountRequest("", undefined, target).then(value => accountsFor(checkAccounts(value), workspace, operator.uid))
            : getLiveViewForTarget(target, q.view, new URLSearchParams(q.query));
          shared.set(key, work);
        }
        return { id: q.id, status: 200, data: await work };
      } catch (error) {
        const upstream = error instanceof BotUnavailableError ? error.status : error instanceof AccountApiError ? error.status : 503;
        const status = upstream === 401 || upstream === 403 ? 502 : upstream === 404 ? 503 : upstream ?? 503;
        return { id: q.id, status, error: error instanceof BotUnavailableError ? error.detail :
          error instanceof AccountApiError ? error.message : "Live updates are unavailable." };
      }
    }));
    return json({ results });
  } catch (error) {
    const upstream = error instanceof BotUnavailableError ? error.status : 503;
    const status = upstream === 401 || upstream === 403 ? 502 : upstream === 404 ? 503 : upstream ?? 503;
    return json({ error: error instanceof BotUnavailableError ? error.detail : "Workspace access is unavailable." }, status);
  }
}
