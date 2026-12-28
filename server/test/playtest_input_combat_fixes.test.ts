import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_COMBAT_CONFIG } from "../src/game/bsp.js";
import {
  CONTROL_FLAG_ACTION,
  GRENADE_SELF_COLLISION_GRACE_TICKS,
  GRENADE_THROW_SPEED,
  WorldState,
} from "../src/game/world.js";
import {
  CONTROL_FLAG_EXCHANGE_WEAPON,
  CONTROL_FLAG_GRENADE,
} from "../src/net/codecs.js";

describe("Fix #6: E (action) & X (exchange_weapon) weapon swap and pitch preservation", () => {
  it("E (0x0040 and 0x4040) out of range does not swap carried weapons, preserves pitch, and falls back to reload", () => {
    const world = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
    const p = world.spawnPlayer(0, "Chief", 0);
    assert.ok(p.weapons.length >= 2, "player should spawn with 2 carried weapons");

    const initialSlot = p.weaponIndex;
    const activeWeapon = p.weapons[initialSlot]!;
    activeWeapon.roundsLoaded = Math.max(1, activeWeapon.def.magSize - 4);
    activeWeapon.roundsReserve = 36;

    // Set non-zero pitch and yaw via 0x0d input
    const targetPitch = 0.42;
    const targetYaw = 1.25;
    world.applyInput(0, {
      updateId: 1,
      controlFlags: 0,
      yaw: targetYaw,
      pitch: targetPitch,
    });
    world.stepPlayer(0);
    world.drainEvents();

    // Press E (0x4040 = ACTION | EXCHANGE_WEAPON) out of range of any vehicle or ground weapon
    // Simulate a delta 0x0d tick where pitch/yaw are omitted
    world.applyInput(0, {
      updateId: 2,
      controlFlags: CONTROL_FLAG_ACTION | CONTROL_FLAG_EXCHANGE_WEAPON,
    });
    world.stepPlayer(0);
    const events = world.drainEvents();

    assert.equal(p.weaponIndex, initialSlot, "E out of range must NOT swap carried weapon slots");
    assert.equal(
      events.some((e) => e.type === "weapon_swapped"),
      false,
      "E out of range must NOT emit weapon_swapped",
    );
    assert.ok(
      Math.abs(p.pitch - targetPitch) < 1e-6,
      `E out of range must preserve player pitch (expected ${targetPitch}, got ${p.pitch})`,
    );
    assert.ok(
      events.some((e) => e.type === "weapon_reload_started"),
      "E out of range with partial mag should fall back to reload per §4.2",
    );
    assert.ok(activeWeapon.reloadTimer > 0, "reload timer should be active after E fallback");
  });

  it("X (0x4000) swaps carried weapons cleanly with isGroundSwap=false and preserves pitch", () => {
    const world = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
    const p = world.spawnPlayer(0, "Chief", 0);
    assert.ok(p.weapons.length >= 2);

    const targetPitch = -0.35;
    world.applyInput(0, {
      updateId: 1,
      controlFlags: 0,
      yaw: 0.5,
      pitch: targetPitch,
    });
    world.stepPlayer(0);
    world.drainEvents();

    // Press X (0x4000) with client-predicted weaponIndex=1 in 0x0d (must not double-toggle back to 0)
    world.applyInput(0, {
      updateId: 2,
      controlFlags: CONTROL_FLAG_EXCHANGE_WEAPON,
      weaponIndex: 1,
    });
    world.stepPlayer(0);
    const events = world.drainEvents();

    assert.equal(p.weaponIndex, 1, "X should switch to weapon slot 1 without double-toggling");
    assert.ok(Math.abs(p.pitch - targetPitch) < 1e-6, "X must preserve player pitch");
    const swapEv = events.find((e) => e.type === "weapon_swapped");
    assert.ok(swapEv && swapEv.type === "weapon_swapped");
    assert.equal(swapEv.isGroundSwap, false, "carried weapon switch must set isGroundSwap=false");
  });
});

