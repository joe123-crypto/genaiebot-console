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
            const html = await vite.transformIndexHtml("/console-status-layout", '<!doctype html><html data-theme="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/console-status-layout.tsx"></script></body></html>');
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
    const bar = await page.locator(".console-mobile-bar").boundingBox();
    assert.ok(box.y + box.height <= bar.y, "phone warning details cover bottom navigation");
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

test("phone warnings follow header and bottom bar height and leave More accessible while scrolling", async () => {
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
    // Simulate a larger reserved safe area and check ResizeObserver updates the warning bounds.
    await page.locator(".console-app").evaluate(element => element.style.setProperty("--mobile-nav-height", "88px"));
    await page.waitForFunction(() => {
      const details = document.querySelector('.floating-console-status .card-stack-item[data-depth="0"] .summary-warning-extra').getBoundingClientRect();
      return details.bottom <= document.querySelector(".console-mobile-bar").getBoundingClientRect().top;
    });
    await assertDetails(page);
    const bar = page.locator(".console-mobile-bar");
    const menu = page.getByRole("button", { name: "More", exact: true });
    await menu.click();
    assert.equal(await page.getByRole("group", { name: "More", exact: true }).isVisible(), true);
    const link = page.locator(".console-mobile-more").getByRole("link", { name: "Members", exact: true });
    await link.scrollIntoViewIfNeeded();
    assert.equal(await link.evaluate(element => {
      const box = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), true, "warning covers the menu");
    await menu.click();
    const barBeforeScroll = await bar.boundingBox();
    await page.evaluate(() => window.scrollTo(0, 200));
    await page.waitForFunction(() => window.scrollY > 0);
    await assertPlacement(page);
    await assertDetails(page);
    assert.deepEqual(await bar.boundingBox(), barBeforeScroll, "bottom navigation moved with document scrolling");
    assert.equal(await page.getByLabel("Collapse Bot needs attention").count(), 1, "scrolling collapsed details");
  } finally { await page.close(); }
});

