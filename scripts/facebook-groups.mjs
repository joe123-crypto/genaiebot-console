// @ts-check
// Post ads into Facebook groups from a connected Facebook account, through
// Unipile (src/lib/facebook-groups/unipile.mjs). For testing until the console
// has a UI for it. Needs UNIPILE_API_KEY (and optionally UNIPILE_BASE_URL) in
// .env.local:
//
//   alias fbg='node --env-file=.env.local scripts/facebook-groups.mjs'
//   fbg connect [--port 8765]
//   fbg reconnect --account acc_xxx [--port 8765]
//   fbg accounts
//   fbg groups --account acc_xxx --keywords "harare" [--limit 50]
//   fbg post --account acc_xxx --group 123,456 --text "..." [--image ad.jpg] [--gap 180] [--max-groups 5] [--dry-run]
//   fbg post --account acc_xxx --group 123 --text-file ad.txt --image a.jpg --image b.png
//   fbg draft --account acc_xxx --draft-id <id>
//
// `connect` prints a Unipile sign-in page and waits on http://localhost:<port>
// for the browser to come back from it with the new account's id. If the
// redirect never arrives, `accounts` lists it anyway.
//
// `groups` needs keywords: Unipile can only search the account's groups by
// name, not list them all.
//
// `post` posts to one group at a time, `--gap` seconds apart (±20%), and stops
// the whole run at the first sign that the account must sign in again or is
// being rate limited. It never retries. Facebook restricts accounts that post
// the same text into many groups, so the defaults are deliberately slow and
// small. Every attempt is appended to .facebook-groups/posts.jsonl.
//
// A 202 from Unipile means Facebook has not confirmed the post yet: check it
// with `draft`, never by posting again.

import { createServer } from "node:http";
import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createUnipileClient,
  isRateLimited,
  needsReconnect,
  RECONNECT_STATUSES,
  UNHEALTHY_STATUSES,
} from "../src/lib/facebook-groups/unipile.mjs";

const LOG_DIR = ".facebook-groups";
const LOG_FILE = `${LOG_DIR}/posts.jsonl`;
const IMAGE_TYPES = /** @type {Record<string, string>} */ ({
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
});
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MIN_GAP_SECONDS = 60;

const USAGE = `Usage: node --env-file=.env.local scripts/facebook-groups.mjs <command> [options]

Commands:
  connect   [--port 8765]                      Connect a Facebook account (prints a sign-in link)
  reconnect --account acc_x [--port 8765]      Sign an existing account in again
  accounts                                     List connected Facebook accounts
  groups    --account acc_x --keywords TEXT [--limit 50]
                                               Find the account's groups by name
  post      --account acc_x --group ID[,ID...] (--text TEXT | --text-file FILE)
            [--image FILE]... [--gap 180] [--max-groups 5] [--dry-run]
                                               Post into groups, one at a time
  draft     --account acc_x --draft-id ID      Check whether a pending post went live`;

const OPTIONS = /** @type {const} */ ({
  account: { type: "string" },
  port: { type: "string" },
  keywords: { type: "string" },
  limit: { type: "string" },
  group: { type: "string", multiple: true },
  text: { type: "string" },
  "text-file": { type: "string" },
  image: { type: "string", multiple: true },
  gap: { type: "string" },
  "max-groups": { type: "string" },
  "dry-run": { type: "boolean" },
  "draft-id": { type: "string" },
  help: { type: "boolean", short: "h" },
});

async function main() {
  const { values: opts, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const command = positionals[0];
  if (!command || opts.help) {
    console.log(USAGE);
    return;
  }
  const commands = /** @type {Record<string, (o: typeof opts) => Promise<void>>} */ ({
    connect: (o) => connect(o, undefined),
    reconnect: (o) => connect(o, required(o.account, "--account")),
    accounts: listAccounts,
    groups: searchGroups,
    post,
    draft,
  });
  const run = commands[command];
  if (!run) throw new UsageError(`Unknown command "${command}".`);
  await run(opts);
}

class UsageError extends Error {}

/** @template T @param {T | undefined} value @param {string} flag @returns {T} */
function required(value, flag) {
  if (value === undefined || value === "") throw new UsageError(`${flag} is required.`);
  return value;
}

/** @param {string | undefined} value @param {number} fallback @param {string} flag */
function positiveInt(value, fallback, flag) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`${flag} must be a positive whole number.`);
  return n;
}

