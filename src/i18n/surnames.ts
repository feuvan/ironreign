// Pure, zero-DOM compound surname dictionary and seal-formatting helpers.
// Lives under src/i18n/** to satisfy Iron Reign's zero-hardcode CJK guard
// while remaining safely importable by headless src/sim/**, src/ink/**, and src/ui/**.

import type { AppLocale } from "./core";

export interface SurnameExtractOptions {
  /** Explicit surname override (e.g., Character.surname from Custom Workshop or MOD pack). */
  explicitSurname?: string;
  /** Optional additional compound surnames declared by a custom data pack / MOD. */
  extraCompoundSurnames?: readonly string[];
}

export type SurnameSealLayout = "single" | "vertical2" | "quad3" | "quad4" | "latin";

export interface SurnameSealInfo {
  /** Full extracted surname (e.g. "长孙", "拓跋", "闻人", "Zhangsun", "沈"). */
  surname: string;
  /** Text rendered inside a chop seal or compact medallion (e.g. "长孙", "ZS", "沈"). */
  text: string;
  /** Individual grapheme characters for multi-character seal layouts. */
  chars: string[];
  /** True when the seal text uses Latin/ASCII glyphs (Cinzel font). */
  isAscii: boolean;
  /** Seal arrangement: single square, vertical 2-char chop, 2x2 3/4-char chop, or Latin monogram. */
  layout: SurnameSealLayout;
}

export interface SplitFullNameResult {
  surname: string;
  givenName: string;
  isCompound: boolean;
}

/**
 * Comprehensive classical Chinese & historical East Asian compound surnames
 * covering Simplified Chinese, Traditional Chinese, and Japanese Shinjitai/Kyujitai variants.
 */
const RAW_COMPOUND_SURNAMES: readonly string[] = [
  // 5-char / 4-char historical & ethnic surnames
  "博尔济吉特",
  "博爾濟吉特",
  "孛儿只斤",
  "孛兒只斤",
  "爱新觉罗",
  "愛新覺羅",
  "叶赫那拉",
  "葉赫那拉",
  "长宗我部",
  "長宗我部",

  // 3-char historical & ethnic surnames
  "钮祜禄",
  "鈕祜祿",
  "瓜尔佳",
  "瓜爾佳",
  "阿史那",
  "赫舍里",
  "他塔喇",
  "伊集院",
  "宇喜多",
  "小早川",

  // 2-char canonical Chinese compound surnames (Simplified + Traditional + Japanese variants)
  "长孙",
  "長孫",
  "拓跋",
  "闻人",
  "聞人",
  "慕容",
  "欧阳",
  "歐陽",
  "欧陽",
  "司马",
  "司馬",
  "上官",
  "诸葛",
  "諸葛",
  "皇甫",
  "令狐",
  "独孤",
  "獨孤",
  "宇文",
  "夏侯",
  "尉迟",
  "尉遲",
  "公孙",
  "公孫",
  "轩辕",
  "軒轅",
  "东方",
  "東方",
  "南宫",
  "南宮",
  "西门",
  "西門",
  "端木",
  "百里",
  "司徒",
  "司空",
  "司寇",
  "司城",
  "司鸿",
  "司鴻",
  "太史",
  "太叔",
  "太公",
  "申屠",
  "鲜于",
  "鮮于",
  "呼延",
  "完颜",
  "完顏",
  "耶律",
  "赫连",
  "赫連",
  "纳兰",
  "納蘭",
  "万俟",
  "萬俟",
  "钟离",
  "鍾離",
  "鐘離",
  "澹台",
  "澹臺",
  "公冶",
  "公羊",
  "公西",
  "公良",
  "公仪",
  "公儀",
  "公户",
  "公戶",
  "公玉",
  "公仲",
  "公孟",
  "公伯",
  "公祖",
  "公乘",
  "公皙",
  "公坚",
  "公堅",
  "公明",
  "公山",
  "公文",
  "宗政",
  "濮阳",
  "濮陽",
  "淳于",
  "单于",
  "單于",
  "仲孙",
  "仲孫",
  "仲长",
  "仲長",
  "叔孙",
  "叔孫",
  "孟孙",
  "孟孫",
  "季孙",
  "季孫",
  "闾丘",
  "閭丘",
  "亓官",
  "仉督",
  "子车",
  "子車",
  "颛孙",
  "顓孫",
  "巫马",
  "巫馬",
  "漆雕",
  "乐正",
  "樂正",
  "乐羊",
  "樂羊",
  "壤驷",
  "壤駟",
  "夹谷",
  "夾谷",
  "宰父",
  "主父",
  "谷梁",
  "穀梁",
  "段干",
  "段乾",
  "段木",
  "东郭",
  "東郭",
  "南门",
  "南門",
  "东门",
  "東門",
  "归海",
  "歸海",
  "羊舌",
  "羊角",
  "微生",
  "梁丘",
  "左丘",
  "浮丘",
  "毋丘",
  "毌丘",
  "第五",
  "第二",
  "第八",
  "贺兰",
  "賀蘭",
  "南荣",
  "南榮",
  "东野",
  "東野",
  "东里",
  "東里",
  "东陵",
  "東陵",
  "西陵",
  "西野",
  "北宫",
  "北宮",
  "北堂",
  "高堂",
  "即墨",
  "富察",
  "乌雅",
  "烏雅",
  "那拉",
  "鲜卑",
  "鮮卑",
  "契丹",
  "少师",
  "少師",
  "诸师",
  "諸師",
  "步叔",
  "乘马",
  "乘馬",
];

