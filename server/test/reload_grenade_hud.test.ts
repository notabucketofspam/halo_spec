/**
 * Unit tests for weapon reloading (0x2b–0x2e + 0x03), Unit Drop Weapon (0x1b),
 * HUD pickup formatting (0x06), and grenade throw/detonation (0x1e + 0x30).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseBitstreamHeader } from "../src/net/bitstream.js";
import {
  CONTROL_FLAG_EXCHANGE_WEAPON,
  CONTROL_FLAG_GRENADE,
  CONTROL_FLAG_MELEE,
  CONTROL_FLAG_RELOAD,
} from "../src/net/codecs.js";
import {
  HUD_PICKUP_OFFSET_AMMO,
  HUD_PICKUP_OFFSET_GRENADE,
  HUD_PICKUP_OFFSET_STANDARD,
  MSG_HUD_ITEM_PICKUP,
  MSG_OBJECT_WEAPON_UPDATE,
  MSG_PROJECTILE_CREATE,
  MSG_PROJECTILE_DETONATE,
  MSG_UNIT_DROP_WEAPON,
  MSG_WEAPON_RELOAD_COMPLETE,
  MSG_WEAPON_RELOAD_INTERRUPT,
  MSG_WEAPON_RELOAD_SCAVENGE,
  MSG_WEAPON_RELOAD_START,
  decodeHudItemPickup06,
  decodeObjectWeaponUpdate03,
  decodeProjectileCreate1e,
  decodeProjectileDetonate30,
  decodeUnitDropWeapon1b,
  decodeWeaponReload2b,
  decodeWeaponReloadComplete2d,
  decodeWeaponReloadInterrupt2e,
  decodeWeaponReloadScavenge2c,
  encodeHudItemPickup06,
  encodeObjectWeaponUpdate03,
  encodeProjectileCreate1e,
  encodeProjectileDetonate30,
  encodeUnitDropWeapon1b,
  encodeWeaponReload2b,
  encodeWeaponReloadComplete2d,
  encodeWeaponReloadInterrupt2e,
  encodeWeaponReloadScavenge2c,
} from "../src/game/messages.js";
import { buildInitialSnapshotPlan } from "../src/game/snapshot.js";
import { DEFAULT_COMBAT_CONFIG } from "../src/game/bsp.js";
import { WorldState } from "../src/game/world.js";

describe("Reload, Drop-Weapon, HUD Pickup & Grenade Wire Codecs", () => {
  it("0x2b (Reload Start) round-trips and frames to exactly 10 bytes (57b body, hf=0)", () => {
    const pkt = encodeWeaponReload2b({
      objectIndex: 42,
      magazineIndex: 0,
      roundsReserve: 48,
      roundsLoaded: 7,
    });
    assert.equal(pkt.length, 10);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_WEAPON_RELOAD_START);
    assert.equal(hdr.headerFlag, 0);
    assert.equal(hdr.frameLength, 10);

    const dec = decodeWeaponReload2b(pkt);
    assert.deepEqual(dec, {
      objectIndex: 42,
      magazineIndex: 0,
      roundsReserve: 48,
      roundsLoaded: 7,
    });
  });

  it("0x2c (Mid-Reload Scavenge) round-trips and frames to exactly 8 bytes (41b body, hf=0)", () => {
    const pkt = encodeWeaponReloadScavenge2c({
      objectIndex: 42,
      magazineIndex: 0,
      roundsAdded: 24,
    });
    assert.equal(pkt.length, 8);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_WEAPON_RELOAD_SCAVENGE);
    assert.equal(hdr.headerFlag, 0);
    assert.equal(hdr.frameLength, 8);

    const dec = decodeWeaponReloadScavenge2c(pkt);
    assert.deepEqual(dec, {
      objectIndex: 42,
      magazineIndex: 0,
      roundsAdded: 24,
    });
  });

  it("0x2d (Reload Complete) round-trips and frames to exactly 10 bytes (57b body, hf=0)", () => {
    const pkt = encodeWeaponReloadComplete2d({
      objectIndex: 42,
      magazineIndex: 0,
      roundsUnloaded: 36,
      roundsLoaded: 12,
    });
    assert.equal(pkt.length, 10);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_WEAPON_RELOAD_COMPLETE);
    assert.equal(hdr.headerFlag, 0);
    assert.equal(hdr.frameLength, 10);

    const dec = decodeWeaponReloadComplete2d(pkt);
    assert.deepEqual(dec, {
      objectIndex: 42,
      magazineIndex: 0,
      roundsUnloaded: 36,
      roundsLoaded: 12,
    });
  });

  it("0x2e (Reload Interrupt) round-trips and frames to exactly 10 bytes (57b body, hf=0)", () => {
    const pkt = encodeWeaponReloadInterrupt2e({
      objectIndex: 42,
      magazineIndex: 0,
      roundsUnloaded: 48,
      roundsLoaded: 7,
    });
    assert.equal(pkt.length, 10);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_WEAPON_RELOAD_INTERRUPT);
    assert.equal(hdr.headerFlag, 0);
    assert.equal(hdr.frameLength, 10);

    const dec = decodeWeaponReloadInterrupt2e(pkt);
    assert.deepEqual(dec, {
      objectIndex: 42,
      magazineIndex: 0,
      roundsUnloaded: 48,
      roundsLoaded: 7,
    });
  });

  it("0x30 (Projectile Detonate) round-trips and frames to exactly 16 bytes (105b body, hf=0)", () => {
    const pkt = encodeProjectileDetonate30({
      objectIndex: 77,
      position: { x: 12.5, y: -34.25, z: 1.75 },
    });
    assert.equal(pkt.length, 16);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_PROJECTILE_DETONATE);
    assert.equal(hdr.headerFlag, 0);
    assert.equal(hdr.frameLength, 16);

    const dec = decodeProjectileDetonate30(pkt);
    assert.ok(dec);
    assert.equal(dec.objectIndex, 77);
    assert.equal(dec.position.x, 12.5);
    assert.equal(dec.position.y, -34.25);
    assert.equal(dec.position.z, 1.75);
  });

  it("0x1e (Projectile Create) frames to 35B (0-vel), 46B (1-vel), and 58B (2-vel) in LAN mode", () => {
    const pkt0 = encodeProjectileCreate1e({
      definitionIndex: 0xe6000001,
      objectIndex: 55,
      regionPermutation: 0,
      playerIndex: 1,
      parentObjectIndex: 0,
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      baselineId: 3,
      position: { x: 10, y: 20, z: 2 },
      velocity: { x: 0, y: 0, z: 0 },
    });
    assert.equal(pkt0.length, 35);
    const hdr0 = parseBitstreamHeader(pkt0);
    assert.ok(hdr0);
    assert.equal(hdr0.messageType, MSG_PROJECTILE_CREATE);
    assert.equal(hdr0.headerFlag, 0);

    const pkt1 = encodeProjectileCreate1e({
      definitionIndex: 0xe6000001,
      objectIndex: 55,
      playerIndex: 1,
      baselineId: 4,
      position: { x: 10, y: 20, z: 2 },
      velocity: { x: 0.3, y: 0, z: 0.1 },
    });
    assert.equal(pkt1.length, 46);

    const pkt2 = encodeProjectileCreate1e({
      definitionIndex: 0xe6000001,
      objectIndex: 55,
      playerIndex: 1,
      angularVelocity: { x: 0.1, y: 0.2, z: 0.3 },
      baselineId: 5,
      position: { x: 10, y: 20, z: 2 },
      velocity: { x: 0.3, y: 0, z: 0.1 },
    });
    assert.equal(pkt2.length, 58);

    const dec2 = decodeProjectileCreate1e(pkt2);
    assert.ok(dec2);
    assert.equal(dec2.definitionIndex, 0xe6000001);
    assert.equal(dec2.objectIndex, 55);
    assert.equal(dec2.playerIndex, 1);
    assert.equal(dec2.field8, 5);
  });

  it("0x06 (HUD Item Pickup) frames to 10 bytes and round-trips signed int8 -1 grenade offset", () => {
    const pktGrenade = encodeHudItemPickup06({
      definitionIndex: 0xe7aa0636,
      messageIndexOffset: HUD_PICKUP_OFFSET_GRENADE,
      count: 2,
    });
    assert.equal(pktGrenade.length, 10);
    const hdr = parseBitstreamHeader(pktGrenade);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_HUD_ITEM_PICKUP);
    assert.equal(hdr.headerFlag, 0);

    const decGrenade = decodeHudItemPickup06(pktGrenade);
    assert.ok(decGrenade);
    assert.equal(decGrenade.definitionIndex, 0xe7aa0636);
    assert.equal(decGrenade.messageIndexOffset, -1);
    assert.equal(decGrenade.count, 2);

    const pktAmmo = encodeHudItemPickup06({
      definitionIndex: 0xe7aa0637,
      messageIndexOffset: HUD_PICKUP_OFFSET_AMMO,
      count: 60,
    });
    assert.equal(pktAmmo.length, 10);
    const decAmmo = decodeHudItemPickup06(pktAmmo);
    assert.ok(decAmmo);
    assert.equal(decAmmo.messageIndexOffset, 1);
    assert.equal(decAmmo.count, 60);

    const pktStd = encodeHudItemPickup06({
      definitionIndex: 0xe7aa0638,
      messageIndexOffset: HUD_PICKUP_OFFSET_STANDARD,
      count: 1,
    });
    assert.equal(pktStd.length, 10);
    const decStd = decodeHudItemPickup06(pktStd);
    assert.ok(decStd);
    assert.equal(decStd.messageIndexOffset, 0);
    assert.equal(decStd.count, 1);
  });

  it("0x1b (Unit Drop Weapon) frames to 5 bytes and is NOT emitted on player spawn snapshot", () => {
    const pkt = encodeUnitDropWeapon1b({
      unitObjectIndex: 14,
      weaponObjectIndex: 22,
      forceDrop: true,
    });
    assert.equal(pkt.length, 5);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_UNIT_DROP_WEAPON);
    assert.equal(hdr.headerFlag, 0);

    const dec = decodeUnitDropWeapon1b(pkt);
    assert.ok(dec);
    assert.equal(dec.unitObjectIndex, 14);
    assert.equal(dec.weaponObjectIndex, 22);
    assert.equal(dec.forceDrop, true);

    const world = new WorldState();
    world.spawnPlayer(0, "Existing", 0);
    const plan = buildInitialSnapshotPlan(world, 1, "Joining", 1, "MOTD", 7);
    assert.equal(
      plan.unicastPackets.some((p) => p.msgId === MSG_UNIT_DROP_WEAPON),
      false,
      "unicast snapshot must NOT emit 0x1b (Unit Drop Weapon)",
    );
    assert.equal(
      plan.broadcastPackets.some((p) => p.msgId === MSG_UNIT_DROP_WEAPON),
      false,
      "spawn broadcast must NOT emit 0x1b (Unit Drop Weapon)",
    );
  });

  it("0x03 weapon update always encodes with hf=0 so haloce.exe applies battery age", () => {
    const pkt = encodeObjectWeaponUpdate03({
      objectIndex: 31,
      headerField1: 1,
      headerField2: 2,
      headerFlag: true,
      position: { x: 1, y: 2, z: 3 },
      velocity: { x: 0, y: 0, z: 0 },
      field2: 0,
      field3: 0,
      field4: 25,
    });
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_OBJECT_WEAPON_UPDATE);
    assert.equal(hdr.headerFlag, 0);
    const dec = decodeObjectWeaponUpdate03(pkt);
    assert.ok(dec);
    assert.equal(dec.field4, 25);
    assert.equal(dec.headerFlag, true);
  });
});

describe("WorldState Reload State Machine & Grenade Detonation", () => {
  it("0x0400 starts reload (0x2b) and completes on timer expiry (0x2d)", () => {
    const world = new WorldState();
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[p.weaponIndex]!;
    w.roundsLoaded = 4;
    w.roundsReserve = 24;
    world.drainEvents();

    p.controlFlags = CONTROL_FLAG_RELOAD;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    p.controlFlags = 0;
    p.prevControlFlags = CONTROL_FLAG_RELOAD;

    const startEv = world.drainEvents().find((e) => e.type === "weapon_reload_started");
    assert.ok(startEv && startEv.type === "weapon_reload_started");
    assert.equal(startEv.weaponObjectId, w.objectIndex);
    assert.equal(startEv.roundsLoaded, 4);
    assert.equal(startEv.roundsReserve, 24);
    assert.ok(w.reloadTimer > 0);

    const ticks = w.reloadTimer;
    for (let i = 0; i < ticks; i++) {
      world.stepPlayerCombat(p);
    }

    const doneEv = world.drainEvents().find((e) => e.type === "weapon_reloaded");
    assert.ok(doneEv && doneEv.type === "weapon_reloaded");
    assert.equal(doneEv.weaponObjectId, w.objectIndex);
    assert.equal(doneEv.roundsLoaded, w.def.magSize);
    assert.equal(doneEv.roundsReserve, 24 - (w.def.magSize - 4));
  });

  it("interrupting reload at <= 50% elapsed cancels with weapon_reload_interrupted (0x2e)", () => {
    const world = new WorldState();
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[p.weaponIndex]!;
    w.roundsLoaded = 3;
    w.roundsReserve = 24;
    world.drainEvents();

    // Start reload
    p.controlFlags = CONTROL_FLAG_RELOAD;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    world.drainEvents();
    const total = w.reloadTimer;
    assert.ok(total >= 4, `expected multi-tick reload, got ${total}`);

    // Advance 1 tick (< 50% elapsed), then interrupt via melee
    p.controlFlags = CONTROL_FLAG_MELEE;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);

    const events = world.drainEvents();
    const intEv = events.find((e) => e.type === "weapon_reload_interrupted");
    assert.ok(intEv && intEv.type === "weapon_reload_interrupted");
    assert.equal(intEv.weaponObjectId, w.objectIndex);
    assert.equal(intEv.roundsLoaded, 3);
    assert.equal(intEv.roundsReserve, 24);
    assert.equal(w.reloadTimer, 0);
    assert.equal(w.roundsLoaded, 3, "ammo must not transfer on <=50% interrupt");
  });

  it("interrupting reload at > 50% elapsed completes with weapon_reloaded (0x2d)", () => {
    const world = new WorldState();
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[p.weaponIndex]!;
    w.roundsLoaded = 3;
    w.roundsReserve = 24;
    world.drainEvents();

    // Start reload
    p.controlFlags = CONTROL_FLAG_RELOAD;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    world.drainEvents();
    const total = w.reloadTimer;
    assert.ok(total >= 4);

    // Advance past 50% elapsed
    const halfPlusOne = Math.floor(total / 2) + 1;
    p.controlFlags = 0;
    p.prevControlFlags = CONTROL_FLAG_RELOAD;
    for (let i = 0; i < halfPlusOne; i++) {
      world.stepPlayerCombat(p);
    }
    world.drainEvents();
    assert.ok(w.reloadTimer > 0 && w.reloadTimer * 2 < total);

    // Interrupt via weapon swap (exchange_weapon)
    p.controlFlags = CONTROL_FLAG_EXCHANGE_WEAPON;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);

    const events = world.drainEvents();
    const doneEv = events.find((e) => e.type === "weapon_reloaded");
    const intEv = events.find((e) => e.type === "weapon_reload_interrupted");
    assert.ok(doneEv && doneEv.type === "weapon_reloaded", "expected completion (>50%)");
    assert.equal(intEv, undefined, "must not emit interrupt when >50% elapsed");
    assert.equal(w.roundsLoaded, w.def.magSize);
    assert.equal(w.roundsReserve, 24 - (w.def.magSize - 3));
  });

  it("throwing a grenade interrupts an early reload with weapon_reload_interrupted (0x2e)", () => {
    const world = new WorldState();
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[p.weaponIndex]!;
    w.roundsLoaded = 5;
    w.roundsReserve = 24;
    world.drainEvents();

    p.controlFlags = CONTROL_FLAG_RELOAD;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    world.drainEvents();

    p.controlFlags = CONTROL_FLAG_GRENADE;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);

    const events = world.drainEvents();
    assert.ok(events.some((e) => e.type === "weapon_reload_interrupted"));
    assert.ok(events.some((e) => e.type === "grenade_thrown"));
  });

  it("plasma weapon firing emits weapon_age_updated for hf=0 0x03 sync", () => {
    const world = new WorldState();
    const p = world.spawnPlayer(0, "Chief", 0);
    const plasmaRifleDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\plasma rifle\\plasma rifle"]!;
    p.weapons[0] = {
      objectIndex: 88,
      definitionIndex: plasmaRifleDef.datum,
      def: plasmaRifleDef,
      roundsLoaded: 0,
      roundsReserve: 0,
      heat: 0,
      age: 1.0,
      reloadTimer: 0,
      fireCooldown: 0,
    };
    p.weaponIndex = 0;
    world.drainEvents();

    p.controlFlags = 0x0800; // primary trigger
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);

    const ageEv = world.drainEvents().find((e) => e.type === "weapon_age_updated");
    assert.ok(ageEv && ageEv.type === "weapon_age_updated");
    assert.equal(ageEv.weaponObjectId, 88);
    assert.ok(ageEv.age < 1.0);
  });

  it("grenade detonation emits projectile_detonated with usesObjectIndex=true for 0x30 broadcast", () => {
    const world = new WorldState();
    const p = world.spawnPlayer(0, "Chief", 0);
    p.grenadeIndex = 0; // frag
    world.drainEvents();

    const proj = world.throwGrenade(p);
    assert.ok(proj);
    const thrown = world.drainEvents().find((e) => e.type === "grenade_thrown");
    assert.ok(thrown && thrown.type === "grenade_thrown");

    // Trigger short fuse and step until detonation
    proj.fuseTicks = 2;
    world.stepProjectiles();
    world.stepProjectiles();

    const det = world.drainEvents().find((e) => e.type === "projectile_detonated");
    assert.ok(det && det.type === "projectile_detonated");
    assert.equal(det.projectileId, proj.id);
    assert.equal(det.usesObjectIndex, true);

    // Encode 0x30 (NOT 0x00) from the detonation event
    const pkt30 = encodeProjectileDetonate30({
      objectIndex: det.projectileId & 0x1ff,
      position: det.position,
    });
    const hdr = parseBitstreamHeader(pkt30);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_PROJECTILE_DETONATE);
    assert.equal(pkt30.length, 16);
  });
});
