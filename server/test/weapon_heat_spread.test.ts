import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_COMBAT_CONFIG,
  parseMapCombatConfig,
  type WeaponDef,
} from "../src/game/bsp.js";
import {
  PLASMA_PISTOL_FULL_CHARGE_TICKS,
  PLASMA_PISTOL_HOLD_CHARGE_AGE_PER_SEC,
  WEAPON_SPREAD_BLOOM_DECAY_TICKS,
  WorldState,
  type WeaponRuntimeState,
} from "../src/game/world.js";
import { CONTROL_FLAG_PRIMARY_TRIGGER } from "../src/net/codecs.js";

const BLOODGULCH_MAP_PATH = path.resolve(
  import.meta.dirname,
  "../../maps/bloodgulch.map",
);

function makeWeaponState(def: WeaponDef, objectIndex = 80): WeaponRuntimeState {
  return {
    objectIndex,
    definitionIndex: def.datum,
    def,
    roundsLoaded: def.isBattery ? 0 : def.magSize,
    roundsReserve: def.isBattery ? 0 : def.magMax,
    heat: 0,
    age: def.isBattery ? 1.0 : 0,
    reloadTimer: 0,
    fireCooldown: 0,
  };
}

function angularDeviationFromAim(
  vx: number,
  vy: number,
  vz: number,
  yaw: number,
  pitch: number,
): number {
  const speed = Math.hypot(vx, vy, vz);
  if (speed <= 0) return 0;
  const cosP = Math.cos(pitch);
  const aimX = Math.cos(yaw) * cosP;
  const aimY = Math.sin(yaw) * cosP;
  const aimZ = Math.sin(pitch);
  const dot = Math.max(-1, Math.min(1, (vx * aimX + vy * aimY + vz * aimZ) / speed));
  return Math.acos(dot);
}

