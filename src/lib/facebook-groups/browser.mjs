// @ts-check
// Posts into Facebook groups by driving a real Chromium signed in as the user,
// with Playwright. Free and self-hosted, unlike the Unipile client next to it
// (unipile.mjs), but it depends on facebook.com's markup: when Facebook changes
// its pages the locators below need updating. Failures save a screenshot so the
// broken step is easy to see.
//
// Each account is a Chromium profile directory. The user signs in once in a
// visible window (`connect`), which also lets them clear 2FA and checkpoints by
// hand; later runs reuse that profile's session. The profile holds a live
// Facebook session: keep it private, like a password.
//
// The locators assume Facebook's English interface.
//
// Facebook restricts accounts that post the same thing into many groups. This
// module posts exactly what it is asked to; pacing is the caller's job.

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const DEFAULT_FACEBOOK_URL = "https://www.facebook.com";

const ACCOUNT_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
/** Paths under /groups/ that are Facebook pages, not groups. */
const NOT_GROUPS = new Set(["joins", "feed", "discover", "create", "notifications", "search", "your_groups", "category"]);

/** The account must sign in again (`connect`) before it can post. */
export class SessionError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "SessionError";
  }
}

/** Facebook is refusing the action, e.g. a temporary block on posting. */
export class BlockedError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "BlockedError";
  }
}

/** A step did not find what it expected on the page, likely changed markup. */
export class PageError extends Error {
  /** @param {string} message @param {string | null} screenshot */
  constructor(message, screenshot) {
    super(screenshot ? `${message} (screenshot: ${screenshot})` : message);
    this.name = "PageError";
    this.screenshot = screenshot;
  }
}

/**
 * @typedef {{ name: string, userId: string | null, connectedAt: string | null, signedIn: boolean }} BrowserAccount
 * @typedef {{ id: string, name: string, url: string }} JoinedGroup
 * @typedef {{ bytes: Uint8Array, contentType: string, filename: string }} PostImage
 * @typedef {{ status: "published" | "pending" | "dry-run", groupUrl: string, screenshot?: string }} BrowserPostResult
 * @typedef {import("playwright").BrowserContext} BrowserContext
 * @typedef {import("playwright").Page} Page
 */

/**
 * @param {{
 *   dataDir: string,
 *   headless?: boolean,
 *   facebookUrl?: string,
 *   channel?: string,
 *   log?: (message: string) => void,
 * }} options
 */
