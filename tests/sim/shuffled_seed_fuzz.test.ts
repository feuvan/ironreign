import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateEventScript } from "../../src/sim/interpreter/schema";
import { evaluateTrigger } from "../../src/sim/interpreter/trigger";
import {
  evaluateEligibleEvents,
  resumeContinuation,
  startEvent,
  submitChoice,
} from "../../src/sim/interpreter/vm";
import {
  applyPackLocaleToWorldState,
  buildPackBundleFromRawFiles,
  createWorldFromPack,
} from "../../src/sim/packLoader";
import type { BattleSpec, EventScript } from "../../src/sim/types";

const DAYIN_PACK_DIR = path.resolve(__dirname, "../../packs/dayin-core");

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

describe("Phase 5: IronScript VM Expansion, Event Hardening & Shuffled Chaos Invariants", () => {
  const rawFiles = loadDayinRawFiles();
  const baseBundle = buildPackBundleFromRawFiles(rawFiles);

  it(
    "maintains 100% structural, rank, HQ, diplomacy, and memory invariants across 200 shuffled_chaos seeds",
    () => {
      for (let i = 0; i < 200; i++) {
        const seed = (1000 + i * 7919) >>> 0;
        const world = createWorldFromPack(baseBundle, {
          scenarioId: "shuffled_chaos",
          seed,
          locale: "zh-CN",
        });

        const orgs = Object.values(world.organizations);
        const locs = Object.values(world.locations);
        const chars = Object.values(world.characters);

        // 1. 1-to-1 unique hqLocationId & ownership invariant
        const hqIds = new Set<string>();
        for (const org of orgs) {
          expect(hqIds.has(org.hqLocationId), `seed=${seed} duplicate HQ ${org.hqLocationId}`).toBe(
            false
          );
          hqIds.add(org.hqLocationId);

          const hqLoc = world.locations[org.hqLocationId];
          expect(hqLoc, `seed=${seed} missing HQ loc ${org.hqLocationId}`).toBeDefined();
          expect(hqLoc!.ownerOrgId, `seed=${seed} org ${org.id} must own its HQ`).toBe(org.id);

          if (org.track === "sect") {
            expect(hqLoc!.type).toBe("sect");
          }

          // Leader must exist, reside at HQ, have rank 4, and satisfy track art floor
          expect(org.leaderId, `seed=${seed} org ${org.id} leaderId`).toBeTruthy();
          const leader = world.characters[org.leaderId!];
          expect(leader, `seed=${seed} org ${org.id} leader ${org.leaderId}`).toBeDefined();
          expect(leader!.orgId).toBe(org.id);
          expect(leader!.track).toBe(org.track);
          expect(leader!.rank).toBe(4);
          expect(leader!.locationId).toBe(org.hqLocationId);
          if (org.track === "sect") expect(leader!.arts.combat).toBeGreaterThanOrEqual(3);
          if (org.track === "merchant") expect(leader!.arts.commerce).toBeGreaterThanOrEqual(3);
          if (org.track === "court") expect(leader!.arts.tactics).toBeGreaterThanOrEqual(2);
          if (org.track === "outlaw") {
            expect(
              leader!.arts.stealth >= 2 || leader!.arts.combat >= 3
            ).toBe(true);
          }

          // Symmetric diplomacy & no Court-Outlaw starting alliances
          for (const allyId of org.allies) {
            const ally = world.organizations[allyId]!;
            expect(ally.allies).toContain(org.id);
            const isCourtOutlaw =
              (org.track === "court" && ally.track === "outlaw") ||
              (org.track === "outlaw" && ally.track === "court");
            expect(isCourtOutlaw).toBe(false);
          }
          for (const enemyId of org.atWarWith) {
            const enemy = world.organizations[enemyId]!;
            expect(enemy.atWarWith).toContain(org.id);
          }
          for (const [otherId, rel] of Object.entries(org.relations)) {
            expect(world.organizations[otherId]!.relations[org.id]).toBe(rel);
          }
        }

        // 2. Displaced former Rank-4 characters must be demoted to Rank <= 3
        for (const ch of chars) {
          if (ch.rank === 4) {
            const chOrg = ch.orgId ? world.organizations[ch.orgId] : undefined;
            expect(chOrg?.leaderId, `seed=${seed} non-leader ${ch.id} retained rank 4`).toBe(ch.id);
          }
        }

        // 3. Every owned location has a valid ruler from that org
        for (const loc of locs) {
          if (loc.ownerOrgId) {
            expect(loc.rulerCharId).toBeTruthy();
            expect(world.characters[loc.rulerCharId!]?.orgId).toBe(loc.ownerOrgId);
          }
        }

        // 4. Player has >= 1 initial memory bond & 0 canonical params.detail strings leak
        const playerEdges = world.memoryGraph.filter(
          (e) => e.fromCharId === world.playerCharId || e.toCharId === world.playerCharId
        );
        expect(playerEdges.length, `seed=${seed} player must have >= 1 memory bond`).toBeGreaterThanOrEqual(
          1
        );
        for (const edge of world.memoryGraph) {
          expect(edge.params?.detail, `seed=${seed} leaked canonical detail`).toBeUndefined();
          expect(edge.fromCharId).not.toBe(edge.toCharId);
        }
      }
    },
    30_000
  );

  it("evaluates expanded TriggerExpr & EffectStmt ops, guards 0-option choices, and protects against non-lethal event KO", () => {
    const world = createWorldFromPack(baseBundle, {
      scenarioId: "epic_crack",
      seed: 424242,
      locale: "zh-CN",
    });
    const player = world.characters[world.playerCharId]!;
    player.health = 10;
    player.wealth = 120;

    const rivalCourtOrg = Object.values(world.organizations).find(
      (o) => o.track === "court" && o.id !== player.orgId
    )!;

    const testEvent: EventScript = {
      id: "evt_phase5_vm_suite",
      title: "试炼事件",
      category: "governance",
      once: true,
      trigger: {
        op: "all",
        clauses: [
          {
            op: "char_metric_cmp",
            target: "player",
            metric: "wealth",
            cmp: "lt",
            value: 500,
          },
          {
            op: "location_metric_cmp",
            target: "player_location",
            metric: "order",
            cmp: "gte",
            value: 10,
          },
        ],
      },
      scopes: {
        otherCourt: {
          target: "org",
          filter: {
            op: "all",
            clauses: [
              { op: "org_track_is", track: "court" },
              { op: "not_same_entity", rightRef: "player_org" },
            ],
          },
          sortBy: "treasury",
          sortOrder: "desc",
          limit: 1,
        },
      },
      steps: [
        // 1. Zero-option choice must be skipped without soft-locking pendingEvent
        {
          op: "choice",
          prompt: "不可达分支",
          options: [
            {
              id: "opt_too_expensive",
              textKey: "impossible",
              text: "需万金",
              condition: {
                op: "char_metric_cmp",
                target: "player",
                metric: "wealth",
                cmp: "gte",
                value: 99999,
              },
              effects: [{ op: "set_flag", flag: "should_not_run", value: true }],
            },
          ],
        },
        // 2. Non-lethal modify_health clamps living character at >= 1 HP
        {
          op: "modify_health",
          target: "player",
          delta: -50,
        },
        // 3. Org relation & resource mutations + real concurrent title grant
        {
          op: "modify_org_relation",
          orgARef: "player_org",
          orgBRef: "$otherCourt",
          delta: 18,
        },
        {
          op: "modify_org_resource",
          orgRef: "$otherCourt",
          treasuryDelta: 400,
          granaryDelta: 250,
        },
        {
          op: "grant_concurrent_title",
          target: "player",
          orgRef: "$otherCourt",
          ruleId: "rule_gongfeng_keqing",
          bypassCost: true,
        },
      ],
    };

    const validation = validateEventScript(testEvent);
    expect(validation.ok, JSON.stringify(validation.errors)).toBe(true);

    world.events = [testEvent];
    const matches = evaluateEligibleEvents(world);
    expect(matches.length).toBe(1);
    expect(matches[0]!.scopeBindings.otherCourt).not.toBe(player.orgId);

    const targetOrgId = matches[0]!.scopeBindings.otherCourt!;
    const prevTreasury = world.organizations[targetOrgId]!.treasury;
    const prevRel = world.organizations[player.orgId!]!.relations[targetOrgId] ?? 0;

    const res = startEvent(world, testEvent, matches[0]!.scopeBindings);
    expect(res.status).toBe("completed");
    expect(world.pendingEvent).toBeNull();
    expect(world.flags.should_not_run).toBeUndefined();

    // Non-lethal floor preserved player alive at 1 HP
    expect(player.alive).toBe(true);
    expect(player.health).toBe(1);

    // Symmetric org relation (+18 from modify_org_relation, +10 from grant_concurrent_title) & treasury updated
    expect(world.organizations[player.orgId!]!.relations[targetOrgId]).toBe(
      Math.min(100, prevRel + 28)
    );
    expect(world.organizations[targetOrgId]!.relations[player.orgId!]).toBe(
      Math.min(100, prevRel + 28)
    );
    expect(world.organizations[targetOrgId]!.treasury).toBe(prevTreasury + 400);

    // Real ConcurrentTitle granted
    expect(player.concurrentTitles.some((ct) => ct.orgId === targetOrgId)).toBe(true);

    // Verify org_relation_cmp & org_at_war triggers
    world.organizations[rivalCourtOrg.id]!.atWarWith.push(player.orgId!);
    expect(
      evaluateTrigger(
        world,
        { op: "org_at_war", orgRef: "player_org", targetOrgRef: rivalCourtOrg.id },
        { actorId: player.id, orgId: player.orgId, bindings: {} }
      )
    ).toBe(true);
    expect(
      evaluateTrigger(
        world,
        {
          op: "org_relation_cmp",
          orgARef: "player_org",
          orgBRef: targetOrgId,
          cmp: "gte",
          value: prevRel + 18,
        },
        { actorId: player.id, orgId: player.orgId, bindings: {} }
      )
    ).toBe(true);

    // Explicit lethal: true triggers player death + Legacy Inheritance preparation
    const lethalEvt: EventScript = {
      id: "evt_phase5_lethal",
      title: "绝命劫",
      category: "jianghu",
      trigger: { op: "alive", target: "player" },
      steps: [{ op: "modify_health", target: "player", delta: -50, lethal: true }],
    };
    startEvent(world, lethalEvt, {});
    expect(player.alive).toBe(false);
    expect(player.health).toBe(0);
    expect(world.pendingInheritance).not.toBeNull();
    expect(world.pendingInheritance?.deceasedCharId).toBe(player.id);
  });

  it("prevents self-battles, routes event caravans over multi-hop roads, gates negative-wealth choices, and surfaces epilogue notices", () => {
    const world = createWorldFromPack(baseBundle, {
      scenarioId: "epic_crack",
      seed: 20261215,
      locale: "zh-CN",
    });
    const player = world.characters[world.playerCharId]!;

    // 1. Negative-wealth choice gating on evt_gov_merchant_donate_office
    const donateEvt = world.events.find((e) => e.id === "evt_gov_merchant_donate_office")!;
    player.track = "merchant";
    player.arts.commerce = 3;
    player.arts.rhetoric = 1;
    player.wealth = 100; // Below 600 full donation & below 250 bargain threshold
    const donateScopes = evaluateEligibleEvents(
      Object.assign(world, { events: [donateEvt], rngState: 1 })
    );
    // Force start with resolved scopes
    const resolvedDonate = createWorldFromPack(baseBundle, { seed: 77, locale: "zh-CN" });
    const dPlayer = resolvedDonate.characters[resolvedDonate.playerCharId]!;
    dPlayer.track = "merchant";
    dPlayer.arts.commerce = 3;
    dPlayer.arts.rhetoric = 1;
    dPlayer.wealth = 100;
    const dEvt = resolvedDonate.events.find((e) => e.id === "evt_gov_merchant_donate_office")!;
    // Find valid bindings by temporarily giving wealth, then resetting to 100 before startEvent
    dPlayer.wealth = 1000;
    resolvedDonate.events = [dEvt];
    let bindings: Record<string, string> = {};
    for (let s = 1; s < 50; s++) {
      resolvedDonate.rngState = s;
      const m = evaluateEligibleEvents(resolvedDonate);
      if (m.length > 0) {
        bindings = m[0]!.scopeBindings;
        break;
      }
    }
    expect(Object.keys(bindings).length).toBeGreaterThan(0);
    expect(donateScopes).toBeDefined();
    dPlayer.wealth = 100;
    const choiceRes = startEvent(resolvedDonate, dEvt, bindings);
    expect(choiceRes.status).toBe("paused_choice");
    // Only the unconditional decline option is visible when broke!
    expect(resolvedDonate.pendingEvent!.choices.map((c) => c.id)).toEqual(["opt_refuse_donation"]);

    // Now with 800 wealth, accepting full donation grants real ConcurrentTitle!
    dPlayer.wealth = 800;
    resolvedDonate.pendingEvent = null;
    resolvedDonate.firedEvents = {};
    startEvent(resolvedDonate, dEvt, bindings);
    expect(resolvedDonate.pendingEvent!.choices[0]!.id).toBe("opt_pay_full_donation");
    submitChoice(resolvedDonate, 0);
    expect(dPlayer.wealth).toBe(200);
    expect(
      dPlayer.concurrentTitles.some((ct) => ct.orgId === bindings.courtOrg)
    ).toBe(true);

    // 2. Multi-hop caravan spawn & non-player ownership on evt_gov_caravan_venture
    const caravanWorld = createWorldFromPack(baseBundle, { seed: 88, locale: "zh-CN" });
    const cPlayer = caravanWorld.characters[caravanWorld.playerCharId]!;
    cPlayer.locationId = "loc_shuofang_city"; // Far north-west
    cPlayer.arts.commerce = 3;
    const caravanEvt = caravanWorld.events.find((e) => e.id === "evt_gov_caravan_venture")!;
    caravanWorld.events = [caravanEvt];
    let caravanBindings: Record<string, string> = {};
    for (let s = 1; s < 50; s++) {
      caravanWorld.rngState = s;
      const m = evaluateEligibleEvents(caravanWorld);
      if (m.length > 0) {
        caravanBindings = m[0]!.scopeBindings;
        break;
      }
    }
    expect(caravanBindings.tradeDest).not.toBe(cPlayer.locationId);
    const beforeSquadIds = new Set(Object.keys(caravanWorld.squads));
    startEvent(caravanWorld, caravanEvt, caravanBindings);
    submitChoice(caravanWorld, 0); // opt_dispatch_caravan
    const spawnedId = Object.keys(caravanWorld.squads).find((id) => !beforeSquadIds.has(id))!;
    const spawned = caravanWorld.squads[spawnedId]!;
    expect(spawned.ownerCharId).not.toBe(caravanWorld.playerCharId);
    expect(spawned.path.length).toBeGreaterThan(2); // Multi-hop road path from Shuofang to prosperous hub!
    expect(spawned.cargo?.silver).toBeGreaterThan(0);

    // 3. Self-battle guard & continuation epilogue notice
    let capturedBattle: BattleSpec | null = null;
    const selfBattleEvt: EventScript = {
      id: "evt_self_battle_probe",
      title: "自战防护",
      category: "endgame",
      trigger: { op: "alive", target: "player" },
      steps: [
        {
          op: "start_battle",
          attackerOrgRef: "player_org",
          defenderOrgRef: "player_org",
          locationRef: "player_location",
          isSiege: false,
          onWin: [{ op: "dialogue", templateKey: "missing.tpl", text: "凯旋班师！" }],
        },
      ],
    };
    const bWorld = createWorldFromPack(baseBundle, { seed: 99, locale: "zh-CN" });
    bWorld.events = [selfBattleEvt];
    const bRes = startEvent(bWorld, selfBattleEvt, {}, {
      onStartBattle: (_st, spec) => {
        capturedBattle = spec;
      },
    });
    expect(bRes.status).toBe("suspended_hook");
    expect(capturedBattle).not.toBeNull();
    expect(capturedBattle!.defenderOrgId).not.toBe(capturedBattle!.attackerOrgId);

    const contRes = resumeContinuation(bWorld, bWorld.pendingContinuation!, "win");
    expect(contRes.status).toBe("completed");
    expect(bWorld.pendingEvent).toBeNull();
    expect(bWorld.recentNotices?.some((n) => n.text.includes("凯旋班师"))).toBe(true);
  });

  it("re-localizes active pendingEvent title, prompt, choices, and dialogue lines live across zh-CN -> en -> ja -> zh-CN", () => {
    const world = createWorldFromPack(baseBundle, {
      scenarioId: "epic_crack",
      seed: 12345,
      locale: "zh-CN",
    });
    const openingEvt = world.events.find((e) => e.id === "evt_epic_crack_opening")!;
    world.events = [openingEvt];
    const matches = evaluateEligibleEvents(world);
    expect(matches.length).toBe(1);

    startEvent(world, openingEvt, matches[0]!.scopeBindings);
    expect(world.pendingEvent).not.toBeNull();
    const cnTitle = world.pendingEvent!.title;
    const cnPrompt = world.pendingEvent!.promptText!;
    const cnChoice0 = world.pendingEvent!.choices[0]!.resolvedText;
    expect(/\p{Script=Han}/u.test(cnTitle)).toBe(true);

    // Switch live to English while pendingEvent modal is open!
    applyPackLocaleToWorldState(world, baseBundle, "en");
    expect(/\p{Script=Han}/u.test(world.pendingEvent!.title)).toBe(false);
    expect(/\p{Script=Han}/u.test(world.pendingEvent!.promptText!)).toBe(false);
    for (const c of world.pendingEvent!.choices) {
      expect(/\p{Script=Han}/u.test(c.resolvedText)).toBe(false);
    }
    for (const dl of world.pendingEvent!.dialogueLines) {
      expect(/\p{Script=Han}/u.test(dl.speakerName)).toBe(false);
      expect(/\p{Script=Han}/u.test(dl.text)).toBe(false);
    }

    // Switch live to Japanese, then back to zh-CN
    applyPackLocaleToWorldState(world, baseBundle, "ja");
    expect(world.pendingEvent!.title).not.toBe(cnTitle);

    applyPackLocaleToWorldState(world, baseBundle, "zh-CN");
    expect(world.pendingEvent!.title).toBe(cnTitle);
    expect(world.pendingEvent!.promptText).toBe(cnPrompt);
    expect(world.pendingEvent!.choices[0]!.resolvedText).toBe(cnChoice0);
  });
});
