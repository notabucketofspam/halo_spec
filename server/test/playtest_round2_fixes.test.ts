import assert from "node:assert/strict";
import test from "node:test";
import { tryLoadMapFloorSampler } from "../src/game/bsp.js";
import {
  decodeLocalPlayerVehicleUpdate24,
  decodeWeaponCreate20,
  encodeLocalPlayerVehicleUpdate24,
  encodeUnitCreate1d,
  encodeWeaponCreate20,
} from "../src/game/messages.js";
import { WorldState } from "../src/game/world.js";
import { BitReader, BitWriter, parseBitstreamHeader } from "../src/net/bitstream.js";
import { CONTROL_FLAG_RELOAD, readNormal8, writeNormal8 } from "../src/net/codecs.js";

test("0x24 encode/decode exact PC bit-width round-trip", () => {
  const pkt = encodeLocalPlayerVehicleUpdate24({
    localSeq: 7,
    updateId: 42,
    objectIndex: 19,
    position: { x: 65.5, y: -120.25, z: 2.0 },
    velocity: { x: 0, y: 0, z: 0 },
    angularVelocity: { x: 0, y: 0, z: 0 },
    forward: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 0, z: 1 },
  });
  const dec = decodeLocalPlayerVehicleUpdate24(pkt);
  assert.ok(dec);
  assert.equal(dec.localSeq, 7);
  assert.equal(dec.updateId, 42);
  assert.equal(dec.objectIndex, 19);
  assert.ok(Math.abs(dec.position.x - 65.5) < 0.01);
  assert.ok(Math.abs(dec.position.y - -120.25) < 0.01);
  assert.ok(Math.abs(dec.position.z - 2.0) < 0.01);
  assert.deepEqual(dec.velocity, { x: 0, y: 0, z: 0 });
  assert.deepEqual(dec.angularVelocity, { x: 0, y: 0, z: 0 });
  assert.equal(pkt.length, 27, `expected 27B (214b) stationary 0x24 frame, got len=${pkt.length}`);
});

test("writeNormal8/readNormal8 preserves arbitrary yaw and pitch without cardinal snapping", () => {
  for (let yawDeg = 0; yawDeg < 360; yawDeg += 15) {
    for (let pitchDeg = -80; pitchDeg <= 80; pitchDeg += 20) {
      const yaw = (yawDeg * Math.PI) / 180;
      const pitch = (pitchDeg * Math.PI) / 180;
      const cosP = Math.cos(pitch);
      const src = {
        x: Math.cos(yaw) * cosP,
        y: Math.sin(yaw) * cosP,
        z: Math.sin(pitch),
      };
      const w = new BitWriter();
      writeNormal8(w, src);
      const r = new BitReader(w.toBuffer());
      const dst = readNormal8(r);
      const dot = src.x * dst.x + src.y * dst.y + src.z * dst.z;
      assert.ok(
        dot > 0.9999,
        `normal8 mismatch at yaw=${yawDeg} pitch=${pitchDeg}: dot=${dot} src=${JSON.stringify(src)} dst=${JSON.stringify(dst)}`,
      );
    }
  }
});

