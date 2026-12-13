// Offline LocalClassicalNarrativeProvider reading pack-driven WorldState.narrativeTemplates.
// Zero external network/LLM calls, zero hardcoded character/city/sect names or IDs.

import type { NarrativeContext, NarrativeProvider, Season } from "./types";

export type { NarrativeContext, NarrativeProvider } from "./types";

const SEASON_CN: Record<Season, string> = {
  spring: "春",
  summer: "夏",
  autumn: "秋",
  winter: "冬",
};

function interpolate(
  template: string,
  params: Record<string, string | number>,
  ctx?: NarrativeContext
): string {
  const merged: Record<string, string | number> = {};
  if (ctx) {
    merged.year = ctx.state.year;
    merged.month = ctx.state.month;
    merged.day = ctx.state.day;
    merged.season = SEASON_CN[ctx.state.season];
    if (ctx.speaker) merged.speaker = ctx.speaker.name;
    if (ctx.listener) merged.listener = ctx.listener.name;
    if (ctx.location) merged.location = ctx.location.name;
    if (ctx.org) merged.org = ctx.org.name;
  }
  for (const [k, v] of Object.entries(params)) {
    merged[k] = v;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, key: string) => {
    const val = merged[key];
    return val !== undefined ? String(val) : full;
  });
}

export class LocalClassicalNarrativeProvider implements NarrativeProvider {
  public renderDialogue(
    templateKey: string,
    params: Record<string, string | number>,
    ctx: NarrativeContext
  ): string {
    const tpl = ctx.state.narrativeTemplates[templateKey];
    if (tpl !== undefined) {
      return interpolate(tpl, params, ctx);
    }
    const speakerName = ctx.speaker?.name ?? (params.speaker ? String(params.speaker) : "来人");
    const topic = params.topic ?? params.subject ?? params.detail;
    if (topic !== undefined) {
      return `${speakerName}拱手而言：「${String(topic)}，尚祈明察。」`;
    }
    return `${speakerName}神色凝重，拱手道：「时局多艰，当早作绸缪。」`;
  }

  public renderRumor(
    rumorType: string,
    params: Record<string, string | number>,
    ctx: NarrativeContext
  ): string {
    const tpl =
      ctx.state.narrativeTemplates[rumorType] ??
      ctx.state.narrativeTemplates[`rumor.${rumorType}`];
    if (tpl !== undefined) {
      return interpolate(tpl, params, ctx);
    }
    const locName = ctx.location?.name ?? (params.location ? String(params.location) : "九州某地");
    const actorName = ctx.speaker?.name ?? (params.actor ? String(params.actor) : "四方豪杰");
    const seasonLabel = SEASON_CN[ctx.state.season];
    return `【九州邸报 · ${ctx.state.year}年${seasonLabel}${ctx.state.month}月】闻${locName}近日风波骤起，${actorName}动向引人瞩目。`;
  }

  public renderDispatch(
    kind: "council" | "debate" | "duel" | "battle" | "biography",
    key: string,
    params: Record<string, string | number>,
    ctx?: NarrativeContext
  ): string {
    const templates = ctx?.state.narrativeTemplates;
    const tpl =
      templates?.[key] ??
      templates?.[`${kind}.${key}`];
    if (tpl !== undefined) {
      return interpolate(tpl, params, ctx);
    }
    switch (kind) {
      case "council":
        return interpolate("月朔评定议事已启，诸将群僚各陈方略。", params, ctx);
      case "debate":
        return interpolate("纵横论辩，一言足以定兴衰。", params, ctx);
      case "duel":
        return interpolate("剑拔弩张，方寸之间分生死。", params, ctx);
      case "battle":
        return interpolate("战鼓雷动，旌旗蔽空，胜负在此一举。", params, ctx);
      case "biography":
        return interpolate("生平事迹，已勒石铭志，流传九州。", params, ctx);
    }
  }
}

export const defaultNarrativeProvider = new LocalClassicalNarrativeProvider();
