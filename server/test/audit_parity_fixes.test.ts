import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_COMBAT_CONFIG,
  type DamageEffectDef,
  type MapSpawnPoint,
  type FloorSampler,
} from "../src/game/bsp.js";
import { parseBitstreamHeader } from "../src/net/bitstream.js";
import { encodeServerInfo21 } from "../src/game/pregame.js";
import { buildInitialSnapshotPlan } from "../src/game/snapshot.js";
import {
  KOTH_SCORE_INTERVAL_TICKS,
  KOTH_WIN_TICKS_PER_POINT,
  MATCH_STATE_ACTIVE,
  MATCH_STATE_GAME_OVER,
  WorldState,
  createDefaultGameVariant,
} from "../src/game/world.js";

function spawnDirectProjectile(
  world: WorldState,
  ownerIndex: number,
  projKey: string,
  origin: { x: number; y: number; z: number },
  vx: number,
): void {
  const def = DEFAULT_COMBAT_CONFIG.projectiles[projKey];
  assert.ok(def, `missing projectile def: ${projKey}`);
  world.activeProjectiles.push({
    id: world.allocateObjectIndex(),
    ownerIndex,
    def,
    position: { ...origin },
    velocity: { x: vx, y: 0, z: 0 },
    ageTicks: 0,
    fuseTicks: -1,
    stuckToPlayerIndex: null,
    stuckOffset: { x: 0, y: 0, z: 0 },
    bounced: false,
    dead: false,
  });
}