test("all Blood Gulch spawn points encode cleanly in 0x1d and 0x20", () => {
  const sampler = tryLoadMapFloorSampler("bloodgulch");
  assert.ok(sampler, "expected bloodgulch map floor sampler to load");
  assert.ok(sampler.spawnPoints.length > 0, "expected spawn points");

  for (let i = 0; i < sampler.spawnPoints.length; i++) {
    const sp = sampler.spawnPoints[i];
    const facing = { x: Math.cos(sp.facing), y: Math.sin(sp.facing), z: 0 };
    const pkt1d = encodeUnitCreate1d({
      objectIndex: 100 + (i % 16),
      playerIndex: 1,
      facing,
      position: { x: sp.x, y: sp.y, z: sp.z },
      velocity: { x: 0, y: 0, z: 0 },
      grenades: { frag: 2, plasma: 2 },
    });
    const hdr1d = parseBitstreamHeader(pkt1d);
    assert.ok(hdr1d && hdr1d.messageType === 0x1d, `spawn ${i} failed 0x1d header parse`);
    assert.ok(pkt1d.length > 0 && !Number.isNaN(pkt1d[0]));

    const pkt20 = encodeWeaponCreate20({
      definitionIndex: 0xe2b10144,
      objectIndex: 200 + (i % 16),
      playerIndex: 1,
      parentObjectIndex: 100 + (i % 16),
      facing,
      position: { x: sp.x, y: sp.y, z: sp.z },
      roundsLoaded: 60,
      roundsReserve: 300,
    });
    const dec20 = decodeWeaponCreate20(pkt20);
    assert.ok(dec20, `spawn ${i} failed 0x20 decode`);
    assert.equal(dec20.roundsLoaded, 60);
    assert.equal(dec20.roundsReserve, 300);
  }
});

test("trySwapGroundWeapon skips weapons already held by the player", () => {
  const sampler = tryLoadMapFloorSampler("bloodgulch");
  const world = new WorldState(sampler);
  const p = world.spawnPlayer(0, "Tester", 0);
  world.drainEvents();

  assert.ok(p.weapons.length >= 1, "expected player to spawn with a weapon");
  const held = p.weapons[0];

  // Add a fake spawner right at the player's position with the SAME definitionIndex
  world.equipmentSpawners.push({
    index: 9999,
    objectIndex: 499,
    spawn: {
      position: { x: p.position.x, y: p.position.y, z: p.position.z },
      facing: 0,
      effectiveSpawnTimeSeconds: 30,
      itemCollectionDatum: 0,
    } as never,
    active: true,
    respawnTicks: 0,
    activePermutation: {
      itemClass: "weap",
      itemDatum: held.definitionIndex,
      weight: 1,
    } as never,
    activeWeaponDef: held.def,
    activeWeaponAmmoLoaded: held.def.magSize,
    activeWeaponAmmoReserve: held.def.magSize * 2,
  });

  const swapped = world.trySwapGroundWeapon(p);
  assert.equal(swapped, false, "must not pick up or swap an already-held weapon");
  assert.equal(world.drainEvents().length, 0);
});

test("weapon reload triggers on CONTROL_FLAG_RELOAD and emits 0x20 ammo parity", () => {
  const sampler = tryLoadMapFloorSampler("bloodgulch");
  const world = new WorldState(sampler);
  const p = world.spawnPlayer(0, "Reloader", 0);
  const w = p.weapons[0];
  assert.ok(w && !w.def.isBattery, "expected ballistic starting weapon");

  w.roundsLoaded = Math.max(0, w.def.magSize - 5);
  w.roundsReserve = 120;
  p.controlFlags = CONTROL_FLAG_RELOAD;
  world.stepPlayerCombat(p);
  assert.ok(w.reloadTimer > 0, "CONTROL_FLAG_RELOAD should start reloadTimer");

  const startTimer = w.reloadTimer;
  for (let i = 0; i < startTimer; i++) {
    p.controlFlags = 0;
    world.stepPlayerCombat(p);
  }
  assert.equal(w.roundsLoaded, w.def.magSize, "reload should refill magazine");
  assert.equal(w.roundsReserve, 115, "reload should deduct from reserve");

  const pkt20 = encodeWeaponCreate20({
    definitionIndex: w.definitionIndex,
    objectIndex: w.objectIndex,
    playerIndex: 1,
    parentObjectIndex: p.objectIndex,
    position: p.position,
    roundsLoaded: w.roundsLoaded,
    roundsReserve: w.roundsReserve,
  });
  const dec20 = decodeWeaponCreate20(pkt20);
  assert.ok(dec20);
  assert.equal(dec20.roundsLoaded, w.roundsLoaded);
  assert.equal(dec20.roundsReserve, w.roundsReserve);
});