describe("Fix #7: Grenade throw launch speed consistency & no instant detonation", () => {
  it("produces consistent launch speed across yaw/pitch angles and spawns outside thrower pill", () => {
    const angles: Array<{ yaw: number; pitch: number }> = [
      { yaw: 0, pitch: 0 },
      { yaw: Math.PI / 4, pitch: 0.35 },
      { yaw: -Math.PI / 2, pitch: -0.45 },
      { yaw: Math.PI, pitch: 0.75 },
      { yaw: 2.3, pitch: -0.8 },
    ];

    for (const { yaw, pitch } of angles) {
      const world = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
      const p = world.spawnPlayer(0, "Chief", 0);
      p.position = { x: 10, y: 20, z: 0 };
      p.floorZ = 0;
      p.vx = 0;
      p.vy = 0;
      p.vz = 0;
      p.yaw = yaw;
      p.pitch = pitch;
      p.grenadeIndex = 0; // frag
      world.drainEvents();

      const eye = world.getPlayerEyePosition(p);
      const proj = world.throwGrenade(p);
      assert.ok(proj, `expected grenade to spawn for yaw=${yaw} pitch=${pitch}`);

      // Launch speed must match GRENADE_THROW_SPEED (wu/tick) consistently across all angles
      const speed = Math.hypot(proj.velocity.x, proj.velocity.y, proj.velocity.z);
      assert.ok(
        Math.abs(speed - GRENADE_THROW_SPEED) < 1e-4,
        `expected launch speed ${GRENADE_THROW_SPEED}, got ${speed} for yaw=${yaw} pitch=${pitch}`,
      );

      // Spawn position must be forward of eye position, outside the thrower's pill, and above floorZ
      const distFromEye = Math.hypot(
        proj.position.x - eye.x,
        proj.position.y - eye.y,
        proj.position.z - eye.z,
      );
      assert.ok(
        distFromEye >= world.physics.bipedRadius,
        `grenade spawned inside thrower pill: distFromEye=${distFromEye}, bipedRadius=${world.physics.bipedRadius}`,
      );
      assert.ok(proj.position.z >= p.floorZ + 0.05 - 1e-4, "grenade must spawn above floorZ");
      assert.equal(proj.fuseTicks, -1, "fuse must not be 0 on spawn");
      assert.equal(proj.ageTicks, 0);
    }
  });

  it("does not instantly detonate or stick to the thrower on tick 0 or during early flight", () => {
    for (const grenadeIndex of [0, 1] as const) {
      const world = new WorldState(null, { combatConfig: DEFAULT_COMBAT_CONFIG });
      const p = world.spawnPlayer(0, "Chief", 0);
      p.position = { x: 10, y: 20, z: 0 };
      p.floorZ = 0;
      p.yaw = 0;
      p.pitch = -0.3; // throwing slightly downward while running forward
      p.vx = 0.075;
      p.vy = 0;
      p.vz = 0;
      p.grenadeIndex = grenadeIndex;
      world.drainEvents();

      p.controlFlags = CONTROL_FLAG_GRENADE;
      p.prevControlFlags = 0;
      world.stepPlayer(0);
      p.controlFlags = 0;

      // Step for the self-collision grace window
      for (let t = 0; t < GRENADE_SELF_COLLISION_GRACE_TICKS; t++) {
        world.stepProjectiles();
        const events = world.drainEvents();
        assert.equal(
          events.some((e) => e.type === "projectile_detonated"),
          false,
          `grenadeType=${grenadeIndex} must not detonate on tick ${t}`,
        );
        assert.equal(
          world.activeProjectiles.length,
          1,
          `grenadeType=${grenadeIndex} should remain active on tick ${t}`,
        );
        assert.equal(
          world.activeProjectiles[0]!.stuckToPlayerIndex,
          null,
          `grenadeType=${grenadeIndex} must not stick to thrower on tick ${t}`,
        );
      }
      assert.equal(p.dead, false, "thrower must not be killed by instant grenade detonation");
    }
  });
});
