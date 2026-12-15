import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL("../../", import.meta.url));
let server, browser, origin;
async function serveSummary(route) {
  const totals = { totalClicks: 20, todayClicks: 0, todayPartial: false };
  const body = route.request().method() === "POST"
    ? { results: route.request().postDataJSON().requests.map(q => ({ id: q.id, status: 200,
      data: q.view === "navigation" ? { campaignTotal: 22 } : totals })) }
    : totals;
  await route.fulfill({ json: body });
}
before(async () => {
  server = await createServer({
    configFile: false, root, plugins: [react(), {
      name: "console-status-fixture",
      configureServer(vite) {
        vite.middlewares.use("/console-status-layout", async (_req, res, next) => {
          try {
            const html = await vite.transformIndexHtml("/console-status-layout", '<!doctype html><html data-theme="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/console-status-layout.tsx"></script></body></html>');
            res.setHeader("Content-Type", "text/html"); res.end(html);
          } catch (error) { next(error); }
        });
      },
    }], resolve: { alias: { "@": root } }, define: { "process.env": "{}" },
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await server?.close(); });

async function assertPlacement(page) {
  const viewport = page.viewportSize();
  const mobile = viewport.width <= 760;
  const compact = viewport.width <= 1100 || viewport.height <= 740;
  const deck = page.locator(".floating-console-status");
  const box = await deck.boundingBox();
  assert.equal(await deck.evaluate(element => getComputedStyle(element).position), "fixed");
  if (mobile) {
    const nav = await page.locator(".console-sidebar").boundingBox();
    assert.ok(Math.abs(box.y - nav.y - nav.height - 16) <= 1, "phone deck is not below navigation");
  } else {
    assert.ok(Math.abs(viewport.height - box.y - box.height - 16) <= 1, "deck is not anchored to the viewport bottom");
  }
  if (compact) {
    assert.ok(Math.abs(box.x + box.width / 2 - viewport.width / 2) <= 1, "compact deck is not centered");
  } else {
    assert.ok(Math.abs(viewport.width - box.x - box.width - 16) <= 1, "desktop deck is not anchored to the right");
  }
}

async function assertDetails(page) {
  const viewport = page.viewportSize();
  const details = page.getByRole("region", { name: "All warnings" });
  const box = await details.boundingBox();
  const face = await page.locator('.floating-console-status .card-stack-item[data-depth="0"] .summary-warning').boundingBox();
  // The panel overlaps the face by two pixels to join their borders.
  if (viewport.width <= 760) {
    assert.ok(box.y > face.y && box.y >= face.y + face.height - 2, "phone details do not open downward");
  } else {
    assert.ok(box.y < face.y && box.y + box.height <= face.y + 2, "details do not open upward");
  }
  assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1, "details overflow horizontally");
  assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, "details overflow vertically");
  assert.ok(await details.evaluate(element => element.scrollHeight > element.clientHeight), "long warning details should scroll");
}

