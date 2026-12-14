import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL("../../", import.meta.url));
let server, browser, origin;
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

for (const kind of ["home", "groups", "campaigns", "channels", "settings", "customer-bot", "members", "account", "setup", "campaign-detail"]) {
for (const viewport of [{ width: 1916, height: 925 }, { width: 1280, height: 800 }, { width: 900, height: 640 }, { width: 375, height: 812 }, { width: 375, height: 360 }]) {
  test(`warnings never displace ${kind} at ${viewport.width}×${viewport.height}`, async () => {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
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
      const compact = viewport.width <= 1100 || viewport.height <= 740;
      assert.equal(await deck.evaluate(element => getComputedStyle(element).position), compact || kind !== "home" ? "fixed" : "absolute");
      await page.getByLabel("Expand Bot needs attention").click();
      const details = page.getByRole("region", { name: "All warnings" });
      await details.waitFor();
      assert.deepEqual(await positions(), baseline, "expansion moves page content");
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS && ["home", "groups", "channels"].includes(kind)
        && (viewport.width === 1916 || (viewport.width === 375 && viewport.height === 812))) {
        await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/${kind}-${viewport.width}x${viewport.height}.png` });
      }
      const box = await details.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1, "details overflow horizontally");
      assert.ok(box.y >= 0 && box.y + box.height <= viewport.height, "details overflow vertically");
      assert.ok(await details.evaluate(element => element.scrollHeight > element.clientHeight), "long warning details should scroll");
      await page.getByRole("button", { name: "Update fixture warnings" }).click();
      assert.equal(await page.getByLabel("Collapse Bot needs attention").count(), 1, "poll update collapsed details");
      await details.getByRole("link", { name: "Review channel connections" }).scrollIntoViewIfNeeded();
      assert.equal(await details.getByRole("link").getAttribute("href"), "/channels");
      if (kind === "groups" && viewport.width === 1280) {
        await page.setViewportSize({ width: 375, height: 500 });
        const resized = await details.boundingBox();
        assert.ok(resized.x >= 0 && resized.x + resized.width <= 375 && resized.y >= 0 && resized.y + resized.height <= 500, "details escaped after resizing");
        await page.setViewportSize(viewport);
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
      if (await scroller.count()) {
        await scroller.evaluate(element => { element.scrollTop = 120; });
        const scrollTop = await scroller.evaluate(element => element.scrollTop);
        await page.getByRole("button", { name: "Update fixture warnings" }).click();
        assert.equal(await scroller.evaluate(element => element.scrollTop), scrollTop);
      } else if (kind !== "home") {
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
