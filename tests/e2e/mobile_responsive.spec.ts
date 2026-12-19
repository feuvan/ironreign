import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SCREENSHOT_DIR =
  process.env.IRONREIGN_SCREENSHOT_DIR ||
  path.resolve(process.cwd(), "test-results/screenshots");

function ensureDir() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function assertNoMobileOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scrollW,
    `${label}: mobile horizontal overflow (${metrics.scrollW} > ${metrics.clientW})`
  ).toBeLessThanOrEqual(metrics.clientW + 2);
}

test.describe("Mobile Viewport (390x844 iPhone) Responsive & Touch Audit", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: "zh-CN",
  });

  test("renders Title, Setup, Workshop, Map, City, Duel, Battle, Market & Rhetoric cleanly on 390x844", async ({
    page,
  }) => {
    ensureDir();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    // 1. Title Landing
    await page.goto("/");
    await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
    await expect(page.locator('[data-testid="title-landing-stage"]')).toBeVisible();
    await assertNoMobileOverflow(page, "mobile landing");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_01_landing.png") });

    // 2. Campaign Setup (Legends) & Custom Workshop
    await page.locator('[data-testid="title-new-campaign-btn"]').click();
    await expect(page.locator('[data-testid="campaign-setup-stage"]')).toBeVisible();
    await assertNoMobileOverflow(page, "mobile setup");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_02_setup.png") });

    await page.locator('[data-testid="tab-custom-workshop"]').click();
    await expect(page.locator('[data-testid="workshop-portrait-gallery"]')).toBeVisible();
    await assertNoMobileOverflow(page, "mobile workshop");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_03_workshop.png") });

    // 3. World Map (Goal Compass defaults collapsed on mobile, compact 2-row HUD & peek-mode sheet!)
    await page.locator('[data-testid="start-campaign-btn"]').click();
    await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
    await expect(page.locator('[data-testid="expand-compass-btn"]')).toBeVisible();
    await assertNoMobileOverflow(page, "mobile map");

    const mapHudBox = await page.locator('[data-testid="map-hud-bar"]').boundingBox();
    expect(mapHudBox, "mobile map HUD box").not.toBeNull();
    expect(mapHudBox!.height, "mobile map HUD fits within compact 2 rows").toBeLessThanOrEqual(112);

    const inspector = page.locator('[data-testid="location-inspector"]');
    if (await inspector.isVisible().catch(() => false)) {
      await expect(inspector).toHaveAttribute("data-expanded", "false");
      const peekBox = await inspector.boundingBox();
      expect(peekBox!.height, "mobile inspector peek height").toBeLessThanOrEqual(275);
      await page.locator('[data-testid="inspector-toggle-expand-btn"]').click();
      await expect(inspector).toHaveAttribute("data-expanded", "true");
      await page.locator('[data-testid="inspector-toggle-expand-btn"]').click();
      await expect(inspector).toHaveAttribute("data-expanded", "false");
    }

    // Verify Tactile Haptics & Motion VFX toggles in Settings Drawer
    await page.locator('[data-testid="settings-drawer-btn"]').click();
    await expect(page.locator('[data-testid="settings-haptics-toggle"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-motion-toggle"]')).toBeVisible();
    await page.locator('[data-testid="settings-drawer-btn"]').click();

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_04_map.png") });

    // 4. Market Modal
    await page.locator('[data-testid="open-market-btn"]').click();
    await expect(page.locator('[data-testid="market-modal"]')).toBeVisible();
    await page.waitForTimeout(220);
    await assertNoMobileOverflow(page, "mobile market");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_05_market.png") });
    await page.locator('[data-testid="market-close-btn"]').click();

    // 5. City Scroll View
    await page.locator('[data-testid="enter-current-location-btn"]').click();
    await expect(page.locator('[data-testid="city-scroll-view"]')).toBeVisible();
    await assertNoMobileOverflow(page, "mobile city");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_06_city.png") });

    // 6. Rhetoric Modal (2x2 mobile card grid even on 390px narrow phones!)
    await page.locator(".ir-resident-card").nth(1).click();
    await page.locator('[data-testid="npc-debate-btn"]').click();
    await expect(page.locator('[data-testid="rhetoric-modal"]')).toBeVisible();
    await page.waitForTimeout(220);
    const cardFavorBox = await page.locator('[data-testid="debate-card-favor"]').boundingBox();
    const cardBribeBox = await page.locator('[data-testid="debate-card-bribe"]').boundingBox();
    expect(cardFavorBox).not.toBeNull();
    expect(cardBribeBox).not.toBeNull();
    expect(
      Math.abs(cardFavorBox!.y - cardBribeBox!.y),
      "rhetoric cards render side-by-side 2x2 on 390px phone"
    ).toBeLessThanOrEqual(8);
    await assertNoMobileOverflow(page, "mobile rhetoric");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_07_rhetoric.png") });

    // 7. 7x5 Duel View (single-column layout with full-width canvas on top)
    await page.goto("/");
    await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
    await page.locator('[data-testid="title-new-campaign-btn"]').click();
    await page.locator('[data-testid="start-campaign-btn"]').click();
    await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
    await page.locator('[data-testid="expand-compass-btn"]').click();
    await page.locator('[data-testid="compass-quick-spar-btn"]').click();
    await expect(page.locator('[data-testid="duel-view-modal"]')).toBeVisible();
    await page.waitForTimeout(220);
    const duelCanvasBox = await page.locator('[data-testid="duel-arena-canvas"]').boundingBox();
    expect(duelCanvasBox, "mobile duel canvas box").not.toBeNull();
    expect(duelCanvasBox!.width, "mobile duel canvas width").toBeGreaterThanOrEqual(300);
    expect(duelCanvasBox!.height, "mobile duel canvas height").toBeGreaterThanOrEqual(190);
    const fighterNameBox = await page.locator(".ir-duel-fighter-name").first().boundingBox();
    expect(fighterNameBox, "fighter name box").not.toBeNull();
    expect(fighterNameBox!.height, "3-char fighter name stays on 1 line").toBeLessThanOrEqual(28);
    const duelExecBox = await page.locator(".ir-duel-exec-bar").boundingBox();
    expect(duelExecBox, "mobile single-row duel exec bar").not.toBeNull();
    expect(duelExecBox!.height, "duel exec bar fits single row").toBeLessThanOrEqual(62);
    await assertNoMobileOverflow(page, "mobile duel");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_08_duel.png") });

    // 8. 14x10 Battle View from City Government
    await page.goto("/");
    await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
    await page.locator('[data-testid="title-new-campaign-btn"]').click();
    await page.locator('[data-testid="start-campaign-btn"]').click();
    await page.locator('[data-testid="enter-current-location-btn"]').click();
    await expect(page.locator('[data-testid="city-scroll-view"]')).toBeVisible();
    await page.locator('[data-testid="gov-launch-battle-btn"]').click();
    const mobileConfirmLaunch = page.locator('[data-testid="gov-confirm-launch-battle-btn"]');
    if (await mobileConfirmLaunch.isVisible({ timeout: 500 }).catch(() => false)) {
      await mobileConfirmLaunch.click();
    }
    await expect(page.locator('[data-testid="battle-view-modal"]')).toBeVisible();
    await page.waitForTimeout(220);
    const battleCanvasBox = await page.locator('[data-testid="battle-tactical-canvas"]').boundingBox();
    expect(battleCanvasBox, "mobile battle canvas box").not.toBeNull();
    expect(battleCanvasBox!.width, "mobile battle canvas width").toBeGreaterThanOrEqual(300);
    expect(battleCanvasBox!.height, "mobile battle canvas height").toBeGreaterThanOrEqual(270);
    const battleCmdBox = await page.locator(".ir-battle-command-card").boundingBox();
    expect(battleCmdBox, "mobile battle command card").not.toBeNull();
    expect(
      battleCanvasBox!.y,
      "tactical canvas sits above thumb-zone command deck on mobile"
    ).toBeLessThan(battleCmdBox!.y);

    // Verify camera 1.5x zoom toggle and collapsible tactics drawer
    await page.locator('[data-testid="battle-camera-zoom-btn"]').click();
    await page.waitForTimeout(160);
    await expect(page.locator('[data-testid="battle-camera-zoom-btn"]')).toHaveClass(/active/);
    await page.locator('[data-testid="battle-camera-zoom-btn"]').click();
    await page.waitForTimeout(160);

    await page.locator('[data-testid="battle-tactics-drawer-toggle"]').click();
    await expect(page.locator(".ir-battle-tactics-drawer")).toHaveClass(/open/);
    await page.locator('[data-testid="battle-tactics-drawer-toggle"]').click();

    await assertNoMobileOverflow(page, "mobile battle");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile_09_battle.png") });

    expect(errors, `Unexpected mobile runtime errors: ${errors.join(" | ")}`).toEqual([]);
  });
});
