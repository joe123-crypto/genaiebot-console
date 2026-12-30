import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { createRandomDeliveryPreview } from "./random-delivery-preview.mjs";

let server, browser, origin;
before(async () => {
  server = await createRandomDeliveryPreview();
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await server?.close(); });

for (const theme of ["light", "dark"]) {
  for (const viewport of [{ width: 1916, height: 925 }, { width: 1280, height: 800 }, { width: 900, height: 640 }, { width: 375, height: 812 }, { width: 375, height: 360 }]) {
    test(`random delivery stays accessible in ${theme} at ${viewport.width}×${viewport.height}`, async () => {
      const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
      page.setDefaultTimeout(10_000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      try {
        await page.goto(`${origin}/?theme=${theme}&long`);
        await page.locator(".stat-value").filter({ hasText: /^24$/ }).waitFor();
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        assert.equal(await page.getByRole("heading", { name: "Day timeline" }).count(), 0);
        assert.equal(await page.getByText(/on today's timeline/).count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        const dashboard = page.getByRole("region", { name: "Today's random delivery" });
        const lastRow = page.getByRole("table").locator("tbody tr").last();
        if (viewport.width > 760) {
          assert.equal(await dashboard.evaluate(e => e.scrollHeight > e.clientHeight), true, "desktop dashboard should scroll vertically");
          await dashboard.evaluate(e => { e.scrollTop = e.scrollHeight; });
          const rowBox = await lastRow.boundingBox();
          assert.ok(rowBox.y >= 0 && rowBox.y + rowBox.height <= viewport.height, "last delivery row is clipped");
          await dashboard.evaluate(e => { e.scrollTop = 0; });
        } else {
          assert.equal(await dashboard.evaluate(e => getComputedStyle(e).overflowY), "visible", "phone should use document scrolling");
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          const rowBox = await lastRow.boundingBox();
          const navBox = await page.locator(".console-mobile-bar").boundingBox();
          assert.ok(rowBox.y + rowBox.height <= navBox.y, "last row is hidden behind phone navigation");
          const tableScroll = page.getByRole("region", { name: "Campaigns delivery counts" });
          assert.equal(await tableScroll.evaluate(e => e.scrollWidth > e.clientWidth), true);
          await tableScroll.evaluate(e => { e.scrollLeft = e.scrollWidth; });
          assert.ok(await tableScroll.evaluate(e => e.scrollLeft) > 0, "wide table should scroll sideways");
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          await tableScroll.evaluate(e => { e.scrollLeft = 0; });
          await page.evaluate(() => window.scrollTo(0, 0));
        }

        const campaigns = page.getByRole("tab", { name: "Campaigns", exact: true });
        await campaigns.focus();
        await page.keyboard.press("ArrowRight");
        const platforms = page.getByRole("tab", { name: "Platforms", exact: true });
        assert.equal(await platforms.getAttribute("aria-selected"), "true");
        assert.equal(await platforms.evaluate(e => e === document.activeElement), true);
        assert.equal(await page.getByRole("rowheader", { name: "WhatsApp", exact: true }).isVisible(), true);
        await page.keyboard.press("End");
        assert.equal(await page.getByRole("tab", { name: "Accounts", exact: true }).getAttribute("aria-selected"), "true");
        assert.equal(await page.getByRole("rowheader", { name: "Telegram · tg-joe_telegram_1" }).isVisible(), true);
        assert.ok(await page.locator(".workload-availability").first().evaluate(e => e.parentElement.clientWidth >= 170));
        assert.equal(await page.getByRole("progressbar", { name: "Workspace completion" }).getAttribute("max"), "112");
        assert.equal(await page.getByRole("progressbar", { name: "WhatsApp · default completion" }).getAttribute("value"), "8");
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.keyboard.press("Home");
        assert.equal(await campaigns.getAttribute("aria-selected"), "true");

        await page.getByRole("button", { name: "More about Random delivery" }).click();
        const info = page.getByRole("dialog", { name: "About Random delivery" });
        assert.equal(await info.isVisible(), true);
        const infoBox = await info.boundingBox();
        assert.ok(infoBox.x >= 0 && infoBox.x + infoBox.width <= viewport.width + 1);
        await page.keyboard.press("Escape");
        assert.equal(await info.isVisible(), false);

        await page.goto(`${origin}/?theme=${theme}&warnings`);
        await page.locator(".floating-console-status").waitFor();
        const deck = await page.locator(".floating-console-status").boundingBox();
        assert.ok(deck.x >= 0 && deck.x + deck.width <= viewport.width + 1);
        assert.ok(deck.y >= 0 && deck.y + deck.height <= viewport.height);
        assert.equal(await page.getByRole("tab", { name: "Campaigns", exact: true }).isVisible(), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        assert.deepEqual(errors, []);
      } finally { await page.close(); }
    });
  }
}

for (const scenario of [
  { viewport: { width: 1440, height: 960 }, theme: "light", name: "New campaign", lostReply: false },
  { viewport: { width: 375, height: 812 }, theme: "dark", name: "Another campaign", lostReply: true },
]) {
  test(`adding ${scenario.name} works at ${scenario.viewport.width}px${scenario.lostReply ? " after a lost reply" : ""}`, async () => {
    const page = await browser.newPage({ viewport: scenario.viewport, reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    const submissions = [];
    page.on("request", req => { if (req.url().endsWith("/__preview/runner")) submissions.push(req.postDataJSON()); });
    if (scenario.lostReply) {
      let first = true;
      await page.route("**/__preview/runner", async route => {
        if (!first) return route.continue();
        first = false;
        await route.fetch(); // Commit in the sample backend, then lose the response.
        await route.abort("failed");
      });
    }
    try {
      await page.goto(`${origin}/?theme=${scenario.theme}`);
      const add = page.getByRole("button", { name: "Add campaign", exact: true });
      await add.click();
      const dialog = page.getByRole("dialog", { name: "Add campaign to runner" });
      await dialog.getByRole("radio", { name: /Genaie Booster/ }).waitFor();
      assert.equal(await dialog.getByLabel("Search campaigns").evaluate(e => e === document.activeElement), true);
      assert.equal(await dialog.getByRole("radio", { name: /Genaie Booster/ }).isDisabled(), true);
      assert.equal(await dialog.getByRole("radio", { name: /Switched-off campaign/ }).isDisabled(), true);
      assert.equal(await dialog.getByRole("link", { name: /Open Switched-off campaign/ }).getAttribute("href"), "/campaigns/off-campaign");
      assert.equal(await dialog.getByRole("radio", { name: /Pending campaign/ }).isDisabled(), true);
      const bounds = await dialog.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= scenario.viewport.width + 1);
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= scenario.viewport.height + 1);
      await dialog.getByLabel("Search campaigns").fill(scenario.name);
      await dialog.getByRole("radio", { name: new RegExp(scenario.name) }).check();
      assert.equal(await dialog.getByRole("button", { name: "Add to runner", exact: true }).isDisabled(), true);
      await dialog.getByLabel("Time in normal mode").fill("11:00");
      assert.equal(await dialog.getByRole("button", { name: "Add to runner", exact: true }).isDisabled(), true);
      await dialog.getByLabel("Time in normal mode").fill("11:15");
      await dialog.getByRole("button", { name: "Add to runner", exact: true }).click();
      if (scenario.lostReply) {
        await dialog.getByRole("button", { name: "Retry original request", exact: true }).waitFor();
        assert.equal(await dialog.getByLabel("Time in normal mode").isDisabled(), true);
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        assert.equal(await add.isDisabled(), true);
        await page.getByLabel("Expand Runner addition needs attention").click();
        await page.getByRole("button", { name: "Retry original request", exact: true }).click();
      }
      await page.locator(scenario.lostReply ? ".summary-warning-extra" : ".summary-warning-preview").filter({ hasText: /was added/ }).waitFor();
      assert.equal(await dialog.count(), 0);
      assert.equal(await add.isEnabled(), true);
      assert.equal(submissions.length, scenario.lostReply ? 2 : 1);
      assert.equal(submissions[0].changes[0].time, "11:15");
      assert.deepEqual(submissions[0].changes[0].weekdays, [0, 1, 2, 3, 4, 5, 6]);
      if (scenario.lostReply) assert.deepEqual(submissions[1], submissions[0], "retry changed the saved operation");
      await add.click();
      await dialog.getByRole("radio", { name: new RegExp(scenario.name) }).waitFor();
      assert.equal(await dialog.getByRole("radio", { name: new RegExp(scenario.name) }).isDisabled(), true, "saved campaign can be enrolled again");
      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 0);
      assert.equal(await add.evaluate(e => e === document.activeElement), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { await page.close(); }
  });
}