// Deduplicated and sorted longest-first for deterministic longest-prefix matching.
export const COMPOUND_SURNAMES: readonly string[] = Array.from(new Set(RAW_COMPOUND_SURNAMES)).sort(
  (a, b) => Array.from(b).length - Array.from(a).length || a.localeCompare(b)
);

const COMPOUND_SURNAME_SET = new Set<string>(COMPOUND_SURNAMES);

const MAX_BUILTIN_SURNAME_LEN = COMPOUND_SURNAMES.reduce(
  (max, s) => Math.max(max, Array.from(s).length),
  2
);

/**
 * Compact 2-letter Cinzel monograms for Romanized compound surnames in English mode.
 */
const ROMANIZED_COMPOUND_MONOGRAMS: Readonly<Record<string, string>> = {
  zhangsun: "ZS",
  tuoba: "TB",
  wenren: "WR",
  murong: "MR",
  ouyang: "OY",
  sima: "SM",
  shangguan: "SG",
  zhuge: "ZG",
  dugu: "DG",
  linghu: "LH",
  huangfu: "HF",
  xiahou: "XH",
  yuchi: "YC",
  gongsun: "GS",
  xuanyuan: "XY",
  nangong: "NG",
  dongfang: "DF",
  ximen: "XM",
  duanmu: "DM",
  baili: "BL",
  situ: "ST",
  sikong: "SK",
  taishi: "TS",
  shentu: "ST",
  xianyu: "XY",
  huyan: "HY",
  wanyan: "WY",
  yelv: "YL",
  yelu: "YL",
  helian: "HL",
  nalan: "NL",
  zhongli: "ZL",
  tantai: "TT",
  moqi: "MQ",
  chunyu: "CY",
  puyang: "PY",
  zongzheng: "ZZ",
  gongye: "GY",
  gongyang: "GY",
  yuezheng: "YZ",
  duangan: "DG",
  dongguo: "DG",
  nanmen: "NM",
  guihai: "GH",
  weisheng: "WS",
  liangqiu: "LQ",
  zuoqiu: "ZQ",
  helan: "HL",
  fucha: "FC",
  ashina: "AS",
  aisingioro: "AG",
  yehenara: "YN",
  niuhulu: "NH",
  guaerjia: "GJ",
};

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const LATIN_RE = /[A-Za-z]/;

function matchCompoundPrefix(
  chars: readonly string[],
  extra?: readonly string[]
): string | null {
  const totalLen = chars.length;
  if (totalLen < 2) return null;

  // Check pack/MOD-defined compound surnames first (longest first)
  if (extra && extra.length > 0) {
    const sortedExtra = Array.from(
      new Set(extra.map((s) => s.trim()).filter((s) => Array.from(s).length >= 2))
    ).sort((a, b) => Array.from(b).length - Array.from(a).length);
    for (const candidate of sortedExtra) {
      const cChars = Array.from(candidate);
      if (cChars.length <= totalLen) {
        let matched = true;
        for (let i = 0; i < cChars.length; i++) {
          if (chars[i] !== cChars[i]) {
            matched = false;
            break;
          }
        }
        if (matched) return candidate;
      }
    }
  }

  // Check built-in dictionary longest-first (5 -> 4 -> 3 -> 2)
  const maxCheck = Math.min(MAX_BUILTIN_SURNAME_LEN, totalLen);
  for (let len = maxCheck; len >= 2; len--) {
    const prefix = chars.slice(0, len).join("");
    if (COMPOUND_SURNAME_SET.has(prefix)) {
      return prefix;
    }
  }
  return null;
}

/**
 * Extracts the semantic surname from a character's full name.
 * Priority: explicitSurname -> whitespace-delimited Latin token -> compound CJK prefix -> first glyph.
 */