for (const kind of ["home", "groups", "campaigns", "channels", "settings", "customer-bot", "members", "account", "setup", "campaign-detail"]) {
for (const viewport of [{ width: 1916, height: 925 }, { width: 1280, height: 800 }, { width: 900, height: 640 }, { width: 375, height: 812 }, { width: 375, height: 360 }]) {
  test(`warnings never displace ${kind} at ${viewport.width}×${viewport.height}`, async () => {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.route("**/api/live/**", serveSummary);
      await page.goto(`${origin}/console-status-layout?page=${kind}`);
      await page.locator(".page-title").waitFor();
      const positions = () => page.locator('.page-head, [data-testid="filters"], [data-testid="content"]').evaluateAll(elements => elements.map(element => {
        const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height };
      }));
      const baseline = await positions();
      await page.getByRole("button", { name: "Toggle fixture warnings" }).click();
      const deck = page.locator(".floating-console-status");
      await deck.waitFor();
      assert.deepEqual(await positions(), baseline, "warning arrival moves page content");
      await assertPlacement(page);
      await page.getByLabel("Expand Bot needs attention").click();
      const details = page.getByRole("region", { name: "All warnings" });
      await details.waitFor();
      await assertPlacement(page);
      assert.deepEqual(await positions(), baseline, "expansion moves page content");
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS && ["home", "groups", "channels"].includes(kind)
        && (viewport.width === 1916 || (viewport.width === 375 && viewport.height === 812))) {
        await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/${kind}-${viewport.width}x${viewport.height}.png` });
      }
      await assertDetails(page);
      await page.getByRole("button", { name: "Update fixture warnings" }).click();
      assert.equal(await page.getByLabel("Collapse Bot needs attention").count(), 1, "poll update collapsed details");
      await details.getByRole("link", { name: "Review channel connections" }).scrollIntoViewIfNeeded();
      assert.equal(await details.getByRole("link").getAttribute("href"), "/channels");
      if (kind === "groups" && viewport.width === 1280) {
        for (const size of [{ width: 760, height: 800 }, { width: 761, height: 800 }, { width: 375, height: 360 }]) {
          await page.setViewportSize(size);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await assertPlacement(page);
          await assertDetails(page);
          assert.equal(await page.getByLabel("Collapse Bot needs attention").count(), 1, "resizing collapsed details");
        }
        await page.setViewportSize(viewport);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await assertPlacement(page);
        await assertDetails(page);
      }
      await details.focus();
      await page.keyboard.press("Escape");
      assert.equal(await page.getByLabel("Expand Bot needs attention").evaluate(element => element === document.activeElement), true);
      await page.getByRole("button", { name: "Next status" }).click();
      await page.getByLabel("Expand 2 lines not posting").click();
      assert.deepEqual(await positions(), baseline, "paging moves page content");
      await page.getByRole("button", { name: "Toggle fixture warnings" }).click();
      assert.equal(await deck.count(), 0);
      assert.deepEqual(await positions(), baseline, "clearing warnings moves page content");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      // Neither modal layering nor navigation can leave another deck behind.
      await page.getByRole("button", { name: "Toggle fixture warnings" }).click();
      await page.getByRole("button", { name: "Open fixture modal" }).click();
      await page.getByRole("alertdialog", { name: "Fixture confirmation" }).waitFor();
      assert.equal(await deck.isVisible(), false, "deck covers a modal");
      await page.getByRole("button", { name: "Confirm", exact: true }).click();
      assert.equal(await deck.isVisible(), true);
      const scroller = page.getByTestId("scroller");
      if (viewport.width > 760 && await scroller.count()) {
        await scroller.evaluate(element => { element.scrollTop = 120; });
        const scrollTop = await scroller.evaluate(element => element.scrollTop);
        await page.getByRole("button", { name: "Update fixture warnings" }).click();
        assert.equal(await scroller.evaluate(element => element.scrollTop), scrollTop);
      } else {
        const beforeScroll = await deck.boundingBox();
        await page.evaluate(() => window.scrollTo(0, 200));
        assert.deepEqual(await deck.boundingBox(), beforeScroll, "fixed deck moved with page scroll");
      }
      await page.getByRole("button", { name: "Navigate fixture page" }).click();
      assert.equal(await deck.count(), 0, "old page notices survived navigation");
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
}
}

test("phone warnings follow navigation height and leave the menu accessible while scrolling", async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(10_000);
  try {
    await page.goto(`${origin}/console-status-layout?page=channels`);
    await page.getByRole("button", { name: "Toggle fixture warnings" }).click();
    await page.getByLabel("Expand Bot needs attention").click();
    // The fixture toolbar otherwise covers the real navigation at phone widths.
    await page.getByRole("button", { name: "Toggle fixture warnings" }).locator("..").evaluate(element => { element.style.display = "none"; });
    const nav = page.locator(".console-sidebar");
    await nav.evaluate(element => { element.style.paddingBottom = "28px"; });
    await page.waitForFunction(() => {
      const nav = document.querySelector(".console-sidebar").getBoundingClientRect();
      const deck = document.querySelector(".floating-console-status").getBoundingClientRect();
      return Math.abs(deck.top - nav.bottom - 16) <= 1;
    });
    await assertPlacement(page);
    await assertDetails(page);
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    await menu.click();
    assert.equal(await page.getByRole("group", { name: "Menu", exact: true }).isVisible(), true);
    const link = page.locator(".console-menu").getByRole("link", { name: "Channels", exact: true });
    await link.scrollIntoViewIfNeeded();
    assert.equal(await link.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), true, "warning covers the menu");
    await menu.click();
    await page.evaluate(() => window.scrollTo(0, 200));
    await page.waitForFunction(() => window.scrollY > 0);
    await assertPlacement(page);
    await assertDetails(page);
    assert.equal(await page.getByLabel("Collapse Bot needs attention").count(), 1, "scrolling collapsed details");
  } finally { await page.close(); }
});
const compactTimelinePositions = new Map();
for (const partial of [false, true]) {
for (const width of [1916, 1280, 900, 375, 320]) {
  test(`channel breakdown stays readable at ${width}px (${partial ? "partial" : "current"})`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 925 }, reducedMotion: "reduce" });
    try {
      await page.route("**/api/live/**", serveSummary);
      await page.goto(`${origin}/console-status-layout?page=home${partial ? "&partial=1" : ""}`);
      const summary = page.locator(".schedule-counts");
      await summary.waitFor();
      await summary.getByText("20", { exact: true }).waitFor();
      assert.equal(await summary.locator(".schedule-count").count(), 4);
      assert.deepEqual(await summary.locator(".stat-value").allTextContents(), [partial ? "113" : "140", "—", partial ? "1 of 2" : "3 of 5", "20"]);
      assert.equal(await summary.locator(".channel-count-breakdown").count(), 0, "details must not expand the summary");
      assert.ok((await summary.boundingBox()).height <= (width > 1100 ? 120 : 240), "summary displaces the timeline");
      const timeline = page.getByTestId("content");
      const baseline = await timeline.boundingBox();
      if (partial) assert.equal(baseline.y, compactTimelinePositions.get(width), "partial status moves the timeline");
      else compactTimelinePositions.set(width, baseline.y);
      const groups = page.getByLabel("Groups and chats by channel");
      const connections = page.getByLabel("Connections by channel");
      for (const [breakdown, label] of [[groups, "Group and chat counts"], [connections, "Account connections"]]) {
        await page.getByRole("button", { name: `More about ${label}` }).click();
        await page.getByRole("dialog", { name: `About ${label}` }).waitFor();
        assert.deepEqual(await timeline.boundingBox(), baseline, "opening channel details moves the timeline");
        assert.deepEqual(await breakdown.locator("dt").allTextContents(), ["WhatsApp", "Facebook", "Telegram"]);
        assert.equal(await breakdown.locator("div").evaluateAll(rows => rows.every(row => {
          const box = row.getBoundingClientRect();
          return [...row.children].every(child => {
            const bounds = child.getBoundingClientRect();
            return bounds.left >= box.left - 1 && bounds.right <= box.right + 1 && child.scrollWidth <= child.clientWidth + 1;
          });
        })), true, "platform labels or values overflow their row");
        await page.keyboard.press("Escape");
        assert.deepEqual(await timeline.boundingBox(), baseline, "closing channel details moves the timeline");
      }
      if (partial) {
        assert.equal(await groups.getByText("12 · Last available").count(), 1);
        assert.equal(await connections.getByText("Bot update required").count(), 1);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS && [1916, 375].includes(width)) {
        await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/channel-summary-${partial ? "partial" : "current"}-${width}.png` });
      }
    } finally { await page.close(); }
  });
}
}