for (const viewport of [{ width: 320, height: 812 }, { width: 375, height: 812 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 760, height: 800 }, { width: 375, height: 360 }]) {
for (const theme of ["dark", "light"]) {
  test(`bottom tabs and More work at ${viewport.width}×${viewport.height} (${theme})`, async () => {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    page.setDefaultTimeout(10_000);
    try {
      await page.goto(`${origin}/console-status-layout?page=channels`);
      await page.locator(".page-title").waitFor();
      await page.locator("html").evaluate((element, value) => element.dataset.theme = value, theme);
      const nav = page.getByRole("navigation", { name: "Mobile console sections" });
      const bar = page.locator(".console-mobile-bar");
      const more = nav.getByRole("button", { name: "More", exact: true });
      assert.equal(await page.getByRole("button", { name: "Menu", exact: true }).isVisible(), false);
      assert.equal(await page.getByRole("navigation", { name: "Console sections", exact: true }).count(), 0, "hidden sidebar is exposed to assistive technology");
      assert.deepEqual(await nav.locator("a.console-mobile-tab > span:last-child").allTextContents(), ["Home", "Groups", "Campaigns", "Channels"]);
      assert.equal(await nav.getByRole("link", { name: "Channels", exact: true }).getAttribute("aria-current"), "page");
      const original = await bar.boundingBox();
      assert.equal(original.y + original.height, viewport.height - 12);
      assert.equal(original.x * 2 + original.width, viewport.width);
      assert.ok(original.x >= 8 && original.width <= 368);
      assert.equal(original.height, 64);
      assert.equal(await nav.locator(".console-mobile-tab").evaluateAll(tabs => tabs.every(tab => {
        const bounds = tab.getBoundingClientRect();
        const label = tab.lastElementChild;
        return bounds.width >= 44 && bounds.height >= 44 && label.scrollWidth <= label.clientWidth;
      })), true, "bottom tabs truncate labels or have undersized targets");
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      assert.deepEqual(await bar.boundingBox(), original, "bottom bar moves with page scroll");
      const last = await page.locator('[data-testid="content"] input').last().boundingBox();
      assert.ok(last.y + last.height <= original.y, "the last page control is obscured by the bar");
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS && viewport.width === 375 && viewport.height === 812) {
        // Leave production UI unobstructed in the visual reference.
        await page.getByRole("button", { name: "Toggle fixture warnings" }).locator("..").evaluate(element => element.style.visibility = "hidden");
        await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/bottom-nav-${theme}.png` });
      }
      await more.click();
      const panel = nav.getByRole("group", { name: "More", exact: true });
      await panel.waitFor();
      const panelBox = await panel.boundingBox();
      const trigger = await more.boundingBox();
      assert.equal(panelBox.x + panelBox.width, trigger.x + trigger.width);
      assert.ok(panelBox.y >= 0 && panelBox.y + panelBox.height <= original.y, "More extends offscreen or covers the bar");
      assert.equal(await nav.getByRole("status").count(), 1);
      const settings = panel.getByRole("link", { name: "Settings", exact: true });
      await settings.scrollIntoViewIfNeeded();
      assert.equal(await settings.evaluate(element => {
        const box = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), true, "More links cannot be tapped");
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS && viewport.width === 375 && viewport.height === 812) {
        await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/bottom-nav-more-${theme}.png` });
      }
      await settings.click();
      await page.waitForURL("**/settings");
      await page.waitForFunction(() => document.querySelector(".page-title")?.textContent === "Settings");
      assert.equal(await more.getAttribute("aria-expanded"), "false");
      assert.equal(await more.getAttribute("data-active"), "true");
      await more.click();
      await panel.getByRole("link", { name: /Test Operator/ }).click();
      await page.waitForURL("**/account");
      await more.click();
      assert.equal(await panel.getByRole("link", { name: /Test Operator/ }).getAttribute("aria-current"), "page");
      await page.keyboard.press("Escape");
      assert.equal(await more.evaluate(element => element === document.activeElement), true);
      await nav.getByRole("link", { name: /Campaigns/ }).click();
      await page.waitForURL("**/campaigns");
      await page.getByRole("link", { name: "Campaign 1", exact: true }).click();
      await page.waitForURL("**/campaigns/fixture");
      assert.equal(await nav.getByRole("link", { name: /Campaigns/ }).getAttribute("aria-current"), "page");
      assert.equal(await more.getAttribute("data-active"), null);
      await page.goBack();
      await page.waitForURL("**/campaigns");
      await more.click();
      await page.setViewportSize({ width: 761, height: 800 });
      await page.getByRole("button", { name: "Menu", exact: true }).waitFor();
      assert.equal(await nav.isVisible(), false);
      // CSS hides the bar before matchMedia listeners and React effects run.
      // Observe More closing before crossing the breakpoint again.
      await page.waitForFunction(() => document.querySelector('.console-mobile-tab[aria-expanded]')?.getAttribute("aria-expanded") === "false");
      await page.setViewportSize(viewport);
      await more.waitFor();
      assert.equal(await more.getAttribute("aria-expanded"), "false", "More reopens after resizing");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { await page.close(); }
  });
}
}

for (const width of [761, 900, 1280]) {
  test(`existing navigation is preserved at ${width}px`, async () => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    try {
      await page.goto(`${origin}/console-status-layout?page=channels`);
      await page.locator(".page-title").waitFor();
      assert.equal(await page.locator(".console-mobile-nav").isVisible(), false);
      if (width <= 1100) await page.getByRole("button", { name: "Menu", exact: true }).click();
      else assert.equal(await page.getByRole("button", { name: "Menu", exact: true }).isVisible(), false);
      const nav = page.getByRole("navigation", { name: "Console sections", exact: true });
      assert.equal(await nav.getByRole("link").count(), 8);
      assert.equal(await page.getByRole("link", { name: /Test Operator/ }).isVisible(), true);
      assert.equal(await page.getByRole("button", { name: "Sign out", exact: true }).isVisible(), true);
    } finally { await page.close(); }
  });
}

