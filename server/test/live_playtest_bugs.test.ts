import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  ACTION_EVENT_PICKUP,
  ACTION_EVENT_WEAPON_SWAP,
  HUD_EVENT_KILLED,
  HUD_PICKUP_OFFSET_AMMO,
  MSG_HUD_GAME_EVENT,
  MSG_OBJECT_DELETE,
  MSG_PLAYER_STATS,
  MSG_UNIT_STATE_UPDATE,
  NETWORK_OBJECT_INDEX_NONE,
  buildPlayerDeathPackets,
  decodeHudGameEvent18,
  decodeHudItemPickup06,
  decodeLocalPlayerVehicleUpdate24,
  decodeObjectProjectileUpdate01,
  decodeObjectWeaponUpdate03,
  decodePlayerActionEvent0a,
  decodePlayerStats15,
  decodeUnitStateUpdate0c,
  decodeWeaponReloadComplete2d,
  decodeWeaponReloadScavenge2c,
  encodeCarriedWeaponUpdate03,
  encodeHudItemPickup06,
  encodeLocalPlayerVehicleUpdate24,
  encodeObjectDelete00,
  encodeObjectProjectileUpdate01,
  encodeObjectWeaponUpdate03,
  encodePlayerActionEvent0a,
  encodeWeaponReloadComplete2d,
  encodeWeaponReloadScavenge2c,
} from "../src/game/messages.js";
import { parseBitstreamHeader } from "../src/net/bitstream.js";
import {
  CONTROL_FLAG_PRIMARY_TRIGGER,
  CONTROL_FLAG_RELOAD,
  CONTROL_FLAG_SECONDARY_TRIGGER,
} from "../src/net/codecs.js";
import {
  RESPAWN_TIMER_0C_CUSHION_TICKS,
  WorldState,
  VEHICLE_TYPE_GHOST,
  VEHICLE_TYPE_JEEP,
  computeRespawnTimerTicksFor0c,
} from "../src/game/world.js";
import {
  DEFAULT_COMBAT_CONFIG,
  DEFAULT_EQUIPMENT_RESPAWN_SECONDS,
  SbspFloorSampler,
  WEAPON_TRIGGER_FLAG_CLIENT_PREDICTED,
  computePhysicsGroundClearance,
  computePhysicsMassPointClearance,
  computeVehicleGroundClearance,
  computeVehiclePhysicsBroadphaseRadius,
  isWeaponTriggerClientPredicted,
  parseMapVehicles,
  testSweptSphereTri,
  type PhysicsDef,
  type VehicleDef,
} from "../src/game/bsp.js";

