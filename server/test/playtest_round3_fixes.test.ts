import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodeLocalPlayerVehicleUpdate24,
  decodeUnitVehicleEnterExit09,
  decodeVehicleUpdate05,
  decodeWeaponReload2b,
  encodeLocalPlayerVehicleUpdate24,
  encodeUnitVehicleEnterExit09,
  encodeVehicleUpdate05,
  encodeWeaponReload2b,
} from "../src/game/messages.js";
import {
  CONTROL_FLAG_ACTION,
  LOCAL_POS_UPDATE_INTERVAL_TICKS,
  VEHICLE_TYPE_JEEP,
  WorldState,
} from "../src/game/world.js";
import {
  CONTROL_FLAG_EXCHANGE_WEAPON,
  CONTROL_FLAG_RELOAD,
} from "../src/net/codecs.js";
import { Gt2PeerSession, type Gt2State } from "../src/net/gt2.js";

function makeWarthogWorld(): WorldState {
  const warthogDef = {
    datum: 0xe1230001,
    tagIndex: 1,
    name: "vehicles\\warthog\\mp_warthog",
    flags: 0,
    type: VEHICLE_TYPE_JEEP,
    maxForwardSpeed: 0.275,
    maxReverseSpeed: 0.12,
    speedAcceleration: 0.0028,
    speedDeceleration: 0.011,
    maxLeftTurn: 30,
    maxRightTurn: -30,
    turnRate: 1,
    flipMin: -1,
    flipMax: 1,
    seats: [{ flags: 0x14, label: "W-driver" }],
    physicsDatum: 0xffffffff,
    physics: {
      datum: 1,
      tagIndex: 1,
      name: "test_phys",
      mass: 5000,
      gravityScale: 1,
      groundFriction: 0.23,
      groundDepth: 0.15,
      groundDampFrac: 0.05,
      airFriction: 0.005,
      poweredMassPoints: [],
      massPoints: [],
    },
  };
  return new WorldState(null, {
    spawnPoints: [{ x: 10, y: 20, z: 0, facing: 0, teamIndex: 0 }],
    vehicles: {
      palette: [warthogDef],
      spawns: [
        {
          paletteIndex: 0,
          def: warthogDef,
          position: { x: 10.5, y: 20, z: 0 },
          rotation: { yaw: 0, pitch: 0, roll: 0 },
        },
      ],
    },
  });
}

