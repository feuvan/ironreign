import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { prepareLegacyInheritance } from "../../src/sim/memoryGraph";
import { deserializeSave, serializeSave } from "../../src/sim/saveLoad";

const PKG_VERSION = (
  JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "package.json"), "utf8")) as {
    version: string;
  }
).version;

const SCREENSHOT_DIR =
  process.env.IRONREIGN_SCREENSHOT_DIR || path.resolve(process.cwd(), "test-results/screenshots");

function ensureScreenshotDir(): void {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
}

async function selectInkOption(page: Page, testId: string, value: string): Promise<void> {
  await page.locator(`[data-testid="${testId}"]`).click();
  await page.locator(`[data-testid="${testId}-option-${value}"]`).click();
}

async function assertNoHorizontalOverflowAndBoxVisible(
  page: Page,
  locator: Locator,
  label: string
): Promise<void> {
  await expect(locator, `${label} should be visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} should have boundingBox`).not.toBeNull();
  expect(box!.width, `${label} width > 0`).toBeGreaterThan(0);
  expect(box!.height, `${label} height > 0`).toBeGreaterThan(0);

  const overflow = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
  expect(
    overflow.scrollW,
    `horizontal overflow on ${label}: scrollW=${overflow.scrollW}, clientW=${overflow.clientW}`
  ).toBeLessThanOrEqual(overflow.clientW + 2);
}

async function playDuelUntilDone(
  page: Page,
  _canvasLocator: Locator,
  captureScreenshotPath?: string
): Promise<void> {
  const policies = ["aggressive", "focus", "defensive", "feint"] as const;
  for (let bout = 0; bout < 12; bout++) {
    const boutBtn = page.locator('[data-testid="duel-bout-btn"]');
    const checkBoutState = async (): Promise<"fate" | "loss" | "ready" | "animating"> => {
      if (
        await page
          .locator('[data-testid="duel-fate-overlay"]')
          .isVisible()
          .catch(() => false)
      ) {
        return "fate";
      }
      if (
        await page
          .locator('[data-testid="duel-loss-overlay"]')
          .isVisible()
          .catch(() => false)
      ) {
        return "loss";
      }
      if (await boutBtn.isEnabled().catch(() => false)) {
        return "ready";
      }
      return "animating";
    };
    await expect.poll(checkBoutState, { timeout: 5000 }).not.toBe("animating");

    const state = await checkBoutState();
    if (state === "fate" || state === "loss") break;

    const pol = policies[bout % policies.length]!;
    const polBtn = page.locator(`[data-testid="duel-policy-${pol}"]`);
    if (await polBtn.isEnabled({ timeout: 200 }).catch(() => false)) {
      await polBtn.click();
    }

    // Arm first ready martial finisher if available
    const readyFinisher = page.locator('[data-testid^="duel-finisher-btn-"]:not([disabled])').first();
    if ((await readyFinisher.count()) > 0) {
      await readyFinisher.click();
    }

    await boutBtn.click();

    if (captureScreenshotPath && bout === 0) {
      await page.waitForTimeout(260);
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      );
      await page.screenshot({ path: captureScreenshotPath });
    }

    await page.waitForTimeout(180);
  }

  // Wait for final bout animation to reveal fate/loss overlay if duel already concluded on bout 12
  const skipBtn = page.locator('[data-testid="duel-skip-btn"]');
  await expect
    .poll(
      async () => {
        if (await page.locator('[data-testid="duel-fate-overlay"]').isVisible().catch(() => false))
          return "done";
        if (await page.locator('[data-testid="duel-loss-overlay"]').isVisible().catch(() => false))
          return "done";
        if (await skipBtn.isEnabled().catch(() => false)) return "ongoing";
        return "animating";
      },
      { timeout: 5000 }
    )
    .not.toBe("animating");

  // Fallback instant resolve if still ongoing
  if (
    !(await page.locator('[data-testid="duel-fate-overlay"]').isVisible().catch(() => false)) &&
    !(await page.locator('[data-testid="duel-loss-overlay"]').isVisible().catch(() => false)) &&
    (await skipBtn.isEnabled({ timeout: 200 }).catch(() => false))
  ) {
    await skipBtn.click();
  }

  if (await page.locator('[data-testid="duel-fate-overlay"]').isVisible().catch(() => false)) {
    await page.locator('[data-testid="duel-fate-spare"]').click();
  } else if (
    await page.locator('[data-testid="duel-loss-overlay"]').isVisible().catch(() => false)
  ) {
    await page.locator('[data-testid="duel-conclude-loss-btn"]').click();
  }
}