export function createBrowserDriver({ dataDir, headless = true, facebookUrl = DEFAULT_FACEBOOK_URL, channel = "chromium", log = () => {} }) {
  const root = facebookUrl.replace(/\/+$/, "");
  const profilesDir = join(dataDir, "profiles");
  const screenshotsDir = join(dataDir, "screenshots");

  /** @param {string} account */
  function profileDir(account) {
    if (!ACCOUNT_NAME.test(account)) {
      throw new Error(`Account names are letters, digits, "-" and "_" (up to 40), not "${account}".`);
    }
    return join(profilesDir, account);
  }

  /** @param {string} account @param {{ headless?: boolean }} [options] */
  async function open(account, options = {}) {
    const { chromium } = await import("playwright");
    const dir = profileDir(account);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      return await chromium.launchPersistentContext(dir, {
        channel,
        headless: options.headless ?? headless,
        viewport: options.headless ?? headless ? { width: 1280, height: 900 } : null,
        locale: "en-US",
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (/ProcessSingleton|SingletonLock|already in use/i.test(message)) {
        throw new Error(`The browser profile for "${account}" is already open in another run. Close it first.`);
      }
      throw err;
    }
  }

  /** @param {BrowserContext} context @returns {Promise<string | null>} */
  async function signedInUser(context) {
    const cookies = await context.cookies(root);
    return cookies.find((c) => c.name === "c_user")?.value ?? null;
  }

  /** Throws SessionError when Facebook sent the page to sign-in or a checkpoint. @param {Page} page */
  async function checkSession(page) {
    const path = new URL(page.url()).pathname;
    if (/^\/(login|checkpoint|recover)/.test(path) || !(await signedInUser(page.context()))) {
      throw new SessionError("Facebook asked this account to sign in again (or pass a security check). Run `connect` for it.");
    }
    const blocked = page.getByText(/you can.t use this feature right now|temporarily blocked|you.re temporarily restricted/i);
    if (await blocked.first().isVisible().catch(() => false)) {
      throw new BlockedError(`Facebook is blocking this account: "${(await blocked.first().innerText()).trim()}"`);
    }
  }

  /** @param {Page} page @param {string} label @returns {Promise<string | null>} */
  async function screenshot(page, label) {
    try {
      await mkdir(screenshotsDir, { recursive: true });
      const file = join(screenshotsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${label.replace(/[^a-z0-9_-]/gi, "_")}.png`);
      await page.screenshot({ path: file, fullPage: false });
      return file;
    } catch {
      return null;
    }
  }

  /** @param {string} account */
  const metaFile = (account) => join(profilesDir, `${account}.json`);

  return {
    /**
     * Opens a visible browser on Facebook's sign-in page and waits until the
     * user is signed in (the `c_user` cookie), up to `timeoutMs`.
     *
     * @param {string} account
     * @param {{ timeoutMs?: number }} [options]
     * @returns {Promise<BrowserAccount>}
     */
    async connect(account, { timeoutMs = 10 * 60 * 1000 } = {}) {
      const context = await open(account, { headless: false });
      try {
        const page = context.pages()[0] ?? (await context.newPage());
        let userId = await signedInUser(context);
        if (!userId) await page.goto(`${root}/login`);
        log("Sign in to Facebook in the browser window. Complete any security check it asks for.");
        const deadline = Date.now() + timeoutMs;
        while (!userId) {
          if (Date.now() > deadline) throw new SessionError("Timed out waiting for the Facebook sign-in.");
          if (context.pages().length === 0) throw new SessionError("The browser was closed before signing in.");
          await new Promise((resolve) => setTimeout(resolve, 2000));
          userId = await signedInUser(context);
        }
        // A checkpoint can follow the cookie; give the user time to clear it.
        await page.waitForURL((url) => !/^\/(login|checkpoint)/.test(url.pathname), { timeout: Math.max(deadline - Date.now(), 1000) }).catch(() => {});
        const meta = { name: account, userId, connectedAt: new Date().toISOString() };
        await writeFile(metaFile(account), `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
        return { ...meta, signedIn: true };
      } finally {
        await context.close().catch(() => {});
      }
    },

    /**
     * Connected accounts, and whether each profile still holds a session.
     * Reads cookies only: a checkpoint shows up on the next `post`.
     *
     * @returns {Promise<BrowserAccount[]>}
     */
    async listAccounts() {
      const files = await readdir(profilesDir).catch(() => /** @type {string[]} */ ([]));
      /** @type {BrowserAccount[]} */
      const accounts = [];
      for (const file of files.filter((f) => f.endsWith(".json")).sort()) {
        const meta = JSON.parse(await readFile(join(profilesDir, file), "utf8"));
        const context = await open(meta.name, { headless: true });
        try {
          accounts.push({ name: meta.name, userId: meta.userId ?? null, connectedAt: meta.connectedAt ?? null, signedIn: Boolean(await signedInUser(context)) });
        } finally {
          await context.close().catch(() => {});
        }
      }
      return accounts;
    },

    /**
     * The groups the account has joined, from Facebook's "Your groups" page,
     * optionally filtered by name.
     *
     * @param {string} account
     * @param {{ keywords?: string, limit?: number }} [options]
     * @returns {Promise<JoinedGroup[]>}
     */
    async listGroups(account, { keywords, limit = 100 } = {}) {
      const context = await open(account);
      const page = context.pages()[0] ?? (await context.newPage());
      try {
        await page.goto(`${root}/groups/joins/?nav_source=tab`, { waitUntil: "domcontentloaded" });
        await checkSession(page);
        const needle = keywords?.trim().toLowerCase();
        const matches = (/** @type {JoinedGroup} */ g) => Boolean(g.name) && (!needle || g.name.toLowerCase().includes(needle));
        /** @type {Map<string, JoinedGroup>} */
        const groups = new Map();
        // The list loads as it scrolls: stop after three scrolls that add nothing.
        for (let stale = 0; stale < 3; ) {
          await page.waitForTimeout(1500);
          const before = groups.size;
          for (const g of await readGroupLinks(page, root)) {
            if (g.name.length > (groups.get(g.id)?.name.length ?? -1)) groups.set(g.id, g);
          }
          if ([...groups.values()].filter(matches).length >= limit) break;
          stale = groups.size === before ? stale + 1 : 0;
          await page.mouse.wheel(0, 4000);
        }
        return [...groups.values()].filter(matches).slice(0, limit);
      } catch (err) {
        throw await asPageError(err, page, `groups-${account}`);
      } finally {
        await context.close().catch(() => {});
      }
    },

    /**
     * Opens one group and posts into it through its composer. With `dryRun`
     * it fills the composer, saves a screenshot and stops before "Post".
     *
     * @param {string} account
     * @param {string} groupId
     * @param {{ text: string, images?: PostImage[], dryRun?: boolean }} post
     * @param {{ context?: BrowserContext }} [reuse] an open context from `session()`
     * @returns {Promise<BrowserPostResult>}
     */
    async postToGroup(account, groupId, { text, images = [], dryRun = false }, reuse = {}) {
      if (!text?.trim()) throw new Error("A group post needs text.");
      const context = reuse.context ?? (await open(account));
      const page = await context.newPage();
      const groupUrl = `${root}/groups/${encodeURIComponent(groupId)}/`;
      try {
        await page.goto(groupUrl, { waitUntil: "domcontentloaded" });
        await checkSession(page);

        const opener = page
          .getByRole("button", { name: /^(write something|what.s on your mind|create a public post)/i })
          .or(page.locator('[role="button"]:has-text("Write something")'))
          .first();
        await opener.waitFor({ state: "visible", timeout: 20000 }).catch(() => {
          throw new PageError(`No post box in group ${groupId}: is this account a member, and does the group allow posts?`, null);
        });
        await opener.click();

        const dialog = page.getByRole("dialog").filter({ has: page.getByRole("textbox") }).last();
        const box = dialog.getByRole("textbox").first();
        await box.waitFor({ state: "visible", timeout: 15000 });
        await box.click();
        const lines = text.replace(/\r\n/g, "\n").split("\n");
        for (const [i, line] of lines.entries()) {
          if (i > 0) await page.keyboard.press("Shift+Enter");
          if (line) await page.keyboard.insertText(line);
        }

        if (images.length) {
          let input = dialog.locator('input[type="file"]');
          if ((await input.count()) === 0) {
            await dialog.getByRole("button", { name: /photo\/video/i }).first().click();
            input = dialog.locator('input[type="file"]');
          }
          await input.first().setInputFiles(
            images.map((image) => ({ name: image.filename, mimeType: image.contentType, buffer: Buffer.from(image.bytes) })),
          );
          // Facebook leaves "Post" enabled while images upload, and a post sent
          // then can go out without them. Wait for the "Upload progress" bar to
          // go and a loaded preview per image to appear.
          const uploadedBy = Date.now() + 120000;
          for (;;) {
            const now = await uploadState(dialog);
            if (!now.uploading && now.previews >= images.length) break;
            if (Date.now() > uploadedBy) {
              throw new PageError(
                `The images did not finish uploading within 2 minutes (${now.previews} of ${images.length} shown${now.uploading ? ", still uploading" : ""}).`,
                null,
              );
            }
            await page.waitForTimeout(500);
          }
        }

        const postButton = dialog.getByRole("button", { name: /^post$/i }).first();
        await postButton.waitFor({ state: "visible", timeout: 15000 });
        // Uploads keep "Post" disabled until they finish.
        const enabledBy = Date.now() + 120000;
        while ((await postButton.getAttribute("aria-disabled")) === "true" || (await postButton.isDisabled())) {
          if (Date.now() > enabledBy) throw new PageError("The Post button stayed disabled (upload stuck?).", null);
          await page.waitForTimeout(1000);
        }

        if (dryRun) {
          const shot = await screenshot(page, `dry-run-${groupId}`);
          return { status: "dry-run", groupUrl, ...(shot ? { screenshot: shot } : {}) };
        }

        await postButton.click();
        await dialog.waitFor({ state: "detached", timeout: 90000 }).catch(async () => {
          await checkSession(page);
          throw new PageError("The post dialog did not close after clicking Post.", null);
        });
        await checkSession(page);
        const pending = page.getByText(/pending (admin )?approval|submitted for (admin )?review|will be reviewed by (an )?admin/i).first();
        const isPending = await pending.waitFor({ state: "visible", timeout: 5000 }).then(() => true, () => false);
        return { status: isPending ? "pending" : "published", groupUrl };
      } catch (err) {
        throw await asPageError(err, page, `post-${groupId}`);
      } finally {
        if (reuse.context) await page.close().catch(() => {});
        else await context.close().catch(() => {});
      }
    },

    /**
     * The profile's session as a Playwright storage state, for `push`.
     *
     * @param {string} account
     */
    async exportState(account) {
      const context = await open(account, { headless: true });
      try {
        if (!(await signedInUser(context))) {
          throw new SessionError(`"${account}" is not signed in to Facebook. Run \`connect\` for it first.`);
        }
        return await context.storageState();
      } finally {
        await context.close().catch(() => {});
      }
    },

    /**
     * One browser for several posts in a row. Close it when done.
     *
     * @param {string} account
     * @returns {Promise<BrowserContext>}
     */
    session(account) {
      return open(account);
    },
  };

  /**
   * Keeps SessionError and BlockedError as they are; anything else becomes a
   * PageError with a screenshot.
   *
   * @param {unknown} err @param {Page} page @param {string} label
   */
  async function asPageError(err, page, label) {
    if (err instanceof SessionError || err instanceof BlockedError) return err;
    const shot = await screenshot(page, label);
    if (err instanceof PageError) return new PageError(err.message.replace(/ \(screenshot: .*\)$/, ""), shot);
    const message = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return new PageError(message, shot);
  }
}

/**
 * Whether the composer is still uploading, and how many loaded image previews
 * it shows. Previews are big; avatars and Facebook's own icons (/rsrc.php/)
 * are small, and are not counted.
 *
 * @param {import("playwright").Locator} dialog
 * @returns {Promise<{ uploading: boolean, previews: number }>}
 */
function uploadState(dialog) {
  return dialog.evaluate((d) => ({
    uploading: [...d.querySelectorAll('[role="progressbar"]')].some((e) => e.getClientRects().length > 0),
    previews: [...d.querySelectorAll("img")].filter(
      (img) => !img.src.includes("/rsrc.php/") && img.complete && img.naturalWidth > 0 && img.getBoundingClientRect().height >= 80,
    ).length,
  }));
}

/**
 * Group links on the page: /groups/<id or slug>/ with a visible name.
 *
 * @param {Page} page @param {string} root @returns {Promise<JoinedGroup[]>}
 */
async function readGroupLinks(page, root) {
  const links = await page.$$eval('a[href*="/groups/"]', (anchors) =>
    anchors.map((a) => ({ href: /** @type {HTMLAnchorElement} */ (a).href, text: (a.textContent || a.getAttribute("aria-label") || "").trim() })),
  );
  /** @type {Map<string, JoinedGroup>} */
  const groups = new Map();
  for (const { href, text } of links) {
    const match = /\/groups\/([^/?#]+)\/?(?:[?#]|$)/.exec(href);
    if (!match || NOT_GROUPS.has(match[1].toLowerCase())) continue;
    const id = decodeURIComponent(match[1]);
    const name = /^(view group|visit|see more)$/i.test(text) ? "" : text.split("\n")[0].slice(0, 200);
    const known = groups.get(id);
    if (!known || name.length > known.name.length) groups.set(id, { id, name, url: `${root}/groups/${match[1]}/` });
  }
  return [...groups.values()];
}