describe("Live-playtest bug fixes (#1 tan void, 0x18 targetHandle, #5 reload sounds, #6 ground weapon swap)", () => {
  it("Fix #1 & 0x18: 0x15 writes deaths to stats14[9], suicides to stats14[10], betrayals to stats14[8], assists to stats14[4]; 0x18 uses 0-based targetHandle", () => {
    const pkts = buildPlayerDeathPackets({
      victimNetPlayerIndex: 2,
      victimObjectIndex: 25,
      victimKills: 4,
      victimAssists: 2,
      victimBetrayals: 1,
      victimDeaths: 3,
      victimSuicides: 1,
      respawnTimerTicks: 150,
      eventId: HUD_EVENT_KILLED,
      targetHandle: 0, // 0-based attacker slot 0
      damage0bAlreadySent: true,
      attackerStats: {
        netPlayerIndex: 1,
        kills: 7,
        assists: 3,
        betrayals: 2,
        deaths: 1,
        suicides: 0,
      },
    });

    const statsPackets = pkts.filter((p) => p.msgId === MSG_PLAYER_STATS);
    assert.equal(statsPackets.length, 2);

    const victimStats15 = decodePlayerStats15(statsPackets[0].payload);
    assert.ok(victimStats15);
    assert.equal(victimStats15.playerIndex, 2);
    assert.equal(victimStats15.stats14?.[0], 4, "kills -> stats14[0]");
    assert.equal(victimStats15.stats14?.[4], 2, "assists -> stats14[4]");
    assert.equal(victimStats15.stats14?.[8], 1, "betrayals -> stats14[8]");
    assert.equal(victimStats15.stats14?.[9], 3, "deaths -> stats14[9]");
    assert.equal(victimStats15.stats14?.[10], 1, "suicides -> stats14[10]");
    assert.equal(victimStats15.stats14?.[2], 0, "stats14[2] must not hold deaths");
    assert.equal(victimStats15.stats14?.[3], 0, "stats14[3] must not hold suicides");

    const attackerStats15 = decodePlayerStats15(statsPackets[1].payload);
    assert.ok(attackerStats15);
    assert.equal(attackerStats15.playerIndex, 1);
    assert.equal(attackerStats15.stats14?.[0], 7);
    assert.equal(attackerStats15.stats14?.[4], 3);
    assert.equal(attackerStats15.stats14?.[8], 2);
    assert.equal(attackerStats15.stats14?.[9], 1);
    assert.equal(attackerStats15.stats14?.[10], 0);

    const hud18Pkt = pkts.find((p) => p.msgId === MSG_HUD_GAME_EVENT);
    assert.ok(hud18Pkt);
    const hud18 = decodeHudGameEvent18(hud18Pkt.payload);
    assert.ok(hud18);
    assert.equal(hud18.playerIndex, 2);
    assert.equal(hud18.eventId, HUD_EVENT_KILLED);
    assert.equal(hud18.targetHandle, 0, "0x18 targetHandle must be 0-based attacker slot");
  });

  it("Fix #1 (0x18 assist/multikill): WorldState emits 0-based targetHandle for player-datum HUD events", () => {
    const world = new WorldState(null);
    const attacker = world.spawnPlayer(0, "Attacker", 0);
    const assister = world.spawnPlayer(1, "Assister", 0);
    const victim = world.spawnPlayer(2, "Victim", 1);
    world.drainEvents();

    // Assister deals >40% of top attacker's damage, Attacker finishes Victim
    world.applyDamage(victim, 90, { cause: "bullet", attackerIndex: assister.playerIndex });
    world.applyDamage(victim, 100, { cause: "bullet", attackerIndex: attacker.playerIndex });

    const events = world.drainEvents();
    const assistHud = events.find((e) => e.type === "hud_event" && e.eventId === 0x08);
    assert.ok(assistHud && assistHud.type === "hud_event");
    assert.equal(assistHud.playerIndex, assister.playerIndex);
    assert.equal(
      assistHud.targetHandle,
      victim.playerIndex,
      "0x18 event 0x08 targetHandle must be 0-based victim slot",
    );
  });

  it("Fix #5: reload defers completion while primary trigger is held, then emits 0x2d (newRoundsLoaded > 0) and 0x03 (age == 0.0 for ballistic)", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[0]!;
    assert.equal(w.def.isBattery, false);
    w.roundsLoaded = 2;
    w.roundsReserve = 24;
    world.drainEvents();

    // Start manual reload
    p.controlFlags = CONTROL_FLAG_RELOAD;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    assert.ok(w.reloadTimer > 1);
    world.drainEvents();

    // Advance down to 1 tick remaining while holding primary trigger — must NOT complete prematurely
    const ticksToHold = w.reloadTimer;
    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    p.prevControlFlags = CONTROL_FLAG_RELOAD;
    for (let i = 0; i < ticksToHold + 2; i++) {
      world.stepPlayerCombat(p);
      p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    }
    assert.equal(w.reloadTimer, 1, "reload must not complete while trigger is held");
    assert.equal(
      world.drainEvents().find((e) => e.type === "weapon_reloaded"),
      undefined,
      "0x2d must not emit while trigger state is non-zero",
    );

    // Release trigger -> reload completes on next tick
    p.controlFlags = 0;
    p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    world.stepPlayerCombat(p);

    const reloadedEv = world.drainEvents().find((e) => e.type === "weapon_reloaded");
    assert.ok(reloadedEv && reloadedEv.type === "weapon_reloaded");
    assert.equal(reloadedEv.magazineIndex, 0);
    assert.ok(reloadedEv.roundsLoaded > 0, "newRoundsLoaded must be > 0");
    assert.equal(reloadedEv.roundsLoaded, w.def.magSize);
    assert.equal(reloadedEv.age, 0, "ballistic weapon age must be 0.0 (fresh)");

    // Verify wire packets 0x2d and 0x03
    const pkt2d = encodeWeaponReloadComplete2d({
      objectIndex: reloadedEv.weaponObjectId,
      magazineIndex: reloadedEv.magazineIndex,
      roundsUnloaded: reloadedEv.roundsReserve,
      roundsLoaded: reloadedEv.roundsLoaded,
    });
    const dec2d = decodeWeaponReloadComplete2d(pkt2d);
    assert.ok(dec2d);
    assert.equal(dec2d.magazineIndex, 0);
    assert.ok(dec2d.roundsLoaded > 0);

    const pkt03 = encodeObjectWeaponUpdate03({
      objectIndex: reloadedEv.weaponObjectId,
      headerField1: 0,
      headerField2: 0,
      headerFlag: true,
      position: p.position,
      velocity: { x: 0, y: 0, z: 0 },
      field2: reloadedEv.roundsReserve,
      field3: 0,
      field4: 0,
    });
    const dec03 = decodeObjectWeaponUpdate03(pkt03);
    assert.ok(dec03);
    assert.equal(dec03.field4, 0, "0x03 age quantized must be 0 (< 1.0) for ballistic weapons");
  });

  it("Fix #6: ground weapon swap removes picked-up weapon from ground, drops replaced weapon onto ground, emits 0x0a with subParam=1, and allows picking up again", () => {
    const SHOTGUN_DATUM = 0xe5890415;
    const world = new WorldState(null, {
      equipment: {
        maxFragGrenades: 4,
        maxPlasmaGrenades: 4,
        gametypeFlags: [],
        spawns: [
          {
            index: 0,
            position: { x: 10, y: 0, z: 0 },
            facing: 0,
            type0: 0,
            type1: 0,
            type2: 0,
            type3: 0,
            spawnTimeSeconds: 30,
            effectiveSpawnTimeSeconds: 30,
            collection: {
              datum: 0xdead0010,
              name: "itmc\\shotgun",
              permutations: [
                {
                  weight: 1,
                  itemClass: "weap",
                  itemDatum: SHOTGUN_DATUM,
                  kind: "shotgun",
                },
              ],
            },
          },
        ],
      },
    });

    const sp = world.equipmentSpawners[0]!;
    const shotgunObjIdx = sp.objectIndex;

    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 10, y: 0, z: 0 };
    p.weaponIndex = 0;
    const originalSlot0ObjIdx = p.weapons[0]!.objectIndex;
    const originalSlot0Datum = p.weapons[0]!.definitionIndex;
    world.drainEvents();

    // 1. Swap carried slot 0 weapon with ground shotgun from spawner
    assert.equal(world.trySwapGroundWeapon(p), true);
    assert.equal(sp.active, false, "picked-up spawner weapon must be removed from active spawners");
    assert.equal(p.weapons[0]!.objectIndex, shotgunObjIdx);
    assert.equal(p.weapons[0]!.definitionIndex, SHOTGUN_DATUM);
    assert.equal(world.droppedWeapons.length, 1, "replaced weapon must be placed on droppedWeapons");
    assert.equal(world.droppedWeapons[0]!.objectIndex, originalSlot0ObjIdx);
    assert.equal(world.droppedWeapons[0]!.definitionIndex, originalSlot0Datum);

    const swapEvents = world.drainEvents();
    const swapEv = swapEvents.find((e) => e.type === "weapon_swapped");
    assert.ok(swapEv && swapEv.type === "weapon_swapped");
    assert.equal(swapEv.isGroundSwap, true);
    assert.equal(swapEv.weaponObjectId, shotgunObjIdx);
    assert.equal(swapEv.replacedWeaponObjectId, originalSlot0ObjIdx);

    // Verify 0x0a swap packet uses subParam = 1, actionType = 6
    const swap0a = encodePlayerActionEvent0a({
      playerIndex: p.playerIndex + 1,
      subParam: 1,
      actionType: ACTION_EVENT_WEAPON_SWAP,
      targetObjectIndex: swapEv.weaponObjectId,
      secondaryObjectIndex: swapEv.replacedWeaponObjectId,
    });
    const decSwap0a = decodePlayerActionEvent0a(swap0a);
    assert.ok(decSwap0a);
    assert.equal(decSwap0a.subParam, 1);
    assert.equal(decSwap0a.actionType, ACTION_EVENT_WEAPON_SWAP);
    assert.equal(decSwap0a.targetObjectIndex, shotgunObjIdx);
    assert.equal(decSwap0a.secondaryObjectIndex, originalSlot0ObjIdx);

    // 2. Subsequent swap MUST succeed: pick up the previously dropped weapon and drop the shotgun back on the ground
    assert.equal(world.trySwapGroundWeapon(p), true, "subsequent pickup/swap of dropped weapon must not be blocked");
    assert.equal(p.weapons[0]!.objectIndex, originalSlot0ObjIdx);
    assert.equal(p.weapons[0]!.definitionIndex, originalSlot0Datum);
    assert.equal(world.droppedWeapons.length, 1, "only the newly dropped shotgun should remain on ground");
    assert.equal(world.droppedWeapons[0]!.objectIndex, shotgunObjIdx);
    assert.equal(world.droppedWeapons[0]!.definitionIndex, SHOTGUN_DATUM);

    const swapBackEv = world.drainEvents().find((e) => e.type === "weapon_swapped");
    assert.ok(swapBackEv && swapBackEv.type === "weapon_swapped");
    assert.equal(swapBackEv.weaponObjectId, originalSlot0ObjIdx);
    assert.equal(swapBackEv.replacedWeaponObjectId, shotgunObjIdx);

    // 3. Pickup into empty slot (< 2 weapons) removes dropped weapon and leaves ground empty
    p.weapons.pop();
    assert.equal(p.weapons.length, 1);
    assert.equal(world.trySwapGroundWeapon(p), true);
    assert.equal(p.weapons.length, 2);
    assert.equal(p.weapons[1]!.objectIndex, shotgunObjIdx);
    assert.equal(world.droppedWeapons.length, 0, "picked-up dropped weapon must be removed from ground");

    const pickupEv = world.drainEvents().find((e) => e.type === "item_picked_up");
    assert.ok(pickupEv && pickupEv.type === "item_picked_up");
    assert.equal(pickupEv.isSwap, false);
    assert.equal(pickupEv.itemObjectId, shotgunObjIdx);

    const pickup0a = encodePlayerActionEvent0a({
      playerIndex: p.playerIndex + 1,
      subParam: 1,
      actionType: ACTION_EVENT_PICKUP,
      targetObjectIndex: pickupEv.itemObjectId,
      secondaryObjectIndex: NETWORK_OBJECT_INDEX_NONE,
    });
    const decPickup0a = decodePlayerActionEvent0a(pickup0a);
    assert.ok(decPickup0a);
    assert.equal(decPickup0a.subParam, 1);
    assert.equal(decPickup0a.actionType, ACTION_EVENT_PICKUP);
    assert.equal(decPickup0a.targetObjectIndex, shotgunObjIdx);
    assert.equal(decPickup0a.secondaryObjectIndex, 0);
  });

  it("Fix #2: frag grenade thrown straight up stays airborne under g=0.0035651773 and detonates in midair well above floorZ", () => {
    const flatFloor = {
      bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100, minZ: -10, maxZ: 100 },
      sampleFloor: () => ({ z: 0, nx: 0, ny: 0, nz: 1 }),
      sampleFloorZ: () => 0,
      raycastWorld: (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) => {
        if (from.z > 0 && to.z <= 0) {
          const t = from.z / (from.z - to.z);
          return {
            t,
            point: {
              x: from.x + (to.x - from.x) * t,
              y: from.y + (to.y - from.y) * t,
              z: 0,
            },
            nx: 0,
            ny: 0,
            nz: 1,
          };
        }
        return null;
      },
      sweepSphere: () => null,
    } as any;

    const world = new WorldState(flatFloor);
    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 0, y: 0, z: 0 };
    p.floorZ = 0;
    p.yaw = 0;
    p.pitch = Math.PI / 2; // straight up
    p.grenadeIndex = 0; // frag
    world.drainEvents();

    const frag = world.throwGrenade(p);
    assert.ok(frag);
    assert.equal(frag.def.airGravityScale, 1.0, "frag airGravityScale must be 1.0 (proj+0x1cc), not 10.0");
    assert.ok(frag.velocity.z > 0.3, "frag thrown straight up must launch upward (+Z)");

    let detPos: { x: number; y: number; z: number } | null = null;
    for (let tick = 0; tick < 120; tick++) {
      world.stepProjectiles();
      const detEv = world.drainEvents().find((e) => e.type === "projectile_detonated");
      if (detEv && detEv.type === "projectile_detonated") {
        detPos = detEv.position;
        break;
      }
    }
    assert.ok(detPos, "midair frag grenade must detonate within detonationTimerMax");
    assert.ok(
      detPos.z > 10.0,
      `frag grenade thrown straight up must detonate in midair well above floorZ=0, got z=${detPos.z}`,
    );
  });

  it("Fix #3: consecutive plasma rifle shots (1, 2, 3) all spawn normal traveling projectiles with consistent velocity and zero gravity drop", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const prDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\plasma rifle\\plasma rifle"]!;
    assert.equal(
      prDef.projectile?.airGravityScale,
      0.0,
      "plasma rifle bolt airGravityScale must be 0.0 (proj+0x1cc), not 50.0",
    );
    p.weapons[0] = {
      objectIndex: 77,
      definitionIndex: prDef.datum,
      def: prDef,
      roundsLoaded: 0,
      roundsReserve: 0,
      heat: 0,
      age: 1.0,
      reloadTimer: 0,
      fireCooldown: 0,
    };
    p.weaponIndex = 0;
    p.yaw = 0;
    p.pitch = 0;
    p.position = { x: 0, y: 0, z: 0 };
    world.drainEvents();

    const spawnedIds: number[] = [];
    const spawnedVx: number[] = [];
    const spawnedVz: number[] = [];

    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    p.prevControlFlags = 0;

    for (let tick = 0; tick < 20 && spawnedIds.length < 3; tick++) {
      const beforeCount = world.activeProjectiles.length;
      world.stepPlayerCombat(p);
      p.prevControlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
      if (world.activeProjectiles.length > beforeCount) {
        const bolt = world.activeProjectiles[world.activeProjectiles.length - 1]!;
        spawnedIds.push(bolt.id);
        spawnedVx.push(bolt.velocity.x);
        spawnedVz.push(bolt.velocity.z);
      }
      world.stepProjectiles();
    }

    assert.equal(spawnedIds.length, 3, "must spawn 3 consecutive plasma rifle bolts");
    assert.equal(new Set(spawnedIds).size, 3, "each shot must have a distinct projectile id");
    for (let i = 0; i < 3; i++) {
      assert.ok(
        Math.abs(spawnedVx[i]! - prDef.projectile!.initialVelocity) < 1e-4,
        `shot ${i + 1} vx must equal initialVelocity (${prDef.projectile!.initialVelocity}), got ${spawnedVx[i]}`,
      );
      assert.ok(Math.abs(spawnedVz[i]!) < 1e-5, `shot ${i + 1} vz must be 0 on horizontal aim`);
    }
    // Verify all 3 bolts are still flying horizontally without dropping into the ground
    assert.equal(world.activeProjectiles.length, 3, "all 3 bolts should remain airborne in flight");
    for (const bolt of world.activeProjectiles) {
      assert.ok(
        Math.abs(bolt.position.z - world.getPlayerEyePosition(p).z) < 1e-4,
        `plasma bolt should maintain eye height without gravity drop, got z=${bolt.position.z}`,
      );
      assert.ok(bolt.position.x > 0.5, "plasma bolt should travel forward as a projectile");
    }
  });

  it("Fix #4: computePhysicsMassPointClearance uses bottom-contacting supporting mass points, Ghost hover is pop-free, and 0x24 update_id matches post_step(U)", () => {
    // 1. Banshee-like phys with 4 bottom-contacting points and 7 upper canopy points
    const bansheeLikePhys: PhysicsDef = {
      datum: 0x1,
      tagIndex: 1,
      name: "test\\banshee",
      mass: 4000,
      centerOfMass: { x: 0, y: 0, z: 0.5979 },
      gravityScale: 1.0,
      groundFriction: 0.2,
      groundDepth: 0.15,
      groundDampFrac: 0.2,
      airFriction: 0.005,
      poweredMassPoints: [],
      massPoints: [
        // 4 bottom-contacting points (r - z = 0.08, 0.08, 0.07, 0.07)
        { name: "b0", poweredMassPointIndex: 1, flags: 0, relativeMass: 1, position: { x: 0, y: -1, z: 0.27 }, frictionType: 1, radius: 0.35 },
        { name: "b1", poweredMassPointIndex: 1, flags: 0, relativeMass: 1, position: { x: 0, y: 1, z: 0.27 }, frictionType: 1, radius: 0.35 },
        { name: "b2", poweredMassPointIndex: -1, flags: 0, relativeMass: 1, position: { x: -1, y: -0.5, z: 0.18 }, frictionType: 0, radius: 0.25 },
        { name: "b3", poweredMassPointIndex: -1, flags: 0, relativeMass: 1, position: { x: -1, y: 0.5, z: 0.18 }, frictionType: 0, radius: 0.25 },
        // Upper canopy points that never touch flat ground (r - z <= -0.09)
        { name: "top0", poweredMassPointIndex: -1, flags: 0, relativeMass: 1, position: { x: 0, y: 0, z: 1.3 }, frictionType: 1, radius: 0.3 },
        { name: "top1", poweredMassPointIndex: -1, flags: 0, relativeMass: 1, position: { x: 0, y: 0, z: 1.08 }, frictionType: 1, radius: 0.35 },
        { name: "top2", poweredMassPointIndex: 0, flags: 0, relativeMass: 1, position: { x: 0, y: 0, z: 0.7 }, frictionType: 1, radius: 0.4 },
      ],
    };
    // N = 4 bottom-contacting points -> d_eq = (1 / 4) * 0.15 = 0.0375 -> 0.08 + 0.5979 - 0.0375 = 0.6404
    const bansheeClr = computePhysicsMassPointClearance(bansheeLikePhys);
    assert.ok(
      Math.abs(bansheeClr - 0.6404) < 1e-3,
      `expected Banshee clearance ~0.6404 (N=4), got ${bansheeClr}`,
    );

    // 2. Ghost multi-point hover equilibrium has zero vertical pop at rest
    const ghostPhys: PhysicsDef = {
      datum: 0x2,
      tagIndex: 2,
      name: "test\\ghost",
      mass: 2000,
      centerOfMass: { x: 0, y: 0, z: 0.108 },
      gravityScale: 1.0,
      groundFriction: 0.2,
      groundDepth: 0.15,
      groundDampFrac: 0.2,
      airFriction: 0.0025,
      poweredMassPoints: [
        { name: "ag0", flags: 0x40, antigravStrength: 1.5, antigravOffset: 0, antigravHeight: 0.75, antigravDampFrac: 0.02, antigravNormalK1: 0, antigravNormalK0: 0 },
        { name: "ag1", flags: 0x40, antigravStrength: 1.5, antigravOffset: 0, antigravHeight: 0.75, antigravDampFrac: 0.02, antigravNormalK1: 0, antigravNormalK0: 0 },
      ],
      massPoints: [
        { name: "rear", poweredMassPointIndex: 1, flags: 0, relativeMass: 1, position: { x: -1, y: 0, z: 0.08 }, radius: 0.22 },
        { name: "fl", poweredMassPointIndex: 0, flags: 0, relativeMass: 1, position: { x: 1, y: 0.6, z: 0.06 }, radius: 0.23 },
        { name: "fr", poweredMassPointIndex: 0, flags: 0, relativeMass: 1, position: { x: 1, y: -0.6, z: 0.06 }, radius: 0.23 },
      ],
    };
    const ghostDef: VehicleDef = {
      datum: 0x20,
      tagIndex: 20,
      name: "test\\ghost",
      flags: 0x29c5,
      type: VEHICLE_TYPE_GHOST,
      maxForwardSpeed: 0.225,
      maxReverseSpeed: 0,
      speedAcceleration: 0.005,
      speedDeceleration: 0,
      maxLeftTurn: 0,
      maxRightTurn: 0,
      turnRate: 0,
      flipMin: -1,
      flipMax: 1,
      seats: [{ flags: 0x04, label: "G-driver" }],
      physicsDatum: 0x2,
      physics: ghostPhys,
    };
    const ghostRestZ = computePhysicsGroundClearance(ghostPhys);
    assert.ok(Math.abs(ghostRestZ - 0.6647) < 1e-3, `expected Ghost restZ ~0.6647, got ${ghostRestZ}`);

    const flatFloor = {
      bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100, minZ: -10, maxZ: 100 },
      sampleFloor: () => ({ z: 0, nx: 0, ny: 0, nz: 1 }),
      sampleFloorZ: () => 0,
      raycastWorld: () => null,
      sweepSphere: () => null,
    } as any;
    const ghostWorld = new WorldState(flatFloor);
    const ghostVeh = ghostWorld.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: ghostDef.datum,
      def: ghostDef,
    });
    const initialZ = ghostVeh.position.z;
    for (let i = 0; i < 30; i++) {
      ghostWorld.stepVehicles();
    }
    assert.ok(
      Math.abs(ghostVeh.position.z - initialZ) < 1e-3,
      `stationary Ghost should not vertically pop/drift (initialZ=${initialZ}, after30=${ghostVeh.position.z})`,
    );

    // 3. Moving vehicle 0x24 carries update_id = U aligned with post_step(U) vehicle position/velocity
    const jeepDef: VehicleDef = {
      datum: 0x21,
      tagIndex: 21,
      name: "test\\warthog",
      flags: 0xcd1,
      type: VEHICLE_TYPE_JEEP,
      maxForwardSpeed: 0.275,
      maxReverseSpeed: 0.12,
      speedAcceleration: 0.0028,
      speedDeceleration: 0.011,
      maxLeftTurn: 30,
      maxRightTurn: -30,
      turnRate: 180,
      flipMin: -1,
      flipMax: 1,
      seats: [{ flags: 0x14, label: "W-driver" }],
      physicsDatum: 0,
    };
    const driveWorld = new WorldState(null);
    const driver = driveWorld.spawnPlayer(0, "Driver", 0);
    const veh = driveWorld.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: jeepDef.datum,
      def: jeepDef,
    });
    veh.occupants[0] = driver.playerIndex;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;

    // Simulate tick N - 1 (updateId = 10)
    driveWorld.applyInput(driver.playerIndex, {
      updateId: 10,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
      yaw: 0,
      pitch: 0,
    });
    driveWorld.stepVehicles();
    const posAtTick10 = { ...veh.position };
    const velAtTick10 = { ...veh.velocity };

    // Simulate tick N (updateId = 11)
    driveWorld.applyInput(driver.playerIndex, {
      updateId: 11,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
      yaw: 0,
      pitch: 0,
    });
    driveWorld.stepVehicles();
    const posAtTick11 = { ...veh.position };
    const velAtTick11 = { ...veh.velocity };
    assert.ok(posAtTick11.x > posAtTick10.x, "vehicle must advance on tick 11");

    // 0x24 must carry updateId = 11 (U) paired with post_step(11) pos/vel/fwd/up (`0x00470d80` -> `0x004d4da0`)
    const upd24 = driveWorld.consumeLocalVehicle24Update(driver.playerIndex);
    assert.ok(upd24);
    assert.equal(upd24.updateId, 11, "0x24 update_id must be U (11)");
    assert.equal(upd24.position.x, posAtTick11.x, "0x24 position must match post_step(U)");
    assert.equal(upd24.velocity.x, velAtTick11.x, "0x24 velocity must match post_step(U)");
    assert.equal(upd24.forward.x, veh.forward.x, "0x24 forward must match post_step(U)");
    assert.equal(upd24.up.z, veh.up.z, "0x24 up must match post_step(U)");
  });

  it("Fix #3 & #6: 0x03 for carried weapons sends node-local (0,0,0) pos/vel and 0x1e/0x30 gate respects trigger flag 0x2000", () => {
    const pkt03 = encodeCarriedWeaponUpdate03({
      objectIndex: 42,
      headerField1: 0,
      headerField2: 7,
      headerFlag: true,
      field2: 180,
      field3: 0,
      field4: 5,
    });
    const dec03 = decodeObjectWeaponUpdate03(pkt03);
    assert.ok(dec03);
    assert.equal(dec03.objectIndex, 42);
    assert.deepEqual(dec03.position, { x: 0, y: 0, z: 0 });
    assert.deepEqual(dec03.velocity, { x: 0, y: 0, z: 0 });
    assert.equal(dec03.field2, 180);
    assert.equal(dec03.field4, 5);

    // Plasma rifle (client-predicted: triggerFlags & 0x2000 !== 0) must NOT emit projectile_created (0x1e)
    const plasmaDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\plasma rifle\\plasma rifle"]!;
    assert.equal((plasmaDef.triggerFlags ?? 0) & WEAPON_TRIGGER_FLAG_CLIENT_PREDICTED, WEAPON_TRIGGER_FLAG_CLIENT_PREDICTED);
    assert.equal(isWeaponTriggerClientPredicted(plasmaDef, 0), true);

    const world = new WorldState(null, {
      defaultLoadout: [
        "weapons\\plasma rifle\\plasma rifle",
        "weapons\\rocket launcher\\rocket launcher",
      ],
    });
    const p = world.spawnPlayer(0, "Chief", 0);
    p.weaponIndex = 0; // Plasma Rifle
    world.drainEvents();

    p.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    const plasmaEvents = world.drainEvents();
    assert.equal(
      plasmaEvents.find((e) => e.type === "projectile_created"),
      undefined,
      "client-predicted Plasma Rifle must not emit projectile_created (0x1e)",
    );
    assert.equal(world.activeProjectiles.length, 1);
    assert.equal(world.activeProjectiles[0]!.usesObjectIndex, false);

    // Rocket Launcher (server-replicated: triggerFlags & 0x2000 === 0) MUST emit projectile_created (0x1e)
    const rocketDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\rocket launcher\\rocket launcher"]!;
    assert.equal(isWeaponTriggerClientPredicted(rocketDef, 0), false);
    p.weaponIndex = 1; // Rocket Launcher
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    const rocketEvents = world.drainEvents();
    const projCreated = rocketEvents.find((e) => e.type === "projectile_created");
    assert.ok(projCreated && projCreated.type === "projectile_created");
    assert.equal(projCreated.usesObjectIndex, true);
    assert.ok(projCreated.projectileId >= 1 && projCreated.projectileId <= 510);
  });

  it("Fix #4: health pack pickup emits 0x00 Object Delete and does not immediately respawn when effectiveSpawnTimeSeconds is 0", () => {
    const HEALTH_PACK_DATUM = 0xe9000101;
    const world = new WorldState(null, {
      equipment: {
        maxFragGrenades: 4,
        maxPlasmaGrenades: 4,
        gametypeFlags: [],
        spawns: [
          {
            index: 0,
            position: { x: 5, y: 0, z: 0 },
            facing: 0,
            type0: 0,
            type1: 0,
            type2: 0,
            type3: 0,
            spawnTimeSeconds: 0,
            effectiveSpawnTimeSeconds: 0,
            collection: {
              datum: 0xdead0020,
              name: "itmc\\health_pack",
              permutations: [
                {
                  weight: 1,
                  itemClass: "eqip",
                  itemDatum: HEALTH_PACK_DATUM,
                  kind: "health_pack",
                },
              ],
            },
          },
        ],
      },
    });
    const sp = world.equipmentSpawners[0]!;
    const hpObjIdx = sp.objectIndex;
    const p = world.spawnPlayer(0, "Chief", 0);
    p.bodyVitality = 0.5;
    p.position = { x: 5, y: 0, z: 0 };
    p.floorZ = 0;
    world.drainEvents();

    world.stepPlayer(p.playerIndex);
    const events = world.drainEvents();
    const pickupEv = events.find((e) => e.type === "item_picked_up");
    assert.ok(pickupEv && pickupEv.type === "item_picked_up");
    assert.equal(pickupEv.itemClass, "eqip");
    assert.equal(pickupEv.kind, "health_pack");
    assert.equal(pickupEv.itemObjectId, hpObjIdx);
    assert.equal(sp.active, false);
    assert.equal(sp.respawnTicks, DEFAULT_EQUIPMENT_RESPAWN_SECONDS * 30);

    // Wire 0x00 Object Delete encodes the exact health pack objectIndex
    const pkt00 = encodeObjectDelete00(pickupEv.itemObjectId);
    const hdr00 = parseBitstreamHeader(pkt00);
    assert.ok(hdr00);
    assert.equal(hdr00.messageType, MSG_OBJECT_DELETE);
    assert.equal(hdr00.reader.readBits(9), hpObjIdx);

    // Stepping spawners on the next tick must NOT immediately respawn the health pack
    world.stepEquipmentSpawners();
    assert.equal(sp.active, false);
    assert.equal(
      world.drainEvents().find((e) => e.type === "item_spawned"),
      undefined,
    );
  });

  it("Fix #5: walk-over ammo scavenging adds reserve rounds, emits 0x06 (offset=1) + 0x03/0x2c, and deletes emptied ground weapons (0x00)", () => {
    const PISTOL_DATUM = DEFAULT_COMBAT_CONFIG.weapons["weapons\\pistol\\pistol"]!.datum;
    const world = new WorldState(null, {
      defaultLoadout: ["weapons\\pistol\\pistol"],
    });
    const p = world.spawnPlayer(0, "Chief", 0);
    const pistol = p.weapons[0]!;
    pistol.roundsLoaded = 12;
    pistol.roundsReserve = 20; // magMax = 120
    p.position = { x: 10, y: 0, z: 0 };
    p.floorZ = 0;

    // Drop a matching pistol with 12 loaded + 24 unloaded = 36 rounds total
    const droppedObjIdx = world.allocateObjectIndex();
    world.trackDroppedWeapon({
      objectIndex: droppedObjIdx,
      definitionIndex: PISTOL_DATUM,
      position: { x: 10, y: 0, z: 0 },
      held: false,
      isNetgameManaged: false,
      isObjective: false,
      roundsLoaded: 12,
      roundsReserve: 24,
      age: 0,
    });
    world.drainEvents();

    // Walk over while NOT reloading -> emits weapon_ammo_scavenged (isReloading=false) + entity_despawned (0x00)
    world.stepPlayer(p.playerIndex);
    const events1 = world.drainEvents();
    const scav1 = events1.find((e) => e.type === "weapon_ammo_scavenged");
    assert.ok(scav1 && scav1.type === "weapon_ammo_scavenged");
    assert.equal(scav1.roundsAdded, 36);
    assert.equal(scav1.roundsReserve, 56);
    assert.equal(scav1.isReloading, false);
    assert.equal(pistol.roundsReserve, 56);

    const despawn1 = events1.find((e) => e.type === "entity_despawned");
    assert.ok(despawn1 && despawn1.type === "entity_despawned");
    assert.equal(despawn1.objectIndex, droppedObjIdx);
    assert.equal(world.droppedWeapons.length, 0);

    // Verify wire 0x06 (HUD_PICKUP_OFFSET_AMMO = 1) + 0x03 (node-local 0,0,0) + 0x00
    const pkt06 = encodeHudItemPickup06({
      definitionIndex: scav1.definitionIndex,
      messageIndexOffset: HUD_PICKUP_OFFSET_AMMO,
      count: scav1.roundsAdded,
    });
    const dec06 = decodeHudItemPickup06(pkt06);
    assert.ok(dec06);
    assert.equal(dec06.messageIndexOffset, 1);
    assert.equal(dec06.count, 36);

    const pkt03 = encodeCarriedWeaponUpdate03({
      objectIndex: scav1.weaponObjectId,
      headerField1: 0,
      headerField2: 0,
      headerFlag: true,
      field2: scav1.roundsReserve,
      field3: 0,
      field4: 0,
    });
    const dec03 = decodeObjectWeaponUpdate03(pkt03);
    assert.ok(dec03);
    assert.deepEqual(dec03.position, { x: 0, y: 0, z: 0 });
    assert.equal(dec03.field2, 56);

    // Now test walk-over scavenging WHILE reloading -> isReloading=true -> 0x2c
    pistol.reloadTimer = 30;
    const droppedObjIdx2 = world.allocateObjectIndex();
    world.trackDroppedWeapon({
      objectIndex: droppedObjIdx2,
      definitionIndex: PISTOL_DATUM,
      position: { x: 10, y: 0, z: 0 },
      held: false,
      isNetgameManaged: false,
      isObjective: false,
      roundsLoaded: 6,
      roundsReserve: 10,
      age: 0,
    });
    world.drainEvents();

    world.stepPlayer(p.playerIndex);
    const events2 = world.drainEvents();
    const scav2 = events2.find((e) => e.type === "weapon_ammo_scavenged");
    assert.ok(scav2 && scav2.type === "weapon_ammo_scavenged");
    assert.equal(scav2.roundsAdded, 16);
    assert.equal(scav2.isReloading, true);
    assert.equal(pistol.roundsReserve, 72);

    const pkt2c = encodeWeaponReloadScavenge2c({
      objectIndex: scav2.weaponObjectId,
      magazineIndex: scav2.magazineIndex,
      roundsAdded: scav2.roundsAdded,
    });
    const dec2c = decodeWeaponReloadScavenge2c(pkt2c);
    assert.ok(dec2c);
    assert.equal(dec2c.objectIndex, pistol.objectIndex);
    assert.equal(dec2c.roundsAdded, 16);
  });

  it("Fix #7: 0x0c respawnTimerTicks matches or slightly exceeds exact server ticks until world emits respawned", () => {
    const world = new WorldState(null, { respawnDelayTicks: 90 });
    const p = world.spawnPlayer(0, "Chief", 0);
    world.drainEvents();

    world.applyDamage(p, 500, { cause: "falling", instantKill: true });
    const diedEv = world.drainEvents().find((e) => e.type === "died");
    assert.ok(diedEv && diedEv.type === "died");
    // Falling suicide = 90 base + 150 suicidePenalty = 240 ticks
    assert.equal(diedEv.respawnTimer, 240);

    const timer0c = computeRespawnTimerTicksFor0c(diedEv.respawnTimer);
    assert.equal(timer0c, diedEv.respawnTimer + RESPAWN_TIMER_0C_CUSHION_TICKS);

    // Verify 0x0c wire packet carries timer0c
    const deathPkts = buildPlayerDeathPackets({
      victimNetPlayerIndex: p.playerIndex + 1,
      victimObjectIndex: p.objectIndex,
      victimKills: diedEv.kills,
      victimBetrayals: diedEv.betrayals,
      victimDeaths: diedEv.deaths,
      victimSuicides: diedEv.suicides,
      respawnTimerTicks: timer0c,
      eventId: 0x06,
      targetHandle: 0xffffffff,
      damage0bAlreadySent: true,
    });
    const pkt0c = deathPkts.find((pkt) => pkt.msgId === MSG_UNIT_STATE_UPDATE);
    assert.ok(pkt0c);
    const dec0c = decodeUnitStateUpdate0c(pkt0c.payload);
    assert.ok(dec0c);
    assert.equal(dec0c.respawnTimerTicks, timer0c);

    // Count exact number of stepRespawns() ticks until "respawned" is emitted
    let ticksToRespawn = 0;
    let respawned = false;
    for (let i = 0; i < 300; i++) {
      world.stepRespawns();
      ticksToRespawn += 1;
      if (world.drainEvents().some((e) => e.type === "respawned")) {
        respawned = true;
        break;
      }
    }
    assert.equal(respawned, true);
    assert.equal(ticksToRespawn, diedEv.respawnTimer);
    assert.ok(
      timer0c >= ticksToRespawn && timer0c <= ticksToRespawn + 2,
      `0x0c respawnTimerTicks (${timer0c}) must be 0..2 ticks >= actual ticks to respawn (${ticksToRespawn})`,
    );
  });

  it("Live-playtest Fix #1: plasma grenade on a continuous slope / low-speed bounce always arms and detonates (no duds) and 0x01 round-trips", () => {
    // 1. Verify 0x01 (H_OBJ Projectile Position/Velocity Update) round-trip (moving + stationary)
    const pkt01Moving = encodeObjectProjectileUpdate01({
      objectIndex: 123,
      baselineId: 4,
      sequenceNumber: 17,
      updateBaseline: true,
      position: { x: 42.25, y: -98.5, z: 3.125 },
      velocity: { x: 0.18, y: -0.09, z: 0.04 },
    });
    const dec01Moving = decodeObjectProjectileUpdate01(pkt01Moving);
    assert.ok(dec01Moving);
    assert.equal(dec01Moving.objectIndex, 123);
    assert.equal(dec01Moving.baselineId, 4);
    assert.equal(dec01Moving.sequenceNumber, 17);
    assert.equal(dec01Moving.updateBaseline, true);
    assert.ok(Math.abs(dec01Moving.position.x - 42.25) < 1e-3);
    assert.ok(Math.abs(dec01Moving.position.y - -98.5) < 1e-3);
    assert.ok(Math.abs(dec01Moving.position.z - 3.125) < 1e-3);
    assert.ok(Math.abs((dec01Moving.velocity?.x ?? 0) - 0.18) < 1e-3);
    assert.ok(Math.abs((dec01Moving.velocity?.y ?? 0) - -0.09) < 1e-3);
    assert.ok(Math.abs((dec01Moving.velocity?.z ?? 0) - 0.04) < 1e-3);

    const pkt01Zero = encodeObjectProjectileUpdate01({
      objectIndex: 123,
      baselineId: 0,
      sequenceNumber: 1,
      updateBaseline: true,
      position: { x: 1.5, y: 2.5, z: 0.25 },
      velocity: { x: 0, y: 0, z: 0 },
    });
    const dec01Zero = decodeObjectProjectileUpdate01(pkt01Zero);
    assert.ok(dec01Zero);
    assert.deepEqual(dec01Zero.velocity, { x: 0, y: 0, z: 0 });
    assert.ok(pkt01Zero.length < pkt01Moving.length, "zero-velocity 0x01 should use 1-bit preset");

    // 2. Simulate a plasma grenade bouncing continuously down a steep 45-degree slope
    // where worldHit triggers repeatedly; it MUST arm and detonate within a bounded tick count
    // and emit 0x01 projectile_updated events on bounce/flight before 0x30 detonation.
    const slopeSampler = {
      bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100, minZ: -100, maxZ: 100 },
      sampleFloor: (x: number) => ({ z: -x * 0.5, nx: 0.4472136, ny: 0, nz: 0.8944272 }),
      sampleFloorZ: (x: number) => -x * 0.5,
      raycastWorld: (
        from: { x: number; y: number; z: number },
        to: { x: number; y: number; z: number },
      ) => {
        const f0 = from.z + from.x * 0.5;
        const f1 = to.z + to.x * 0.5;
        if (f1 <= 0) {
          const t = f0 > 0 && f0 !== f1 ? Math.max(0, Math.min(1, f0 / (f0 - f1))) : 0;
          return {
            t,
            point: {
              x: from.x + (to.x - from.x) * t,
              y: from.y + (to.y - from.y) * t,
              z: from.z + (to.z - from.z) * t,
            },
            nx: 0.4472136,
            ny: 0,
            nz: 0.8944272,
          };
        }
        return null;
      },
      sweepSphere: () => null,
    } as any;

    const world = new WorldState(slopeSampler);
    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 0, y: 0, z: 0 };
    p.floorZ = 0;
    p.yaw = 0;
    p.pitch = -0.4; // throw downhill onto the slope
    p.grenadeIndex = 1; // plasma
    world.drainEvents();

    const plasma = world.throwGrenade(p);
    assert.ok(plasma);
    assert.equal(plasma.usesObjectIndex, true);

    let updateCount = 0;
    let detonatedAtTick = -1;
    for (let tick = 1; tick <= 160; tick++) {
      world.stepProjectiles();
      for (const ev of world.drainEvents()) {
        if (ev.type === "projectile_updated" && ev.projectileId === plasma.id) {
          updateCount += 1;
          assert.equal(ev.baselineId, 0);
          assert.ok(ev.sequenceNumber >= 1 && ev.sequenceNumber <= 254);
        }
        if (ev.type === "projectile_detonated" && ev.projectileId === plasma.id) {
          detonatedAtTick = tick;
        }
      }
      if (detonatedAtTick >= 0) break;
    }

    assert.ok(
      detonatedAtTick > 0 && detonatedAtTick <= 155,
      `plasma grenade on slope must detonate within bounded ticks, got ${detonatedAtTick}`,
    );
    assert.ok(
      updateCount >= 1,
      `expected at least one 0x01 projectile_updated sync on bounce/flight, got ${updateCount}`,
    );
  });

  it("Live-playtest Fix #2: 0x24 carries wu/tick velocity, stays lockstepped to 0x0d update_id without timer double-step, and Banshee/Ghost rest pop-free", () => {
    const jeepDef: VehicleDef = {
      datum: 0x21,
      tagIndex: 21,
      name: "test\\warthog",
      flags: 0xcd1,
      type: VEHICLE_TYPE_JEEP,
      maxForwardSpeed: 0.275, // wu/tick
      maxReverseSpeed: 0.12, // wu/tick
      speedAcceleration: 0.0028, // wu/tick^2
      speedDeceleration: 0.011, // wu/tick^2
      maxLeftTurn: 30,
      maxRightTurn: -30,
      turnRate: 180,
      flipMin: -1,
      flipMax: 1,
      seats: [{ flags: 0x14, label: "W-driver" }],
      physicsDatum: 0,
    };

    const world = new WorldState(null);
    const driver = world.spawnPlayer(0, "Driver", 0);
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: jeepDef.datum,
      def: jeepDef,
    });
    veh.occupants[0] = driver.playerIndex;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;

    // Simulate 0x0d tick 20 via applyInput + stepPlayer (live-play path)
    world.applyInput(driver.playerIndex, {
      updateId: 20,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
      yaw: 0,
      pitch: 0,
    });
    world.stepPlayer(driver.playerIndex);
    const posAt20 = { ...veh.position };
    const velAt20 = { ...veh.velocity };

    // Extra server timer stepVehicles() ticks with NO new 0x0d must NOT double-step the driven vehicle
    world.stepVehicles();
    world.stepVehicles();
    assert.equal(veh.position.x, posAt20.x, "stepVehicles() must not double-step an input-driven vehicle");
    assert.equal(veh.velocity.x, velAt20.x);

    // Simulate 0x0d tick 21
    world.applyInput(driver.playerIndex, {
      updateId: 21,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
      yaw: 0,
      pitch: 0,
    });
    world.stepPlayer(driver.playerIndex);
    const posAt21 = { ...veh.position };
    const velAt21 = { ...veh.velocity };
    assert.ok(posAt21.x > posAt20.x);

    // 0x24 must carry updateId = 21 (U) paired with exact post_step(21) pos/vel in wu/tick
    const upd24 = world.consumeLocalVehicle24Update(driver.playerIndex);
    assert.ok(upd24);
    assert.equal(upd24.updateId, 21);
    assert.equal(upd24.position.x, posAt21.x);
    assert.equal(upd24.velocity.x, velAt21.x);
    assert.ok(
      Math.abs(upd24.velocity.x - jeepDef.speedAcceleration * 2) < 1e-4,
      `second-tick velocity must be ~${jeepDef.speedAcceleration * 2} wu/tick, got ${upd24.velocity.x}`,
    );

    // Wire round-trip preserves updateId and wu/tick velocity
    const pkt24 = encodeLocalPlayerVehicleUpdate24(upd24);
    const dec24 = decodeLocalPlayerVehicleUpdate24(pkt24);
    assert.ok(dec24);
    assert.equal(dec24.updateId, 21);
    assert.ok(Math.abs((dec24.velocity?.x ?? 0) - velAt21.x) < 1e-4);

    // Banshee settles at N_contact=4 bottom-contacting wing-tip height (0.6404 wu)
    const bansheePhys: PhysicsDef = {
      datum: 0x3,
      tagIndex: 3,
      name: "test\\banshee_full",
      mass: 4000,
      centerOfMass: { x: -0.1166, y: 0, z: 0.5979 },
      gravityScale: 1.0,
      groundFriction: 0.2,
      groundDepth: 0.15,
      groundDampFrac: 0.2,
      airFriction: 0.005,
      poweredMassPoints: [
        { name: "body antigrav", flags: 0x40, antigravStrength: 1.0, antigravOffset: 0, antigravHeight: 0.75, antigravDampFrac: 0.01, antigravNormalK1: 0.1, antigravNormalK0: 0 },
        { name: "wing antigrav", flags: 0x40, antigravStrength: 1.0, antigravOffset: 0, antigravHeight: 0.25, antigravDampFrac: 0.01, antigravNormalK1: 0.1, antigravNormalK0: 0 },
      ],
      massPoints: [
        { name: "wing right tip ag", poweredMassPointIndex: 1, flags: 1, relativeMass: 1, position: { x: 0.025, y: -0.85, z: 0.27 }, radius: 0.35 },
        { name: "wing left tip ag", poweredMassPointIndex: 1, flags: 1, relativeMass: 1, position: { x: 0.025, y: 0.85, z: 0.27 }, radius: 0.35 },
        { name: "wing right tip", poweredMassPointIndex: -1, flags: 0, relativeMass: 1, position: { x: 0.025, y: -0.9, z: 0.18 }, radius: 0.25 },
        { name: "wing left tip", poweredMassPointIndex: -1, flags: 0, relativeMass: 1, position: { x: 0.025, y: 0.9, z: 0.18 }, radius: 0.25 },
      ],
    };
    const bansheeRestZ = computePhysicsMassPointClearance(bansheePhys);
    assert.ok(
      Math.abs(bansheeRestZ - 0.6404) < 1e-3,
      `expected Banshee N_contact=4 restZ ~0.6404, got ${bansheeRestZ}`,
    );
  });

  it("Live-playtest Bug #1: seated 0x0d delta-omitted throttle (thr=n/a) continuously accelerates Warthog/Ghost/Banshee and explicit thr=- decelerates to 0", () => {
    const mapPath = path.resolve(process.cwd(), "..", "maps", "bloodgulch.map");
    if (!fs.existsSync(mapPath)) return;
    const mapBuf = fs.readFileSync(mapPath);
    const mv = parseMapVehicles(mapBuf);
    const warthogDef = mv.palette.find((v) => v.name.includes("mp_warthog"))!;
    const ghostDef = mv.palette.find((v) => v.name.includes("ghost_mp"))!;
    const bansheeDef = mv.palette.find((v) => v.name.includes("banshee_mp"))!;
    assert.ok(warthogDef && ghostDef && bansheeDef);

    // 1. Seated Warthog: ONE 0x0d with thr=W followed by 30+ delta 0x0d with digitalThrottle=undefined
    const world = new WorldState(null);
    const driver = world.spawnPlayer(0, "Driver", 0);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    hog.occupants[0] = driver.playerIndex;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;

    // Tick 1: explicit thr=W
    world.applyInput(driver.playerIndex, {
      updateId: 1,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
      yaw: 0,
      pitch: 0,
    });
    world.stepPlayer(driver.playerIndex);

    // Ticks 2..31 (30 delta ticks with digitalThrottle omitted / undefined)
    for (let t = 2; t <= 31; t++) {
      world.applyInput(driver.playerIndex, { updateId: t & 0x3f });
      world.stepPlayer(driver.playerIndex);
    }
    assert.ok(
      hog.throttle > 0.08,
      `Warthog must keep accelerating across 30 delta ticks (got thr=${hog.throttle})`,
    );
    assert.ok(
      hog.position.x > 0.5,
      `Warthog must travel continuously over 31 ticks (got x=${hog.position.x})`,
    );

    // Continue holding W (omitted delta) to reach maxForwardSpeed (0.275 wu/tick)
    for (let t = 32; t <= 150; t++) {
      world.applyInput(driver.playerIndex, { updateId: t & 0x3f });
      world.stepPlayer(driver.playerIndex);
    }
    assert.ok(
      Math.abs(hog.throttle - warthogDef.maxForwardSpeed) < 1e-4,
      `Warthog must reach maxForwardSpeed=${warthogDef.maxForwardSpeed}, got ${hog.throttle}`,
    );
    assert.ok(
      hog.velocity.x > 0.24 && hog.velocity.x <= warthogDef.maxForwardSpeed,
      `Warthog velocity must approach equilibrium top speed (~0.255 wu/tick with air drag), got ${hog.velocity.x}`,
    );
    assert.ok(hog.position.x > 14.0, `Warthog must travel > 14 wu while holding W, got ${hog.position.x}`);

    // Explicit thr=- (0x0) cleanly decelerates Warthog back to ~0
    world.applyInput(driver.playerIndex, {
      updateId: 42,
      digitalThrottle: { forward: false, back: false, left: false, right: false },
    });
    world.stepPlayer(driver.playerIndex);
    for (let t = 43; t <= 160; t++) {
      world.applyInput(driver.playerIndex, { updateId: t & 0x3f });
      world.stepPlayer(driver.playerIndex);
    }
    assert.equal(hog.throttle, 0, "Warthog throttle must decelerate cleanly to 0 on thr=-");
    assert.ok(
      Math.abs(hog.velocity.x) < 1e-3,
      `Warthog velocity must decelerate cleanly to ~0 on thr=-, got ${hog.velocity.x}`,
    );

    // 2. Seated Banshee: 1 thr=W + 30 delta ticks reaches max_fwd and travels > 3 wu in 1 second
    const bWorld = new WorldState(null);
    const pilot = bWorld.spawnPlayer(0, "Pilot", 0);
    const banshee = bWorld.spawnVehicle({
      index: 0,
      typeIndex: 4,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 5 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: bansheeDef.datum,
      def: bansheeDef,
    });
    banshee.occupants[0] = pilot.playerIndex;
    pilot.vehicleId = banshee.id;
    pilot.seatIndex = 0;

    bWorld.applyInput(pilot.playerIndex, {
      updateId: 1,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
      yaw: 0,
      pitch: 0,
    });
    bWorld.stepPlayer(pilot.playerIndex);
    for (let t = 2; t <= 31; t++) {
      bWorld.applyInput(pilot.playerIndex, { updateId: t & 0x3f });
      bWorld.stepPlayer(pilot.playerIndex);
    }
    assert.ok(banshee.position.x > 3.0, `Banshee must travel > 3 wu in 1s, got ${banshee.position.x}`);
    assert.ok(
      Math.abs(banshee.velocity.x - bansheeDef.maxForwardSpeed) < 5e-3,
      `Banshee must reach max_fwd=${bansheeDef.maxForwardSpeed} (with air drag), got ${banshee.velocity.x}`,
    );
  });

  it("Live-playtest Bug #5: Blood Gulch Ghost (~0.665 wu) and Banshee (~0.640 wu) sit above 0.581 sink floor and never clip below floorZ + groundClearance on slopes", () => {
    const mapPath = path.resolve(process.cwd(), "..", "maps", "bloodgulch.map");
    if (!fs.existsSync(mapPath)) return;
    const mapBuf = fs.readFileSync(mapPath);
    const mv = parseMapVehicles(mapBuf);
    const ghostDef = mv.palette.find((v) => v.name.includes("ghost_mp"))!;
    const bansheeDef = mv.palette.find((v) => v.name.includes("banshee_mp"))!;
    assert.ok(ghostDef && bansheeDef);

    const ghostClr = computeVehicleGroundClearance(ghostDef);
    const bansheeClr = computeVehicleGroundClearance(bansheeDef);
    assert.ok(ghostClr > 0.65 && ghostClr < 0.68, `Ghost clearance must be ~0.665 wu, got ${ghostClr}`);
    assert.ok(bansheeClr > 0.63 && bansheeClr < 0.66, `Banshee clearance must be ~0.640 wu, got ${bansheeClr}`);

    // Rising slope (grade = 0.25): floorZ(x) = max(0, 0.25 * x)
    const slopeSampler = {
      bounds: { minX: -100, maxX: 100, minY: -100, maxY: 100, minZ: -10, maxZ: 100 },
      sampleFloor: (x: number) => ({ z: Math.max(0, 0.25 * x), nx: -0.2425, ny: 0, nz: 0.9701 }),
      sampleFloorZ: (x: number) => Math.max(0, 0.25 * x),
      raycastWorld: () => null,
      sweepSphere: () => null,
    } as any;

    const world = new WorldState(slopeSampler);
    const driver = world.spawnPlayer(0, "GhostDriver", 0);
    const ghost = world.spawnVehicle({
      index: 0,
      typeIndex: 2,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: ghostDef.datum,
      def: ghostDef,
    });
    ghost.occupants[0] = driver.playerIndex;
    driver.vehicleId = ghost.id;
    driver.seatIndex = 0;

    // Let Ghost spool up hoverPower (0 -> 1.0 over 2.0s = 60 ticks via powered_seats[0]) and lift to equilibrium
    for (let w = 0; w < 75; w++) {
      world.stepVehicles();
    }
    assert.ok(ghost.hoverPower > 0.99, `Ghost hoverPower should reach 1.0, got ${ghost.hoverPower}`);
    assert.ok(
      ghost.position.z >= ghostClr - 0.05,
      `Ghost should lift to hover equilibrium (~${ghostClr}), got ${ghost.position.z}`,
    );

    world.applyInput(driver.playerIndex, {
      updateId: 1,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
      yaw: 0,
      pitch: 0,
    });
    world.stepPlayer(driver.playerIndex);
    for (let t = 2; t <= 45; t++) {
      world.applyInput(driver.playerIndex, { updateId: t & 0x3f });
      world.stepPlayer(driver.playerIndex);
      const expectedFloor = Math.max(0, 0.25 * ghost.position.x);
      assert.ok(
        ghost.position.z >= expectedFloor + 0.50,
        `Ghost clipped hill at tick ${t}: z=${ghost.position.z} < floor(${expectedFloor}) + 0.50`,
      );
    }
    assert.ok(ghost.position.x > 3.0, `Ghost must climb hill continuously (got x=${ghost.position.x})`);
  });

  it("Fix #1 & #2: exact 3D orthogonal testSweptSphereTri and smooth walking slide along Blood Gulch rock coll & parked Warthog coll", () => {
    // 1. Direct regression test for 45-degree angled face (previous 2D dominant-axis projection sheared by ~0.141 wu)
    const invSqrt2 = Math.SQRT1_2;
    const a = { x: 0, y: 0, z: 0 };
    const b = { x: 1, y: -1, z: 0 };
    const c = { x: 0, y: 0, z: 1 };
    const n = { nx: invSqrt2, ny: invSqrt2, nz: 0 };
    const r = 0.2;
    const qIn = { x: 0.05, y: -0.05, z: 0.3 };
    const startIn = {
      x: qIn.x + (r + 0.05) * invSqrt2,
      y: qIn.y + (r + 0.05) * invSqrt2,
      z: qIn.z,
    };
    const dispIn = { x: -0.1 * invSqrt2, y: -0.1 * invSqrt2, z: 0 };
    const hitIn = testSweptSphereTri(startIn, dispIn, a, b, c, n, r);
    assert.ok(hitIn !== null, "expected interior hit on 45-degree wall near vertex a");
    assert.ok(Math.abs(hitIn.t - 0.5) < 1e-3, `expected t≈0.5, got ${hitIn.t}`);

    const mapPath = path.resolve(import.meta.dirname, "../../maps/bloodgulch.map");
    if (!fs.existsSync(mapPath)) return;
    const sampler = SbspFloorSampler.fromMapFile(mapPath);
    const world = new WorldState(sampler);

    // 2. Walking biped sliding along Blood Gulch boulder[0] coll at (37.93, -88.69)
    const p = world.spawnPlayer(0, "Walker", 0);
    const rockFloor = sampler.sampleFloor(36.0, -88.69, 5.0);
    assert.ok(rockFloor !== null);
    p.position = { x: Math.fround(36.0), y: Math.fround(-88.69), z: Math.fround(rockFloor.z) };
    p.prevPosition = { ...p.position };
    p.floorZ = rockFloor.z;
    p.groundNx = rockFloor.nx;
    p.groundNy = rockFloor.ny;
    p.groundNz = rockFloor.nz;
    p.airborne = false;
    // Walk diagonally (+X, +Y) toward boulder[0] so the biped contacts and slides smoothly along its face
    world.applyInput(p.playerIndex, {
      updateId: 1,
      yaw: 0.35,
      pitch: 0,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
    });
    let prevYRock = p.position.y;
    for (let t = 0; t < 45; t++) {
      const pxBefore = p.position.x;
      world.stepPlayer(p.playerIndex);
      const stepDist = Math.hypot(p.position.x - pxBefore, p.position.y - prevYRock);
      assert.ok(stepDist < 0.12, `unexpected snap against rock coll on tick ${t}: dist=${stepDist}`);
      prevYRock = p.position.y;
    }
    assert.ok(p.position.y > -88.69 + 0.5, `expected smooth slide along rock, y=${p.position.y}`);

    // 3. Walking biped sliding along a parked Blood Gulch Warthog coll hull
    const warthogDef = sampler.vehicles.palette.find((v) => v.name.includes("mp_warthog"));
    assert.ok(warthogDef);
    const clearFloor = sampler.sampleFloor(65.0, -120.0, 10.0);
    assert.ok(clearFloor !== null);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 65.0, y: -120.0, z: clearFloor.z + 0.5 },
      rotation: { yaw: 0.4, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    for (let s = 0; s < 30; s++) world.stepVehicles();

    p.position = {
      x: Math.fround(hog.position.x - 1.6),
      y: Math.fround(hog.position.y - 0.3),
      z: Math.fround(clearFloor.z),
    };
    p.prevPosition = { ...p.position };
    p.vx = 0;
    p.vy = 0;
    p.vz = 0;
    p.airborne = false;
    world.applyInput(p.playerIndex, {
      updateId: 2,
      yaw: 0.25,
      pitch: 0,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
    });
    for (let t = 0; t < 40; t++) {
      const x0 = p.position.x;
      const y0 = p.position.y;
      world.stepPlayer(p.playerIndex);
      const stepDist = Math.hypot(p.position.x - x0, p.position.y - y0);
      assert.ok(stepDist < 0.12, `unexpected snap against Warthog coll on tick ${t}: dist=${stepDist}`);
    }
    assert.ok(p.position.x > hog.position.x - 1.5, "biped should advance/slide smoothly along parked Warthog");
  });

  it("Fix #3: sleeping Blood Gulch Warthog wakes reliably on bumper-to-bumper collision for both activeIdx < sleepingIdx and activeIdx > sleepingIdx", () => {
    const mapPath = path.resolve(import.meta.dirname, "../../maps/bloodgulch.map");
    if (!fs.existsSync(mapPath)) return;
    const sampler = SbspFloorSampler.fromMapFile(mapPath);
    const warthogDef = sampler.vehicles.palette.find((v) => v.name.includes("mp_warthog"));
    assert.ok(warthogDef, "expected mp_warthog in bloodgulch.map");

    // Broadphase radius must cover all mass points (Warthog maxMpR ≈ 1.207 > collBoundingRadius ≈ 1.134)
    const physBroadR = computeVehiclePhysicsBroadphaseRadius(warthogDef);
    assert.ok(
      physBroadR >= 1.20,
      `expected Warthog physics broadphase radius >= 1.20 to cover bumper/tire mass points, got ${physBroadR}`,
    );

    const floor = sampler.sampleFloor(65.0, -120.0, 10.0);
    assert.ok(floor !== null);

    for (const activeFirst of [true, false]) {
      const world = new WorldState(sampler);
      const spawnHog = (idx: number, x: number) =>
        world.spawnVehicle({
          index: idx,
          typeIndex: 0,
          notPlacedFlags: 0,
          position: { x, y: -120.0, z: floor.z + 0.45 },
          rotation: { yaw: 0, pitch: 0, roll: 0 },
          vehicleDatum: warthogDef.datum,
          def: warthogDef,
        });

      // Spawn in both index orders (activeIdx < sleepingIdx and activeIdx > sleepingIdx)
      const vA = spawnHog(0, activeFirst ? 63.0 : 65.1);
      const vB = spawnHog(1, activeFirst ? 65.1 : 63.0);
      const activeVeh = activeFirst ? vA : vB;
      const sleepingVeh = activeFirst ? vB : vA;

      // Put sleepingVeh to sleep, drive activeVeh into its bumper
      sleepingVeh.atRest = true;
      sleepingVeh.sleepTimer = 0;
      sleepingVeh.velocity = { x: 0, y: 0, z: 0 };
      sleepingVeh.forceImmediateSync05 = false;

      activeVeh.atRest = false;
      activeVeh.velocity = { x: 0.25, y: 0, z: 0 };
      const initialSleepX = sleepingVeh.position.x;

      let wokeWithImmediateSync = false;
      for (let t = 0; t < 10; t++) {
        world.stepVehicles();
        if (!sleepingVeh.atRest && sleepingVeh.forceImmediateSync05) {
          wokeWithImmediateSync = true;
        }
      }

      assert.equal(
        wokeWithImmediateSync,
        true,
        `sleeping Warthog must wake with forceImmediateSync05=true (activeFirst=${activeFirst})`,
      );
      assert.equal(
        sleepingVeh.atRest,
        false,
        `sleeping Warthog must remain awake after bumper collision (activeFirst=${activeFirst})`,
      );
      assert.ok(
        sleepingVeh.position.x > initialSleepX + 0.05,
        `sleeping Warthog must move under collision impulse (activeFirst=${activeFirst}, dx=${sleepingVeh.position.x - initialSleepX})`,
      );
    }
  });

  it("Fix #4: Blood Gulch Banshee alt-fire (Fuel Rod Cannon) reloads via 0x2b -> timer -> 0x2d and fires a second Fuel Rod", () => {
    const mapPath = path.resolve(import.meta.dirname, "../../maps/bloodgulch.map");
    if (!fs.existsSync(mapPath)) return;
    const sampler = SbspFloorSampler.fromMapFile(mapPath);
    const bansheeDef = sampler.vehicles.palette.find((v) => v.name.includes("banshee_mp"));
    assert.ok(bansheeDef, "expected banshee_mp in bloodgulch.map");

    const world = new WorldState(sampler);
    const floor = sampler.sampleFloor(65.0, -120.0, 10.0);
    assert.ok(floor !== null);
    const banshee = world.spawnVehicle({
      index: 0,
      typeIndex: 4,
      notPlacedFlags: 0,
      position: { x: 65.0, y: -120.0, z: floor.z + 2.0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: bansheeDef.datum,
      def: bansheeDef,
    });
    const pilot = world.spawnPlayer(0, "Pilot", 0);
    banshee.occupants[0] = pilot.playerIndex;
    pilot.vehicleId = banshee.id;
    pilot.seatIndex = 0;

    assert.equal(banshee.weapons.length, 1);
    const gun = banshee.weapons[0];
    assert.equal(gun.def.magSize, 1);
    assert.ok(gun.def.chamberTimeSec >= 3.9, `expected 4.0s Fuel Rod chamberTimeSec, got ${gun.def.chamberTimeSec}`);
    assert.equal(gun.def.triggers?.[0]?.magazineIndex, -1);
    assert.equal(gun.def.triggers?.[1]?.magazineIndex, 0);

    // 1. Fire first Fuel Rod via secondary trigger
    world.drainEvents();
    world.applyInput(pilot.playerIndex, {
      updateId: 1,
      yaw: 0,
      pitch: 0,
      controlFlags: CONTROL_FLAG_SECONDARY_TRIGGER,
    });
    world.stepPlayer(pilot.playerIndex);
    const eventsAfterShot1 = world.drainEvents();
    const reloadStartEv = eventsAfterShot1.find(
      (e) => e.type === "weapon_reload_started" && e.weaponObjectId === gun.objectIndex,
    );
    assert.ok(reloadStartEv, "expected 0x2b weapon_reload_started after first Fuel Rod shot");
    assert.equal(gun.roundsLoaded, 0);
    assert.equal(gun.reloadTimer, Math.round(gun.def.chamberTimeSec * 30));

    // Verify firing again mid-reload is blocked while primary bolts (trg[0], mag=-1) still fire
    world.applyInput(pilot.playerIndex, {
      updateId: 2,
      yaw: 0,
      pitch: 0,
      controlFlags: CONTROL_FLAG_PRIMARY_TRIGGER | CONTROL_FLAG_SECONDARY_TRIGGER,
    });
    world.stepPlayer(pilot.playerIndex);
    assert.equal(gun.roundsLoaded, 0, "Fuel Rod must not fire while reloading");

    // 2. Advance through the 4.0s (120-tick) reload cycle with triggers released
    let sawReloaded = false;
    for (let t = 3; t <= 130; t++) {
      world.applyInput(pilot.playerIndex, {
        updateId: t & 0x3f,
        yaw: 0,
        pitch: 0,
        controlFlags: 0,
      });
      world.stepPlayer(pilot.playerIndex);
      const evs = world.drainEvents();
      if (evs.some((e) => e.type === "weapon_reloaded" && e.weaponObjectId === gun.objectIndex && e.roundsLoaded === 1)) {
        sawReloaded = true;
        break;
      }
    }
    assert.equal(sawReloaded, true, "expected 0x2d weapon_reloaded with roundsLoaded=1 after 4.0s");
    assert.equal(gun.roundsLoaded, 1);
    assert.equal(gun.reloadTimer, 0);

    // 3. Fire a second Fuel Rod cleanly and verify reload restarts
    world.applyInput(pilot.playerIndex, {
      updateId: 10,
      yaw: 0,
      pitch: 0,
      controlFlags: CONTROL_FLAG_SECONDARY_TRIGGER,
    });
    world.stepPlayer(pilot.playerIndex);
    const eventsAfterShot2 = world.drainEvents();
    const reloadStartEv2 = eventsAfterShot2.find(
      (e) => e.type === "weapon_reload_started" && e.weaponObjectId === gun.objectIndex,
    );
    assert.ok(reloadStartEv2, "expected second Fuel Rod shot to fire and restart 0x2b reload cycle");
    assert.equal(gun.roundsLoaded, 0);
  });
});
