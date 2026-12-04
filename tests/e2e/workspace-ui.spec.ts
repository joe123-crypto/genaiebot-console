import { expect, test } from "@playwright/test";

test("workspace information works through onboarding and display preferences", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await page.goto("/login");
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState("domcontentloaded");
  await popup.getByRole("button", { name: "Add new account" }).click();
  await popup.locator("#email-input").fill(`workspace-ui-${Date.now()}@example.com`);
  await popup.locator("#display-name-input").fill("Workspace Tester");
  await popup.locator("#sign-in").click();
  await expect(page).toHaveURL(/\/onboarding\/bot$/, { timeout: 90_000 });

  await page.getByRole("button", { name: "More about Create your bot", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "About Create your bot" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "More about Create your bot", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "Skip setup", exact: true }).click();
  await expect(page).not.toHaveURL(/\/onboarding/, { timeout: 60_000 });
  await page.goto("/settings");

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const trigger = page.getByRole("button", { name: "More about Time zone", exact: true });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const info = page.getByRole("dialog", { name: "About Time zone" });
    await expect(info).toBeVisible();
    const bounds = await info.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();

    for (const theme of ["Dark", "Light"]) {
      await page.getByRole("radio", { name: theme, exact: true }).check();
      await expect(page.getByText(`Saved. The console now shows ${theme.toLowerCase()}.`, { exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`settings-${width}-${theme.toLowerCase()}.png`), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  }
});
