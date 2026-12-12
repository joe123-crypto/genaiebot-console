import { expect, test } from "@playwright/test";

test("the landing page keeps sign-in visible and selects the saved artwork", async ({ page, context }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await context.addCookies([{ name: "genaie_console_theme", value: theme, url: "http://127.0.0.1:3100" }]);
    for (const width of [1440, 820, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("/login");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Built for commission marketers.");
      const panel = page.getByRole("region", { name: "Sign in to start marketing", exact: true });
      await expect(panel.getByRole("button", { name: "Continue with Google", exact: true })).toBeInViewport();
      await expect(panel.getByRole("button", { name: "Sign up", exact: true })).toHaveCount(0);
      await expect(page.getByText("Find customers, post ads, schedule campaigns across multiple social media platforms", { exact: true })).toBeVisible();
      await expect(page.getByText("A Google window will open. Pick your account there.")).toHaveCount(0);
      const info = panel.getByRole("button", { name: "More about Signing in", exact: true });
      await info.focus();
      await page.keyboard.press("Enter");
      const help = page.getByRole("dialog", { name: "About Signing in", exact: true });
      await expect(help).toBeVisible();
      await expect(help).toContainText("New users get an account automatically; existing users are signed in.");
      await expect(help).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(help).toBeHidden();
      await expect(info).toBeFocused();
      const image = page.locator(".login-landing-art img");
      await expect(image).toHaveAttribute("src", new RegExp(`social-stack-${theme}\\.png`));
      await expect(image).toHaveCSS("filter", "none");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (width !== 820) await page.screenshot({ path: testInfo.outputPath(`login-${theme}-${width}.png`), fullPage: true });
    }
  }
});

test("Google sign-in returns to an invitation and preserves the session on reload", async ({ page, context }) => {
  // A missing invite exercises an exact return destination without creating a
  // workspace or depending on where the first-run onboarding wizard sends users.
  const destination = `/join/${"a".repeat(43)}`;
  await page.goto(destination);
  await expect(page).toHaveURL(/\/login\?returnTo=/);
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Continue with Google", exact: true }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState("domcontentloaded");
  await popup.getByRole("button", { name: "Add new account" }).click();
  await popup.locator("#email-input").fill(`landing-${Date.now()}@example.com`);
  await popup.locator("#display-name-input").fill("Landing Tester");
  await popup.locator("#sign-in").click();
  await expect(page).toHaveURL(`http://127.0.0.1:3100${destination}`);
  await expect(page.getByRole("heading", { name: "Invite closed" })).toBeVisible();
  const cookie = (await context.cookies()).find(entry => entry.name === "genaie_console_session");
  expect(cookie?.httpOnly).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Invite closed" })).toBeVisible();
  expect((await page.request.get("/api/auth/session")).ok()).toBe(true);
  await page.goto(`/login?returnTo=${encodeURIComponent(destination)}`);
  await expect(page).toHaveURL(`http://127.0.0.1:3100${destination}`);
});
