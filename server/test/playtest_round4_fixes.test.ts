import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeVehicleLocalBounds,
  type PhysicsDef,
  type VehicleDef,
} from "../src/game/bsp.js";
import {
  GRENADE_THROW_COOLDOWN_TICKS,
  OVERSHIELD_CHARGE_TICKS,
  OVERSHIELD_DECAY_PER_TICK,
  OVERSHIELD_MAX_VITALITY,
  VEHICLE_TYPE_GHOST,
  WorldState,
} from "../src/game/world.js";
import { CONTROL_FLAG_GRENADE } from "../src/net/codecs.js";

function makeBloodGulchGhostDef(): VehicleDef {
  // Exact Blood Gulch `vehicles\ghost\ghost_mp` phys mass points & centerOfMass
  const ghostPhys: PhysicsDef = {
    datum: 0xe1000001,
    tagIndex: 1,
    name: "vehicles\\ghost\\ghost_mp",
    radius: -1,
    mass: 2000,
    centerOfMass: { x: 0.362, y: 0, z: 0.108 },
    gravityScale: 1,
    groundFriction: 0.2,
    groundDepth: 0.1,
    groundDampFrac: 0.05,
    airFriction: 0.005,
    poweredMassPoints: [],
    massPoints: [
      {
        name: "hull back seat",
        poweredMassPointIndex: 1,
        modelNodeIndex: 4,
        flags: 1,
        relativeMass: 1,
        mass: 400,
        position: { x: -0.25, y: 0, z: 0.08 },
        frictionType: 0,
        radius: 0.22,
      },
      {
        name: "hull mid",
        poweredMassPointIndex: -1,
        modelNodeIndex: 0,
        flags: 1,
        relativeMass: 1,
        mass: 400,
        position: { x: 0.2, y: 0, z: 0.2 },
        frictionType: 0,
        radius: 0.3,
      },
      {
        name: "wing right",
        poweredMassPointIndex: 0,
        modelNodeIndex: 0,
        flags: 1,
        relativeMass: 1,
        mass: 400,
        position: { x: 0.62, y: -0.4, z: 0.06 },
        frictionType: 0,
        radius: 0.23,
      },
      {
        name: "hull front",
        poweredMassPointIndex: -1,
        modelNodeIndex: 0,
        flags: 1,
        relativeMass: 1,
        mass: 400,
        position: { x: 0.62, y: 0, z: 0.14 },
        frictionType: 0,
        radius: 0.32,
      },
      {
        name: "wing left",
        poweredMassPointIndex: 0,
        modelNodeIndex: 0,
        flags: 1,
        relativeMass: 1,
        mass: 400,
        position: { x: 0.62, y: 0.4, z: 0.06 },
        frictionType: 0,
        radius: 0.23,
      },
    ],
  };

  return {
    datum: 0xe1000002,
    tagIndex: 2,
    name: "vehicles\\ghost\\ghost_mp",
    flags: 0,
    type: VEHICLE_TYPE_GHOST,
    maxForwardSpeed: 0.25,
    maxReverseSpeed: 0.15,
    speedAcceleration: 0.01,
    speedDeceleration: 0.01,
    maxLeftTurn: 1,
    maxRightTurn: -1,
    turnRate: 1,
    flipMin: -1,
    flipMax: 1,
    seats: [{ flags: 0x14, label: "G-driver" }],
    physicsDatum: ghostPhys.datum,
    physics: ghostPhys,
  };
}

