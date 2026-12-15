import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../../src/i18n/core";
import {
  classifyInterpersonalRelation,
  getPlayerRelationBadgeKind,
  resolveInterpersonalAddress,
} from "../../src/sim/honorifics";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  createWorldFromPack,
} from "../../src/sim/packLoader";
import {
  canApprenticeToMaster,
  canSwearBrotherhood,
  swearBrotherhood,
  talkToResident,
} from "../../src/sim/timeEngine";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

function loadDayinBundle() {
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
  return buildPackBundleFromRawFiles(out);
}

describe("Interpersonal Honorific & Generation Etiquette System", () => {
  const bundle = loadDayinBundle();

  afterEach(() => {
    setLocale("zh-CN");
  });

  it("addresses Master <-> Disciple accurately across zh-TW, zh-CN, ja, and en (never calling a disciple 贤弟/賢弟)", () => {
    // 1. Exact screenshot scenario in Traditional Chinese (zh-TW): Lu Canghai (Master) -> Shen Qingqiu (Disciple)
    setLocale("zh-TW");
    const worldTw = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261215,
      locale: "zh-TW",
      playerCharId: "char_shen_qingqiu",
    });
    const playerTw = worldTw.characters["char_shen_qingqiu"]!;
    const masterTw = worldTw.characters["char_lu_canghai"]!;
    masterTw.locationId = playerTw.locationId;
    masterTw.affinityToPlayer = 80;

    const talkTw = talkToResident(worldTw, masterTw.id);
    expect(talkTw.ok).toBe(true);
    expect(talkTw.text).toContain("清秋賢徒");
    expect(talkTw.text).toContain("為師");
    expect(talkTw.text).not.toContain("賢弟");
    expect(talkTw.text).not.toContain("贤弟");

    // 2. Simplified Chinese (zh-CN) & reverse Disciple -> Master direction
    setLocale("zh-CN");
    applyPackLocaleToWorldState(worldTw, bundle, "zh-CN");
    worldTw.totalDays += 1;
    const talkCn = talkToResident(worldTw, masterTw.id);
    expect(talkCn.ok).toBe(true);
    expect(talkCn.text).toContain("清秋贤徒");
    expect(talkCn.text).toContain("为师");
    expect(talkCn.text).not.toContain("贤弟");

    // Reverse: playing as Master Lu Canghai talking to Disciple Shen Qingqiu
    const masterWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261215,
      locale: "zh-CN",
      playerCharId: "char_lu_canghai",
    });
    const disciple = masterWorld.characters["char_shen_qingqiu"]!;
    disciple.locationId = masterWorld.characters["char_lu_canghai"]!.locationId;
    disciple.affinityToPlayer = 85;
    const reverseTalk = talkToResident(masterWorld, disciple.id);
    expect(reverseTalk.ok).toBe(true);
    expect(reverseTalk.text).toContain("徒儿拜见师父");
    expect(reverseTalk.text).not.toContain("贤弟");

    // Hostile Master -> Fallen Disciple
    masterWorld.totalDays += 1;
    const fallenWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261215,
      locale: "zh-CN",
      playerCharId: "char_shen_qingqiu",
    });
    const fallenMaster = fallenWorld.characters["char_lu_canghai"]!;
    fallenMaster.locationId = fallenWorld.characters["char_shen_qingqiu"]!.locationId;
    fallenMaster.affinityToPlayer = -60;
    const hostileMasterTalk = talkToResident(fallenWorld, fallenMaster.id);
    expect(hostileMasterTalk.ok).toBe(true);
    expect(hostileMasterTalk.text).toContain("沈清秋逆徒");
    expect(hostileMasterTalk.text).toContain("为师");

    // 3. Japanese & English (zero Han characters in English!)
    setLocale("ja");
    applyPackLocaleToWorldState(worldTw, bundle, "ja");
    worldTw.totalDays += 1;
    const talkJa = talkToResident(worldTw, masterTw.id);
    expect(talkJa.ok).toBe(true);
    expect(talkJa.text).toContain("愛弟子の");

    setLocale("en");
    applyPackLocaleToWorldState(worldTw, bundle, "en");
    worldTw.totalDays += 1;
    const talkEn = talkToResident(worldTw, masterTw.id);
    expect(talkEn.ok).toBe(true);
    expect(talkEn.text).toContain("my disciple Shen Qingqiu");
    expect(/\p{Script=Han}/u.test(talkEn.text)).toBe(false);
  });

  it("handles Parent <-> Child, Sworn Siblings (by gender & age), Faction Hierarchy, Fellow Sect, Elders, and Gendered Peers", () => {
    setLocale("zh-CN");
    const world = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 777,
      locale: "zh-CN",
    });

    // 1. Parent <-> Child (韩铁衣 <-> 韩霜, 1-char given name -> "霜儿")
    const hanTieyi = world.characters["char_han_tieyi"]!;
    const hanShuang = world.characters["char_han_shuang"]!;
    expect(classifyInterpersonalRelation(world, hanTieyi, hanShuang)).toBe("parent_to_child");
    expect(resolveInterpersonalAddress(world, hanTieyi, hanShuang).address).toBe("霜儿");
    expect(resolveInterpersonalAddress(world, hanTieyi, hanShuang).selfPronoun).toBe("为父");
    expect(classifyInterpersonalRelation(world, hanShuang, hanTieyi)).toBe("child_to_parent");
    expect(resolveInterpersonalAddress(world, hanShuang, hanTieyi).address).toBe("父亲");
    expect(resolveInterpersonalAddress(world, hanShuang, hanTieyi).selfPronoun).toBe("孩儿");

    // 2. Subordinate <-> Same-Org Leader (Court: "明公", Sect: "掌门", Merchant: "会首", Outlaw: "大当家")
    const xiao = world.characters["char_xiao_jingxuan"]!; // Leader of org_dayin_court
    const hanguCmd = world.characters["char_dayin_hangu_cmd"]!; // Rank 2 officer in org_dayin_court
    expect(resolveInterpersonalAddress(world, hanguCmd, xiao).address).toBe("明公");
    expect(resolveInterpersonalAddress(world, xiao, hanguCmd).address).toBe("魏太守");

    // 3. Compound surname & male-to-male peer seniority (慕容烈 vs younger/older male peer)
    const murong = world.characters["char_murong_lie"]!;
    const shen = world.characters["char_shen_qingqiu"]!;
    // Ensure age gap < 15 to test peer branch directly
    const oldMurongAge = murong.age;
    murong.age = 31;
    shen.age = 23;
    expect(resolveInterpersonalAddress(world, shen, murong).address).toBe("慕容仁兄");
    expect(resolveInterpersonalAddress(world, murong, shen).address).toBe("清秋贤弟");
    murong.age = oldMurongAge;

    // 4. Gender-aware unsworn peer addressing: female heroine is NEVER called "贤弟", and unsworn female NEVER calls male "贤弟"
    const liuRuyan = world.characters["char_liu_ruyan"]!; // Female, age 29, outlaw martial 76
    expect(resolveInterpersonalAddress(world, shen, liuRuyan).address).toBe("柳女侠");
    expect(resolveInterpersonalAddress(world, liuRuyan, shen).address).toBe("沈少侠");

    // 5. Cross-generation Elder <-> Junior (>= 15 years gap across different orgs)
    const chengHaoran = world.characters["char_cheng_haoran"]!; // Songyang Academy elder
    expect(chengHaoran.age - shen.age).toBeGreaterThanOrEqual(15);
    expect(resolveInterpersonalAddress(world, shen, chengHaoran).address).toBe("程前辈");
    expect(resolveInterpersonalAddress(world, chengHaoran, shen).address).toBe("清秋小友");

    // 6. Sworn siblings (义姐 / 贤弟) after swearing brotherhood with Liu Ruyan
    liuRuyan.locationId = shen.locationId;
    liuRuyan.affinityToPlayer = 90;
    expect(swearBrotherhood(world, liuRuyan.id).ok).toBe(true);
    expect(resolveInterpersonalAddress(world, shen, liuRuyan).address).toBe("义姐");
    expect(resolveInterpersonalAddress(world, liuRuyan, shen).address).toBe("清秋贤弟");
    expect(getPlayerRelationBadgeKind(shen, liuRuyan)).toBe("sworn_older_f");
  });

  it("enforces ethical generation guards on canSwearBrotherhood and canApprenticeToMaster", () => {
    setLocale("zh-CN");
    const world = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 888,
      locale: "zh-CN",
      playerCharId: "char_shen_qingqiu",
    });
    const player = world.characters["char_shen_qingqiu"]!;
    const master = world.characters["char_lu_canghai"]!;
    master.locationId = player.locationId;
    master.affinityToPlayer = 95;

    // Cannot swear brotherhood with your own Master!
    expect(getPlayerRelationBadgeKind(player, master)).toBe("master");
    const swearMaster = canSwearBrotherhood(world, master.id);
    expect(swearMaster.ok).toBe(false);
    expect(swearMaster.reason).toContain("乱辈结义");

    // Playing as Master Lu Canghai: cannot bow as disciple to own disciple, nor swear brotherhood with own disciple!
    const masterWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 888,
      locale: "zh-CN",
      playerCharId: "char_lu_canghai",
    });
    const d = masterWorld.characters["char_shen_qingqiu"]!;
    d.affinityToPlayer = 95;
    d.stats.intellect = 99; // Even if disciple surpassed master in intellect
    expect(getPlayerRelationBadgeKind(masterWorld.characters["char_lu_canghai"], d)).toBe("disciple");
    expect(canSwearBrotherhood(masterWorld, d.id).ok).toBe(false);
    const reverseApprentice = canApprenticeToMaster(masterWorld, d.id);
    expect(reverseApprentice.ok).toBe(false);
    expect(reverseApprentice.reason).toContain("门下弟子");

    // Playing as Han Shuang (daughter): cannot swear brotherhood or apprentice to father Han Tieyi
    const childWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 888,
      locale: "zh-CN",
      playerCharId: "char_han_shuang",
    });
    const father = childWorld.characters["char_han_tieyi"]!;
    father.affinityToPlayer = 95;
    expect(getPlayerRelationBadgeKind(childWorld.characters["char_han_shuang"], father)).toBe(
      "parent"
    );
    expect(canSwearBrotherhood(childWorld, father.id).ok).toBe(false);
    expect(canApprenticeToMaster(childWorld, father.id).ok).toBe(false);

    // Once sworn siblings, cannot convert equal sworn bond into master-disciple hierarchy
    const liu = world.characters["char_liu_ruyan"]!;
    liu.locationId = player.locationId;
    liu.affinityToPlayer = 95;
    liu.stats.intellect = 99;
    expect(swearBrotherhood(world, liu.id).ok).toBe(true);
    const swornApprentice = canApprenticeToMaster(world, liu.id);
    expect(swornApprentice.ok).toBe(false);
    expect(swornApprentice.reason).toContain("义结金兰");
  });
});
