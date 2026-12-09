// @ts-check
// Post ads into Facebook groups from a connected Facebook account. For testing
// until the console has a UI for it. Two drivers do the work:
//
//   browser (default, free)  src/lib/facebook-groups/browser.mjs
//     Playwright drives a real Chromium signed in as the account. Each account
//     is a browser profile under .facebook-groups/profiles/<name>/, which holds
//     a live Facebook session: keep that folder private. Needs Playwright's
//     Chromium once: `npx playwright install chromium`.
//   unipile (paid)           src/lib/facebook-groups/unipile.mjs
//     Unipile's hosted API. Needs UNIPILE_API_KEY (and optionally
//     UNIPILE_BASE_URL) in .env.local. Choose it with --driver unipile or
//     FB_DRIVER=unipile.
//
//   alias fbg='node --env-file-if-exists=.env.local scripts/facebook-groups.mjs'
//   fbg connect --account shop1                 # opens a browser window: sign in to Facebook
//   fbg accounts
//   fbg groups --account shop1 [--keywords harare] [--limit 100] [--headed]
//   fbg post --account shop1 --group 123 --text "..." --image ad.jpg --dry-run
//   fbg post --account shop1 --group 123,456 --text-file ad.txt --image a.jpg --image b.png [--gap 180] [--max-groups 5]
//   fbg push --account shop1 --workspace <id> [--bot https://bot.example] [--line shop1]
//
// `push` hands the account to a workspace's bot: it becomes the Facebook line
// fb-<line> there and campaigns post with it (genaebot
// workspace/docs/facebook-groups.md). It needs the bot's address, from --bot or
// the workspace registry (FIREBASE_* as for scripts/workspace-admin.mjs), and its
// token: FBG_BOT_TOKEN if set (the bot's own CONSOLE_API_TOKEN, for the original
// gateway, whose token is not derived), else one derived from BOT_TOKEN_SECRET.
// Push again after `connect` when the bot reports
// the line signed out.
//
//   fbg --driver unipile connect [--port 8765]  # prints a Unipile sign-in link
//   fbg --driver unipile groups --account acc_xxx --keywords harare
//   fbg --driver unipile draft --account acc_xxx --draft-id <id>
//
// `post` posts to one group at a time, `--gap` seconds apart (±20%), and stops
// the whole run at the first sign that the account must sign in again or is
// being limited or blocked. It never retries. Facebook restricts accounts that
// post the same text into many groups, so the defaults are deliberately slow
// and small. Every attempt is appended to .facebook-groups/posts.jsonl.
//
// --dry-run with the browser driver opens each group and fills in the post
// (text and images) without clicking Post, and saves a screenshot under
// .facebook-groups/screenshots/ so the composer can be checked. With Unipile it
// sends nothing.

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
import { BlockedError, createBrowserDriver, SessionError } from "../src/lib/facebook-groups/browser.mjs";
import { pushSession } from "../src/lib/facebook-groups/push.mjs";

