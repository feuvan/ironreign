import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SCREENSHOT_DIR =
  process.env.IRONREIGN_SCREENSHOT_DIR ||
  path.resolve(process.cwd(), "test-results/screenshots");

function ensureDir() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function assertNoViewportOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollW,
    `${label}: horizontal overflow detected (${metrics.scrollW} > ${metrics.clientW})`
  ).toBeLessThanOrEqual(metrics.clientW + 2);
}

async function assertHudBarFitsCleanly(page: Page, label: string) {
  const hud = page.locator('[data-testid="map-hud-bar"]');
  await expect(hud).toBeVisible();
  const box = await hud.boundingBox();
  expect(box, `${label}: map-hud-bar bounding box`).not.toBeNull();
  // Ensure the top HUD bar doesn't blow up vertically into 3+ cramped rows on 1440x900
  expect(box!.height, `${label}: map-hud-bar too tall (${box!.height}px)`).toBeLessThanOrEqual(116);
  expect(box!.x + box!.width, `${label}: map-hud-bar exceeds viewport width`).toBeLessThanOrEqual(1442);

  const dock = page.locator(".ir-hud-dock");
  await expect(dock).toBeVisible();
  const dockBox = await dock.boundingBox();
  expect(dockBox, `${label}: dock bounding box`).not.toBeNull();
  expect(dockBox!.x, `${label}: dock left edge clipped`).toBeGreaterThanOrEqual(0);
  expect(dockBox!.x + dockBox!.width, `${label}: dock right edge clipped`).toBeLessThanOrEqual(1442);
}

