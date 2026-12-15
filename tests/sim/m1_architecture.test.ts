import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalClassicalNarrativeProvider } from "../../src/sim/narrative";
import { buildPackBundleFromRawFiles, createWorldFromPack } from "../../src/sim/packLoader";

const ROOT_DIR = path.resolve(__dirname, "../..");
const SIM_DIR = path.join(ROOT_DIR, "src/sim");
const UI_DIR = path.join(ROOT_DIR, "src/ui");
const DAYIN_PACK_DIR = path.join(ROOT_DIR, "packs/dayin-core");

function collectFiles(dir: string, exts = [".ts", ".tsx"]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results.sort();
}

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

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
}

describe("M1 Architecture, Decoupling & Zero-Hardcode Verification", () => {
  it("keeps src/sim/** completely free of UI, DOM, Audio, Network, and MyGo IPC imports or globals", () => {
    const simFiles = collectFiles(SIM_DIR);
    expect(simFiles.length).toBeGreaterThanOrEqual(8);

    const forbiddenImportPatterns = [
      /(?:from|import)\s+["']react["']/,
      /(?:from|import)\s+["']react-dom/,
      /(?:from|import)\s+["']mygo-runtime["']/,
      /(?:from|import)\s+["'][^"']*mygo[^"']*["']/,
      /(?:from|import)\s+["'][^"']*\/ink(?:\/|["'])/,
      /(?:from|import)\s+["'][^"']*\/audio(?:\/|["'])/,
      /(?:from|import)\s+["'][^"']*\/ui(?:\/|["'])/,
      /(?:from|import)\s+["'][^"']*\/platform(?:\/|["'])/,
    ];

    const forbiddenGlobals = [
      "window",
      "document",
      "fetch",
      "XMLHttpRequest",
      "WebSocket",
      "AudioContext",
      "HTMLCanvasElement",
    ];

    for (const file of simFiles) {
      const content = fs.readFileSync(file, "utf8");
      const codeOnly = stripComments(content);

      for (const pattern of forbiddenImportPatterns) {
        expect(codeOnly, `Forbidden import in ${path.relative(ROOT_DIR, file)}`).not.toMatch(
          pattern
        );
      }

      for (const globalName of forbiddenGlobals) {
        const regex = new RegExp(`\\b${globalName}\\b`);
        expect(
          content,
          `Forbidden global reference "${globalName}" in ${path.relative(ROOT_DIR, file)}`
        ).not.toMatch(regex);
      }

      expect(
        codeOnly,
        `Non-deterministic Math.random() forbidden in ${path.relative(ROOT_DIR, file)} (use DeterministicRNG)`
      ).not.toMatch(/\bMath\.random\b/);
    }
  });

  it("contains zero hardcoded pack IDs, character/city/sect names, or scenario IDs in src/sim/**", () => {
    const simFiles = collectFiles(SIM_DIR);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(DAYIN_PACK_DIR, "manifest.json"), "utf8")
    ) as { id: string; name: string; scenarios: Array<{ id: string; name: string }> };
    const geo = JSON.parse(
      fs.readFileSync(path.join(DAYIN_PACK_DIR, "geography.json"), "utf8")
    ) as {
      regions: Array<{ id: string; name: string }>;
      locations: Array<{ id: string; name: string }>;
    };
    const orgs = JSON.parse(
      fs.readFileSync(path.join(DAYIN_PACK_DIR, "organizations.json"), "utf8")
    ) as { organizations: Array<{ id: string; name: string }> };
    const roster = JSON.parse(
      fs.readFileSync(path.join(DAYIN_PACK_DIR, "roster.json"), "utf8")
    ) as { characters: Array<{ id: string; name: string }> };

    const forbiddenPackTokens = new Set<string>([
      manifest.id,
      manifest.name,
      ...manifest.scenarios.flatMap((s) => [s.id, s.name]),
      ...geo.regions.flatMap((r) => [r.id, r.name]),
      ...geo.locations.flatMap((l) => [l.id, l.name]),
      ...orgs.organizations.flatMap((o) => [o.id, o.name]),
      ...roster.characters.flatMap((c) => [c.id, c.name]),
      "dayin-core",
      "char_shen_qingqiu",
      "luodu",
      "jianmenguan",
      "kuangdao",
      "洛都",
      "朔方",
    ]);

    for (const file of simFiles) {
      const codeOnly = stripComments(fs.readFileSync(file, "utf8"));
      for (const token of forbiddenPackTokens) {
        expect(
          codeOnly.includes(token),
          `Hardcoded pack token "${token}" found in ${path.relative(ROOT_DIR, file)}`
        ).toBe(false);
      }
    }
  });

  it("confirms all UE5 placeholder files and directories have been removed cleanly", () => {
    const forbiddenUePaths = ["IronReign.uproject", "Config", "Content", "Source"];
    for (const rel of forbiddenUePaths) {
      expect(
        fs.existsSync(path.join(ROOT_DIR, rel)),
        `UE5 artifact "${rel}" must not exist`
      ).toBe(false);
    }

    const rootEntries = fs.readdirSync(ROOT_DIR);
    for (const entry of rootEntries) {
      expect(entry.endsWith(".uproject")).toBe(false);
    }
  });

  it("runs LocalClassicalNarrativeProvider completely offline with zero unresolved {placeholder} tokens", () => {
    const bundle = buildPackBundleFromRawFiles(loadDayinRawFiles());
    const state = createWorldFromPack(bundle, { scenarioId: "epic_crack", seed: 101 });
    const provider = new LocalClassicalNarrativeProvider();

    const player = state.characters[state.playerCharId]!;
    const npc = Object.values(state.characters).find((c) => c.id !== player.id)!;
    const loc = state.locations[player.locationId]!;
    const org = player.orgId ? state.organizations[player.orgId] : Object.values(state.organizations)[0];
    const ctx = { state, speaker: npc, listener: player, location: loc, org };

    // Test every template declared in packs/dayin-core/narrative.json with generic params
    for (const key of Object.keys(bundle.narrative.templates)) {
      const rendered = provider.renderDialogue(
        key,
        {
          actor: npc.name,
          detail: "旧年风波",
          org: org?.name ?? "诸镇",
          location: loc.name,
        },
        ctx
      );
      expect(rendered.length).toBeGreaterThan(0);
      expect(rendered, `Unresolved placeholder in template "${key}"`).not.toMatch(
        /\{[a-zA-Z0-9_]+\}/
      );
    }

    // Test rumor and all dispatch kinds, including unknown key fallbacks
    const rumor = provider.renderRumor("rumor.war_declared", { org: org?.name ?? "大胤" }, ctx);
    expect(rumor).not.toMatch(/\{[a-zA-Z0-9_]+\}/);

    const fallbackRumor = provider.renderRumor("unknown.rumor.key", {}, ctx);
    expect(fallbackRumor).toContain(loc.name);
    expect(fallbackRumor).not.toMatch(/\{[a-zA-Z0-9_]+\}/);

    const dispatchKinds = ["council", "debate", "duel", "battle", "biography"] as const;
    for (const kind of dispatchKinds) {
      const text = provider.renderDispatch(kind, "opening", {}, ctx);
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/\{[a-zA-Z0-9_]+\}/);

      const fallback = provider.renderDispatch(kind, "nonexistent_key", {}, ctx);
      expect(fallback.length).toBeGreaterThan(0);
      expect(fallback).not.toMatch(/\{[a-zA-Z0-9_]+\}/);
    }
  });

  it("forbids direct state.vars reads or mutations anywhere in src/ui/** (UI must use typed WorldState/sim accessors)", () => {
    const uiFiles = collectFiles(UI_DIR);
    expect(uiFiles.length).toBeGreaterThanOrEqual(8);
    for (const file of uiFiles) {
      const codeOnly = stripComments(fs.readFileSync(file, "utf8"));
      expect(
        codeOnly,
        `Direct .vars access forbidden in ${path.relative(ROOT_DIR, file)}`
      ).not.toMatch(/\.\s*vars\b/);
    }
  });
});