export function extractSurname(name: string, options?: SurnameExtractOptions): string {
  const explicit = options?.explicitSurname?.trim();
  if (explicit) return explicit;

  const trimmed = name.trim();
  if (!trimmed) return "";

  // Whitespace-delimited names (e.g., "Zhangsun Heng", "Shen Qingqiu", "Tuoba Xiong")
  if (/\s+/.test(trimmed)) {
    const firstToken = trimmed.split(/\s+/)[0] ?? "";
    if (firstToken) return firstToken;
  }

  // Pure Latin single-word name (e.g., "Zhangsun", "Arthur")
  if (!CJK_RE.test(trimmed)) {
    return trimmed;
  }

  const chars = Array.from(trimmed);
  const compound = matchCompoundPrefix(chars, options?.extraCompoundSurnames);
  if (compound) return compound;

  return chars[0] ?? "";
}

/**
 * Splits a full name into `{ surname, givenName, isCompound }`.
 */
export function splitFullName(name: string, options?: SurnameExtractOptions): SplitFullNameResult {
  const trimmed = name.trim();
  if (!trimmed) {
    return { surname: "", givenName: "", isCompound: false };
  }

  const explicit = options?.explicitSurname?.trim();
  if (explicit) {
    let given = "";
    if (trimmed.startsWith(explicit)) {
      given = trimmed.slice(explicit.length).trim();
    } else {
      given = trimmed;
    }
    const isCompound = CJK_RE.test(explicit)
      ? Array.from(explicit).length >= 2
      : Boolean(ROMANIZED_COMPOUND_MONOGRAMS[explicit.toLowerCase().replace(/[\s-]+/g, "")]);
    return { surname: explicit, givenName: given, isCompound };
  }

  if (/\s+/.test(trimmed)) {
    const parts = trimmed.split(/\s+/);
    const surname = parts[0] ?? "";
    const givenName = parts.slice(1).join(" ");
    const norm = surname.toLowerCase().replace(/[\s-]+/g, "");
    const isCompound = CJK_RE.test(surname)
      ? Array.from(surname).length >= 2
      : Boolean(ROMANIZED_COMPOUND_MONOGRAMS[norm]);
    return { surname, givenName, isCompound };
  }

  if (!CJK_RE.test(trimmed)) {
    const norm = trimmed.toLowerCase().replace(/[\s-]+/g, "");
    return {
      surname: trimmed,
      givenName: "",
      isCompound: Boolean(ROMANIZED_COMPOUND_MONOGRAMS[norm]),
    };
  }

  const chars = Array.from(trimmed);
  const compound = matchCompoundPrefix(chars, options?.extraCompoundSurnames);
  if (compound) {
    const len = Array.from(compound).length;
    return {
      surname: compound,
      givenName: chars.slice(len).join(""),
      isCompound: true,
    };
  }

  return {
    surname: chars[0] ?? "",
    givenName: chars.slice(1).join(""),
    isCompound: false,
  };
}

/**
 * Composes a full name from separate surname and givenName inputs according to script & locale.
 */
export function composeFullName(
  surname: string,
  givenName: string,
  locale?: AppLocale
): string {
  const s = surname.trim();
  const g = givenName.trim();
  if (!s) return g;
  if (!g) return s;
  const useSpace =
    locale === "en" || (!CJK_RE.test(s) && !CJK_RE.test(g) && (LATIN_RE.test(s) || LATIN_RE.test(g)));
  return useSpace ? `${s} ${g}` : `${s}${g}`;
}

/**
 * Formats a character's surname for visual chop seals, portrait monograms, and map fallback glyphs.
 */
export function formatSurnameSeal(
  name: string,
  options?: SurnameExtractOptions
): SurnameSealInfo {
  const surname = extractSurname(name, options);
  if (!surname) {
    return { surname: "", text: "", chars: [], isAscii: false, layout: "single" };
  }

  if (!CJK_RE.test(surname)) {
    const normalized = surname.toLowerCase().replace(/[\s-]+/g, "");
    let monogram = ROMANIZED_COMPOUND_MONOGRAMS[normalized];
    if (!monogram) {
      if (/^[A-Za-z0-9]{1,2}$/.test(surname)) {
        monogram = surname.toUpperCase();
      } else if (surname.includes("-")) {
        const parts = surname.split("-").filter(Boolean);
        monogram = parts
          .slice(0, 2)
          .map((p) => p.charAt(0).toUpperCase())
          .join("");
      } else {
        monogram = surname.charAt(0).toUpperCase();
      }
    }
    return {
      surname,
      text: monogram,
      chars: Array.from(monogram),
      isAscii: true,
      layout: "latin",
    };
  }

  const chars = Array.from(surname).slice(0, 4);
  const text = chars.join("");
  const layout: SurnameSealLayout =
    chars.length <= 1
      ? "single"
      : chars.length === 2
      ? "vertical2"
      : chars.length === 3
      ? "quad3"
      : "quad4";

  return {
    surname,
    text,
    chars,
    isAscii: false,
    layout,
  };
}