describe("Audit Parity Fixes: Combat Direct-Hit, Headshots, Overshield & Multipliers", () => {
  it("Shotgun, Plasma Rifle, and Plasma Pistol direct hits deal upperMin..upperMax damage", () => {
    const cases: Array<{ key: string; min: number; max: number }> = [
      { key: "weapons\\shotgun\\pellet", min: 18, max: 25 },
      { key: "weapons\\plasma rifle\\bolt", min: 12, max: 14 },
      { key: "weapons\\plasma pistol\\bolt", min: 16, max: 20 },
    ];

    for (const c of cases) {
      let minSeen = Infinity;
      let maxSeen = -Infinity;
      for (let i = 0; i < 40; i++) {
        const world = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
        const shooter = world.spawnPlayer(0, "Shooter", 0);
        const victim = world.spawnPlayer(1, "Victim", 1);
        shooter.position = { x: 0, y: 0, z: 0 };
        victim.position = { x: 3, y: 0, z: 0 };
        victim.floorZ = 0;
        victim.shieldVitality = 1.0; // 75.0 shield points
        victim.bodyVitality = 1.0;

        // Aim at chest height (body material: 1.0x multiplier)
        spawnDirectProjectile(world, 0, c.key, { x: 2.0, y: 0, z: 0.35 }, 2.0);
        world.stepProjectiles();

        const dealt = (1.0 - victim.shieldVitality) * 75.0;
        assert.ok(
          dealt >= c.min - 1e-3 && dealt <= c.max + 1e-3,
          `${c.key} dealt ${dealt}, expected [${c.min}, ${c.max}]`,
        );
        if (dealt < minSeen) minSeen = dealt;
        if (dealt > maxSeen) maxSeen = dealt;
      }
      assert.ok(minSeen >= c.min - 1e-3 && maxSeen <= c.max + 1e-3);
    }
  });

  it("Sniper headshot does NOT one-shot 3.0 Overshield, but instant-kills normal/unshielded targets", () => {
    // 1. 3.0 Overshield (225 shield pts): Sniper deals 101.0 to shields first -> survives!
    const wOs = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
    wOs.spawnPlayer(0, "Sniper", 0).position = { x: 0, y: 0, z: 0 };
    const osVictim = wOs.spawnPlayer(1, "OSVictim", 1);
    osVictim.position = { x: 5, y: 0, z: 0 };
    osVictim.floorZ = 0;
    osVictim.shieldVitality = 3.0;
    osVictim.bodyVitality = 1.0;

    // Head height = z1 = 0.7 - 0.2 = 0.5 -> hit at z = 0.62
    spawnDirectProjectile(wOs, 0, "weapons\\sniper rifle\\sniper bullet", { x: 4.0, y: 0, z: 0.62 }, 5.0);
    wOs.stepProjectiles();

    assert.equal(osVictim.dead, false, "Sniper headshot must not bypass 3.0 Overshield");
    assert.equal(osVictim.bodyVitality, 1.0, "Body vitality untouched while Overshield absorbs 101 dmg");
    const expectedShield = 3.0 - 101.0 / 75.0;
    assert.ok(
      Math.abs(osVictim.shieldVitality - expectedShield) < 1e-3,
      `expected remaining Overshield ~${expectedShield.toFixed(4)}, got ${osVictim.shieldVitality.toFixed(4)}`,
    );

    // 2. Normal 1.0 shield (75 pts): 101.0 depletes shields + 26 overflow -> headshot instant-kills
    const wNorm = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
    wNorm.spawnPlayer(0, "Sniper", 0).position = { x: 0, y: 0, z: 0 };
    const normVictim = wNorm.spawnPlayer(1, "NormVictim", 1);
    normVictim.position = { x: 5, y: 0, z: 0 };
    normVictim.floorZ = 0;
    normVictim.shieldVitality = 1.0;
    normVictim.bodyVitality = 1.0;

    spawnDirectProjectile(wNorm, 0, "weapons\\sniper rifle\\sniper bullet", { x: 4.0, y: 0, z: 0.62 }, 5.0);
    wNorm.stepProjectiles();
    assert.equal(normVictim.dead, true, "Sniper headshot instant-kills normal-shielded target");

    // 3. Unshielded (0.0 shield): instant-kills
    const wUn = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
    wUn.spawnPlayer(0, "Sniper", 0).position = { x: 0, y: 0, z: 0 };
    const unVictim = wUn.spawnPlayer(1, "UnVictim", 1);
    unVictim.position = { x: 5, y: 0, z: 0 };
    unVictim.floorZ = 0;
    unVictim.shieldVitality = 0.0;
    unVictim.bodyVitality = 1.0;

    spawnDirectProjectile(wUn, 0, "weapons\\sniper rifle\\sniper bullet", { x: 4.0, y: 0, z: 0.62 }, 5.0);
    wUn.stepProjectiles();
    assert.equal(unVictim.dead, true, "Sniper headshot instant-kills unshielded target");
  });

  it("Plasma Rifle applies 2x MP body damage on headshots (jpt!+0x1c8 & 0x0800)", () => {
    const world = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
    world.spawnPlayer(0, "Shooter", 0).position = { x: 0, y: 0, z: 0 };
    const victim = world.spawnPlayer(1, "Victim", 1);
    victim.position = { x: 3, y: 0, z: 0 };
    victim.floorZ = 0;
    victim.shieldVitality = 0.0;
    victim.bodyVitality = 1.0;

    // Head hit at z = 0.62 -> base 12..14 * 2 = 24..28 body dmg
    spawnDirectProjectile(world, 0, "weapons\\plasma rifle\\bolt", { x: 2.0, y: 0, z: 0.62 }, 2.0);
    world.stepProjectiles();

    const bodyDmg = (1.0 - victim.bodyVitality) * 75.0;
    assert.equal(victim.dead, false, "PR headshot is 2x body damage, not instant-kill");
    assert.ok(
      bodyDmg >= 24.0 - 1e-3 && bodyDmg <= 28.0 + 1e-3,
      `expected PR headshot body damage in [24, 28], got ${bodyDmg}`,
    );
  });

  it("Leg shots (lower third of capsule) apply coll+0x234 0.8x body multiplier", () => {
    const world = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
    world.spawnPlayer(0, "Shooter", 0).position = { x: 0, y: 0, z: 0 };
    const victim = world.spawnPlayer(1, "Victim", 1);
    victim.position = { x: 3, y: 0, z: 0 };
    victim.floorZ = 0;
    victim.shieldVitality = 0.0;
    victim.bodyVitality = 1.0;

    // Standing height = 0.7 -> lower third is z < 0.2333; shoot at z = 0.15 with Pistol (25.0 dmg)
    spawnDirectProjectile(world, 0, "weapons\\pistol\\bullet", { x: 2.0, y: 0, z: 0.15 }, 2.0);
    world.stepProjectiles();

    const bodyDmg = (1.0 - victim.bodyVitality) * 75.0;
    assert.ok(
      Math.abs(bodyDmg - 20.0) < 1e-2,
      `expected 25.0 * 0.8 = 20.0 body damage on leg shot, got ${bodyDmg}`,
    );
  });
});

