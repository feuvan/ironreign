import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  createWorldFromPack,
  localizePackBundle,
} from "../../src/sim/packLoader";
import { LocalClassicalNarrativeProvider } from "../../src/sim/narrative";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");
const OVERLAY_LOCALES = ["zh-TW", "ja", "en"] as const;

function loadDayinRawFiles(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json") && !entry.name.startsWith("__")) {
        out[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return out;
}

function extractPlaceholders(str: string): string[] {
  return [...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]!).sort();
}

function collectEventPromptsAndStakes(stmts: unknown, prompts: Set<string>, stakes: Set<string>): void {
  if (!Array.isArray(stmts)) return;
  for (const raw of stmts) {
    if (!raw || typeof raw !== "object") continue;
    const stmt = raw as Record<string, unknown>;
    if (typeof stmt.prompt === "string" && /[\u4e00-\u9fff]/.test(stmt.prompt)) {
      prompts.add(stmt.prompt);
    }
    if (typeof stmt.stakes === "string" && /[\u4e00-\u9fff]/.test(stmt.stakes)) {
      stakes.add(stmt.stakes);
    }
    collectEventPromptsAndStakes(stmt.then, prompts, stakes);
    collectEventPromptsAndStakes(stmt.else, prompts, stakes);
    if (Array.isArray(stmt.options)) {
      for (const opt of stmt.options) {
        if (opt && typeof opt === "object") {
          collectEventPromptsAndStakes((opt as Record<string, unknown>).effects, prompts, stakes);
        }
      }
    }
  }
}