test("More supports keyboard traversal and yields to confirmation dialogs", async () => {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  try {
    await page.goto(`${origin}/console-status-layout?page=channels`);
    const more = page.getByRole("button", { name: "More", exact: true });
    await more.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    const customerBot = page.getByRole("group", { name: "More", exact: true }).getByRole("link", { name: "Customer Bot", exact: true });
    assert.equal(await customerBot.evaluate(element => element === document.activeElement), true);
    await page.keyboard.press("Escape");
    assert.equal(await more.evaluate(element => element === document.activeElement), true);
    await more.click();
    await page.getByTestId("filters").getByRole("textbox").focus();
    assert.equal(await more.getAttribute("aria-expanded"), "false", "More stays open after focus leaves navigation");
    await more.click();
    // Programmatic activation leaves focus in More until the real dialog takes it.
    await page.getByRole("button", { name: "Open fixture modal" }).evaluate(element => element.click());
    await page.getByRole("alertdialog", { name: "Fixture confirmation" }).waitFor();
    assert.equal(await more.getAttribute("aria-expanded"), "false", "More stays open behind a focused modal");
    assert.equal(await more.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return !!document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)?.closest(".modal-backdrop");
    }), true, "bottom navigation covers the confirmation backdrop");
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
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

const cappedPages = { members: 980, setup: 1080, account: 820, "new-campaign": 1040 };
async function assertCenteredPage(page, maximum) {
  const main = await page.locator(".console-content").boundingBox();
  const head = await page.locator(".page-head").boundingBox();
  const body = await page.getByTestId("filters").boundingBox();
  const left = head.x - main.x;
  const right = main.x + main.width - head.x - head.width;
  assert.ok(Math.abs(left - right) <= 1, "page margins are unequal");
  assert.ok(Math.abs(body.x - head.x) <= 1, "heading and cards start at different positions");
  assert.ok(Math.abs(body.width - head.width) <= 1, "heading and cards have different widths");
  assert.ok(head.width <= maximum + 1, "page exceeded its existing width");
  const gutter = page.viewportSize().width <= 1100 || page.viewportSize().height <= 740 ? 16 : 32;
  assert.ok(Math.abs(head.width - Math.min(maximum, main.width - gutter * 2)) <= 1, "page did not use its available width");
  const action = await page.getByRole("button", { name: "Page action" }).boundingBox();
  assert.ok(Math.abs(action.x + action.width - head.x - head.width) <= 1, "page actions escaped the centered column");
  const wash = await page.locator(".page-head").evaluate(element => {
    const style = getComputedStyle(element, "::before");
    const box = element.getBoundingClientRect();
    return { left: box.left + parseFloat(style.left), right: box.right - parseFloat(style.right) };
  });
  assert.ok(Math.abs(wash.left - main.x) <= 1 && Math.abs(wash.right - main.x - main.width) <= 1, "heading wash no longer spans the content area");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "page overflowed horizontally");
}