function client() {
  const apiKey = process.env.UNIPILE_API_KEY;
  if (!apiKey) throw new UsageError("UNIPILE_API_KEY is not set. Add it to .env.local and run with --env-file=.env.local.");
  return createUnipileClient({ apiKey, baseUrl: process.env.UNIPILE_BASE_URL || undefined });
}

/** @param {{ port?: string }} opts @param {string | undefined} accountId */
async function connect(opts, accountId) {
  const port = positiveInt(opts.port, 8765, "--port");
  const redirectUri = `http://localhost:${port}/connected`;
  const expiresOn = new Date(Date.now() + 60 * 60 * 1000);

  /** @type {(params: URLSearchParams) => void} */
  let arrived = () => {};
  const redirect = new Promise((resolve) => (arrived = resolve));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", redirectUri);
    if (url.pathname !== "/connected") {
      res.writeHead(404).end();
      return;
    }
    const failed = url.searchParams.get("error_title");
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end(failed ? `Facebook was not connected: ${failed}\n` : "Facebook connected. You can close this tab.\n");
    arrived(url.searchParams);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(undefined));
  });

  const expiry = new AbortController();
  try {
    const link = await client().createConnectLink({ redirectUri, expiresOn, accountId });
    console.log(`Open this link and sign in to Facebook (valid until ${expiresOn.toLocaleTimeString()}):\n\n  ${link}\n`);
    console.log(`Waiting for the sign-in to come back to ${redirectUri} ... (Ctrl+C to stop; \`accounts\` will show it anyway)`);
    const timeout = sleep(expiresOn.getTime() - Date.now(), null, { signal: expiry.signal }).catch(() => null);
    const params = /** @type {URLSearchParams | null} */ (await Promise.race([redirect, timeout]));
    if (!params) throw new Error("The sign-in link expired before the browser came back.");
    const error = params.get("error_title");
    if (error) throw new Error(`Facebook was not connected: ${error}`);
    console.log(`\nConnected: ${params.get("account_id")} (${params.get("provider") ?? "facebook"})`);
    console.log("Run `accounts` to check its status is running before posting.");
  } finally {
    expiry.abort();
    server.close();
  }
}

async function listAccounts() {
  const accounts = await client().listAccounts();
  if (!accounts.length) {
    console.log("No Facebook accounts connected. Run `connect`.");
    return;
  }
  for (const a of accounts) {
    const note = RECONNECT_STATUSES.has(a.status)
      ? "  <- needs `reconnect`"
      : UNHEALTHY_STATUSES.has(a.status)
        ? "  <- unhealthy, check Unipile"
        : a.isLocked
          ? "  <- locked"
          : "";
    console.log(`${a.id}\t${a.status.padEnd(12)}\t${a.name}${note}`);
  }
}

/** @param {{ account?: string, keywords?: string, limit?: string }} opts */
async function searchGroups(opts) {
  const accountId = required(opts.account, "--account");
  const keywords = required(opts.keywords, "--keywords");
  const limit = positiveInt(opts.limit, 50, "--limit");
  const api = client();
  let found = 0;
  /** @type {string | undefined} */
  let cursor;
  do {
    const page = await api.searchGroups(accountId, { keywords, limit: Math.min(limit - found, 50), cursor });
    for (const g of page.groups) {
      if (found >= limit) break;
      found++;
      const members = g.membersCount === null ? "?" : String(g.membersCount);
      console.log(`${g.id}\t${members.padStart(8)} members\t${g.isAdmin ? "admin\t" : "\t"}${g.name}`);
    }
    cursor = page.nextCursor ?? undefined;
    if (!page.groups.length) break;
  } while (cursor && found < limit);
  if (!found) console.log(`No groups of this account match "${keywords}".`);
}

/**
 * @param {{ account?: string, group?: string[], text?: string, "text-file"?: string, image?: string[],
 *   gap?: string, "max-groups"?: string, "dry-run"?: boolean }} opts
 */