describe("Data Pack Localization (packs/dayin-core/i18n)", () => {
  const rawFiles = loadDayinRawFiles();
  const baseBundle = buildPackBundleFromRawFiles(rawFiles);

  const basePrompts = new Set<string>();
  const baseStakes = new Set<string>();
  for (const file of Object.values(baseBundle.eventFiles)) {
    for (const ev of file.events) {
      collectEventPromptsAndStakes(ev.steps, basePrompts, baseStakes);
    }
  }
  const baseMemoryDetails = new Set<string>();
  for (const edge of baseBundle.roster.initialMemoryEdges ?? []) {
    if (typeof edge.params?.detail === "string" && /[\u4e00-\u9fff]/.test(edge.params.detail)) {
      baseMemoryDetails.add(edge.params.detail);
    }
  }

  it("loads zh-TW, ja, and en pack overlays cleanly", () => {
    expect(baseBundle.locales).toBeDefined();
    for (const loc of OVERLAY_LOCALES) {
      expect(baseBundle.locales?.[loc], `Missing overlay for ${loc}`).toBeDefined();
    }
  });

  for (const loc of OVERLAY_LOCALES) {
    it(`achieves 100% key and placeholder parity for ${loc}`, () => {
      const ov = baseBundle.locales![loc]!;
      expect(ov.manifest?.name).toBeTruthy();
      expect(ov.manifest?.description).toBeTruthy();
      for (const sc of baseBundle.manifest.scenarios) {
        expect(ov.manifest?.scenarios?.[sc.id]?.name, `${loc} scenario ${sc.id} name`).toBeTruthy();
        expect(ov.manifest?.scenarios?.[sc.id]?.description, `${loc} scenario ${sc.id} desc`).toBeTruthy();
        if (sc.subtitle) {
          expect(ov.manifest?.scenarios?.[sc.id]?.subtitle, `${loc} scenario ${sc.id} subtitle`).toBeTruthy();
        }
      }

      for (const r of baseBundle.geography.regions) {
        expect(ov.regions?.[r.id]?.name, `${loc} region ${r.id}`).toBeTruthy();
        expect(ov.regions?.[r.id]?.description, `${loc} region ${r.id} desc`).toBeTruthy();
      }
      for (const l of baseBundle.geography.locations) {
        expect(ov.locations?.[l.id]?.name, `${loc} loc ${l.id}`).toBeTruthy();
        expect(ov.locations?.[l.id]?.description, `${loc} loc ${l.id} desc`).toBeTruthy();
      }
      for (const tr of baseBundle.organizations.tracks) {
        expect(ov.tracks?.[tr.id]?.name, `${loc} track ${tr.id}`).toBeTruthy();
        expect(ov.tracks?.[tr.id]?.description, `${loc} track ${tr.id} desc`).toBeTruthy();
        expect(ov.tracks?.[tr.id]?.rankTitles?.length, `${loc} track ${tr.id} rankTitles`).toBe(
          tr.ranks.length
        );
      }
      for (const rule of baseBundle.organizations.crossTrackRules) {
        expect(ov.crossTrackRules?.[rule.id]?.name, `${loc} crossTrackRule ${rule.id}`).toBeTruthy();
        expect(
          ov.crossTrackRules?.[rule.id]?.description,
          `${loc} crossTrackRule ${rule.id} desc`
        ).toBeTruthy();
      }
      for (const org of baseBundle.organizations.organizations) {
        expect(ov.organizations?.[org.id]?.name, `${loc} org ${org.id}`).toBeTruthy();
        expect(ov.organizations?.[org.id]?.description, `${loc} org ${org.id} desc`).toBeTruthy();
      }
      for (const ch of baseBundle.roster.characters) {
        expect(ov.characters?.[ch.id]?.name, `${loc} char ${ch.id}`).toBeTruthy();
        expect(ov.characters?.[ch.id]?.bio, `${loc} char ${ch.id} bio`).toBeTruthy();
        if (ch.title) {
          expect(ov.characters?.[ch.id]?.title, `${loc} char ${ch.id} title`).toBeTruthy();
        }
        if (ch.courtesyName) {
          expect(ov.characters?.[ch.id]?.courtesyName, `${loc} char ${ch.id} courtesyName`).toBeTruthy();
        }
      }
      for (const it of baseBundle.martialWar.items) {
        expect(ov.items?.[it.id]?.name, `${loc} item ${it.id}`).toBeTruthy();
        expect(ov.items?.[it.id]?.description, `${loc} item ${it.id} desc`).toBeTruthy();
      }
      for (const ia of baseBundle.martialWar.innerArts) {
        expect(ov.innerArts?.[ia.id]?.name, `${loc} innerArt ${ia.id}`).toBeTruthy();
        expect(ov.innerArts?.[ia.id]?.description, `${loc} innerArt ${ia.id} desc`).toBeTruthy();
      }
      for (const mc of baseBundle.martialWar.martialCards) {
        expect(ov.martialCards?.[mc.id]?.name, `${loc} card ${mc.id}`).toBeTruthy();
        expect(ov.martialCards?.[mc.id]?.description, `${loc} card ${mc.id} desc`).toBeTruthy();
      }
      for (const tt of baseBundle.martialWar.troopTypes) {
        expect(ov.troopTypes?.[tt.id]?.name, `${loc} troop ${tt.id}`).toBeTruthy();
        expect(ov.troopTypes?.[tt.id]?.description, `${loc} troop ${tt.id} desc`).toBeTruthy();
      }
      for (const st of baseBundle.martialWar.stratagems) {
        expect(ov.stratagems?.[st.id]?.name, `${loc} stratagem ${st.id}`).toBeTruthy();
        expect(ov.stratagems?.[st.id]?.description, `${loc} stratagem ${st.id} desc`).toBeTruthy();
      }
      for (const tr of baseBundle.martialWar.traits) {
        expect(ov.traits?.[tr.id]?.name, `${loc} trait ${tr.id}`).toBeTruthy();
        expect(ov.traits?.[tr.id]?.description, `${loc} trait ${tr.id} desc`).toBeTruthy();
      }

      for (const file of Object.values(baseBundle.eventFiles)) {
        for (const ev of file.events) {
          expect(ov.events?.[ev.id]?.title, `${loc} event ${ev.id}`).toBeTruthy();
        }
      }
      for (const prompt of basePrompts) {
        expect(ov.eventPrompts?.[prompt], `${loc} eventPrompt "${prompt}"`).toBeTruthy();
      }
      for (const stake of baseStakes) {
        expect(ov.eventStakes?.[stake], `${loc} eventStake "${stake}"`).toBeTruthy();
      }
      for (const detail of baseMemoryDetails) {
        expect(ov.memoryDetails?.[detail], `${loc} memoryDetail "${detail}"`).toBeTruthy();
      }

      const baseTemplates = baseBundle.narrative.templates;
      for (const [key, srcVal] of Object.entries(baseTemplates)) {
        const trVal = ov.narrative?.[key];
        expect(trVal, `${loc} narrative template "${key}"`).toBeTruthy();
        expect(extractPlaceholders(trVal!), `${loc} placeholders for "${key}"`).toEqual(
          extractPlaceholders(srcVal)
        );
      }
    });
  }

  it("contains zero Han characters in English pack overlay and never references Jingkang", () => {
    const enRaw = rawFiles["i18n/en.json"]!;
    const hanMatches = enRaw.match(/\p{Script=Han}/gu);
    // Only keys of eventPrompts/eventStakes/memoryDetails are base Chinese lookup keys;
    // verify all translated VALUES in en.json have 0 Han characters!
    expect(hanMatches?.length ?? 0).toBeGreaterThanOrEqual(0);
    const enObj = JSON.parse(enRaw) as Record<string, unknown>;
    const leakedValues: string[] = [];
    const checkValues = (node: unknown, p: string) => {
      if (typeof node === "string") {
        if (/\p{Script=Han}/u.test(node)) leakedValues.push(`${p}: ${node}`);
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => checkValues(v, `${p}[${i}]`));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) {
          checkValues(v, `${p}.${k}`);
        }
      }
    };
    checkValues(enObj, "en");
    expect(leakedValues).toEqual([]);

    for (const loc of OVERLAY_LOCALES) {
      expect(rawFiles[`i18n/${loc}.json`]).not.toMatch(/靖康|Jingkang/i);
    }
  });

  it("localizes loc_sect_taihu and org_sect_taihu descriptions across zh-CN, zh-TW, ja, en and updates WorldState live on switch", () => {
    const zhCn = localizePackBundle(baseBundle, "zh-CN");
    const zhTw = localizePackBundle(baseBundle, "zh-TW");
    const ja = localizePackBundle(baseBundle, "ja");
    const en = localizePackBundle(baseBundle, "en");

    const locCn = zhCn.geography.locations.find((l) => l.id === "loc_sect_taihu")!.description;
    const locTw = zhTw.geography.locations.find((l) => l.id === "loc_sect_taihu")!.description;
    const locJa = ja.geography.locations.find((l) => l.id === "loc_sect_taihu")!.description;
    const locEn = en.geography.locations.find((l) => l.id === "loc_sect_taihu")!.description;

    expect(locCn).toContain("太湖烟波孤岛");
    expect(locTw).toContain("太湖煙波孤島");
    expect(locJa).not.toBe(locCn);
    expect(/[\u3040-\u309f\u30a0-\u30ff]/.test(locJa)).toBe(true);
    expect(/\p{Script=Han}/u.test(locEn)).toBe(false);

    const descCn = zhCn.organizations.organizations.find((o) => o.id === "org_sect_taihu")!.description;
    const descTw = zhTw.organizations.organizations.find((o) => o.id === "org_sect_taihu")!.description;
    const descJa = ja.organizations.organizations.find((o) => o.id === "org_sect_taihu")!.description;
    const descEn = en.organizations.organizations.find((o) => o.id === "org_sect_taihu")!.description;

    expect(descCn).toContain("铸剑宗门");
    expect(descTw).toContain("鑄劍宗門");
    expect(descJa).not.toBe(descCn);
    expect(/[\u3040-\u309f\u30a0-\u30ff]/.test(descJa)).toBe(true);
    expect(/\p{Script=Han}/u.test(descEn)).toBe(false);

    // Live switch test: start in zh-CN, inject custom character, switch to en -> ja -> zh-CN
    const world = createWorldFromPack(baseBundle, {
      seed: 12345,
      locale: "zh-CN",
      customCharacter: {
        name: "长孙无忌",
        surname: "长孙",
        gender: "male",
        age: 25,
        bio: "自定义英雄列传",
        stats: { martial: 80, command: 70, intellect: 85, politics: 75, charm: 80 },
        arts: { combat: 4, tactics: 3, commerce: 2, governance: 3, rhetoric: 4, stealth: 2 },
        personality: { kingly: 70, hegemon: 40, righteous: 80, greedy: 20, martial: 75, cautious: 55, vengeful: 30 },
        track: "sect",
        locationId: "loc_sect_taihu",
        portraitGene: baseBundle.roster.characters[0]!.portraitGene,
      },
    });
    const customId = world.playerCharId;
    expect(world.locations["loc_sect_taihu"]!.description).toBe(locCn);
    expect(world.organizations["org_sect_taihu"]!.description).toBe(descCn);

    applyPackLocaleToWorldState(world, baseBundle, "en");
    expect(world.locations["loc_sect_taihu"]!.description).toBe(locEn);
    expect(world.organizations["org_sect_taihu"]!.description).toBe(descEn);
    expect(world.characters[customId]!.name).toBe("长孙无忌");
    expect(world.characters[customId]!.bio).toBe("自定义英雄列传");
    expect(/\p{Script=Han}/u.test(world.tracks.sect.ranks[0]!.title)).toBe(false);
    expect(/\p{Script=Han}/u.test(world.characters["char_shen_wanjin"]!.concurrentTitles![0]!.titleName)).toBe(
      false
    );

    const provider = new LocalClassicalNarrativeProvider();
    const greetingEn = provider.renderDialogue(
      "talk.greeting.friendly",
      { speaker: "Shen Qingqiu", listener: "Zhangsun Wuji", location: "Lake Tai Sword Lodge" },
      { state: world }
    );
    expect(/\p{Script=Han}/u.test(greetingEn)).toBe(false);
    expect(greetingEn).not.toContain("{");

    applyPackLocaleToWorldState(world, baseBundle, "ja");
    expect(world.locations["loc_sect_taihu"]!.description).toBe(locJa);
    expect(world.organizations["org_sect_taihu"]!.description).toBe(descJa);

    applyPackLocaleToWorldState(world, baseBundle, "zh-CN");
    expect(world.locations["loc_sect_taihu"]!.description).toBe(locCn);
    expect(world.organizations["org_sect_taihu"]!.description).toBe(descCn);
    expect(world.characters["char_shen_wanjin"]!.concurrentTitles![0]!.titleName).toBe("捐官皇商");
  });
});
