import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const root = fileURLToPath(new URL("../../", import.meta.url));
let server, browser, origin;
before(async () => {
  server = await createServer({ configFile: false, root,
    plugins: [react(), { name: "subscription-fixture", configureServer(vite) {
      vite.middlewares.use("/subscription-layout", async (_request, response, next) => {
        try {
          const html = await vite.transformIndexHtml("/subscription-layout", '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/subscription-layout.tsx"></script></body></html>');
          response.setHeader("Content-Type", "text/html"); response.end(html);
        } catch (error) { next(error); }
      });
    } }], resolve: { alias: { "@": root } }, define: { "process.env": "{}" }, server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await server?.close(); });

for (const width of [375, 1280]) for (const state of ["trial", "expired", "active", "pending"]) {
  test(`${state} subscription at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.route("**/_next/image?**", route => route.fulfill({ path: fileURLToPath(new URL("../../public/logo.png", import.meta.url)), contentType: "image/png" }));
      await page.goto(`${origin}/subscription-layout?state=${state}`);
      await page.getByRole("heading", { name: "Contact developer to subscribe", exact: true }).waitFor();
      const assertCentered = async () => {
        const main = await page.locator(".console-content").boundingBox();
        const head = await page.locator(".page-head").boundingBox();
        const body = await page.locator(".subscription-page").boundingBox();
        assert.ok(Math.abs(head.x - main.x - (main.x + main.width - head.x - head.width)) <= 1, "subscription page is not centered");
        assert.ok(Math.abs(body.x - head.x) <= 1 && Math.abs(body.width - head.width) <= 1, "subscription heading does not align with the cards");
        assert.ok(body.width <= 761, "subscription exceeded its existing width");
      };
      await assertCentered();
      if (width > 1100) {
        await page.getByRole("button", { name: "Collapse navigation" }).click();
        await assertCentered();
        assert.equal((await page.locator(".console-sidebar").boundingBox()).width, 72);
        assert.equal(await page.getByRole("link", { name: "Subscription", exact: true }).getAttribute("aria-current"), "page");
        await page.getByRole("button", { name: "Expand navigation" }).click();
        await assertCentered();
      }
      const contacts = page.locator(".subscription-contacts a");
      assert.equal(await contacts.count(), 3);
      for (const link of await contacts.all()) {
        assert.ok(decodeURIComponent(await link.getAttribute("href")).includes("workspace-trial-demo"));
        await link.focus();
        assert.equal(await link.evaluate(el => el === document.activeElement), true);
      }
      assert.match(await contacts.nth(0).getAttribute("href"), /^mailto:munemojoseph332@gmail.com/);
      assert.match(await contacts.nth(1).getAttribute("href"), /^https:\/\/wa.me\/213563719936\?/);
      assert.match(await contacts.nth(2).getAttribute("href"), /^https:\/\/wa.me\/263785632943\?/);
      assert.equal(await page.getByRole("link", { name: "Account settings and account deletion" }).getAttribute("href"), "/account");
      if (width <= 1100) await page.getByRole("button", { name: "Menu", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: "Sign out", exact: true }).isVisible(), true);
      if (width <= 1100) await page.keyboard.press("Escape");
      await page.evaluate(() => { window.scrollTo(0, 0); });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "page overflows horizontally");
      if (state === "expired") assert.match(await page.locator(".subscription-page").innerText(), /Bot activity is paused/);
      if (process.env.SUBSCRIPTION_SCREENSHOTS) {
        await mkdir(process.env.SUBSCRIPTION_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: `${process.env.SUBSCRIPTION_SCREENSHOTS}/${state}-${width}.png`, fullPage: true });
      }
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  });
}
