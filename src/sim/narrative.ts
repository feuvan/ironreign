// Offline LocalClassicalNarrativeProvider reading pack-driven WorldState.narrativeTemplates.
// Zero external network/LLM calls, zero hardcoded character/city/sect names or IDs.

import { t } from "../i18n/core";
import { resolveInterpersonalAddress } from "./honorifics";
import type { NarrativeContext, NarrativeProvider, Season } from "./types";

export type { NarrativeContext, NarrativeProvider } from "./types";

function getSeasonLabel(season: Season): string {
  return t(`sim:narrative.season.${season}`);
}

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
    merged.season = getSeasonLabel(ctx.state.season);
    if (ctx.speaker) merged.speaker = ctx.speaker.name;
    if (ctx.listener) merged.listener = ctx.listener.name;
    if (ctx.speaker && ctx.listener) {
      const resolved = resolveInterpersonalAddress(ctx.state, ctx.speaker, ctx.listener);
      merged.listener_address = resolved.address;
      merged.self_pronoun = resolved.selfPronoun;
    }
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
    const speakerName =
      ctx.speaker?.name ??
      (params.speaker ? String(params.speaker) : t("sim:narrative.defaultSpeaker"));
    const topic = params.topic ?? params.subject ?? params.detail;
    if (topic !== undefined) {
      return t("sim:narrative.dialogueFallbackWithTopic", {
        speaker: speakerName,
        topic: String(topic),
      });
    }
    return t("sim:narrative.dialogueFallbackDefault", { speaker: speakerName });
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
    const locName =
      ctx.location?.name ??
      (params.location ? String(params.location) : t("sim:narrative.defaultLocation"));
    const actorName =
      ctx.speaker?.name ??
      (params.actor ? String(params.actor) : t("sim:narrative.defaultActor"));
    const seasonLabel = getSeasonLabel(ctx.state.season);
    return t("sim:narrative.rumorFallback", {
      year: ctx.state.year,
      season: seasonLabel,
      month: ctx.state.month,
      location: locName,
      actor: actorName,
    });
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
    return interpolate(t(`sim:narrative.dispatch.${kind}`), params, ctx);
  }
}

export const defaultNarrativeProvider = new LocalClassicalNarrativeProvider();