async function post(opts) {
  const accountId = required(opts.account, "--account");
  const groups = [...new Set((opts.group ?? []).flatMap((g) => g.split(",")).map((g) => g.trim()).filter(Boolean))];
  if (!groups.length) throw new UsageError("--group is required.");
  const maxGroups = positiveInt(opts["max-groups"], 5, "--max-groups");
  if (groups.length > maxGroups) {
    throw new UsageError(`${groups.length} groups is more than --max-groups ${maxGroups}. Posting the same ad widely gets accounts restricted.`);
  }
  const gap = positiveInt(opts.gap, 180, "--gap");
  if (gap < MIN_GAP_SECONDS) throw new UsageError(`--gap must be at least ${MIN_GAP_SECONDS} seconds.`);

  if (opts.text !== undefined && opts["text-file"] !== undefined) throw new UsageError("Give --text or --text-file, not both.");
  const text = opts["text-file"] !== undefined ? await readFile(opts["text-file"], "utf8") : opts.text;
  if (!text?.trim()) throw new UsageError("--text or --text-file is required.");
  const images = await Promise.all((opts.image ?? []).map(readImage));

  console.log(`Posting to ${groups.length} group(s) as ${accountId}, ${gap}s (±20%) apart.`);
  console.log(`Text (${text.length} chars): ${text.length > 120 ? `${text.slice(0, 117)}...` : text}`);
  for (const image of images) console.log(`Image: ${image.filename} (${image.contentType}, ${Math.round(image.bytes.length / 1024)} KB)`);
  if (opts["dry-run"]) {
    console.log(`\nDry run: would post to ${groups.join(", ")}. Nothing was sent.`);
    return;
  }

  const api = client();
  for (const [index, groupId] of groups.entries()) {
    if (index > 0) {
      const wait = Math.round(gap * (0.8 + Math.random() * 0.4));
      console.log(`Waiting ${wait}s before the next group ...`);
      await sleep(wait * 1000);
    }
    const at = new Date().toISOString();
    try {
      const result = await api.postToGroup(accountId, groupId, { text, images });
      await log({ at, account: accountId, group: groupId, ...result });
      if (result.status === "published") {
        console.log(`✓ ${groupId}: posted ${result.shareUrl ?? `(id ${result.id})`}`);
      } else {
        console.log(`… ${groupId}: not confirmed yet (${result.draftStatus}). Check with: draft --account ${accountId} --draft-id ${result.draftId}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await log({ at, account: accountId, group: groupId, status: "failed", error: message });
      console.error(`✗ ${groupId}: ${message}`);
      if (needsReconnect(err)) {
        throw new Error(`Stopped: the account must sign in again. Run: reconnect --account ${accountId}`);
      }
      if (isRateLimited(err)) {
        const after = /** @type {import("../src/lib/facebook-groups/unipile.mjs").UnipileError} */ (err).retryAfter;
        throw new Error(`Stopped: rate limited${after ? `; Unipile asks to wait ${after}s` : ""}. Remaining groups were not posted.`);
      }
    }
  }
}

/** @param {{ account?: string, "draft-id"?: string }} opts */
async function draft(opts) {
  const accountId = required(opts.account, "--account");
  const draftId = required(opts["draft-id"], "--draft-id");
  const result = await client().resolvePostDraft(accountId, draftId);
  await log({ at: new Date().toISOString(), account: accountId, draftId, ...result });
  console.log(
    result.status === "published"
      ? `Published: ${result.shareUrl ?? `(id ${result.id})`}`
      : `Still not confirmed (${result.draftStatus}). Check again later; do not post again.`,
  );
}

/** @param {string} path */
async function readImage(path) {
  const contentType = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!contentType) throw new UsageError(`${path}: only .jpg, .jpeg, .png and .webp images are supported.`);
  const { size } = await stat(path);
  if (size > MAX_IMAGE_BYTES) throw new UsageError(`${path} is ${Math.round(size / 1024 / 1024)} MB; the limit is 10 MB.`);
  return { bytes: new Uint8Array(await readFile(path)), contentType, filename: basename(path) };
}

/** @param {Record<string, unknown>} entry */
async function log(entry) {
  await mkdir(LOG_DIR, { recursive: true });
  await appendFile(LOG_FILE, `${JSON.stringify(entry)}\n`);
}

main().catch((err) => {
  if (err instanceof UsageError) {
    console.error(`${err.message}\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : "";
  console.error(err instanceof Error ? `${err.message}${cause}` : err);
  process.exitCode = 1;
});