describe("Audit Parity Fixes: Team Score Limits & KOTH Win Target", () => {
  it("Team Slayer increments teamScores on kills and ends match at scoreToWin", () => {
    const world = new WorldState(null, {
      gametype: "slayer",
      teamPlay: true,
      gameVariant: { teams: true, scoreToWin: 2 },
    });
    const red = world.spawnPlayer(0, "Red", 0);
    const blue = world.spawnPlayer(1, "Blue", 1);

    // Kill 1
    world.applyDamage(blue, 999, { attackerIndex: red.playerIndex, instantKill: true });
    world.stepMatchLifecycle();
    assert.equal(world.teamScores[0], 1);
    assert.equal(world.matchState, MATCH_STATE_ACTIVE);

    // Respawn blue and Kill 2
    world.respawnPlayer(blue);
    world.applyDamage(blue, 999, { attackerIndex: red.playerIndex, instantKill: true });
    world.stepMatchLifecycle();
    assert.equal(world.teamScores[0], 2);
    assert.equal(world.matchState, MATCH_STATE_GAME_OVER);
  });

  it("KOTH requires scoreToWin * 1800 ticks (not 300 ticks) and increments teamScores in Team KOTH", () => {
    const koth = new WorldState(null, {
      gametype: "koth",
      teamPlay: true,
      equipment: {
        spawns: [],
        maxFragGrenades: 4,
        maxPlasmaGrenades: 4,
        gametypeFlags: [{ index: 0, x: 0, y: 0, z: 0, facing: 0, type: 2, channel: 0 }],
      },
      gameVariant: { teams: true, scoreToWin: 1, timeLimit: 0 },
    });
    const p = koth.spawnPlayer(0, "King", 0);
    p.position = { x: 0, y: 0, z: 0 };

    // After 300 ticks (2 * 150): score = 2, teamScores[0] = 2, but match MUST still be active
    for (let t = 0; t < 2 * KOTH_SCORE_INTERVAL_TICKS; t++) {
      koth.tick();
    }
    assert.equal(p.score, 2);
    assert.equal(koth.teamScores[0], 2);
    assert.equal(koth.matchState, MATCH_STATE_ACTIVE, "KOTH must not end at 300 ticks");

    // Advance remaining ticks to 1 * 1800 -> match ends
    for (let t = 2 * KOTH_SCORE_INTERVAL_TICKS; t < KOTH_WIN_TICKS_PER_POINT; t++) {
      koth.tick();
    }
    assert.equal(koth.koth.teamControlTicks[0], KOTH_WIN_TICKS_PER_POINT);
    assert.equal(koth.matchState, MATCH_STATE_GAME_OVER, "KOTH must end at scoreToWin * 1800 ticks");
  });
});

