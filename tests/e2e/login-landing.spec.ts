import { expect, test } from "@playwright/test";

test("the landing page keeps sign-in visible and selects the saved artwork", async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await context.addCookies([{ name: "genaie_console_theme", value: theme, url: "http://127.0.0.1:3100" }]);
    for (const width of [1440, 820, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto("/login");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Built for commission marketers.");
      const panel = page.getByRole("region", { name: "Sign in to your console", exact: true });
      await expect(panel.getByRole("button", { name: "Continue with Google", exact: true })).toBeInViewport();
      const image = page.locator(".login-landing-art img");
      await expect(image).toHaveAttribute("src", new RegExp(`social-stack-${theme}\\.png`));
      await expect(image).toHaveCSS("filter", "none");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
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