for (const [kind, maximum] of Object.entries(cappedPages)) {
for (const theme of ["light", "dark"]) {
  test(`${kind} stays centered with either sidebar in ${theme} mode`, async () => {
    const page = await browser.newPage({ viewport: { width: 1916, height: 925 }, reducedMotion: "reduce" });
    try {
      await page.goto(`${origin}/console-status-layout?page=${kind}`);
      await page.locator(".page-title").waitFor();
      await page.getByTestId("fixture-toolbar").evaluate(element => { element.style.display = "none"; });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const input = page.getByLabel("Page setting", { exact: true });
      await input.fill("Unsaved changes");
      await assertCenteredPage(page, maximum);
      assert.equal((await page.locator(".console-sidebar").boundingBox()).width, 268);
      const toggle = page.getByRole("button", { name: "Collapse navigation" });
      await toggle.focus();
      await page.keyboard.press("Enter");
      assert.equal((await page.locator(".console-sidebar").boundingBox()).width, 72);
      await assertCenteredPage(page, maximum);
      assert.equal(await input.inputValue(), "Unsaved changes");
      const members = page.getByRole("link", { name: "Members", exact: true });
      await members.focus();
      await page.getByRole("tooltip", { name: "Members", exact: true }).waitFor();
      const label = await members.locator(".console-nav-label").boundingBox();
      assert.ok(label.width <= 1, "rail label is not visually hidden");
      await page.keyboard.press("Escape");
      assert.equal(await page.getByRole("tooltip").count(), 0);
      const signOut = page.getByRole("button", { name: "Sign out", exact: true });
      assert.equal(await signOut.isVisible(), true);
      assert.equal(await signOut.locator("svg").isVisible(), true);
      await page.reload();
      await page.getByRole("button", { name: "Expand navigation" }).waitFor();
      assert.equal((await page.locator(".console-sidebar").boundingBox()).width, 72);
      await assertCenteredPage(page, maximum);
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS && kind === "members") {
        await page.getByTestId("fixture-toolbar").evaluate(element => { element.style.display = "none"; });
        await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/centered-${kind}-rail-${theme}.png` });
      }
      await page.getByRole("button", { name: "Expand navigation" }).click();
      await assertCenteredPage(page, maximum);
      assert.equal((await page.locator(".console-sidebar").boundingBox()).width, 268);
    } finally { await page.close(); }
  });
}
}

async function assertLeftAlignedSettings(page) {
  const viewport = page.viewportSize();
  const gutter = viewport.width <= 1100 || viewport.height <= 740 ? 16 : 32;
  const main = await page.locator(".console-content").boundingBox();
  const head = await page.locator(".page-head").boundingBox();
  const settings = await page.locator(".settings-page").boundingBox();
  assert.ok(Math.abs(head.x - main.x - gutter) <= 1, "Settings heading is not at the left content gutter");
  assert.ok(Math.abs(settings.x - head.x) <= 1, "Settings sections do not align with the heading");
  assert.ok(Math.abs(settings.width - Math.min(1080, main.width - gutter * 2)) <= 1, "Settings lost its existing maximum width");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Settings overflowed horizontally");
}

for (const theme of ["light", "dark"]) {
  test(`Settings stays left aligned with either sidebar and compact layouts in ${theme} mode`, async () => {
    const page = await browser.newPage({ viewport: { width: 1916, height: 925 }, reducedMotion: "reduce" });
    try {
      await page.goto(`${origin}/console-status-layout?page=settings`);
      await page.locator(".page-title").waitFor();
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const input = page.getByLabel("Page setting", { exact: true });
      await input.fill("Unsaved changes");
      await assertLeftAlignedSettings(page);
      const positions = () => page.locator(".page-head, .settings-page").evaluateAll(elements => elements.map(element => {
        const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height };
      }));
      const baseline = await positions();
      await page.getByRole("button", { name: "Toggle fixture warnings" }).click();
      await page.locator(".floating-console-status").waitFor();
      await assertPlacement(page);
      assert.deepEqual(await positions(), baseline, "warnings move the left-aligned settings");
      await page.getByRole("button", { name: "Toggle fixture warnings" }).click();
      await page.getByTestId("fixture-toolbar").evaluate(element => { element.style.display = "none"; });
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS) await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/settings-left-expanded-${theme}.png` });
      await page.getByRole("button", { name: "Collapse navigation" }).click();
      await assertLeftAlignedSettings(page);
      assert.equal(await input.inputValue(), "Unsaved changes");
      if (process.env.CONSOLE_LAYOUT_SCREENSHOTS) await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/settings-left-rail-${theme}.png` });
      await page.getByRole("button", { name: "Expand navigation" }).click();
      await assertLeftAlignedSettings(page);
      for (const viewport of [{ width: 1280, height: 800 }, { width: 900, height: 640 }, { width: 375, height: 812 }, { width: 320, height: 360 }]) {
        await page.setViewportSize(viewport);
        await assertLeftAlignedSettings(page);
        assert.equal(await input.inputValue(), "Unsaved changes");
        if (process.env.CONSOLE_LAYOUT_SCREENSHOTS && viewport.width === 375) await page.screenshot({ path: `${process.env.CONSOLE_LAYOUT_SCREENSHOTS}/settings-left-phone-${theme}.png` });
      }
    } finally { await page.close(); }
  });
}

test("desktop preference survives compact breakpoints while Menu and More retain full labels", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  try {
    await page.goto(`${origin}/console-status-layout?page=members`);
    await page.getByRole("button", { name: "Collapse navigation" }).click();
    await page.getByTestId("fixture-toolbar").evaluate(element => { element.style.display = "none"; });
    for (const viewport of [{ width: 1100, height: 800 }, { width: 1280, height: 740 }, { width: 760, height: 800 }, { width: 375, height: 812 }, { width: 320, height: 360 }]) {
      await page.setViewportSize(viewport);
      await assertCenteredPage(page, 980);
      assert.equal(await page.getByRole("button", { name: "Expand navigation" }).isVisible(), false);
      const menu = page.getByRole("button", { name: viewport.width <= 760 ? "More" : "Menu", exact: true });
      await menu.click();
      const members = page.getByRole("link", { name: "Members", exact: true });
      const label = await members.locator(".console-nav-label").boundingBox();
      assert.ok(label.width > 20 && label.height > 10, "compact-menu labels stayed hidden");
      assert.equal(await page.getByRole("link", { name: /Test Operator/ }).isVisible(), true);
      const signOut = page.getByRole("button", { name: "Sign out", exact: true });
      await signOut.scrollIntoViewIfNeeded();
      assert.equal(await signOut.isVisible(), true);
      await page.keyboard.press("Escape");
      assert.equal(await menu.getAttribute("aria-expanded"), "false");
      assert.equal(await menu.evaluate(element => element === document.activeElement), true);
    }
    await page.setViewportSize({ width: 1101, height: 741 });
    await page.getByRole("button", { name: "Expand navigation" }).waitFor();
    assert.equal((await page.locator(".console-sidebar").boundingBox()).width, 72);
    await assertCenteredPage(page, 980);
    const nav = page.locator(".console-nav");
    await nav.evaluate(element => { element.style.maxHeight = "90px"; });
    const settings = nav.getByRole("link", { name: "Settings", exact: true });
    await settings.focus();
    await page.getByRole("tooltip", { name: "Settings", exact: true }).waitFor();
    const tooltip = await page.getByRole("tooltip").boundingBox();
    assert.ok(tooltip.x >= 72, "rail tooltip was clipped inside navigation");
  } finally { await page.close(); }
});

for (const kind of ["home", "groups", "campaigns", "channels", "customer-bot", "campaign-detail"]) {
  test(`collapsing navigation gives ${kind} more room and preserves floating status`, async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    try {
      await page.route("**/api/live/**", serveSummary);
      await page.goto(`${origin}/console-status-layout?page=${kind}`);
      await page.getByRole("button", { name: "Toggle fixture warnings" }).click();
      await page.getByLabel("Expand Bot needs attention").click();
      const deck = page.locator(".floating-console-status");
      const beforeDeck = await deck.boundingBox();
      const before = await page.locator(".page-head").boundingBox();
      const scroller = page.getByTestId("scroller");
      if (await scroller.count()) await scroller.evaluate(element => { element.scrollTop = 100; });
      const scrollTop = await scroller.count() ? await scroller.evaluate(element => element.scrollTop) : null;
      await page.getByRole("button", { name: "Collapse navigation" }).click();
      const after = await page.locator(".page-head").boundingBox();
      assert.equal(after.width - before.width, 196, "full-width content did not gain the freed space");
      assert.deepEqual(await deck.boundingBox(), beforeDeck, "rail displaced floating status");
      await assertPlacement(page);
      await assertDetails(page);
      if (scrollTop !== null) assert.equal(await scroller.evaluate(element => element.scrollTop), scrollTop, "rail reset table scrolling");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    } finally { await page.close(); }
  });
}