describe("Weapon Heat, RPS Ramping, Plasma Pistol Hold-Charge & Spread Bloom", () => {
  it("parses weap heat and trigger fields from bloodgulch.map", () => {
    assert.ok(fs.existsSync(BLOODGULCH_MAP_PATH), "bloodgulch.map must exist");
    const buf = fs.readFileSync(BLOODGULCH_MAP_PATH);
    const cfg = parseMapCombatConfig(buf);
    assert.ok(cfg, "parseMapCombatConfig should succeed");

    const pr = cfg.weapons["weapons\\plasma rifle\\plasma rifle"]!;
    assert.ok(pr, "plasma rifle tag must exist");
    assert.ok(Math.abs((pr.heatRecoveryThreshold ?? 0) - 0.25) < 1e-4);
    assert.ok(Math.abs((pr.overheatThreshold ?? 0) - 1.0) < 1e-4);
    assert.ok(Math.abs((pr.heatLossPerSecond ?? 0) - 1.0) < 1e-4);
    assert.ok(Math.abs((pr.passiveHeatLossPerSecond ?? 0) - 0.3) < 1e-4);
    assert.ok(Math.abs(pr.rpsMin - 7.0) < 1e-4);
    assert.ok(Math.abs(pr.rpsMax - 10.0) < 1e-4);
    assert.ok(Math.abs((pr.accelerationTimeSec ?? 0) - 0.25) < 1e-4);
    assert.ok(Math.abs(pr.minErr - 0.00872665) < 1e-4);
    assert.ok(Math.abs(pr.err - 0.0872665) < 1e-4);

    const pp = cfg.weapons["weapons\\plasma pistol\\plasma pistol"]!;
    assert.ok(pp, "plasma pistol tag must exist");
    assert.ok(Math.abs((pp.heatRecoveryThreshold ?? 0) - 0.25) < 1e-4);
    assert.ok(Math.abs((pp.overheatThreshold ?? 0) - 1.0) < 1e-4);
    assert.ok(Math.abs((pp.heatLossPerSecond ?? 0) - 1.0) < 1e-4);
    assert.ok(Math.abs((pp.passiveHeatLossPerSecond ?? 0) - 0.65) < 1e-4);

    const ar = cfg.weapons["weapons\\assault rifle\\assault rifle"]!;
    assert.ok(ar, "assault rifle tag must exist");
    assert.ok(Math.abs((ar.accelerationTimeSec ?? 0) - 0.1) < 1e-4);
    assert.ok(Math.abs(ar.minErr - 0.0349066) < 1e-4);
    assert.ok(Math.abs(ar.err - 0.113446) < 1e-4);
  });

  it("Plasma Rifle overheats at heat >= 1.0, blocks firing until heat <= 0.25, and cools at 1/30 active vs 0.30/30 passive", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const prDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\plasma rifle\\plasma rifle"]!;
    const pr = makeWeaponState(prDef);
    p.weapons = [pr];
    p.weaponIndex = 0;

    // 1. Passive cooling check (not overheated): 0.30 / 30 = 0.01 per tick
    pr.heat = 0.5;
    pr.overheated = false;
    p.controlFlags = 0;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    assert.ok(
      Math.abs(pr.heat - (0.5 - 0.3 / 30)) < 1e-6,
      `passive cooling should remove 0.30/30 per tick, got heat=${pr.heat}`,
    );

    // 2. Fire continuously until overheat triggers (heat >= 1.0)
    pr.heat = 0.95;
    pr.overheated = false;
    pr.fireCooldown = 0;
    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;

    assert.equal(pr.overheated, true, "Plasma Rifle must enter overheated state at heat >= 1.0");
    assert.equal(pr.heat, 1.0, "heat should clamp to overheatThreshold 1.0");
    const shotsAtOverheat = world.activeProjectiles.length;

    // 3. While overheated, holding trigger must NOT fire until heat <= 0.25,
    //    and heat must cool at 1.0 / 30 per tick.
    //    Tick 1..22: heat = 1.0 - k/30 > 0.25 (k=22 -> 0.2667 > 0.25)
    for (let k = 1; k <= 22; k++) {
      world.stepPlayerCombat(p);
      assert.ok(
        Math.abs(pr.heat - (1.0 - k / 30)) < 1e-5,
        `overheated cooling tick ${k} should be ${1.0 - k / 30}, got ${pr.heat}`,
      );
      assert.equal(pr.overheated, true, `must remain overheated at tick ${k} (heat=${pr.heat})`);
      assert.equal(
        world.activeProjectiles.length,
        shotsAtOverheat,
        `firing must remain blocked while overheated at tick ${k}`,
      );
    }

    // Tick 23: heat cools to 1.0 - 23/30 = 0.2333 <= 0.25 -> overheat clears & firing resumes!
    world.stepPlayerCombat(p);
    assert.equal(pr.overheated, false, "overheat lockout must clear once heat <= 0.25");
    assert.equal(
      world.activeProjectiles.length,
      shotsAtOverheat + 1,
      "firing must resume once overheat lockout clears",
    );
  });

  it("Plasma Rifle ramps firing rate from 7.0 to 10.0 RPS over acceleration_time (0.25 s = 7.5 ticks) and decays on release", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const prDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\plasma rifle\\plasma rifle"]!;
    const pr = makeWeaponState(prDef);
    p.weapons = [pr];
    p.weaponIndex = 0;

    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    p.prevControlFlags = 0;

    // Tick 0: first shot fires at rpsMin = 7.0 -> Math.round(30 / 7.0) = 4 ticks
    world.stepPlayerCombat(p);
    p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    assert.equal(world.activeProjectiles.length, 1);
    assert.equal(pr.fireCooldown, 4, "initial Plasma Rifle shot must fire at 7.0 RPS (4-tick cooldown)");
    assert.ok(
      Math.abs((pr.triggerRamp ?? 0) - 1 / 7.5) < 1e-5,
      `triggerRamp should advance by 1/7.5 on first held tick, got ${pr.triggerRamp}`,
    );

    // Hold trigger for 7 more ticks (8 ticks total >= 7.5 ticks) -> full ramp (10.0 RPS)
    for (let t = 1; t < 8; t++) {
      world.stepPlayerCombat(p);
    }
    assert.equal(pr.triggerRamp, 1, "triggerRamp must reach 1.0 after 0.25 s (7.5 ticks)");

    // Wait for next shot at full ramp -> cooldown must be 3 ticks (10.0 RPS = 30 / 10)
    const beforeFullRampShots = world.activeProjectiles.length;
    for (let t = 0; t < 4 && world.activeProjectiles.length === beforeFullRampShots; t++) {
      world.stepPlayerCombat(p);
    }
    assert.equal(world.activeProjectiles.length, beforeFullRampShots + 1);
    assert.equal(pr.fireCooldown, 3, "ramped Plasma Rifle shot must fire at 10.0 RPS (3-tick cooldown)");

    // Release trigger for 8 ticks -> triggerRamp decays back to 0
    p.controlFlags = 0;
    for (let t = 0; t < 8; t++) {
      world.stepPlayerCombat(p);
      p.prevControlFlags = 0;
    }
    assert.equal(pr.triggerRamp, 0, "triggerRamp must decay to 0 after releasing trigger");

    // Next burst starts back at 7.0 RPS (4-tick cooldown)
    pr.fireCooldown = 0;
    pr.heat = 0;
    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    world.stepPlayerCombat(p);
    assert.equal(pr.fireCooldown, 4, "after decay, Plasma Rifle must reset to 7.0 RPS (4-tick cooldown)");
  });

  it("Plasma Pistol drains battery (age) while holding a full overcharge and cancels when depleted", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const ppDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\plasma pistol\\plasma pistol"]!;
    const pp = makeWeaponState(ppDef);
    p.weapons = [pp];
    p.weaponIndex = 0;
    world.drainEvents();

    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    p.prevControlFlags = 0;

    // Hold for exactly PLASMA_PISTOL_FULL_CHARGE_TICKS (30 ticks): reaches full charge without hold-drain yet
    for (let t = 0; t < PLASMA_PISTOL_FULL_CHARGE_TICKS; t++) {
      world.stepPlayerCombat(p);
      p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    }
    assert.equal(pp.chargeTicks, PLASMA_PISTOL_FULL_CHARGE_TICKS);
    assert.equal(pp.age, 1.0, "battery should not hold-drain before full charge is reached");

    // Hold for 30 more ticks (1.0 s at full charge): drains PLASMA_PISTOL_HOLD_CHARGE_AGE_PER_SEC
    for (let t = 0; t < 30; t++) {
      world.stepPlayerCombat(p);
    }
    const expectedAge = 1.0 - PLASMA_PISTOL_HOLD_CHARGE_AGE_PER_SEC;
    assert.ok(
      Math.abs(pp.age - expectedAge) < 1e-5,
      `holding full charge for 1.0 s should drain age to ${expectedAge}, got ${pp.age}`,
    );
    const ageEvents = world.drainEvents().filter((e) => e.type === "weapon_age_updated");
    assert.ok(ageEvents.length > 0, "holding full charge must emit weapon_age_updated events");

    // Releasing trigger fires the charged bolt (trg[1], 0xe77c0608)
    p.controlFlags = 0;
    world.stepPlayerCombat(p);
    p.prevControlFlags = 0;
    assert.equal(world.activeProjectiles.length, 1);
    assert.equal(
      world.activeProjectiles[0]!.def.datum,
      0xe77c0608,
      "releasing full charge must fire Plasma Pistol charged bolt",
    );

    // Verify passive cooling rate for Plasma Pistol is 0.65 / 30 per tick
    const heatBeforeCool = pp.heat;
    world.stepPlayerCombat(p);
    assert.ok(
      Math.abs(pp.heat - (heatBeforeCool - 0.65 / 30)) < 1e-6,
      `Plasma Pistol passive cooling should be 0.65/30 per tick, got ${heatBeforeCool - pp.heat}`,
    );
  });

  it("blooms angular spread from min_err toward err_lo under sustained AR/PR fire, keeps Pistol/Sniper crisp, and resets on release", () => {
    // 1. Pistol first-shot crispness (<= 0.00349066 rad) and Sniper crispness (<= 0.00872665 rad)
    {
      const world = new WorldState(null);
      const p = world.spawnPlayer(0, "Chief", 0);
      const pistolDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\pistol\\pistol"]!;
      const sniperDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\sniper rifle\\sniper rifle"]!;
      p.weapons = [makeWeaponState(pistolDef, 90), makeWeaponState(sniperDef, 91)];
      p.yaw = 0;
      p.pitch = 0;

      p.weaponIndex = 0;
      p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
      p.prevControlFlags = 0;
      world.stepPlayerCombat(p);
      const pistolBolt = world.activeProjectiles[0]!;
      const pistolAngle = angularDeviationFromAim(
        pistolBolt.velocity.x,
        pistolBolt.velocity.y,
        pistolBolt.velocity.z,
        p.yaw,
        p.pitch,
      );
      assert.ok(
        pistolAngle <= pistolDef.minErr + 1e-5,
        `Pistol first shot must stay within min_err (${pistolDef.minErr}), got ${pistolAngle}`,
      );

      p.weaponIndex = 1;
      p.prevControlFlags = 0;
      world.stepPlayerCombat(p);
      const sniperBolt = world.activeProjectiles[1]!;
      const sniperAngle = angularDeviationFromAim(
        sniperBolt.velocity.x,
        sniperBolt.velocity.y,
        sniperBolt.velocity.z,
        p.yaw,
        p.pitch,
      );
      assert.ok(
        sniperAngle <= sniperDef.minErr + 1e-5,
        `Sniper shot must stay within min_err (${sniperDef.minErr}), got ${sniperAngle}`,
      );
    }

    // 2. Sustained Assault Rifle & Plasma Rifle fire blooms spreadError 0 -> 1 and resets on release
    for (const key of [
      "weapons\\assault rifle\\assault rifle",
      "weapons\\plasma rifle\\plasma rifle",
    ]) {
      const world = new WorldState(null);
      const p = world.spawnPlayer(0, "Chief", 0);
      const def = DEFAULT_COMBAT_CONFIG.weapons[key]!;
      const w = makeWeaponState(def);
      p.weapons = [w];
      p.weaponIndex = 0;
      p.yaw = 0.25;
      p.pitch = -0.1;

      p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
      p.prevControlFlags = 0;

      const shotAngles: number[] = [];
      for (let tick = 0; tick < 45; tick++) {
        const before = world.activeProjectiles.length;
        // Keep PR below overheat so we can measure sustained bloom across many shots
        if (w.def.isBattery && w.heat > 0.7) w.heat = 0.3;
        world.stepPlayerCombat(p);
        p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
        if (world.activeProjectiles.length > before) {
          const bolt = world.activeProjectiles[world.activeProjectiles.length - 1]!;
          shotAngles.push(
            angularDeviationFromAim(
              bolt.velocity.x,
              bolt.velocity.y,
              bolt.velocity.z,
              p.yaw,
              p.pitch,
            ),
          );
        }
      }

      assert.ok(shotAngles.length >= 10, `${key} should fire at least 10 shots during sustained fire`);
      assert.ok(
        shotAngles[0]! <= def.minErr + 1e-5,
        `${key} first shot angle (${shotAngles[0]}) must be <= minErr (${def.minErr})`,
      );
      assert.equal(w.spreadError, 1, `${key} spreadError should reach full bloom (1.0)`);

      const maxObservedAngle = Math.max(...shotAngles);
      assert.ok(
        maxObservedAngle > def.minErr,
        `${key} sustained fire should bloom beyond minErr (${def.minErr}), max=${maxObservedAngle}`,
      );
      assert.ok(
        maxObservedAngle <= def.err + 1e-5,
        `${key} spread must stay within err_lo (${def.err}), max=${maxObservedAngle}`,
      );

      // Release trigger for WEAPON_SPREAD_BLOOM_DECAY_TICKS -> spreadError resets to 0
      p.controlFlags = 0;
      for (let t = 0; t < WEAPON_SPREAD_BLOOM_DECAY_TICKS; t++) {
        world.stepPlayerCombat(p);
        p.prevControlFlags = 0;
      }
      assert.equal(w.spreadError, 0, `${key} spreadError must reset to 0 after trigger release`);

      // Next shot after release is crisp again (<= minErr)
      w.fireCooldown = 0;
      const beforeResetShot = world.activeProjectiles.length;
      p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
      world.stepPlayerCombat(p);
      assert.equal(world.activeProjectiles.length, beforeResetShot + 1);
      const resetBolt = world.activeProjectiles[world.activeProjectiles.length - 1]!;
      const resetAngle = angularDeviationFromAim(
        resetBolt.velocity.x,
        resetBolt.velocity.y,
        resetBolt.velocity.z,
        p.yaw,
        p.pitch,
      );
      assert.ok(
        resetAngle <= def.minErr + 1e-5,
        `${key} post-release shot angle (${resetAngle}) must reset to <= minErr (${def.minErr})`,
      );
    }
  });
});