async function dismissAnyBlockingModal(page: Page): Promise<void> {
  if (await page.locator('[data-testid="event-dialog-modal"]').isVisible().catch(() => false)) {
    const choices = page.locator('[data-testid^="event-choice-"]');
    const count = await choices.count();
    if (count > 0) {
      await choices.nth(count - 1).click();
      await page.waitForTimeout(100);
    }
  }
  if (await page.locator('[data-testid="interception-banner"]').isVisible().catch(() => false)) {
    await page.locator('[data-testid="interception-avoid-btn"]').click();
    await page.waitForTimeout(100);
  }
  if (await page.locator('[data-testid="council-modal"]').isVisible().catch(() => false)) {
    await page.locator('[data-testid="council-close-btn"]').click();
    await page.waitForTimeout(100);
  }
}

test.describe("Iron Reign (《铁血之治》) Full End-to-End Verification", () => {
  test("verifies Title/Mod/Workshop, Map & 4 Seasons, City Scroll/Council/Market/Rhetoric, 7x5 Duel, 14x10 Battle + Duel Cut-In, Save/Load, Inheritance/Endgame & WebAudio", async ({
    page,
  }) => {
    ensureScreenshotDir();

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });

    // =========================================================================
    // FLOW 1: Atmospheric Game Title Landing, Guided Setup, External Mod & Custom Hero
    // =========================================================================
    await page.goto("/");
    await expect(page.locator('[data-testid="title-workshop"]')).toBeVisible();
    await expect(page.locator('.ir-app-shell[data-ready="true"]')).toBeVisible();
    await expect(page.locator('[data-testid="pack-error-banner"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="title-landing-stage"]')).toBeVisible();
    await expect(page.locator('[data-testid="title-new-campaign-btn"]')).toBeEnabled();

    await assertNoHorizontalOverflowAndBoxVisible(
      page,
      page.locator('[data-testid="title-new-campaign-btn"]'),
      "Title main menu start button"
    );

    // Capture full-bleed atmospheric Game Title Landing screen
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01_title_landing.png") });

    // Verify in-game Changelog entry point & version display
    await page.locator('[data-testid="title-open-changelog-btn"]').click();
    await expect(page.locator('[data-testid="changelog-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="changelog-current-version"]')).toContainText(
      `v${PKG_VERSION}`
    );
    await page.locator('[data-testid="changelog-close-btn"]').click();
    await expect(page.locator('[data-testid="changelog-modal"]')).toHaveCount(0);

    // Verify landing dedication & Credits modal
    await expect(page.locator('[data-testid="title-landing-dedication"]')).toContainText(
      "纪念你，我们的兄弟"
    );
    await page.locator('[data-testid="title-open-credits-btn"]').click();
    await expect(page.locator('[data-testid="credits-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="credits-dedication-plaque"]')).toContainText(
      "纪念你，我们的兄弟"
    );
    await page.waitForTimeout(260);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01b_credits_modal.png") });
    await page.locator('[data-testid="credits-close-btn"]').click();
    await expect(page.locator('[data-testid="credits-modal"]')).toHaveCount(0);

    // Verify Sound Room ("乐府赏音") BGM player directly from Title main menu (before entering map)
    await expect(
      page.locator('[data-testid="title-game-menu"] [data-testid="title-open-jukebox-btn"]')
    ).toBeVisible();
    await page.locator('[data-testid="title-open-jukebox-btn"]').click();
    await expect(page.locator('[data-testid="music-player-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="jukebox-loop-btn"]')).toContainText(
      /顺序|順序|全曲|Sequence/
    );
    await expect(page.locator('[data-testid="jukebox-track-list"] button')).toHaveCount(18);
    await page.locator('[data-testid="jukebox-track-map_spring"]').click();
    await page.locator('[data-testid="jukebox-loop-btn"]').click();
    await expect(page.locator('[data-testid="jukebox-loop-btn"]')).toContainText(
      /单曲|單曲|1曲|Single/
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01d_sound_room_jukebox.png") });
    await page.locator('[data-testid="jukebox-close-btn"]').click();
    await expect(page.locator('[data-testid="music-player-modal"]')).toBeHidden();

    // Enter Guided Campaign Setup ("踏入九州")
    await page.locator('[data-testid="title-new-campaign-btn"]').click();
    await expect(page.locator('[data-testid="campaign-setup-stage"]')).toBeVisible();
    await expect(page.locator('[data-testid="curated-legends-grid"]')).toBeVisible();
    await expect(page.locator('[data-testid="start-campaign-btn"]')).toBeEnabled();

    // Verify both canonical and shuffled scenarios in dayin-core
    await expect(page.locator('[data-testid="scenario-card-epic_crack"]')).toBeVisible();
    await expect(page.locator('[data-testid="scenario-card-shuffled_chaos"]')).toBeVisible();
    await page.locator('[data-testid="scenario-card-shuffled_chaos"]').click();
    await expect(page.locator('[data-testid="scenario-card-shuffled_chaos"]')).toHaveClass(/selected/);
    await page.locator('[data-testid="scenario-card-epic_crack"]').click();
    await expect(page.locator('[data-testid="scenario-card-epic_crack"]')).toHaveClass(/selected/);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01_title_workshop.png") });

    // Verify external mod fixture (mod_jianghu_legends) via dedicated Packs & Mods Scroll Modal
    await page.locator('[data-testid="setup-open-mods-btn"]').click();
    await expect(page.locator('[data-testid="mods-modal"]')).toBeVisible();
    await page.locator('[data-testid="pack-selector"]').click();
    await expect(page.locator('[data-testid="pack-selector-option-mod_jianghu_legends"]')).toHaveCount(1);
    await page.locator('[data-testid="pack-selector-option-mod_jianghu_legends"]').click();
    await page.locator('[data-testid="mods-confirm-setup-btn"]').click();
    await expect(page.locator('[data-testid="scenario-card-mod_qingfeng_era"]')).toBeVisible();
    await expect(page.locator('[data-testid="pack-error-banner"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="start-campaign-btn"]')).toBeEnabled();
    await page.locator('[data-testid="start-campaign-btn"]').click();

    await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
    await expect(page.locator('[data-testid="map-hud-bar"]')).toContainText("林逍遥");
    await page.locator('[data-testid="settings-drawer-btn"]').click();
    await page.locator('[data-testid="return-title-btn"]').click();
    await page.locator('[data-testid="confirm-return-title-btn"]').click();
    await expect(page.locator('[data-testid="title-landing-stage"]')).toBeVisible();

    // Switch back to dayin-core via Landing -> Packs Modal & test Custom Character Workshop persistence
    await page.locator('[data-testid="title-open-mods-btn"]').click();
    await expect(page.locator('[data-testid="mods-modal"]')).toBeVisible();
    await selectInkOption(page, "pack-selector", "dayin-core");
    await page.locator('[data-testid="mods-confirm-setup-btn"]').click();
    await expect(page.locator('[data-testid="scenario-card-epic_crack"]')).toBeVisible();

    await page.locator('[data-testid="tab-custom-workshop"]').click();
    await expect(page.locator(".ir-title-hero-bg")).toHaveClass(/static/);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01b_custom_workshop.png") });
    await page.locator('[data-testid="custom-surname-input"]').fill("长孙");
    await page.locator('[data-testid="custom-given-name-input"]').fill("北溟");
    await selectInkOption(page, "custom-track-select", "court");
    await page.locator('[data-testid="save-custom-char-btn"]').click();

    const savedCustomRaw = await page.evaluate(() =>
      localStorage.getItem("ironreign:custom_chars:dayin-core")
    );
    expect(savedCustomRaw).toBeTruthy();
    expect(savedCustomRaw).toContain("长孙北溟");
    expect(savedCustomRaw).toContain('"surname":"长孙"');

    await expect(page.locator('[data-testid="start-campaign-btn"]')).toBeEnabled();
    await page.locator('[data-testid="start-campaign-btn"]').click();
    await expect(page.locator('[data-testid="map-hud-bar"]')).toContainText("长孙北溟");
    await page.locator('[data-testid="settings-drawer-btn"]').click();
    await page.locator('[data-testid="return-title-btn"]').click();
    await page.locator('[data-testid="confirm-return-title-btn"]').click();
    await expect(page.locator('[data-testid="title-landing-stage"]')).toBeVisible();

    // =========================================================================
    // FLOW 2: Start Canonical Campaign (Shen Qingqiu at Taihu), Time Controls & 4 Seasons
    // =========================================================================
    await page.locator('[data-testid="title-new-campaign-btn"]').click();
    await page.locator('[data-testid="scenario-card-epic_crack"]').click();
    await page.locator('[data-testid="tab-roster-picker"]').click();
    await expect(page.locator('[data-testid="character-picker-grid"]')).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01c_roster_picker.png") });
    await page.locator('[data-testid="roster-search-input"]').fill("沈清秋");
    await page.locator('[data-testid="char-pick-char_shen_qingqiu"]').click();
    await page.locator('[data-testid="start-campaign-btn"]').click();

    await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
    await assertNoHorizontalOverflowAndBoxVisible(
      page,
      page.locator('[data-testid="map-hud-bar"]'),
      "Map HUD bar"
    );

    const initialDate = await page.locator('[data-testid="hud-date"]').innerText();
    // Space toggles pause <-> 1x
    await page.keyboard.press("Space");
    await expect(page.locator('[data-testid="speed-btn-1x"]')).toHaveClass(/active/);
    await page.keyboard.press("Space");
    await expect(page.locator('[data-testid="speed-btn-paused"]')).toHaveClass(/active/);

    // 4x speed advances calendar days
    await page.locator('[data-testid="speed-btn-4x"]').click();
    await page.waitForFunction(
      (prev) => {
        const el = document.querySelector('[data-testid="hud-date"]');
        return el !== null && el.textContent !== prev;
      },
      initialDate,
      { timeout: 6000 }
    );
    await dismissAnyBlockingModal(page);
    await page.locator('[data-testid="speed-btn-paused"]').click();
    await dismissAnyBlockingModal(page);

    // Cycle & capture all 4 seasons on Kyushu Map via Settings Drawer
    await page.locator('[data-testid="settings-drawer-btn"]').click();
    await expect(page.locator('[data-testid="settings-drawer"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-ambience-slider"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-active-score"]')).toBeVisible();
    await expect(page.locator('[data-testid="settings-open-jukebox-btn"]')).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "02a_settings_active_score.png") });
    const seasonShots: Array<{ season: string; badge: string; file: string }> = [
      { season: "spring", badge: "春", file: "02_map_spring.png" },
      { season: "summer", badge: "夏", file: "03_map_summer.png" },
      { season: "autumn", badge: "秋", file: "04_map_autumn.png" },
      { season: "winter", badge: "冬", file: "05_map_winter.png" },
    ];
    for (const s of seasonShots) {
      await selectInkOption(page, "season-preview-select", s.season);
      await expect(page.locator('[data-testid="hud-season-badge"]')).toContainText(s.badge);
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      );
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, s.file) });
    }
    await selectInkOption(page, "season-preview-select", "");
    await page.locator('[data-testid="settings-drawer-btn"]').click();

    // Also capture 07_portraits_age_identity_scar.png via Roster Directory Modal
    await page.locator('[data-testid="open-roster-btn"]').click();
    await expect(page.locator('[data-testid="roster-modal"]')).toBeVisible();
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    );
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "07_portraits_age_identity_scar.png"),
    });
    await page.locator('[data-testid="roster-modal"] button:has-text("关闭")').click();

    // =========================================================================
    // FLOW 3: City Scroll, Gazette, Resident Plaques, Gift, 3-Round Debate, Council & Market
    // =========================================================================
    await page.locator('[data-testid="enter-current-location-btn"]').click();
    await expect(page.locator('[data-testid="city-scroll-view"]')).toBeVisible();
    await assertNoHorizontalOverflowAndBoxVisible(
      page,
      page.locator('[data-testid="city-scroll-canvas"]'),
      "City scroll canvas"
    );
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "06_city_scroll.png") });

    // Visit hotspots & Gazette
    await page.locator('[data-testid="hotspot-btn-tavern"]').click();
    await expect(page.locator('[data-testid="hotspot-panel-tavern"]')).toBeVisible();
    await page.locator('button:has-text("展开全卷邸报")').click();
    await expect(page.locator('[data-testid="gazette-modal"]')).toBeVisible();
    await page.locator('[data-testid="gazette-close-btn"]').click();

    // Visit Market modal from market hotspot
    await page.locator('[data-testid="hotspot-btn-market"]').click();
    await expect(page.locator('[data-testid="hotspot-panel-market"]')).toBeVisible();
    await page.locator('[data-testid="market-open-modal-btn"]').click();
    await expect(page.locator('[data-testid="market-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="market-price-table"]')).toBeVisible();
    await page.locator('[data-testid="market-tab-domestic"]').click();
    await page.locator('[data-testid="market-tab-trade"]').click();
    await page.locator('[data-testid="market-close-btn"]').click();

    // Visit Council modal from gov hotspot & capture 08_council_or_rhetoric.png
    await page.locator('[data-testid="hotspot-btn-gov"]').click();
    await expect(page.locator('[data-testid="hotspot-panel-gov"]')).toBeVisible();
    await page.locator('[data-testid="gov-open-council-btn"]').click();
    await expect(page.locator('[data-testid="council-modal"]')).toBeVisible();
    const firstMissionBtn = page.locator('[data-testid^="accept-mission-"]').first();
    if ((await firstMissionBtn.count()) > 0) {
      await firstMissionBtn.click();
      await expect(page.locator('[data-testid="council-feedback"]')).toBeVisible();
    }
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "08_council_or_rhetoric.png") });
    await page.locator('[data-testid="council-close-btn"]').click();

    // Resident wooden plaque -> Talk, Gift, Scout, & 3-Round Persuasion Debate
    const residentPlaque = page.locator('[data-testid="resident-plaque-char_npc_063"]');
    await expect(residentPlaque).toBeVisible();
    await residentPlaque.click();
    await expect(page.locator('[data-testid="npc-drawer"]')).toBeVisible();

    await page.locator('[data-testid="npc-talk-btn"]').click();
    await expect(page.locator('[data-testid="city-feedback-msg"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="city-feedback-msg"]')).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "06b_city_npc_talk.png") });
    await page.locator('[data-testid="npc-gift-silver-btn"]').click();
    await expect(page.locator('[data-testid="city-feedback-msg"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="city-feedback-msg"]')).toBeVisible();

    await page.locator('[data-testid="npc-scout-btn"]').click();
    await page.locator('[data-testid="npc-debate-btn"]').click();
    await expect(page.locator('[data-testid="rhetoric-modal"]')).toBeVisible();

    // Play up to 3 rounds of debate cards until outcome banner appears
    for (let round = 0; round < 3; round++) {
      const outcomeVisible = await page
        .locator('[data-testid="rhetoric-outcome-banner"]')
        .isVisible()
        .catch(() => false);
      if (outcomeVisible) break;
      const cards = page.locator('[data-testid^="debate-card-"]:not([disabled])');
      await expect(cards.first()).toBeVisible();
      await cards.first().click();
      await page.waitForTimeout(60);
    }
    await expect(page.locator('[data-testid="rhetoric-outcome-banner"]')).toBeVisible();
    await page.locator('[data-testid="rhetoric-finish-btn"]').click();
    await expect(page.locator('[data-testid="rhetoric-modal"]')).toHaveCount(0);

    // =========================================================================
    // FLOW 4: 7x5 Duel & 14x10 Siege/Field Battle with Duel Cut-In
    // =========================================================================
    await page.locator('[data-testid="npc-duel-btn"]').click();
    await expect(page.locator('[data-testid="duel-view-modal"]')).toBeVisible();
    const duelCanvas = page.locator('[data-testid="duel-arena-canvas"]');
    await expect(duelCanvas).toBeVisible();

    await playDuelUntilDone(page, duelCanvas, path.join(SCREENSHOT_DIR, "09_duel_san9.png"));
    await expect(page.locator('[data-testid="duel-outcome-summary"]')).toBeVisible();
    await page.locator('[data-testid="duel-dismiss-summary-btn"]').click();
    await expect(page.locator('[data-testid="duel-view-modal"]')).toHaveCount(0);
    if (await page.locator('[data-testid="npc-duel-btn"]').isVisible().catch(() => false)) {
      await expect(page.locator('[data-testid="npc-duel-btn"]')).toBeDisabled();
    }

    // Launch 14x10 Siege/Field Battle from Gov Hotspot (verifying outnumbered confirmation guard)
    await page.locator('[data-testid="hotspot-btn-gov"]').click();
    await expect(page.locator('[data-testid="gov-launch-battle-btn"]')).toBeEnabled();
    await page.locator('[data-testid="gov-launch-battle-btn"]').click();
    const confirmLaunchBtn = page.locator('[data-testid="gov-confirm-launch-battle-btn"]');
    if (await confirmLaunchBtn.isVisible({ timeout: 500 }).catch(() => false)) {
      await expect(page.locator('[data-testid="gov-force-disparity-badge"]')).toBeVisible();
      await confirmLaunchBtn.click();
    }

    await expect(page.locator('[data-testid="battle-view-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="battle-tactical-canvas"]')).toBeVisible();
    await page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    );
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "10_battle_14x10.png") });

    // Trigger bidirectional 14x10 <-> 7x5 Duel Cut-In
    await page.locator('[data-testid="battle-duel-cutin-btn"]').click();
    await expect(page.locator('[data-testid="duel-view-modal"]')).toBeVisible();

    const cutInCanvas = page.locator('[data-testid="duel-arena-canvas"]');
    await playDuelUntilDone(page, cutInCanvas);

    // Verify synced back to 14x10 battle & complete via Advisor Auto-Resolve
    await expect(page.locator('[data-testid="battle-view-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="battle-duel-cutin-btn"]')).toBeDisabled();
    if (await page.locator('[data-testid="battle-complete-overlay"]').isVisible().catch(() => false)) {
      await page.locator('[data-testid="battle-complete-btn"]').click();
    } else {
      await page.locator('[data-testid="battle-advisor-btn"]').click();
      await expect(page.locator('[data-testid="battle-advisor-preview"]')).toBeVisible();
      await page.locator('[data-testid="battle-auto-resolve-btn"]').click();
    }
    await expect(page.locator('[data-testid="battle-outcome-summary"]')).toBeVisible();
    await page.locator('[data-testid="battle-dismiss-summary-btn"]').click();
    await expect(page.locator('[data-testid="battle-view-modal"]')).toHaveCount(0);

    // Exit back to Kyushu Map
    await page.locator('button:has-text("出城")').click();
    await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();

    // =========================================================================
    // FLOW 5: Autosave (IndexedDB + 3-slot reverse order), Quick Save (F5/F9),
    //         Manual 10-slot Save with Chinese Note & Legacy Inheritance
    // =========================================================================
    const savedDateText = await page.locator('[data-testid="hud-date"]').innerText();

    // Quick Save (via dock button) -> verify non-blocking ink toast
    await page.locator('[data-testid="quick-save-btn"]').click();
    await expect(page.locator('[data-testid="save-toast"]')).toBeVisible();

    await page.locator('[data-testid="open-saveload-btn"]').click();
    await expect(page.locator('[data-testid="save-load-modal"]')).toBeVisible();
    // Verify all 10 manual slots and top "Continue Latest" banner exist
    await expect(page.locator('[data-testid="continue-latest-banner"]')).toBeVisible();
    await expect(page.locator('[data-testid="save-slot-row-slot_10"]')).toBeVisible();
    // Save with a UTF-8 Chinese note into slot_1
    await page.locator('[data-testid="custom-save-note-input"]').fill("太湖剑庐留档");
    await page.locator('[data-testid="save-btn-slot_1"]').click();
    await expect(page.locator('[data-testid="saveload-status"]')).toBeVisible();
    await expect(page.locator('[data-testid="save-slot-row-slot_1"]')).toContainText("太湖剑庐留档");
    // Verify overwrite guard on non-empty manual slot
    await page.locator('[data-testid="save-btn-slot_1"]').click();
    await expect(page.locator('[data-testid="confirm-overwrite-btn-slot_1"]')).toBeVisible();
    await page.locator('[data-testid="confirm-overwrite-btn-slot_1"]').click();
    await expect(page.locator('[data-testid="saveload-status"]')).toBeVisible();
    await page.waitForTimeout(220);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "09b_saveload_modal.png") });
    await page.locator('[data-testid="saveload-close-btn"]').click();

    // Advance 2 days so date changes (and daily autosave rotates in IndexedDB)
    await page.locator('[data-testid="step-day-btn"]').click();
    await dismissAnyBlockingModal(page);
    await page.locator('[data-testid="step-day-btn"]').click();
    await dismissAnyBlockingModal(page);
    const advancedDateText = await page.locator('[data-testid="hud-date"]').innerText();
    expect(advancedDateText).not.toBe(savedDateText);

    // Prepare a valid checksum-signed save in slot_2 testing InheritanceModal via real SaveLoadModal load path
    const slot1Raw = await page.evaluate(async () => {
      return await new Promise<string | null>((resolve) => {
        const req = indexedDB.open("ironreign_saves_v1", 1);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("saves", "readonly");
          const getReq = tx.objectStore("saves").get("slot_1");
          getReq.onsuccess = () => resolve(getReq.result?.payload ?? null);
          getReq.onerror = () => resolve(null);
        };
        req.onerror = () => resolve(null);
      });
    });
    expect(slot1Raw).toBeTruthy();
    const parsedSlot1 = deserializeSave(slot1Raw!);
    const wsCopy = JSON.parse(JSON.stringify(parsedSlot1.worldState));
    const deceasedId = wsCopy.playerCharId;
    const heirCandidate = Object.values(wsCopy.characters).find(
      (c: any) => c.alive && c.id !== deceasedId
    ) as any;
    wsCopy.characters[deceasedId].swornSiblings = [heirCandidate.id];
    wsCopy.characters[deceasedId].alive = false;
    wsCopy.characters[deceasedId].health = 0;
    prepareLegacyInheritance(wsCopy, deceasedId);
    const inheritanceSaveJson = serializeSave(wsCopy);

    // Also verifies seamless legacy localStorage -> IndexedDB migration for slot_2
    await page.evaluate((payload) => {
      localStorage.setItem("ironreign:save:slot_2", payload);
      localStorage.setItem("ironreign:save_ts:slot_2", new Date().toISOString());
    }, inheritanceSaveJson);

    // Reload page -> verify Title "Continue" dynamically previews latest save -> restore slot_1
    await page.reload();
    await expect(page.locator('[data-testid="title-workshop"]')).toBeVisible();
    await expect(page.locator('[data-testid="title-continue-preview"]')).toContainText("年");
    await page.locator('[data-testid="title-open-saveload-btn"]').click();
    await expect(page.locator('[data-testid="continue-latest-banner"]')).toBeVisible();
    await page.locator('[data-testid="load-btn-slot_1"]').click();
    await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();
    await expect(page.locator('[data-testid="hud-date"]')).toHaveText(savedDateText);

    // Load slot_2 -> triggers real InheritanceModal -> confirm Legacy Inheritance onto successor
    await page.locator('[data-testid="open-saveload-btn"]').click();
    await page.locator('[data-testid="load-btn-slot_2"]').click();
    await expect(page.locator('[data-testid="inheritance-modal"]')).toBeVisible();
    await expect(page.locator('[data-testid="inheritance-deceased-summary"]')).toBeVisible();
    await expect(page.locator('[data-testid="inheritance-preview-box"]')).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "11_inheritance_or_endgame.png") });
    await page.locator('[data-testid="inheritance-confirm-btn"]').click();
    await expect(page.locator('[data-testid="inheritance-modal"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="world-map-canvas"]')).toBeVisible();

    // =========================================================================
    // FLOW 6: Web Audio Pentatonic Verification (OfflineAudioContext)
    // =========================================================================
    const audioChecks = await page.evaluate(async () => {
      const api = (window as unknown as {
        __ironReignAudio: {
          renderCueOffline: (cue: string, dur: number) => Promise<{
            cueName: string;
            usedOfflineAudioContext: boolean;
            pentatonicMatch: boolean;
            peakAmplitude: number;
          }>;
          getCueTelemetry: () => unknown[];
        };
      }).__ironReignAudio;

      const cues = [
        "seal_stamp",
        "blade_clash",
        "war_drum",
        "wood_clack",
        "bamboo_tick",
        "guqin_pluck",
        "gong_victory",
        "xiao_defeat",
        "requiem_bell",
        "season_spring",
        "season_autumn",
        "finisher_impact",
        "siege_ram",
        "arrow_volley",
        "endgame_fanfare",
      ];
      const results = [];
      for (const c of cues) {
        results.push(await api.renderCueOffline(c, 0.55));
      }
      return {
        results,
        telemetryCount: api.getCueTelemetry().length,
      };
    });

    expect(audioChecks.telemetryCount).toBeGreaterThan(0);
    for (const r of audioChecks.results) {
      expect(r.usedOfflineAudioContext, `${r.cueName} OfflineAudioContext`).toBe(true);
      expect(r.pentatonicMatch, `${r.cueName} pentatonicMatch`).toBe(true);
      expect(r.peakAmplitude, `${r.cueName} peakAmplitude`).toBeGreaterThan(0.01);
    }

    // Zero runtime errors
    expect(pageErrors, `Unexpected page errors: ${pageErrors.join(" | ")}`).toEqual([]);
    expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join(" | ")}`).toEqual([]);
  });
});
