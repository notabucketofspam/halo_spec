import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodeLocalPlayerPos23,
  decodeLocalPlayerVehicleUpdate24,
  decodeRemotePlayerActionUpdate26,
  decodeRemotePlayerState29,
  decodeRemotePlayerVehicleState2a,
  encodeLocalPlayerPos23,
  encodeLocalPlayerVehicleUpdate24,
} from "../src/game/messages.js";
import {
  LOCAL_POS_UPDATE_INTERVAL_TICKS,
  VEHICLE_SEAT_FLAG_DRIVER,
  VEHICLE_TYPE_JEEP,
  WorldState,
} from "../src/game/world.js";
import type { MapSpawnPoint, VehicleDef } from "../src/game/bsp.js";
import { CONTROL_FLAG_CROUCH, CONTROL_FLAG_JUMP } from "../src/net/codecs.js";

function makeSpawn(x: number, y: number, z: number, teamIndex = 0): MapSpawnPoint {
  return {
    x,
    y,
    z,
    facing: 0,
    teamIndex,
    bspIndex: 0,
    type0: 12,
    type1: 0,
    type2: 0,
    type3: 0,
  };
}

function makeTestWarthogDef(): VehicleDef {
  return {
    datum: 0xe2000100,
    name: "vehicles\\warthog\\mp_warthog",
    vehicleType: VEHICLE_TYPE_JEEP,
    boundingRadius: 1.5,
    maxForwardSpeed: 0.3,
    maxReverseSpeed: 0.15,
    speedAccel: 0.01,
    speedDecel: 0.02,
    maxLeftTurn: 0.5,
    maxRightTurn: 0.5,
    wheelCircumference: 2.0,
    turnRate: 0.1,
    airGravityScale: 1.0,
    flipMessage: 0,
    seats: [
      {
        index: 0,
        flags: VEHICLE_SEAT_FLAG_DRIVER,
        label: "W-driver",
        markerName: "driver",
        yawRate: 1.0,
        pitchRate: 1.0,
        minPitch: -0.5,
        maxPitch: 0.5,
      },
    ],
    weapons: [],
    physics: {
      radius: 1.5,
      momentScale: 1.0,
      mass: 100.0,
      centerOfMass: { x: 0, y: 0, z: 0 },
      density: 1.0,
      gravityScale: 1.0,
      groundFriction: 0.5,
      groundDepth: 0.2,
      groundDampFraction: 0.5,
      groundNormalK1: 0.7,
      groundNormalK0: 0.5,
      waterFriction: 0.5,
      waterDepth: 0.2,
      waterDensity: 1.0,
      airFriction: 0.01,
      massPoints: [],
    },
  };
}

/**
 * Mirrors `haloce.exe` `FUN_004ea330`: returns true iff `newSeq` is strictly ahead
 * of `prevSeq` by 1, 2, or 3 mod 8 (or `prevSeq === -1` for the first packet).
 */
function haloCeAcceptsRemoteSeq(prevSeq: number, newSeq: number): boolean {
  if (prevSeq === -1) return true;
  const diff = (newSeq & 0x07) - prevSeq;
  if (prevSeq < (newSeq & 0x07)) {
    return diff <= 3;
  }
  return diff + 8 <= 3;
}