const DATA_DIR = ".facebook-groups";
const LOG_FILE = `${DATA_DIR}/posts.jsonl`;
/** Image types Facebook takes, by their first bytes, and the extension to upload them under. */
const IMAGE_TYPES = [
  { contentType: "image/jpeg", ext: ".jpg", matches: (/** @type {Uint8Array} */ b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { contentType: "image/png", ext: ".png", matches: (/** @type {Uint8Array} */ b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  {
    contentType: "image/webp",
    ext: ".webp",
    matches: (/** @type {Uint8Array} */ b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP",
  },
];
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MIN_GAP_SECONDS = 60;

const USAGE = `Usage: node --env-file-if-exists=.env.local scripts/facebook-groups.mjs [--driver browser|unipile] <command> [options]

Commands (browser driver, the default):
  connect   --account NAME                     Open a browser window and sign in to Facebook
  accounts                                     List connected accounts and whether they are signed in
  groups    --account NAME [--keywords TEXT] [--limit 100] [--headed]
                                               List the account's groups
  post      --account NAME --group ID[,ID...] (--text TEXT | --text-file FILE)
            [--image FILE]... [--gap 180] [--max-groups 5] [--dry-run] [--headed]
                                               Post into groups, one at a time
  push      --account NAME --workspace ID [--bot URL] [--line NAME]
                                               Give the account to a workspace's bot as line fb-NAME

With --driver unipile (paid; needs UNIPILE_API_KEY):
  connect   [--port 8765]                      Print a Unipile sign-in link
  reconnect --account acc_x [--port 8765]      Sign an existing account in again
  accounts | groups (--keywords required) | post (same options)
  draft     --account acc_x --draft-id ID      Check whether a pending post went live`;

const OPTIONS = /** @type {const} */ ({
  driver: { type: "string" },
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
  headed: { type: "boolean" },
  "draft-id": { type: "string" },
  workspace: { type: "string" },
  bot: { type: "string" },
  line: { type: "string" },
  help: { type: "boolean", short: "h" },
});

/** @typedef {ReturnType<typeof parseArgs<{ options: typeof OPTIONS, allowPositionals: true }>>["values"]} Opts */

async function main() {
  const { values: opts, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const command = positionals[0];
  if (!command || opts.help) {
    console.log(USAGE);
    return;
  }
  const driver = opts.driver ?? process.env.FB_DRIVER ?? "browser";
  /** @type {Record<string, Record<string, (o: Opts) => Promise<void>>>} */
  const commands = {
    browser: {
      connect: browserConnect,
      reconnect: browserConnect,
      accounts: browserAccounts,
      groups: browserGroups,
      post: (o) => post(o, "browser"),
      push: browserPush,
    },
    unipile: {
      connect: (o) => unipileConnect(o, undefined),
      reconnect: (o) => unipileConnect(o, required(o.account, "--account")),
      accounts: unipileAccounts,
      groups: unipileGroups,
      post: (o) => post(o, "unipile"),
      draft: unipileDraft,
    },
  };
  if (!commands[driver]) throw new UsageError(`Unknown driver "${driver}": use browser or unipile.`);
  const run = commands[driver][command];
  if (!run) throw new UsageError(`The ${driver} driver has no "${command}" command.`);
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

// ---------------------------------------------------------------- browser

/** @param {Opts} opts */
function browser(opts) {
  return createBrowserDriver({
    dataDir: DATA_DIR,
    headless: !opts.headed,
    facebookUrl: process.env.FB_BROWSER_FACEBOOK_URL || undefined,
    log: (message) => console.log(message),
  });
}

/** @param {Opts} opts */
async function browserConnect(opts) {
  const account = required(opts.account, "--account");
  const result = await browser(opts).connect(account);
  console.log(`\nConnected "${result.name}" (Facebook user ${result.userId}). The session is saved in ${DATA_DIR}/profiles/${result.name}/.`);
}

/** @param {Opts} opts */
async function browserAccounts(opts) {
  const accounts = await browser(opts).listAccounts();
  if (!accounts.length) {
    console.log("No Facebook accounts connected. Run `connect --account <name>`.");
    return;
  }
  for (const a of accounts) {
    const state = a.signedIn ? "signed in" : "signed out  <- run `connect` again";
    console.log(`${a.name}\tuser ${a.userId ?? "?"}\t${state}`);
  }
}

/** @param {Opts} opts */
async function browserGroups(opts) {
  const account = required(opts.account, "--account");
  const groups = await browser(opts).listGroups(account, { keywords: opts.keywords, limit: positiveInt(opts.limit, 100, "--limit") });
  if (!groups.length) {
    console.log(opts.keywords ? `No groups of this account match "${opts.keywords}".` : "No groups found for this account.");
    return;
  }
  for (const g of groups) console.log(`${g.id}\t${g.name}`);
  console.log(`\n${groups.length} group(s).`);
}

/** @param {Opts} opts */
async function browserPush(opts) {
  const account = required(opts.account, "--account");
  const workspaceId = required(opts.workspace, "--workspace");
  const name = (opts.line ?? account).toLowerCase();
  const origin = opts.bot ?? (await registeredBot(workspaceId));
  const storageState = await browser(opts).exportState(account);
  const answer = await pushSession({ origin, workspaceId, name, storageState, actor: process.env.USER || undefined,
    token: process.env.FBG_BOT_TOKEN || undefined });
  console.log(`${answer.change === "created" ? "Created" : "Updated"} line ${answer.line} on ${origin} (Facebook user ${answer.facebookUserId}).`);
  console.log("Next: refresh its groups with POST /internal/console/facebook {\"op\": \"refresh\", \"line\": \"" + answer.line + "\"}.");
}

/** The bot address the workspace registry holds. @param {string} workspaceId */
async function registeredBot(workspaceId) {
  const { applicationDefault, cert, initializeApp } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId) throw new UsageError("Pass --bot, or set FIREBASE_PROJECT_ID so the workspace registry can be read.");
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const app = initializeApp({ projectId, credential: clientEmail && privateKey
    ? cert({ projectId, clientEmail, privateKey }) : applicationDefault() }, "facebook-groups-push");
  const snapshot = await getFirestore(app).collection("workspaces").doc(workspaceId).get();
  const origin = snapshot.get("bot")?.baseUrl;
  if (!snapshot.exists || typeof origin !== "string") throw new Error(`Workspace ${workspaceId} has no bot in the registry; pass --bot.`);
  return origin;
}

// ---------------------------------------------------------------- unipile

function unipile() {
  const apiKey = process.env.UNIPILE_API_KEY;
  if (!apiKey) throw new UsageError("UNIPILE_API_KEY is not set. Add it to .env.local and run with --env-file-if-exists=.env.local.");
  return createUnipileClient({ apiKey, baseUrl: process.env.UNIPILE_BASE_URL || undefined });
}

/** @param {Opts} opts @param {string | undefined} accountId */
async function unipileConnect(opts, accountId) {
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
    const link = await unipile().createConnectLink({ redirectUri, expiresOn, accountId });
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

async function unipileAccounts() {
  const accounts = await unipile().listAccounts();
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

/** @param {Opts} opts */
async function unipileGroups(opts) {
  const accountId = required(opts.account, "--account");
  const keywords = required(opts.keywords, "--keywords");
  const limit = positiveInt(opts.limit, 50, "--limit");
  const api = unipile();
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

/** @param {Opts} opts */
async function unipileDraft(opts) {
  const accountId = required(opts.account, "--account");
  const draftId = required(opts["draft-id"], "--draft-id");
  const result = await unipile().resolvePostDraft(accountId, draftId);
  await log({ at: new Date().toISOString(), driver: "unipile", account: accountId, draftId, ...result });
  console.log(
    result.status === "published"
      ? `Published: ${result.shareUrl ?? `(id ${result.id})`}`
      : `Still not confirmed (${result.draftStatus}). Check again later; do not post again.`,
  );
}

// ---------------------------------------------------------------- post

/** @param {Opts} opts @param {"browser" | "unipile"} driver */
async function post(opts, driver) {
  const account = required(opts.account, "--account");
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
  const dryRun = Boolean(opts["dry-run"]);

  console.log(`${dryRun ? "Dry run: filling in" : "Posting to"} ${groups.length} group(s) as ${account} (${driver}), ${gap}s (±20%) apart.`);
  console.log(`Text (${text.length} chars): ${text.length > 120 ? `${text.slice(0, 117)}...` : text}`);
  for (const image of images) console.log(`Image: ${image.filename} (${image.contentType}, ${Math.round(image.bytes.length / 1024)} KB)`);

  /** @type {(groupId: string) => Promise<{ entry: Record<string, unknown>, line: string }>} */
  let postOne;
  /** @type {() => Promise<void>} */
  let finish = async () => {};
  if (driver === "unipile") {
    if (dryRun) {
      console.log(`\nDry run: would post to ${groups.join(", ")}. Nothing was sent.`);
      return;
    }
    const api = unipile();
    postOne = async (groupId) => {
      const result = await api.postToGroup(account, groupId, { text, images });
      const line =
        result.status === "published"
          ? `posted ${result.shareUrl ?? `(id ${result.id})`}`
          : `not confirmed yet (${result.draftStatus}). Check with: --driver unipile draft --account ${account} --draft-id ${result.draftId}`;
      return { entry: { ...result }, line };
    };
  } else {
    const fb = browser(opts);
    const context = await fb.session(account);
    finish = () => context.close();
    postOne = async (groupId) => {
      const result = await fb.postToGroup(account, groupId, { text, images, dryRun }, { context });
      const line =
        result.status === "dry-run"
          ? `filled in, not posted. Screenshot: ${result.screenshot ?? "(none)"}`
          : result.status === "pending"
            ? `submitted, waiting for a group admin to approve it (${result.groupUrl})`
            : `posted (${result.groupUrl})`;
      return { entry: { ...result }, line };
    };
  }

  let failed = 0;
  try {
    for (const [index, groupId] of groups.entries()) {
      if (index > 0) {
        // A dry run posts nothing, so it only waits long enough not to rush page loads.
        const wait = dryRun ? 5 : Math.round(gap * (0.8 + Math.random() * 0.4));
        console.log(`Waiting ${wait}s before the next group ...`);
        await sleep(wait * 1000);
      }
      const at = new Date().toISOString();
      try {
        const { entry, line } = await postOne(groupId);
        await log({ at, driver, account, group: groupId, ...entry });
        console.log(`✓ ${groupId}: ${line}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failed++;
        await log({ at, driver, account, group: groupId, status: "failed", error: message });
        console.error(`✗ ${groupId}: ${message}`);
        if (needsReconnect(err) || err instanceof SessionError) {
          throw new Error(`Stopped: the account must sign in again. Run: ${driver === "unipile" ? "--driver unipile reconnect" : "connect"} --account ${account}`);
        }
        if (isRateLimited(err)) {
          const after = /** @type {import("../src/lib/facebook-groups/unipile.mjs").UnipileError} */ (err).retryAfter;
          throw new Error(`Stopped: rate limited${after ? `; Unipile asks to wait ${after}s` : ""}. Remaining groups were not posted.`);
        }
        if (err instanceof BlockedError) {
          throw new Error("Stopped: Facebook is blocking this account from posting. Wait before trying again; remaining groups were not posted.");
        }
      }
    }
  } finally {
    await finish();
  }
  if (failed) {
    console.error(`${failed} of ${groups.length} group(s) failed; see ${LOG_FILE}.`);
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------- helpers

/**
 * Reads an image and works out its type from its contents, so files saved
 * without an extension (e.g. "jpeg(13)" from Downloads) still work.
 *
 * @param {string} path
 */
async function readImage(path) {
  const { size } = await stat(path);
  if (size > MAX_IMAGE_BYTES) throw new UsageError(`${path} is ${Math.round(size / 1024 / 1024)} MB; the limit is 10 MB.`);
  const bytes = new Uint8Array(await readFile(path));
  const type = IMAGE_TYPES.find((t) => t.matches(bytes));
  if (!type) throw new UsageError(`${path} is not a JPEG, PNG or WebP image.`);
  const name = basename(path);
  const filename = extname(name).toLowerCase() === type.ext || (type.ext === ".jpg" && extname(name).toLowerCase() === ".jpeg") ? name : `${name}${type.ext}`;
  return { bytes, contentType: type.contentType, filename };
}

/** @param {Uint8Array} bytes @param {number} start @param {number} end */
function ascii(bytes, start, end) {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/** @param {Record<string, unknown>} entry */
async function log(entry) {
  await mkdir(DATA_DIR, { recursive: true });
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
