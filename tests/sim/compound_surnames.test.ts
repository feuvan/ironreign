import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  composeFullName,
  extractSurname,
  formatSurnameSeal,
  getLocale,
  setLocale,
  splitFullName,
} from "../../src/i18n/core";
import { generateArchetypeNpc } from "../../src/sim/agentAi";
import { getInheritanceCandidates } from "../../src/sim/memoryGraph";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";
import { DeterministicRNG } from "../../src/sim/rng";

const ROOT = path.resolve(__dirname, "../..");
const DAYIN_PACK_DIR = path.join(ROOT, "packs/dayin-core");

function loadDayinRawFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.name.endsWith(".json")) {
        files[rel] = fs.readFileSync(full, "utf8");
      }
    }
  };
  walk(DAYIN_PACK_DIR, "");
  return files;
}

describe("Compound Surname (复姓) Recognition, Formatting & Legacy Inheritance", () => {
  it("extracts Simplified, Traditional, Japanese, Ethnic, and Romanized compound surnames accurately", () => {
    // Simplified 2-char
    expect(extractSurname("长孙衡")).toBe("长孙");
    expect(extractSurname("拓跋雄")).toBe("拓跋");
    expect(extractSurname("闻人寂")).toBe("闻人");
    expect(extractSurname("慕容烈")).toBe("慕容");
    expect(extractSurname("欧阳修")).toBe("欧阳");
    expect(extractSurname("诸葛亮")).toBe("诸葛");
    expect(extractSurname("司马懿")).toBe("司马");
    expect(extractSurname("上官婉儿")).toBe("上官");
    expect(extractSurname("独孤求败")).toBe("独孤");
    expect(extractSurname("宇文成都")).toBe("宇文");
    expect(extractSurname("尉迟恭")).toBe("尉迟");
    expect(extractSurname("令狐冲")).toBe("令狐");

    // Traditional & Japanese variants
    expect(extractSurname("長孫無忌")).toBe("長孫");
    expect(extractSurname("聞人寂")).toBe("聞人");
    expect(extractSurname("歐陽鋒")).toBe("歐陽");
    expect(extractSurname("諸葛孔明")).toBe("諸葛");
    expect(extractSurname("司馬遷")).toBe("司馬");
    expect(extractSurname("獨孤信")).toBe("獨孤");
    expect(extractSurname("鐘離昧")).toBe("鐘離");

    // 3-char & 4-char historical/ethnic compound surnames
    expect(extractSurname("爱新觉罗玄烨")).toBe("爱新觉罗");
    expect(extractSurname("愛新覺羅玄燁")).toBe("愛新覺羅");
    expect(extractSurname("叶赫那拉兰儿")).toBe("叶赫那拉");
    expect(extractSurname("钮祜禄甄嬛")).toBe("钮祜禄");
    expect(extractSurname("阿史那社尔")).toBe("阿史那");

    // Single-character surnames (must NOT false-positive)
    expect(extractSurname("沈清秋")).toBe("沈");
    expect(extractSurname("韩霜")).toBe("韩");
    expect(extractSurname("段苍山")).toBe("段");
    expect(extractSurname("高沧澜")).toBe("高");
    expect(extractSurname("周瑾")).toBe("周");

    // English / Romanized whitespace-delimited names
    expect(extractSurname("Zhangsun Heng")).toBe("Zhangsun");
    expect(extractSurname("Tuoba Xiong")).toBe("Tuoba");
    expect(extractSurname("Wenren Ji")).toBe("Wenren");
    expect(extractSurname("Shen Qingqiu")).toBe("Shen");

    // Explicit surname override & MOD extraCompoundSurnames
    expect(extractSurname("青云子", { explicitSurname: "青云" })).toBe("青云");
    expect(extractSurname("織田信長", { extraCompoundSurnames: ["織田", "徳川"] })).toBe("織田");
    expect(extractSurname("長宗我部元親")).toBe("長宗我部");
  });

  it("splits and composes full names cleanly across CJK and English locales", () => {
    expect(splitFullName("长孙衡")).toEqual({
      surname: "长孙",
      givenName: "衡",
      isCompound: true,
    });
    expect(splitFullName("沈清秋")).toEqual({
      surname: "沈",
      givenName: "清秋",
      isCompound: false,
    });
    expect(splitFullName("Zhangsun Heng")).toEqual({
      surname: "Zhangsun",
      givenName: "Heng",
      isCompound: true,
    });

    expect(composeFullName("长孙", "无忌", "zh-CN")).toBe("长孙无忌");
    expect(composeFullName("長孫", "無忌", "zh-TW")).toBe("長孫無忌");
    expect(composeFullName("拓跋", "宏", "ja")).toBe("拓跋宏");
    expect(composeFullName("Zhangsun", "Wuji", "en")).toBe("Zhangsun Wuji");
    expect(composeFullName("Zhangsun", "Wuji", "zh-CN")).toBe("Zhangsun Wuji");
  });

  it("formats portrait chop seals with authentic layouts for 1/2/3/4-char CJK and Romanized surnames", () => {
    expect(formatSurnameSeal("沈清秋")).toMatchObject({
      text: "沈",
      chars: ["沈"],
      isAscii: false,
      layout: "single",
    });
    expect(formatSurnameSeal("长孙衡")).toMatchObject({
      text: "长孙",
      chars: ["长", "孙"],
      isAscii: false,
      layout: "vertical2",
    });
    expect(formatSurnameSeal("拓跋雄")).toMatchObject({
      text: "拓跋",
      chars: ["拓", "跋"],
      isAscii: false,
      layout: "vertical2",
    });
    expect(formatSurnameSeal("闻人寂")).toMatchObject({
      text: "闻人",
      chars: ["闻", "人"],
      isAscii: false,
      layout: "vertical2",
    });
    expect(formatSurnameSeal("阿史那社尔")).toMatchObject({
      text: "阿史那",
      chars: ["阿", "史", "那"],
      isAscii: false,
      layout: "quad3",
    });
    expect(formatSurnameSeal("爱新觉罗玄烨")).toMatchObject({
      text: "爱新觉罗",
      chars: ["爱", "新", "觉", "罗"],
      isAscii: false,
      layout: "quad4",
    });
    expect(formatSurnameSeal("Zhangsun Heng")).toMatchObject({
      text: "ZS",
      isAscii: true,
      layout: "latin",
    });
    expect(formatSurnameSeal("Tuoba Xiong")).toMatchObject({
      text: "TB",
      isAscii: true,
      layout: "latin",
    });
    expect(formatSurnameSeal("Shen Qingqiu")).toMatchObject({
      text: "S",
      isAscii: true,
      layout: "latin",
    });
  });

  it("classifies all 140 characters in packs/dayin-core/roster.json with zero false positives", () => {
    const roster = JSON.parse(
      fs.readFileSync(path.join(DAYIN_PACK_DIR, "roster.json"), "utf8")
    ) as { characters: Array<{ id: string; name: string }> };

    expect(roster.characters.length).toBe(140);

    const detectedCompound = roster.characters
      .filter((c) => splitFullName(c.name).isCompound)
      .map((c) => `${c.name}->${extractSurname(c.name)}`)
      .sort();

    expect(detectedCompound).toEqual(
      [
        "呼延烈->呼延",
        "司空摘月->司空",
        "慕容晏->慕容",
        "慕容烈->慕容",
        "拓跋晴->拓跋",
        "拓跋雄->拓跋",
        "独孤寒->独孤",
        "长孙衡->长孙",
        "闻人寂->闻人",
        "钟离昧->钟离",
      ].sort()
    );
  });

  it("preserves full compound surname when generating fallback inheritance protégé", () => {
    const prevLocale = getLocale();
    try {
      const bundle = buildPackBundleFromRawFiles(loadDayinRawFiles());
      const state = createWorldFromPack(bundle, {
        scenarioId: "epic_crack",
        seed: 42,
        playerCharId: "char_zhangsun_heng",
      });

      // Kill all other characters to force fallback protégé generation
      for (const ch of Object.values(state.characters)) {
        if (ch.id !== "char_zhangsun_heng") {
          ch.alive = false;
        }
      }

      setLocale("zh-CN");
      const deceased = state.characters["char_zhangsun_heng"]!;
      const candidatesZh = getInheritanceCandidates(state, deceased.id, new DeterministicRNG(7));
      expect(candidatesZh.length).toBe(1);
      const protegeZh = state.characters[candidatesZh[0]!.charId]!;
      expect(protegeZh.name).toBe("长孙念遗");
      expect(protegeZh.surname).toBe("长孙");

      // Also verify English Romanized compound surname protégé
      setLocale("en");
      protegeZh.alive = false;
      deceased.name = "Zhangsun Heng";
      deceased.surname = "Zhangsun";
      const candidatesEn = getInheritanceCandidates(state, deceased.id, new DeterministicRNG(9));
      expect(candidatesEn.length).toBe(1);
      const protegeEn = state.characters[candidatesEn[0]!.charId]!;
      expect(protegeEn.name).toBe("Zhangsun Nianyi");
      expect(protegeEn.surname).toBe("Zhangsun");
    } finally {
      setLocale(prevLocale);
    }
  });

  it("generates dynamic NPCs including authentic compound surnames across locales", () => {
    const prevLocale = getLocale();
    try {
      const bundle = buildPackBundleFromRawFiles(loadDayinRawFiles());
      const state = createWorldFromPack(bundle, { scenarioId: "epic_crack", seed: 101 });
      const loc = Object.values(state.locations)[0]!;
      const rng = new DeterministicRNG(20261214);

      for (const locale of ["zh-CN", "zh-TW", "ja", "en"] as const) {
        setLocale(locale);
        let compoundCount = 0;
        for (let i = 0; i < 60; i++) {
          const npc = generateArchetypeNpc(state, "sect", undefined, loc, rng);
          expect(npc.name.trim().length).toBeGreaterThan(0);
          expect(npc.surname?.trim().length).toBeGreaterThan(0);
          if (splitFullName(npc.name, { explicitSurname: npc.surname }).isCompound) {
            compoundCount += 1;
          }
        }
        expect(compoundCount, `Expected compound-surname NPCs in locale ${locale}`).toBeGreaterThan(0);
      }
    } finally {
      setLocale(prevLocale);
    }
  });
});
