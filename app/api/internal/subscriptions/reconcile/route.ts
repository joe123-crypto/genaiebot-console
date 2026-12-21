import { bearerMatches } from "@/src/lib/internal-auth";
import { reconcileSubscriptions } from "@/src/lib/subscription-runtime";
import { WORKSPACE_ID } from "@/src/lib/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (!bearerMatches(request, "FLEET_TICK_TOKEN")) return json({ error: "Unauthorized." }, 401);
  let workspaceId: string | undefined;
  try {
    // A scheduler sends no body; the privileged CLI may target exactly one workspace.
    if (request.body) {
      const reader = request.body.getReader();
      let bytes = 0;
      const chunks: Uint8Array[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 1024) { await reader.cancel(); return json({ error: "Request too large." }, 413); }
        chunks.push(value);
      }
      if (bytes) {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(k => k !== "workspaceId") ||
            typeof body.workspaceId !== "string" || !WORKSPACE_ID.test(body.workspaceId)) return json({ error: "Invalid workspace." }, 400);
        workspaceId = body.workspaceId;
      }
    }
  } catch { return json({ error: "Invalid request." }, 400); }
  try {
    const summary = await reconcileSubscriptions({ workspaceId });
    return json(summary, summary.failed.length ? 503 : 200);
  } catch {
    console.error("[subscriptions] reconciliation unavailable");
    return json({ error: "Subscription reconciliation is unavailable. The next background check will retry." }, 503);
  }
}
