import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  preloadAllLocales,
  setLocale,
  SUPPORTED_LOCALES,
  t,
  type AppLocale,
} from "../../src/i18n/core";
import {
  getPortraitCollisionTint,
  resolvePortraitArtKey,
  sharesPortraitArt,
} from "../../src/ink/artAssets";
import {
  abandonCouncilMission,
  acceptCouncilMission,
  completeCouncilMission,
  isCharacterOrgSovereign,
  openCouncil,
} from "../../src/sim/career";
import {
  resolveCouncilDecreeContext,
  selectCouncilPresidingCharacter,
} from "../../src/sim/honorifics";
import { defaultNarrativeProvider } from "../../src/sim/narrative";
import {
  buildPackBundleFromRawFiles,
  createWorldFromPack,
} from "../../src/sim/packLoader";
import { canApprenticeToMaster } from "../../src/sim/timeEngine";
import type { Character, TrackId } from "../../src/sim/types";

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

describe("Council Sovereign vs. Advisor Etiquette & 18-Org Portrait Distinctness", () => {
  const bundle = loadDayinBundle();

  beforeAll(async () => {
    await preloadAllLocales();
  });

  afterEach(() => {
    setLocale("zh-CN");
  });

  it("memorializes sovereigns across all 4 tracks and all 4 locales without bare-name orders", () => {
    const sovereignCases: Array<{
      charId: string;
      track: TrackId;
      expectedHonorific: Record<AppLocale, string>;
      expectedAdvisorRole: Record<AppLocale, string>;
    }> = [
      {
        charId: "char_xiao_jingxuan",
        track: "court",
        expectedHonorific: {
          "zh-CN": "明公",
          "zh-TW": "明公",
          ja: "主君",
          en: "My Lord",
        },
        expectedAdvisorRole: {
          "zh-CN": "辅政长史",
          "zh-TW": "輔政長史",
          ja: "輔政長史",
          en: "Chief Chamberlain",
        },
      },
      {
        charId: "char_lu_canghai",
        track: "sect",
        expectedHonorific: {
          "zh-CN": "掌门",
          "zh-TW": "掌門",
          ja: "宗主",
          en: "Sect Master",
        },
        expectedAdvisorRole: {
          "zh-CN": "护法长老",
          "zh-TW": "護法長老",
          ja: "護法長老",
          en: "Guardian Elder",
        },
      },
      {
        charId: "char_shen_wanjin",
        track: "merchant",
        expectedHonorific: {
          "zh-CN": "会首",
          "zh-TW": "會首",
          ja: "会頭",
          en: "Guildmaster",
        },
        expectedAdvisorRole: {
          "zh-CN": "总号大掌柜",
          "zh-TW": "總號大掌櫃",
          ja: "総番頭",
          en: "Chief Steward",
        },
      },
      {
        charId: "char_pei_lang",
        track: "outlaw",
        expectedHonorific: {
          "zh-CN": "大当家",
          "zh-TW": "大當家",
          ja: "頭領",
          en: "Chief",
        },
        expectedAdvisorRole: {
          "zh-CN": "聚义军师",
          "zh-TW": "聚義軍師",
          ja: "聚義軍師",
          en: "Stronghold Strategist",
        },
      },
    ];

    const hanRe = /\p{Script=Han}/u;

    for (const locale of SUPPORTED_LOCALES) {
      setLocale(locale);
      for (const sc of sovereignCases) {
        const world = createWorldFromPack(bundle, {
          scenarioId: "epic_crack",
          seed: 20261226,
          locale,
          playerCharId: sc.charId,
        });
        const player = world.characters[sc.charId]!;
        const org = world.organizations[player.orgId!]!;

        expect(isCharacterOrgSovereign(world, player.id)).toBe(true);
        const presiding = selectCouncilPresidingCharacter(world, player.id)!;
        expect(presiding).toBeTruthy();
        expect(presiding.id).not.toBe(player.id);
        expect(presiding.orgId).toBe(org.id);

        const ctx = resolveCouncilDecreeContext(world, presiding, player, { locale });
        expect(ctx.mode, `${locale} ${sc.charId}`).toBe("memorial");
        expect(ctx.roleKind).toBe("advisor");
        expect(ctx.track).toBe(sc.track);
        if (ctx.mode !== "memorial") continue;

        expect(ctx.honorific).toBe(sc.expectedHonorific[locale]);

        const roleLabel = t(`city:council.presidingAdvisorTrack.${ctx.track}`);
        expect(roleLabel).toBe(sc.expectedAdvisorRole[locale]);

        const rendered = t(`city:council.decreeMemorial.${ctx.track}`, {
          org: org.name,
          honorific: ctx.honorific,
        });
        expect(rendered).toContain(ctx.honorific);
        expect(rendered).not.toContain(player.name);
        expect(rendered).not.toContain("择令领命");
        expect(rendered).not.toContain("擇令領命");
        expect(rendered).not.toContain("门下弟子");
        expect(rendered).not.toContain("門下弟子");
        expect(rendered).not.toContain("禀明主上");
        expect(rendered).not.toContain("稟明主上");
        expect(rendered).not.toContain("圣裁");
        expect(rendered).not.toContain("钦定");
        if (locale === "en") {
          expect(hanRe.test(rendered), `Han glyph leaked into en memorial: ${rendered}`).toBe(
            false
          );
        }
      }
    }
  });

  it("renders first-person monologue for a solo sovereign with no other living org officers", () => {
    const cases: Array<{ charId: string; expectedPronoun: string }> = [
      { charId: "char_xiao_jingxuan", expectedPronoun: "本帅" },
      { charId: "char_lu_canghai", expectedPronoun: "本座" },
      { charId: "char_shen_wanjin", expectedPronoun: "本座" },
      { charId: "char_pei_lang", expectedPronoun: "某" },
    ];

    setLocale("zh-CN");
    for (const c of cases) {
      const world = createWorldFromPack(bundle, {
        scenarioId: "epic_crack",
        seed: 20261226,
        locale: "zh-CN",
        playerCharId: c.charId,
      });
      const player = world.characters[c.charId]!;
      for (const ch of Object.values(world.characters)) {
        if (ch.orgId === player.orgId && ch.id !== player.id) {
          ch.alive = false;
        }
      }

      const presiding = selectCouncilPresidingCharacter(world, player.id)!;
      expect(presiding.id).toBe(player.id);

      const ctx = resolveCouncilDecreeContext(world, presiding, player);
      expect(ctx.mode).toBe("self");
      expect(ctx.roleKind).toBe("self");

      const org = world.organizations[player.orgId!]!;
      const line = t(`city:council.decreeSelf.${ctx.track}`, { org: org.name });
      expect(line).toContain(c.expectedPronoun);
      expect(line).not.toContain(player.name);
      expect(line).not.toContain("择令领命");
    }
  });

  it("distinguishes senior Rank 3-4 pillars (leader_senior) from junior Rank 1-2 subordinates (leader_junior)", () => {
    setLocale("zh-CN");

    // 1. Court Rank 3 pillar: 岳云飞 under 萧敬轩 -> 岳都督 + leader_senior
    const yueWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261226,
      locale: "zh-CN",
      playerCharId: "char_yue_yunfei",
    });
    const yue = yueWorld.characters["char_yue_yunfei"]!;
    const yuePresiding = selectCouncilPresidingCharacter(yueWorld, yue.id)!;
    expect(yuePresiding.id).toBe("char_xiao_jingxuan");
    const yueCtx = resolveCouncilDecreeContext(yueWorld, yuePresiding, yue);
    expect(yueCtx.mode).toBe("leader_senior");
    expect(yueCtx.roleKind).toBe("leader");
    if (yueCtx.mode === "leader_senior") {
      expect(yueCtx.playerAddress).toBe("岳都督");
      const line = t(`city:council.decreeSenior.${yueCtx.track}`, {
        org: yueWorld.organizations[yue.orgId!]!.name,
        player: yueCtx.playerAddress,
      });
      expect(line).toContain("岳都督");
      expect(line).not.toContain("岳云飞");
    }

    // 2. Sect Rank 3 elder: 段苍山 under 青云子 -> 段长老 + leader_senior (never 门下弟子 or 师侄)
    const duanWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261226,
      locale: "zh-CN",
      playerCharId: "char_duan_cangshan",
    });
    const duan = duanWorld.characters["char_duan_cangshan"]!;
    const duanPresiding = selectCouncilPresidingCharacter(duanWorld, duan.id)!;
    expect(duanPresiding.id).toBe("char_qingyun_zi");
    const duanCtx = resolveCouncilDecreeContext(duanWorld, duanPresiding, duan);
    expect(duanCtx.mode).toBe("leader_senior");
    expect(duanCtx.roleKind).toBe("leader");
    if (duanCtx.mode === "leader_senior") {
      expect(duanCtx.playerAddress).toBe("段长老");
      const line = t(`city:council.decreeSenior.${duanCtx.track}`, {
        org: duanWorld.organizations[duan.orgId!]!.name,
        player: duanCtx.playerAddress,
      });
      expect(line).toContain("段长老");
      expect(line).not.toContain("门下弟子");
      expect(line).not.toContain("师侄");
    }

    // 3. Religious sobriquet non-leader R3 does not split surname ("青云子长老", never "青长老")
    const qingyun = duanWorld.characters["char_qingyun_zi"]!;
    const qingchengOrg = duanWorld.organizations[duan.orgId!]!;
    qingchengOrg.leaderId = duan.id;
    qingyun.rank = 3;
    const religiousCtx = resolveCouncilDecreeContext(duanWorld, duan, qingyun);
    expect(religiousCtx.mode).toBe("leader_senior");
    if (religiousCtx.mode === "leader_senior") {
      expect(religiousCtx.playerAddress).toBe("青云子长老");
      expect(religiousCtx.playerAddress).not.toBe("青长老");
    }

    // 4. Junior Rank 2 disciple: 沈清秋 under 陆沧海 -> 清秋贤徒 + leader_junior
    const shenWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261226,
      locale: "zh-CN",
      playerCharId: "char_shen_qingqiu",
    });
    const shen = shenWorld.characters["char_shen_qingqiu"]!;
    const shenPresiding = selectCouncilPresidingCharacter(shenWorld, shen.id)!;
    expect(shenPresiding.id).toBe("char_lu_canghai");
    const shenCtx = resolveCouncilDecreeContext(shenWorld, shenPresiding, shen);
    expect(shenCtx.mode).toBe("leader_junior");
    expect(shenCtx.roleKind).toBe("leader");
    if (shenCtx.mode === "leader_junior") {
      expect(shenCtx.playerAddress).toBe("清秋贤徒");
    }
  });

  it("emits sovereign council mission feedback for leaders and preserves subordinate wording for officers", () => {
    setLocale("zh-CN");

    // Sovereign path: 萧敬轩
    const sovWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261226,
      locale: "zh-CN",
      playerCharId: "char_xiao_jingxuan",
    });
    const sovRes = openCouncil(
      sovWorld,
      "char_xiao_jingxuan",
      undefined,
      defaultNarrativeProvider
    );
    expect(sovRes.ok).toBe(true);
    const sovSession = sovRes.session!;
    expect(sovSession.missions.length).toBeGreaterThanOrEqual(2);

    const m0 = sovSession.missions[0]!;
    const accSov = acceptCouncilMission(sovWorld, m0.id, "char_xiao_jingxuan");
    expect(accSov.ok).toBe(true);
    expect(accSov.message).toContain("已定亲督要务");
    expect(accSov.message).not.toContain("已领主命");
    const lastChronicle = sovWorld.chronicleLog[sovWorld.chronicleLog.length - 1]!.text;
    expect(lastChronicle).toContain("裁定亲督");

    const notReadySov = completeCouncilMission(sovWorld, "char_xiao_jingxuan");
    expect(notReadySov.ok).toBe(false);
    expect(notReadySov.message).toContain("督办后再行结案");
    expect(notReadySov.message).not.toContain("复命");

    // Force-expire to test free-cancel wording (must NEVER say "已禀明主上")
    sovWorld.totalDays += m0.deadlineDays + 5;
    const abanFreeSov = abandonCouncilMission(sovWorld, "char_xiao_jingxuan");
    expect(abanFreeSov.ok).toBe(true);
    expect(abanFreeSov.meritPenalty).toBe(0);
    expect(abanFreeSov.message).toContain("无损销案");
    expect(abanFreeSov.message).not.toContain("禀明主上");
    expect(abanFreeSov.message).not.toContain("主命");

    // Accept second mission and complete with force:true
    const m1 = sovSession.missions[1]!;
    acceptCouncilMission(sovWorld, m1.id, "char_xiao_jingxuan");
    const compSov = completeCouncilMission(sovWorld, "char_xiao_jingxuan", undefined, {
      force: true,
    });
    expect(compSov.ok).toBe(true);
    expect(compSov.message).toContain("亲督");
    expect(compSov.message).toContain("毕功");
    expect(compSov.message).not.toContain("赏银");

    // Subordinate path: 沈清秋
    const subWorld = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261226,
      locale: "zh-CN",
      playerCharId: "char_shen_qingqiu",
    });
    const subRes = openCouncil(
      subWorld,
      "char_shen_qingqiu",
      undefined,
      defaultNarrativeProvider
    );
    expect(subRes.ok).toBe(true);
    const subSession = subRes.session!;
    const sm0 = subSession.missions[0]!;
    const accSub = acceptCouncilMission(subWorld, sm0.id, "char_shen_qingqiu");
    expect(accSub.ok).toBe(true);
    expect(accSub.message).toContain("已领主命");

    const notReadySub = completeCouncilMission(subWorld, "char_shen_qingqiu");
    expect(notReadySub.ok).toBe(false);
    expect(notReadySub.message).toContain("复命");

    subWorld.totalDays += sm0.deadlineDays + 5;
    const abanFreeSub = abandonCouncilMission(subWorld, "char_shen_qingqiu");
    expect(abanFreeSub.ok).toBe(true);
    expect(abanFreeSub.message).toContain("已禀明主上");
  });

  it("ensures 18/18 dayin-core organizations have distinct leader and top-advisor portraits", () => {
    const world = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261226,
      locale: "zh-CN",
    });

    const orgs = Object.values(world.organizations);
    expect(orgs.length).toBe(18);

    const collisions: string[] = [];
    for (const org of orgs) {
      const leader = org.leaderId ? world.characters[org.leaderId] : undefined;
      expect(leader, `Org ${org.id} must have a valid leader`).toBeTruthy();
      const advisor = selectCouncilPresidingCharacter(world, leader!.id);
      expect(advisor, `Org ${org.id} must have a presiding advisor`).toBeTruthy();
      expect(advisor!.id).not.toBe(leader!.id);

      const leaderArt = resolvePortraitArtKey(leader!);
      const advisorArt = resolvePortraitArtKey(advisor!);
      if (leaderArt === advisorArt) {
        collisions.push(
          `${org.id}: ${leader!.id}(${leader!.name}) & ${advisor!.id}(${advisor!.name}) -> ${leaderArt}`
        );
      }
    }

    expect(collisions, `Portrait collisions found:\n${collisions.join("\n")}`).toEqual([]);

    // Explicit regression check for the reported Da Yin Court twin portrait bug
    expect(resolvePortraitArtKey(world.characters["char_xiao_jingxuan"]!)).toBe("xiao_jingxuan");
    expect(resolvePortraitArtKey(world.characters["char_lin_shuwen"]!)).toBe("shen_wanjin");
    expect(
      sharesPortraitArt(
        world.characters["char_xiao_jingxuan"]!,
        world.characters["char_lin_shuwen"]!
      )
    ).toBe(false);

    // Collision guard helper for custom characters sharing an art preset
    const customClone = {
      ...world.characters["char_xiao_jingxuan"]!,
      id: "char_custom_twin",
      name: "萧仿",
    } as Character;
    expect(sharesPortraitArt(world.characters["char_xiao_jingxuan"]!, customClone)).toBe(true);
    expect(
      sharesPortraitArt(world.characters["char_xiao_jingxuan"]!, world.characters["char_xiao_jingxuan"]!)
    ).toBe(false);
    expect(getPortraitCollisionTint("char_custom_twin")).toMatch(/^hsla\(\d+, 62%, 46%, 0\.26\)$/);
  });

  it("blocks a faction leader from apprenticing to their own same-org subordinate", () => {
    setLocale("zh-CN");
    const world = createWorldFromPack(bundle, {
      scenarioId: "epic_crack",
      seed: 20261226,
      locale: "zh-CN",
      playerCharId: "char_xiao_jingxuan",
    });

    const yue = world.characters["char_yue_yunfei"]!;
    yue.affinityToPlayer = 90;

    const check = canApprenticeToMaster(world, yue.id);
    expect(check.ok).toBe(false);
    expect(check.reason).toContain("麾下属员");
  });
});