test.describe("i18n 4-Locale Auto-Detection, Persistence & Layout Audit", () => {
  test("auto-detects browser locale for en-US, ja-JP, and zh-TW with zero errors", async ({
    browser,
  }) => {
    const cases: Array<{ browserLocale: string; expectedLang: string; expectedMenuText: RegExp }> = [
      { browserLocale: "en-US", expectedLang: "en", expectedMenuText: /Enter the Nine Provinces|Enter Kyushu|New Campaign/i },
      { browserLocale: "ja-JP", expectedLang: "ja", expectedMenuText: /九州|新|踏み出/ },
      { browserLocale: "zh-TW", expectedLang: "zh-TW", expectedMenuText: /踏入九州/ },
    ];

    for (const c of cases) {
      const ctx = await browser.newContext({
        locale: c.browserLocale,
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") errors.push(m.text());
      });

      await page.goto("/");
      await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", c.expectedLang);
      await expect(page.locator('[data-testid="locale-selector"]')).toHaveAttribute(
        "data-value",
        c.expectedLang
      );
      await expect(page.locator(`[data-testid="locale-btn-${c.expectedLang}"]`)).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      await expect(page.locator('[data-testid="title-new-campaign-btn"]')).toContainText(
        c.expectedMenuText
      );
      await assertNoViewportOverflow(page, `auto-detect ${c.expectedLang}`);
      expect(errors, `runtime errors for ${c.expectedLang}`).toEqual([]);
      await ctx.close();
    }
  });

  test("persists selected locale across reloads and validates layout & screenshots in zh-TW, ja, and en", async ({
    page,
  }) => {
    ensureDir();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await page.goto("/");
    await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();

    // Switch to English via game-native segmented bar, reload, and confirm localStorage persistence
    await page.locator('[data-testid="locale-btn-en"]').click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator('[data-testid="locale-selector"]')).toHaveAttribute(
      "data-value",
      "en"
    );

    // Audit Title, Setup, Map HUD, City Scroll, and Duel in en, ja, and zh-TW
    for (const locale of ["en", "ja", "zh-TW"] as const) {
      await page.locator(`[data-testid="locale-btn-${locale}"]`).click();
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await assertNoViewportOverflow(page, `${locale} landing`);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `i18n_01_landing_${locale}.png`) });

      await page.locator('[data-testid="title-new-campaign-btn"]').click();
      await expect(page.locator('[data-testid="campaign-setup-stage"]')).toBeVisible();
      await assertNoViewportOverflow(page, `${locale} setup`);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `i18n_02_setup_${locale}.png`) });

      await page.locator('[data-testid="start-campaign-btn"]').click();
      await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
      await assertNoViewportOverflow(page, `${locale} map`);
      await assertHudBarFitsCleanly(page, `${locale} map`);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `i18n_03_map_${locale}.png`) });

      if (locale === "ja") {
        // Verify unified Settings Drawer + mutual exclusion with Goal Compass + custom InkSelect dropdown
        await page.locator('[data-testid="settings-drawer-btn"]').click();
        await expect(page.locator('[data-testid="settings-drawer"]')).toBeVisible();
        await expect(page.locator('[data-testid="goal-compass-card"]')).toHaveCount(0);
        await expect(page.locator('[data-testid="expand-compass-btn"]')).toHaveCount(0);
        await page.locator('[data-testid="locale-selector"]').click();
        await expect(page.locator('[data-testid="locale-selector-menu"]')).toBeVisible();
        await page.screenshot({
          path: path.join(SCREENSHOT_DIR, "i18n_03_map_dropdown_ja.png"),
        });
        await page.keyboard.press("Escape");
        await expect(page.locator('[data-testid="locale-selector-menu"]')).toHaveCount(0);
        await page.locator('[data-testid="settings-drawer-btn"]').click();
      }

      // Enter city & verify layout
      await page.locator('[data-testid="enter-current-location-btn"]').click();
      await expect(page.locator('[data-testid="city-scroll-view"]')).toBeVisible();
      await assertNoViewportOverflow(page, `${locale} city`);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `i18n_04_city_${locale}.png`) });

      // Exit city, expand Goal Compass, trigger quick spar to inspect Duel layout in this locale
      await page.locator('[data-testid="exit-city-btn"]').click();
      await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
      const expandCompassBtn = page.locator('[data-testid="expand-compass-btn"]');
      if (await expandCompassBtn.isVisible()) {
        await expandCompassBtn.click();
      }
      await page.locator('[data-testid="compass-quick-spar-btn"]').click();
      await expect(page.locator('[data-testid="duel-view-modal"]')).toBeVisible();
      await assertNoViewportOverflow(page, `${locale} duel`);
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, `i18n_05_duel_${locale}.png`) });

      // Return to Title for next locale via reload (clean state while preserving persisted locale)
      await page.reload();
      await expect(page.locator('[data-testid="title-landing-stage"]')).toBeVisible();
    }

    expect(errors, `Unexpected runtime errors: ${errors.join(" | ")}`).toEqual([]);
  });

  test("settings drawer mutuality & 4-locale tablet/mobile overflow audit (en & ja on 390x844 and 768x1024)", async ({
    browser,
  }) => {
    const viewports = [
      { label: "mobile-390x844", width: 390, height: 844, isMobile: true, hasTouch: true },
      { label: "tablet-768x1024", width: 768, height: 1024, isMobile: false, hasTouch: true },
    ] as const;
    const locales = [
      { code: "en" as const, browserLocale: "en-US" },
      { code: "ja" as const, browserLocale: "ja-JP" },
    ] as const;

    for (const vp of viewports) {
      for (const loc of locales) {
        const ctx = await browser.newContext({
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.isMobile,
          hasTouch: vp.hasTouch,
          locale: loc.browserLocale,
        });
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (m) => {
          if (m.type() === "error") errors.push(m.text());
        });

        // 1. World Map + Settings Drawer mutual exclusion with Goal Compass
        await page.goto("/");
        await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
        await expect(page.locator("html")).toHaveAttribute("lang", loc.code);
        await page.locator('[data-testid="title-new-campaign-btn"]').click();
        await page.locator('[data-testid="start-campaign-btn"]').click();
        await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
        await assertNoViewportOverflow(page, `${vp.label} ${loc.code} map`);

        await page.locator('[data-testid="settings-drawer-btn"]').click();
        await expect(page.locator('[data-testid="settings-drawer"]')).toBeVisible();
        await expect(page.locator('[data-testid="goal-compass-card"]')).toHaveCount(0);
        await expect(page.locator('[data-testid="expand-compass-btn"]')).toHaveCount(0);
        await page.locator('[data-testid="settings-drawer-btn"]').click();

        // 2. City Scroll View
        await page.locator('[data-testid="enter-current-location-btn"]').click();
        await expect(page.locator('[data-testid="city-scroll-view"]')).toBeVisible();
        await assertNoViewportOverflow(page, `${vp.label} ${loc.code} city`);

        // 3. 14x10 Battle View from City Government
        await page.locator('[data-testid="gov-launch-battle-btn"]').click();
        const confirmBtn = page.locator('[data-testid="gov-confirm-launch-battle-btn"]');
        if (await confirmBtn.isVisible({ timeout: 500 }).catch(() => false)) {
          await confirmBtn.click();
        }
        await expect(page.locator('[data-testid="battle-view-modal"]')).toBeVisible();
        await page.waitForTimeout(180);
        await assertNoViewportOverflow(page, `${vp.label} ${loc.code} battle`);

        // 4. San9 Duel View (verify zero overflow + mobile ticker visible at <= 768px + no finisher text clip)
        await page.goto("/");
        await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
        await page.locator('[data-testid="title-new-campaign-btn"]').click();
        await page.locator('[data-testid="start-campaign-btn"]').click();
        await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
        const expandCompassBtn = page.locator('[data-testid="expand-compass-btn"]');
        if (await expandCompassBtn.isVisible().catch(() => false)) {
          await expandCompassBtn.click();
        }
        await page.locator('[data-testid="compass-quick-spar-btn"]').click();
        await expect(page.locator('[data-testid="duel-view-modal"]')).toBeVisible();
        await page.waitForTimeout(180);
        await expect(page.locator('[data-testid="duel-mobile-ticker"]')).toBeVisible();
        await assertNoViewportOverflow(page, `${vp.label} ${loc.code} duel`);

        const clippedFinisher = await page.evaluate(() => {
          const nodes = Array.from(document.querySelectorAll<HTMLElement>(".ir-san9-finisher-btn"));
          return nodes.some((el) => el.scrollWidth > el.clientWidth + 2);
        });
        expect(
          clippedFinisher,
          `${vp.label} ${loc.code}: duel finisher button has horizontal text overflow`
        ).toBe(false);

        expect(
          errors,
          `Unexpected runtime errors on ${vp.label} (${loc.code}): ${errors.join(" | ")}`
        ).toEqual([]);
        await ctx.close();
      }
    }
  });
});