describe("Audit Parity Fixes: Isolated Medium Wins", () => {
  it("Uncrouch headroom still blocks standing on the final 1/6 -> 0 tick", () => {
    // Minimal FloorSampler stub whose hasStandingHeadroom always returns false (low ceiling)
    const lowCeilingSampler = {
      resolvePillCollisionSwept: (pos: { x: number; y: number; z: number }) => ({
        x: pos.x,
        y: pos.y,
        z: pos.z,
        outVx: 0,
        outVy: 0,
        outVz: 0,
        hits: [{ nx: 0, ny: 0, nz: 1, t: 0, surfaceFlags: 0 }],
      }),
      sampleFloor: () => ({ z: 0, nx: 0, ny: 0, nz: 1, walkable: true }),
      sampleFloorZ: () => 0,
      hasStandingHeadroom: () => false,
      raycastWorld: () => null,
    } as unknown as FloorSampler;

    const world = new WorldState(lowCeilingSampler);
    const p = world.spawnPlayer(0, "Croucher", 0);
    // Set player to the final uncrouch tick: startCrouchScale = 1/6
    const oneSixth = world.physics.crouchTransitionPerTick;
    p.crouchScale = oneSixth;
    p.controlFlags = 0; // crouch released

    world.stepPlayer(0);

    assert.equal(p.crouchBlocked, true, "Final 1/6 -> 0 uncrouch tick must enforce hasStandingHeadroom");
    assert.equal(p.crouchScale, oneSixth, "crouchScale must revert to startCrouchScale when blocked");
  });

  it("Friendly fire mode 3 checks flagsHi & 0x20 (not flags & 0x20)", () => {
    const world = new WorldState(null, {
      teamPlay: true,
      gameVariant: { teams: true, friendlyFire: 3 },
    });
    const a = world.spawnPlayer(0, "A", 0);
    const b = world.spawnPlayer(1, "B", 0);

    const wrongFlagDmg: DamageEffectDef = {
      ...DEFAULT_COMBAT_CONFIG.damageEffects["weapons\\pistol\\bullet"],
      flags: 0x20, // legacy wrong field
      flagsHi: 0x00,
      isExplosive: false,
    };
    world.applyDamage(b, 50, { attackerIndex: a.playerIndex, damageEffect: wrongFlagDmg, cause: "bullet" });
    assert.equal(b.shieldVitality, 1.0, "flags & 0x20 without flagsHi & 0x20 must be blocked in FF mode 3");

    const rightFlagDmg: DamageEffectDef = {
      ...wrongFlagDmg,
      flags: 0x00,
      flagsHi: 0x20,
      isExplosive: true,
    };
    world.applyDamage(b, 50, { attackerIndex: a.playerIndex, damageEffect: rightFlagDmg, cause: "bullet" });
    assert.ok(b.shieldVitality < 1.0, "flagsHi & 0x20 must deal damage in FF mode 3");
  });

  it("Team spawns filter by gametype (type0..type3) and teamIndex with fallback", () => {
    const spawns: MapSpawnPoint[] = [
      { x: 10, y: 0, z: 0, facing: 0, teamIndex: 0, bspIndex: 0, type0: 1, type1: 0, type2: 0, type3: 0 }, // CTF Red
      { x: 20, y: 0, z: 0, facing: 0, teamIndex: 1, bspIndex: 0, type0: 1, type1: 0, type2: 0, type3: 0 }, // CTF Blue
      { x: 30, y: 0, z: 0, facing: 0, teamIndex: 0, bspIndex: 0, type0: 14, type1: 0, type2: 0, type3: 0 }, // Slayer Red
      { x: 40, y: 0, z: 0, facing: 0, teamIndex: 1, bspIndex: 0, type0: 14, type1: 0, type2: 0, type3: 0 }, // Slayer Blue
    ];

    const ctf = new WorldState(null, { gametype: "ctf", teamPlay: true, spawnPoints: spawns });
    assert.equal(ctf.selectWeightedSpawnPoint(0, 0).x, 10, "CTF Red should select CTF Red spawn");
    assert.equal(ctf.selectWeightedSpawnPoint(1, 1).x, 20, "CTF Blue should select CTF Blue spawn");

    const tslayer = new WorldState(null, { gametype: "slayer", teamPlay: true, spawnPoints: spawns });
    assert.equal(tslayer.selectWeightedSpawnPoint(0, 0).x, 30, "Team Slayer Red should select Slayer Red spawn");
    assert.equal(tslayer.selectWeightedSpawnPoint(1, 1).x, 40, "Team Slayer Blue should select Slayer Blue spawn");
  });

  it("encodeServerInfo21 populates active gameVariant and buildInitialSnapshotPlan dispatches 0x10..0x14", () => {
    const ctfVariant = createDefaultGameVariant("ctf", true);
    const p21 = encodeServerInfo21({
      serverName: "CTF Server",
      mapName: "bloodgulch",
      variantName: "CTF",
      gameVariant: ctfVariant,
      serverState: 0,
      maxPlayers: 16,
      players: [],
    });
    const h21 = parseBitstreamHeader(p21);
    assert.ok(h21);
    assert.equal(h21.reader.readUtf16LePrefixed(7), "CTF Server");
    assert.equal(h21.reader.readUint32(), 0);
    assert.equal(h21.reader.readAsciiPrefixed(8), "bloodgulch");
    assert.equal(h21.reader.readUtf16LePrefixed(5), "CTF");
    assert.equal(h21.reader.readUint32(), 1, "game_engine_index must be 1 for CTF");
    assert.equal(h21.reader.readBoolean(), true, "teams must be true for CTF");

    const modeExpected: Array<{ mode: "slayer" | "ctf" | "oddball" | "koth" | "race"; msgId: number }> = [
      { mode: "slayer", msgId: 0x10 },
      { mode: "ctf", msgId: 0x11 },
      { mode: "oddball", msgId: 0x12 },
      { mode: "koth", msgId: 0x13 },
      { mode: "race", msgId: 0x14 },
    ];
    for (const { mode, msgId } of modeExpected) {
      const w = new WorldState(null, { gametype: mode });
      const plan = buildInitialSnapshotPlan(w, 0, "Joiner", 0, "MOTD");
      assert.ok(
        plan.unicastPackets.some((pkt) => pkt.msgId === msgId),
        `expected initial snapshot for ${mode} to include scoreboard 0x${msgId.toString(16)}`,
      );
    }
  });
});