describe("Playtest Round 3 Fixes", () => {
  it("flags=0x4040 while seated emits vehicle_exited only (no weapon_swapped)", () => {
    const world = makeWarthogWorld();
    const p = world.spawnPlayer(0, "Driver", 0);
    assert.ok(p.weapons.length >= 2, "player should spawn with at least 2 weapons");
    const initialWeaponSlot = p.weaponIndex;

    // Enter vehicle with E (0x4040 = ACTION | EXCHANGE_WEAPON)
    p.controlFlags = CONTROL_FLAG_ACTION | CONTROL_FLAG_EXCHANGE_WEAPON;
    p.prevControlFlags = 0;
    world.stepPlayer(0);
    const enterEvents = world.drainEvents();
    assert.ok(
      enterEvents.some((e) => e.type === "vehicle_entered"),
      "expected vehicle_entered event",
    );
    assert.equal(
      enterEvents.some((e) => e.type === "weapon_swapped"),
      false,
      "entering vehicle with 0x4040 must not emit weapon_swapped",
    );
    assert.notEqual(p.vehicleId, null);

    // Release E and wait out post-enter cooldown, then press E (0x4040) to exit
    p.controlFlags = 0;
    for (let i = 0; i < 15; i++) {
      world.stepPlayer(0);
    }
    world.drainEvents();

    p.controlFlags = CONTROL_FLAG_ACTION | CONTROL_FLAG_EXCHANGE_WEAPON;
    world.stepPlayer(0);
    const exitEvents = world.drainEvents();
    assert.ok(
      exitEvents.some((e) => e.type === "vehicle_exited" && e.immediateExit === false),
      "expected animated vehicle_exited event (immediateExit=false)",
    );
    assert.equal(
      exitEvents.some((e) => e.type === "weapon_swapped"),
      false,
      "exiting vehicle with 0x4040 must not fall through into weapon_swapped",
    );
    // Player stays attached during the 0x1b exit animation, then detaches on completion without a second 0x09.
    assert.notEqual(p.vehicleId, null);
    p.controlFlags = 0;
    for (let i = 0; i < 20 && p.vehicleId !== null; i++) {
      world.stepPlayer(0);
    }
    assert.equal(p.vehicleId, null);
    assert.equal(
      world.drainEvents().some((e) => e.type === "vehicle_exited"),
      false,
      "0x1b completion must not emit a second vehicle_exited event",
    );
    assert.equal(p.weaponIndex, initialWeaponSlot);
  });

  it("suppresses 0x23 Local Player Position while seated in a vehicle", () => {
    const world = makeWarthogWorld();
    const p = world.spawnPlayer(0, "Driver", 0);
    p.controlFlags = CONTROL_FLAG_ACTION;
    p.prevControlFlags = 0;
    world.stepPlayer(0);
    world.drainEvents();
    assert.notEqual(p.vehicleId, null);

    p.controlFlags = 0;
    for (let i = 0; i < LOCAL_POS_UPDATE_INTERVAL_TICKS * 2; i++) {
      world.stepPlayer(0);
      assert.equal(
        world.consumeLocalPos23Update(0),
        null,
        "0x23 must be suppressed while player is seated in a vehicle",
      );
    }
  });

  it("0x09 enter and exit wire round-trip", () => {
    const enterPkt = encodeUnitVehicleEnterExit09({ objectIndex: 42, isExiting: false });
    const enterDec = decodeUnitVehicleEnterExit09(enterPkt);
    assert.deepEqual(enterDec, { objectIndex: 42, isExiting: false });

    const exitPkt = encodeUnitVehicleEnterExit09({ objectIndex: 42, isExiting: true });
    const exitDec = decodeUnitVehicleEnterExit09(exitPkt);
    assert.deepEqual(exitDec, { objectIndex: 42, isExiting: true });
  });

  it("0x24 and 0x05 non-zero vel/angVel bit-exact round-trip", () => {
    const stationary24 = encodeLocalPlayerVehicleUpdate24({
      localSeq: 3,
      updateId: 12,
      objectIndex: 21,
      position: { x: 95.5, y: -150.25, z: 1.5 },
      velocity: { x: 0, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    assert.equal(stationary24.length, 27, "stationary 0x24 should be 27 bytes (214 bits in DAT_00636a08 == 0 PC mode)");

    const moving24 = encodeLocalPlayerVehicleUpdate24({
      localSeq: 4,
      updateId: 13,
      objectIndex: 21,
      position: { x: 96.25, y: -149.75, z: 1.6 },
      velocity: { x: 0.35, y: -0.12, z: 0.04 },
      angularVelocity: { x: 0.02, y: -0.05, z: 0.18 },
      forward: { x: 0.8, y: 0.6, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    assert.equal(moving24.length, 50, "moving 0x24 (non-zero vel+angVel) should be 50 bytes (400 bits in DAT_00636a08 == 0 PC mode)");
    const dec24 = decodeLocalPlayerVehicleUpdate24(moving24);
    assert.ok(dec24);
    assert.equal(dec24.localSeq, 4);
    assert.equal(dec24.updateId, 13);
    assert.equal(dec24.objectIndex, 21);
    assert.ok(Math.abs(dec24.position.x - 96.25) < 0.001);
    assert.ok(Math.abs((dec24.velocity?.x ?? 0) - 0.35) < 0.003);
    assert.ok(Math.abs((dec24.velocity?.y ?? 0) - -0.12) < 0.003);
    assert.ok(Math.abs((dec24.velocity?.z ?? 0) - 0.04) < 0.003);
    assert.ok(Math.abs((dec24.angularVelocity?.x ?? 0) - 0.02) < 0.001);
    assert.ok(Math.abs((dec24.angularVelocity?.y ?? 0) - -0.05) < 0.001);
    assert.ok(Math.abs((dec24.angularVelocity?.z ?? 0) - 0.18) < 0.001);

    const moving05 = encodeVehicleUpdate05({
      objectIndex: 21,
      time: 1234,
      flag: false,
      position: { x: 96.25, y: -149.75, z: 1.6 },
      velocity: { x: -1.25, y: 2.5, z: -0.5 },
      angularVelocity: { x: -0.1, y: 0.2, z: -0.3 },
      forward: { x: 0.8, y: 0.6, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    const dec05 = decodeVehicleUpdate05(moving05);
    assert.ok(dec05);
    assert.equal(dec05.objectIndex, 21);
    assert.equal(dec05.time, 1234);
    assert.ok(Math.abs((dec05.velocity?.x ?? 0) - -1.25) < 0.003);
    assert.ok(Math.abs((dec05.velocity?.y ?? 0) - 2.5) < 0.003);
    assert.ok(Math.abs((dec05.velocity?.z ?? 0) - -0.5) < 0.003);
    assert.ok(Math.abs((dec05.angularVelocity?.x ?? 0) - -0.1) < 0.001);
    assert.ok(Math.abs((dec05.angularVelocity?.y ?? 0) - 0.2) < 0.001);
    assert.ok(Math.abs((dec05.angularVelocity?.z ?? 0) - -0.3) < 0.001);
  });

  it("GT2 dead-peer inactivity timeout transitions to closed and triggers cleanup", () => {
    const transitions: Array<{ prev: Gt2State; next: Gt2State }> = [];
    const peer = new Gt2PeerSession("127.0.0.1:9999", {
      send() {},
      onStateChange(_id, prev, next) {
        transitions.push({ prev, next });
      },
    });
    peer.state = "connected";
    const start = peer.getLastRecvTime();
    assert.equal(peer.isTimedOut(10_000, start + 5_000), false);
    assert.equal(peer.isTimedOut(10_000, start + 10_000), true);

    peer.timeoutClose();
    assert.equal(peer.state, "closed");
    assert.deepEqual(transitions, [{ prev: "connected", next: "closed" }]);

    // Calling timeoutClose again on an already-closed peer is a no-op
    peer.timeoutClose();
    assert.equal(transitions.length, 1);
  });

  it("0x2b weapon reload event wire round-trip", () => {
    const pkt = encodeWeaponReload2b({
      objectIndex: 37,
      magazineIndex: 0,
      roundsReserve: 48,
      roundsLoaded: 9,
    });
    assert.equal(pkt.length, 10, "0x2b should be 10 bytes (16b hdr + 57b payload = 73b)");
    const dec = decodeWeaponReload2b(pkt);
    assert.deepEqual(dec, {
      objectIndex: 37,
      magazineIndex: 0,
      roundsReserve: 48,
      roundsLoaded: 9,
    });
  });

  it("manual reload (R / 0x0400) emits weapon_reload_started and transfers ammo on completion", () => {
    const world = new WorldState();
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[p.weaponIndex];
    assert.ok(w && !w.def.isBattery, "default weapon must be magazine-fed");
    const magSize = w.def.magSize;
    w.roundsLoaded = Math.max(1, magSize - 3);
    w.roundsReserve = 12;
    const preLoaded = w.roundsLoaded;
    const preReserve = w.roundsReserve;

    p.controlFlags = CONTROL_FLAG_RELOAD;
    p.prevControlFlags = 0;
    world.stepPlayerCombat(p);
    p.controlFlags = 0;
    p.prevControlFlags = CONTROL_FLAG_RELOAD;

    const startEvents = world.drainEvents();
    const startEv = startEvents.find((e) => e.type === "weapon_reload_started");
    assert.ok(startEv, "expected weapon_reload_started event");
    assert.equal(startEv.weaponObjectId, w.objectIndex);
    assert.equal(startEv.magazineIndex, 0);
    assert.equal(startEv.roundsLoaded, preLoaded);
    assert.equal(startEv.roundsReserve, preReserve);
    assert.ok(w.reloadTimer > 0, "reloadTimer should be active");

    // Advance until reload completes
    const remaining = w.reloadTimer;
    for (let i = 0; i < remaining; i++) {
      world.stepPlayerCombat(p);
    }
    const endEvents = world.drainEvents();
    const endEv = endEvents.find((e) => e.type === "weapon_reloaded");
    assert.ok(endEv, "expected weapon_reloaded event");
    assert.equal(w.roundsLoaded, magSize);
    assert.equal(w.roundsReserve, preReserve - (magSize - preLoaded));
    assert.equal(w.reloadTimer, 0);
  });
});