describe("Playtest Round 4 Edge Case Fixes (#2, #3, #4)", () => {
  it("Fix #2: overshield decays smoothly at 1/1350 per tick without damaged events, shield stun, or 0x04 applyShield spam", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);

    // Charge overshield to 3.0 over 60 ticks
    p.shieldVitality = 1.0;
    p.overshieldChargeTicks = OVERSHIELD_CHARGE_TICKS;
    p.damageFlags |= 0x10 | 0x1000;
    for (let i = 0; i < OVERSHIELD_CHARGE_TICKS; i++) {
      world.stepPlayer(0);
    }
    assert.equal(p.overshieldChargeTicks, 0);
    assert.ok(Math.abs(p.shieldVitality - OVERSHIELD_MAX_VITALITY) < 1e-4);

    // Flush the final charge-completion vitality sync
    world.stepPlayer(0);
    world.drainEvents();

    // Run 120 ticks (4 seconds) of overshield decay
    const startShield = p.shieldVitality;
    let damagedEvents = 0;
    let vitalityEvents = 0;
    let applyShieldEvents = 0;
    for (let i = 0; i < 120; i++) {
      const before = p.shieldVitality;
      world.stepPlayer(0);
      const after = p.shieldVitality;
      assert.ok(
        Math.abs(before - after - OVERSHIELD_DECAY_PER_TICK) < 1e-6,
        `tick ${i}: expected decay of 1/1350 (${OVERSHIELD_DECAY_PER_TICK}), got ${before - after}`,
      );
      assert.equal(p.shieldRechargeDelay, 0, "overshield decay must not trigger shield stun");
      for (const ev of world.drainEvents()) {
        if (ev.type === "damaged") damagedEvents++;
        if (ev.type === "vitality") {
          vitalityEvents++;
          if (ev.applyShield) applyShieldEvents++;
        }
      }
    }

    assert.equal(damagedEvents, 0, "overshield decay must never emit damaged events (0x0b)");
    assert.equal(vitalityEvents, 0, "overshield decay must not spam 0x04 vitality updates");
    assert.equal(applyShieldEvents, 0, "overshield decay must never set apply_shield=1");
    assert.ok(
      Math.abs(startShield - p.shieldVitality - 120 * OVERSHIELD_DECAY_PER_TICK) < 1e-4,
    );

    // Even if vitalityDirty is raised while overshield > 1.0 (e.g. health pack), applyShield must stay false
    p.vitalityDirty = true;
    world.stepPlayer(0);
    const dirtyEvents = world.drainEvents().filter((e) => e.type === "vitality");
    assert.equal(dirtyEvents.length, 1);
    assert.equal(dirtyEvents[0].type === "vitality" && dirtyEvents[0].applyShield, false);
  });

  it("Fix #4: grenade throw enforces 28-tick cooldown against consecutive-tick spamming and resets on respawn", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    p.grenadeCounts.frag = 4;
    assert.equal(p.grenadeThrowCooldownTicks, 0);

    // Tick 1: rising edge throws grenade #1 and starts 28-tick cooldown
    p.controlFlags = CONTROL_FLAG_GRENADE;
    world.stepPlayer(0);
    let thrown = world.drainEvents().filter((e) => e.type === "grenade_thrown");
    assert.equal(thrown.length, 1);
    assert.equal(p.grenadeCounts.frag, 3);
    assert.equal(p.grenadeThrowCooldownTicks, GRENADE_THROW_COOLDOWN_TICKS);

    // Spam rising edges every other tick throughout the cooldown window -> 0 additional throws
    let extraThrows = 0;
    for (let i = 1; i < GRENADE_THROW_COOLDOWN_TICKS; i++) {
      p.controlFlags = i % 2 === 0 ? CONTROL_FLAG_GRENADE : 0;
      world.stepPlayer(0);
      extraThrows += world.drainEvents().filter((e) => e.type === "grenade_thrown").length;
    }
    assert.equal(extraThrows, 0, "must not throw a second grenade during 28-tick cooldown");
    assert.equal(p.grenadeCounts.frag, 3);

    // Ensure prevControlFlags is 0, then once cooldown hits 0 a rising edge throws grenade #2
    p.controlFlags = 0;
    world.stepPlayer(0);
    world.drainEvents();
    assert.equal(p.grenadeThrowCooldownTicks, 0);

    p.controlFlags = CONTROL_FLAG_GRENADE;
    world.stepPlayer(0);
    thrown = world.drainEvents().filter((e) => e.type === "grenade_thrown");
    assert.equal(thrown.length, 1, "expected second grenade throw after cooldown expired");
    assert.equal(p.grenadeCounts.frag, 2);
    assert.equal(p.grenadeThrowCooldownTicks, GRENADE_THROW_COOLDOWN_TICKS);

    // Respawn clears grenadeThrowCooldownTicks
    world.respawnPlayer(p);
    assert.equal(p.grenadeThrowCooldownTicks, 0);
  });

  it("Fix #3: player walking close alongside a parked Ghost outside its actual hull is not shoved away", () => {
    const ghostDef = makeBloodGulchGhostDef();
    const bounds = computeVehicleLocalBounds(ghostDef);
    assert.ok(bounds.maxY <= 0.64 && bounds.minY >= -0.64, `expected compact Ghost width, got [${bounds.minY}, ${bounds.maxY}]`);

    const world = new WorldState(null, {
      spawnPoints: [{ x: 0, y: 0, z: 0, facing: 0, teamIndex: 0 }],
    });
    const ghost = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: ghostDef.datum,
      def: ghostDef,
    });
    const player = world.spawnPlayer(0, "Walker", 0);

    // 1. Walking alongside the Ghost at y = +0.86 wu (outside wingtip 0.63 + bipedRadius 0.20 = 0.83,
    //    but well inside the old 1.1 wu circle that caused severe 0x23 rubber-banding)
    player.position = { x: ghost.position.x + 0.25, y: ghost.position.y + 0.86, z: ghost.position.z };
    player.vx = 0.05;
    player.vy = 0;
    player.vz = 0;
    player.airborne = false;

    const posBefore = { ...player.position };
    world.stepVehicles();
    assert.equal(player.position.x, posBefore.x, "player outside Ghost wingtip must not be shoved in X");
    assert.equal(player.position.y, posBefore.y, "player outside Ghost wingtip must not be shoved in Y");
    assert.equal(player.vz, 0, "parked Ghost must not launch nearby player upward");
    assert.equal(player.airborne, false, "parked Ghost must not set nearby player airborne");

    // 2. Walking alongside the narrow rear seat at y = +0.50 wu (outside rear mass-point 0.22 + 0.20 = 0.42)
    player.position = { x: ghost.position.x - 0.61, y: ghost.position.y + 0.5, z: ghost.position.z };
    const rearBefore = { ...player.position };
    world.stepVehicles();
    assert.equal(player.position.x, rearBefore.x, "player outside narrow Ghost rear must not be shoved");
    assert.equal(player.position.y, rearBefore.y, "player outside narrow Ghost rear must not be shoved");
    assert.equal(player.airborne, false);

    // 3. Genuinely intersecting the parked Ghost hull resolves horizontally without airborne launch
    player.position = { x: ghost.position.x + 0.25, y: ghost.position.y + 0.55, z: ghost.position.z };
    player.vx = 0;
    player.vy = -0.05;
    player.vz = 0;
    player.airborne = false;
    world.stepVehicles();
    assert.ok(player.position.y > ghost.position.y + 0.55, "penetrating player should be pushed horizontally out");
    assert.equal(player.vz, 0, "parked Ghost push-out must not add upward vz");
    assert.equal(player.airborne, false, "parked Ghost push-out must not launch player airborne");
  });
});