describe("2-client live state sync (0x23/0x24, 0x26, 0x29/0x2a) & spawn separation (Pass 16b)", () => {
  it("keeps 0x23 unicast to owning peer and routes 0x29 strictly to the other synced peer at 1 tick/packet", () => {
    const world = new WorldState(null, { debugSpawn: false });
    const p0 = world.spawnPlayer(0, "John Madden", 0, 2);
    const p1 = world.spawnPlayer(1, "User_1", 1, 6);

    // Before Player 1 finishes snapshot (only slot 0 synced), no remote packets are emitted
    // and remoteSeq / remoteUpdateId do not drift.
    assert.deepEqual(world.collectRemotePlayerSyncPackets([0], false), []);
    assert.equal(p0.remoteSeq, 0);
    assert.equal(p0.remoteUpdateId, 0);

    // Feed 15 inputs for Player 0 including an anomalous updateTickCount=10 (simulating load hitch)
    // to verify 0x23 stays unicast to Player 0 and 0x29 ALWAYS emits updateTickCount=1 (no ~10x anim speed).
    let p0Local23Count = 0;
    let p1Local23Count = 0;
    for (let t = 1; t <= LOCAL_POS_UPDATE_INTERVAL_TICKS; t++) {
      world.applyInput(0, {
        updateId: t & 0x3f,
        updateTickCount: 10,
        controlFlags: CONTROL_FLAG_CROUCH,
        yaw: Math.PI / 4,
        pitch: 0.1,
        digitalThrottle: { forward: true, back: false, left: false, right: false },
      });
      world.stepPlayer(0);
      const pos23P0 = world.consumeLocalPos23Update(0);
      const pos23P1 = world.consumeLocalPos23Update(1);
      if (pos23P0) {
        p0Local23Count++;
        const wire23 = encodeLocalPlayerPos23(pos23P0.localSeq, pos23P0.updateId, pos23P0.position);
        const dec23 = decodeLocalPlayerPos23(wire23);
        assert.ok(dec23);
        assert.equal(dec23.localSeq, pos23P0.localSeq);
        assert.equal(dec23.updateId, pos23P0.updateId);
        assert.ok(Math.abs(dec23.position.x - pos23P0.position.x) < 1e-4);
      }
      if (pos23P1) {
        p1Local23Count++;
      }
    }
    assert.equal(p0Local23Count, 1, "0x23 must emit once every 15 ticks for owning Player 0");
    assert.equal(p1Local23Count, 0, "Player 1 must not receive 0x23 when idle");

    // Now both Player 0 and Player 1 are snapshot-synced ([0, 1]).
    // Run 12 consecutive server ticks while Player 1 is idle and Player 0 has moved:
    // verify BOTH directions deliver 0x29 with strictly advancing remoteSeq (accepted by FUN_004ea330)
    // and updateTickCount === 1 (never 0 or 10).
    let prevSeqP0 = -1;
    let prevSeqP1 = -1;
    let prevUidP0 = -1;
    let prevUidP1 = -1;

    for (let tick = 0; tick < 12; tick++) {
      const packets = world.collectRemotePlayerSyncPackets([0, 1], false);
      assert.equal(packets.length, 2, "Exactly 1 remote packet per live player per tick");

      const forP0 = packets.filter((p) => p.targetPlayerIndex === 0);
      const forP1 = packets.filter((p) => p.targetPlayerIndex === 1);
      assert.equal(forP0.length, 1);
      assert.equal(forP1.length, 1);

      // Strict peer isolation: Player 0's update goes ONLY to Player 1, and vice versa
      assert.deepEqual(forP0[0].recipientSlots, [1]);
      assert.deepEqual(forP1[0].recipientSlots, [0]);
      assert.equal(forP0[0].msgId, 0x29);
      assert.equal(forP1[0].msgId, 0x29);

      const decP0 = decodeRemotePlayerState29(forP0[0].payload);
      const decP1 = decodeRemotePlayerState29(forP1[0].payload);
      assert.ok(decP0 && decP1);

      // 1-based playerIndex & updateTickCount === 1
      assert.equal(decP0.playerIndex, 1);
      assert.equal(decP1.playerIndex, 2);
      assert.equal(decP0.updateTickCount, 1, "0x29 updateTickCount must be 1 per 30 Hz tick");
      assert.equal(decP1.updateTickCount, 1, "0x29 updateTickCount must be 1 per 30 Hz tick");

      // Monotonic remoteSeq accepted by haloce.exe FUN_004ea330 even when Player 1 is idle
      assert.ok(
        haloCeAcceptsRemoteSeq(prevSeqP0, decP0.remoteSeq),
        `Player 0 remoteSeq ${prevSeqP0} -> ${decP0.remoteSeq} must be accepted by FUN_004ea330`,
      );
      assert.ok(
        haloCeAcceptsRemoteSeq(prevSeqP1, decP1.remoteSeq),
        `Player 1 remoteSeq ${prevSeqP1} -> ${decP1.remoteSeq} must be accepted by FUN_004ea330`,
      );
      if (prevUidP0 !== -1) {
        assert.equal(decP0.updateId, (prevUidP0 + 1) & 0x3f);
      }
      if (prevUidP1 !== -1) {
        assert.equal(decP1.updateId, (prevUidP1 + 1) & 0x3f);
      }
      prevSeqP0 = decP0.remoteSeq;
      prevSeqP1 = decP1.remoteSeq;
      prevUidP0 = decP0.updateId;
      prevUidP1 = decP1.updateId;

      // Live position, controls, throttle & aim faithfully encoded
      assert.ok(Math.abs(decP0.position.x - p0.position.x) < 1e-2);
      assert.ok(Math.abs(decP0.position.y - p0.position.y) < 1e-2);
      assert.ok(Math.abs(decP0.position.z - p0.position.z) < 1e-2);
      assert.equal(decP0.controlFlags, CONTROL_FLAG_CROUCH);
      assert.equal(decP0.digitalThrottle.forward, true);
      assert.ok(Math.abs(decP1.position.x - p1.position.x) < 1e-2);
      assert.ok(Math.abs(decP1.position.y - p1.position.y) < 1e-2);
      assert.ok(Math.abs(decP1.position.z - p1.position.z) < 1e-2);
    }
  });

  it("routes 0x26 on intermediate vehicle ticks and 0x2a on vehicle sync ticks strictly to other peers (0x24 unicast)", () => {
    const world = new WorldState(null, { debugSpawn: false });
    const p0 = world.spawnPlayer(0, "John Madden", 0, 2);
    const p1 = world.spawnPlayer(1, "User_1", 1, 6);
    const veh = world.spawnVehicle({
      index: 0,
      def: makeTestWarthogDef(),
      position: { x: 50, y: -100, z: 2.0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
    });

    // Seat Player 0 as driver
    p0.vehicleId = veh.id;
    p0.seatIndex = 0;
    veh.occupants[0] = p0.playerIndex;
    p0.controlFlags = CONTROL_FLAG_JUMP;

    // 0x24 local vehicle update is unicast to driver (Player 0), never Player 1
    const upd24P0 = world.consumeLocalVehicle24Update(0);
    const upd24P1 = world.consumeLocalVehicle24Update(1);
    assert.ok(upd24P0);
    assert.equal(upd24P1, null);
    const dec24 = decodeLocalPlayerVehicleUpdate24(encodeLocalPlayerVehicleUpdate24(upd24P0));
    assert.ok(dec24);
    assert.equal(dec24.objectIndex, veh.objectIndex);

    // Intermediate tick (sendRemoteVehicle = false): Player 0 emits 0x26 (action-only) to Player 1 only
    const midPkts = world.collectRemotePlayerSyncPackets([0, 1], false);
    const p0Mid = midPkts.filter((p) => p.targetPlayerIndex === 0);
    assert.equal(p0Mid.length, 1, "Must never emit both 0x26 and 0x29/0x2a on the same tick");
    assert.equal(p0Mid[0].msgId, 0x26);
    assert.deepEqual(p0Mid[0].recipientSlots, [1]);
    const dec26 = decodeRemotePlayerActionUpdate26(p0Mid[0].payload);
    assert.ok(dec26);
    assert.equal(dec26.playerIndex, 1);
    assert.equal(dec26.updateTickCount, 1);
    assert.equal(dec26.controlFlags, CONTROL_FLAG_JUMP);

    // Vehicle sync tick (sendRemoteVehicle = true): Player 0 emits 0x2a to Player 1 only
    const vehPkts = world.collectRemotePlayerSyncPackets([0, 1], true);
    const p0Veh = vehPkts.filter((p) => p.targetPlayerIndex === 0);
    assert.equal(p0Veh.length, 1);
    assert.equal(p0Veh[0].msgId, 0x2a);
    assert.deepEqual(p0Veh[0].recipientSlots, [1]);
    const dec2a = decodeRemotePlayerVehicleState2a(p0Veh[0].payload);
    assert.ok(dec2a);
    assert.equal(dec2a.playerIndex, 1);
    assert.equal(dec2a.objectIndex, veh.objectIndex);
    assert.equal(dec2a.updateTickCount, 1);
    assert.equal(dec2a.remoteSeq, 1, "remoteSeq advances only on 0x29/0x2a, not 0x26");
    assert.ok(Math.abs(dec2a.position.x - 50) < 1e-2);
    assert.ok(p1.objectIndex !== p0.objectIndex);
  });

  it("spawns Player 1 cleanly apart from Player 0 in FFA Slayer (never directly in front / on top)", () => {
    // 1. Synthetic proximity weighting test in FFA (!teamPlay)
    const spOnTop = makeSpawn(0, 0, 0);
    const spTooClose = makeSpawn(1.79, 0, 0); // mimics adjacent Blood Gulch Red base spawns
    const spMid = makeSpawn(3.5, 0, 0);
    const spFar = makeSpawn(30, 0, 0);
    const synthWorld = new WorldState(null, {
      teamPlay: false,
      spawnPoints: [spOnTop, spTooClose, spMid, spFar],
      gameVariant: { teams: false },
    });
    const p0 = synthWorld.spawnPlayer(0, "John Madden", 0);
    p0.position = { x: 0, y: 0, z: 0 };

    assert.equal(synthWorld.scoreSpawnPoint(spOnTop, 1, 1), 0, "d=0 must be blocked");
    assert.equal(synthWorld.scoreSpawnPoint(spTooClose, 1, 1), 0, "FFA d<2.0 must be blocked");
    const wMid = synthWorld.scoreSpawnPoint(spMid, 1, 1);
    assert.ok(wMid > 0 && wMid < 1.0, `FFA d=3.5 should be linearly penalized, got ${wMid}`);
    assert.equal(synthWorld.scoreSpawnPoint(spFar, 1, 1), 1.0, "FFA d>5.0 should have full weight");

    // 2. Repeated spawns on default Blood Gulch spawn table: Player 1 must always spawn >= 2.0 wu away
    for (let trial = 0; trial < 20; trial++) {
      const bgWorld = new WorldState(null, { debugSpawn: false, teamPlay: false });
      const a = bgWorld.spawnPlayer(0, "John Madden", 0);
      const b = bgWorld.spawnPlayer(1, "User_1", 1);
      const dist = Math.hypot(
        b.position.x - a.position.x,
        b.position.y - a.position.y,
        b.position.z - a.position.z,
      );
      assert.ok(
        dist >= 2.0,
        `Trial ${trial}: Player 1 spawned too close to Player 0 (dist=${dist.toFixed(3)} wu)`,
      );
    }

    // 3. Fallback when all spawns are within 2.0 wu: pick the farthest spawn, never on top of Player 0
    const crowdedWorld = new WorldState(null, {
      teamPlay: false,
      spawnPoints: [makeSpawn(0, 0, 0), makeSpawn(0.5, 0, 0), makeSpawn(1.8, 0, 0)],
      gameVariant: { teams: false },
    });
    const cp0 = crowdedWorld.spawnPlayer(0, "John Madden", 0);
    cp0.position = { x: 0, y: 0, z: 0 };
    const chosen = crowdedWorld.selectWeightedSpawnPoint(1, 1);
    assert.equal(chosen.x, 1.8, "Crowded fallback must choose the farthest spawn point");
  });
});
