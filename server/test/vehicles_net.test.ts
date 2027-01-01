import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { VehicleDef } from "../src/game/bsp.js";
import {
  ACTION_EVENT_ENTER_VEHICLE_A,
  MSG_LOCAL_PLAYER_VEHICLE_UPDATE,
  MSG_PLAYER_ACTION_EVENT,
  MSG_REMOTE_PLAYER_VEHICLE_POS,
  MSG_REMOTE_PLAYER_VEHICLE_STATE,
  MSG_UNIT_VEHICLE_ENTER_EXIT,
  MSG_VEHICLE_CREATE,
  MSG_VEHICLE_CREATE_1C,
  MSG_VEHICLE_UPDATE,
  NETWORK_OBJECT_INDEX_NONE,
  decodeLocalPlayerVehicleUpdate24,
  decodePlayerActionEvent0a,
  decodeRemotePlayerVehiclePos28,
  decodeRemotePlayerVehicleState2a,
  decodeUnitVehicleEnterExit09,
  decodeVehicleCreate1c,
  decodeVehicleCreate1e,
  decodeVehicleUpdate05,
  encodeLocalPlayerVehicleUpdate24,
  encodePlayerActionEvent0a,
  encodeRemotePlayerVehiclePos28,
  encodeRemotePlayerVehicleState2a,
  encodeUnitVehicleEnterExit09,
  encodeVehicleCreate1c,
  encodeVehicleCreate1e,
  encodeVehicleUpdate05,
} from "../src/game/messages.js";
import {
  CONTROL_FLAG_ACTION,
  LOCAL_PLAYER_VEHICLE_UPDATE_RATE,
  REMOTE_PLAYER_VEHICLE_UPDATE_RATE,
  VEHICLE_INCREMENTAL_RATE,
  VEHICLE_TYPE_JEEP,
  WorldState,
} from "../src/game/world.js";
import { parseBitstreamHeader } from "../src/net/bitstream.js";
import { CONTROL_FLAG_PRIMARY_TRIGGER } from "../src/net/codecs.js";

function assertClose(actual: number, expected: number, eps = 0.01): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function makeVehicleDef(overrides: Partial<VehicleDef> = {}): VehicleDef {
  return {
    datum: 0xe3d40260,
    tagIndex: 608,
    name: "vehicles\\warthog\\mp_warthog",
    flags: 0x0cd1,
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
    seats: [
      { flags: 0x14, label: "W-driver" },
      { flags: 0x60, label: "W-passenger" },
      { flags: 0x198, label: "W-gunner" },
    ],
    physicsDatum: 0xffffffff,
    physics: {
      datum: 1,
      tagIndex: 1,
      name: "warthog_phys",
      mass: 5000,
      gravityScale: 1,
      groundFriction: 0.23,
      groundDepth: 0.15,
      groundDampFrac: 0.05,
      groundNormalK1: 0.707107,
      groundNormalK0: 0.5,
      airFriction: 0.005,
      poweredMassPoints: [],
      massPointsCount: 15,
    },
    ...overrides,
  };
}

describe("Vehicle Bitstream Codecs (0x05, 0x09, 0x1e, 0x24, 0x28, 0x2a)", () => {
  it("0x05 (headered H_VEH vehicle physics update) round-trips all fields", () => {
    const pkt = encodeVehicleUpdate05({
      objectIndex: 42,
      headerField1: 3,
      headerField2: 9,
      headerFlag: true,
      time: 0x12345678,
      flag: true,
      position: { x: 100.5, y: -150.25, z: 2.5 },
      velocity: { x: 1.25, y: -0.5, z: 0.1 },
      angularVelocity: { x: 0.5, y: -1.0, z: 0.25 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_VEHICLE_UPDATE);
    assert.equal(hdr.headerFlag, 0);

    // Assert exact H_VEH (0x005aba28) wire order:
    // integer_small (8b), integer_small (8b), object_index (9b), time (32b), boolean (1b)
    assert.equal(hdr.reader.readUint8(), 3);
    assert.equal(hdr.reader.readUint8(), 9);
    assert.equal(hdr.reader.readBits(9), 42);
    assert.equal(hdr.reader.readUint32(), 0x12345678);
    assert.equal(hdr.reader.readBoolean(), true);

    const dec = decodeVehicleUpdate05(pkt);
    assert.ok(dec);
    assert.equal(dec.objectIndex, 42);
    assert.equal(dec.headerField1, 3);
    assert.equal(dec.headerField2, 9);
    assert.equal(dec.headerFlag, true);
    assert.equal(dec.time, 0x12345678);
    assert.equal(dec.flag, true);
    assert.equal(dec.atRest, true);
    assert.equal(dec.sequenceNumber, 3);
    assert.equal(dec.baselineId, 9);
    assert.equal(dec.updateBaseline, true);
    assertClose(dec.position.x, 100.5, 1e-3);
    assertClose(dec.position.y, -150.25, 1e-3);
    assertClose(dec.position.z, 2.5, 1e-3);
    assert.ok(dec.velocity);
    assertClose(dec.velocity.x, 1.25);
    assertClose(dec.velocity.y, -0.5);
    assertClose(dec.velocity.z, 0.1);
    assert.ok(dec.angularVelocity);
    assertClose(dec.angularVelocity.x, 0.5);
    assertClose(dec.angularVelocity.y, -1.0);
    assertClose(dec.angularVelocity.z, 0.25);
    assert.ok(dec.forward);
    assertClose(dec.forward.x, 1, 1e-3);
    assert.ok(dec.up);
    assertClose(dec.up.z, 1, 1e-3);
  });

  it("0x09 (unit vehicle enter/exit boolean sync) round-trips 10 body bits -> 4 bytes", () => {
    const enterPkt = encodeUnitVehicleEnterExit09({ objectIndex: 17, isExiting: false });
    // 12 (frame) + 7 (msg hdr) + 10 (body) = 29 bits -> ceil(29/8) = 4 bytes
    assert.equal(enterPkt.length, 4);
    const hdr = parseBitstreamHeader(enterPkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_UNIT_VEHICLE_ENTER_EXIT);

    const decEnter = decodeUnitVehicleEnterExit09(enterPkt);
    assert.ok(decEnter);
    assert.equal(decEnter.objectIndex, 17);
    assert.equal(decEnter.isExiting, false);

    const exitPkt = encodeUnitVehicleEnterExit09({ objectIndex: 17, isExiting: true });
    const decExit = decodeUnitVehicleEnterExit09(exitPkt);
    assert.ok(decExit);
    assert.equal(decExit.objectIndex, 17);
    assert.equal(decExit.isExiting, true);
  });

  it("0x0a vehicle enter (FUN_00473940) and 0x09 vehicle exit (FUN_0051e300) match haloceded.exe wire layout", () => {
    const enter0a = encodePlayerActionEvent0a({
      playerIndex: 1,
      subParam: 0,
      actionType: ACTION_EVENT_ENTER_VEHICLE_A,
      targetObjectIndex: 19,
      seatOrParam: 0,
      secondaryObjectIndex: NETWORK_OBJECT_INDEX_NONE,
    });
    // 12 (frame) + 7 (msg hdr) + 87 (body: 5+32+9+16+16+9) = 106 bits -> 14 bytes (6 padding bits <= 7)
    assert.equal(enter0a.length, 14);
    const hdr0a = parseBitstreamHeader(enter0a);
    assert.ok(hdr0a);
    assert.equal(hdr0a.messageType, MSG_PLAYER_ACTION_EVENT);
    assert.equal(hdr0a.headerFlag, 0);
    const dec0a = decodePlayerActionEvent0a(enter0a);
    assert.deepEqual(dec0a, {
      playerIndex: 1,
      subParam: 0,
      targetObjectIndex: 19,
      actionType: ACTION_EVENT_ENTER_VEHICLE_A,
      seatOrParam: 0,
      secondaryObjectIndex: NETWORK_OBJECT_INDEX_NONE,
    });

    const exitPkt = encodeUnitVehicleEnterExit09({ objectIndex: 17, isExiting: true });
    // 12 (frame) + 7 (msg hdr) + 9 (biped objectIndex) + 1 (immediate_exit=1) = 29 bits -> 4 bytes (3 padding bits <= 7)
    assert.equal(exitPkt.length, 4);
    const hdr = parseBitstreamHeader(exitPkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_UNIT_VEHICLE_ENTER_EXIT);
    assert.equal(hdr.headerFlag, 0);
    assert.equal(hdr.reader.readBits(9), 17);
    assert.equal(hdr.reader.readBoolean(), true);
    assert.ok(hdr.reader.bitsRemaining <= 7);
  });

  it("0x1c (vehicle create, haloce.exe FUN_00575810) round-trips all 15 fields with exact Ghidra bit lengths", () => {
    const pktStationary = encodeVehicleCreate1c({
      definitionIndex: 0xe3d40260,
      objectIndex: 19,
      field2: 0,
      playerIndex: 0,
      parentObjectIndex: 0,
      weaponObjectIndices: [0, 0, 0, 0],
      field9: 0,
      position: { x: 95.596, y: -162.313, z: 1.784 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      velocity: { x: 0, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
    });
    // 19 (frame+hdr) + 32 + 9 + 16 + 5 + 9 + 36 + 8 + 96 + 40 + 40 + 1 + 1 = 312 bits = 39 bytes
    assert.equal(pktStationary.length, 39);
    const hdr = parseBitstreamHeader(pktStationary);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_VEHICLE_CREATE_1C);

    const pktMoving = encodeVehicleCreate1c({
      definitionIndex: 0xe3d40260,
      objectIndex: 19,
      field2: 0x0012,
      playerIndex: 1,
      parentObjectIndex: 0,
      weaponObjectIndices: [10, 11, 0, 0],
      field9: 3,
      position: { x: 95.596, y: -162.313, z: 1.784 },
      forward: { x: 0, y: 1, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      velocity: { x: 1.5, y: -0.25, z: 0.1 },
      angularVelocity: { x: 0.2, y: -0.3, z: 0.4 },
    });
    // 312 + 93 + 93 = 498 bits -> 63 bytes (PC mode 31-bit velocity, DAT_00636a08 == 0)
    assert.equal(pktMoving.length, 63);

    const dec = decodeVehicleCreate1c(pktMoving);
    assert.ok(dec);
    assert.equal(dec.definitionIndex, 0xe3d40260);
    assert.equal(dec.objectIndex, 19);
    assert.equal(dec.field2, 0x0012);
    assert.equal(dec.playerIndex, 1);
    assert.equal(dec.parentObjectIndex, 0);
    assert.deepEqual(dec.weaponObjectIndices, [10, 11, 0, 0]);
    assert.equal(dec.field9, 3);
    assertClose(dec.position.x, 95.596, 1e-3);
    assertClose(dec.position.y, -162.313, 1e-3);
    assertClose(dec.position.z, 1.784, 1e-3);
    assert.ok(dec.velocity);
    assertClose(dec.velocity.x, 1.5);
    assertClose(dec.velocity.y, -0.25);
    assert.ok(dec.angularVelocity);
    assertClose(dec.angularVelocity.x, 0.2);
    assertClose(dec.angularVelocity.y, -0.3);
    assertClose(dec.angularVelocity.z, 0.4);
  });

  it("0x1e (projectile/object create) round-trips all 11 fields", () => {
    const pkt = encodeVehicleCreate1e({
      definitionIndex: 0xe3d40260,
      objectIndex: 51,
      field2: 0x0042,
      playerIndex: 2,
      parentObjectIndex: 0,
      forward: { x: 0, y: 1, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      angularVelocity: { x: -0.2, y: 0.3, z: 0.4 },
      field8: 0x7a,
      position: { x: 45.25, y: -85.5, z: 1.25 },
      velocity: { x: 0.0, y: 0.0, z: 0.0 },
    });
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_VEHICLE_CREATE);

    const dec = decodeVehicleCreate1e(pkt);
    assert.ok(dec);
    assert.equal(dec.definitionIndex, 0xe3d40260);
    assert.equal(dec.objectIndex, 51);
    assert.equal(dec.field2, 0x0042);
    assert.equal(dec.playerIndex, 2);
    assert.equal(dec.parentObjectIndex, 0);
    assert.equal(dec.field8, 0x7a);
    assertClose(dec.position.x, 45.25, 1e-3);
    assertClose(dec.position.y, -85.5, 1e-3);
    assertClose(dec.position.z, 1.25, 1e-3);
    assert.deepEqual(dec.velocity, { x: 0, y: 0, z: 0 });
    assert.ok(dec.angularVelocity);
    assertClose(dec.angularVelocity.x, -0.2);
    assertClose(dec.angularVelocity.y, 0.3);
    assertClose(dec.angularVelocity.z, 0.4);
  });

  it("0x1e uses 1-bit preset flag for zero angularVelocity (haloce.exe FUN_004ef1a0)", () => {
    const pktZero = encodeVehicleCreate1e({
      definitionIndex: 0xe3d40260,
      objectIndex: 51,
      playerIndex: 0,
      parentObjectIndex: 0,
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      field8: 0,
      position: { x: 96.5, y: -155.0, z: 1.5 },
      velocity: { x: 0, y: 0, z: 0 },
    });
    const pktNonZero = encodeVehicleCreate1e({
      definitionIndex: 0xe3d40260,
      objectIndex: 51,
      playerIndex: 0,
      parentObjectIndex: 0,
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
      angularVelocity: { x: 0.1, y: 0, z: 0 },
      field8: 0,
      position: { x: 96.5, y: -155.0, z: 1.5 },
      velocity: { x: 0, y: 0, z: 0 },
    });
    // Zero preset saves 93 bits: 273 bits (35 bytes) vs 366 bits (46 bytes) -> 11 bytes (PC mode DAT_00636a08 == 0)
    assert.equal(pktZero.length, 35);
    assert.equal(pktNonZero.length, 46);
    assert.equal(pktNonZero.length - pktZero.length, 11);
    const dec = decodeVehicleCreate1e(pktZero);
    assert.ok(dec);
    assert.deepEqual(dec.angularVelocity, { x: 0, y: 0, z: 0 });
    assertClose(dec.position.x, 96.5, 1e-3);
    assertClose(dec.position.y, -155.0, 1e-3);
    assertClose(dec.position.z, 1.5, 1e-3);
    assert.deepEqual(dec.velocity, { x: 0, y: 0, z: 0 });
  });

  it("0x24 (local player vehicle physics update) round-trips all 8 fields with exact Ghidra bit lengths", () => {
    const pktStationary = encodeLocalPlayerVehicleUpdate24({
      localSeq: 19,
      updateId: 44,
      objectIndex: 19,
      position: { x: 95.596, y: -162.313, z: 1.784 },
      velocity: { x: 0, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    // 19 (frame+hdr) + 5 + 6 + 9 + 93 + 1 + 1 + 40 + 40 = 214 bits -> ceil(214/8) = 27 bytes (2 padding bits <= 7)
    assert.equal(pktStationary.length, 27);

    const pktVelOnly = encodeLocalPlayerVehicleUpdate24({
      localSeq: 18,
      updateId: 49,
      objectIndex: 15,
      position: { x: 102.28, y: -144.531, z: 0.591 },
      velocity: { x: 0.009, y: 0.02, z: 0.0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    // 214 + 93 = 307 bits -> ceil(307/8) = 39 bytes (5 padding bits <= 7 in FUN_004de5d0)
    assert.equal(pktVelOnly.length, 39);
    const hdrVelOnly = parseBitstreamHeader(pktVelOnly);
    assert.ok(hdrVelOnly);
    assert.equal(hdrVelOnly.frameLength, 39);
    const decVelOnly = decodeLocalPlayerVehicleUpdate24(pktVelOnly);
    assert.ok(decVelOnly);
    assert.equal(decVelOnly.localSeq, 18);
    assert.equal(decVelOnly.updateId, 49);
    assert.equal(decVelOnly.objectIndex, 15);
    assertClose(decVelOnly.position.x, 102.28, 1e-4);
    assertClose(decVelOnly.position.y, -144.531, 1e-4);
    assertClose(decVelOnly.position.z, 0.591, 1e-4);
    assert.ok(decVelOnly.velocity);
    assertClose(decVelOnly.velocity.x, 0.009, 1e-5);
    assertClose(decVelOnly.velocity.y, 0.02, 1e-5);
    assertClose(decVelOnly.velocity.z, 0.0, 1e-5);
    assert.deepEqual(decVelOnly.angularVelocity, { x: 0, y: 0, z: 0 });

    const pkt = encodeLocalPlayerVehicleUpdate24({
      localSeq: 19,
      updateId: 44,
      objectIndex: 55,
      position: { x: 88.0, y: -120.0, z: 3.5 },
      velocity: { x: 0.25, y: -0.15, z: 0.0 },
      angularVelocity: { x: 0.0, y: 0.0, z: 0.75 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    // 214 + 93 + 93 = 400 bits -> ceil(400/8) = 50 bytes (0 padding bits <= 7)
    assert.equal(pkt.length, 50);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_LOCAL_PLAYER_VEHICLE_UPDATE);

    const dec = decodeLocalPlayerVehicleUpdate24(pkt);
    assert.ok(dec);
    assert.equal(dec.localSeq, 19);
    assert.equal(dec.updateId, 44);
    assert.equal(dec.objectIndex, 55);
    assertClose(dec.position.x, 88.0, 1e-3);
    assertClose(dec.position.y, -120.0, 1e-3);
    assertClose(dec.position.z, 3.5, 1e-3);
    assert.ok(dec.velocity);
    assertClose(dec.velocity.x, 0.25);
    assertClose(dec.velocity.y, -0.15);
    assert.ok(dec.angularVelocity);
    assertClose(dec.angularVelocity.z, 0.75);
  });

  it("0x05 (headered H_VEH vehicle update) stationary and moving exact bit lengths", () => {
    const pktStat = encodeVehicleUpdate05({
      objectIndex: 19,
      time: 100,
      flag: false,
      position: { x: 95.596, y: -162.313, z: 1.784 },
      velocity: { x: 0, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    // 19 (frame+hdr) + 58 (H_VEH) + 1 + 93 + 1 + 1 + 40 + 40 = 253 bits -> ceil(253/8) = 32 bytes
    assert.equal(pktStat.length, 32);

    const pktMov = encodeVehicleUpdate05({
      objectIndex: 19,
      time: 104,
      flag: false,
      position: { x: 96.0, y: -162.0, z: 1.784 },
      velocity: { x: 0.4, y: -0.2, z: 0.05 },
      angularVelocity: { x: 0.0, y: 0.0, z: 0.5 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    // 253 + 93 + 93 = 439 bits -> ceil(439/8) = 55 bytes (PC mode 31-bit velocity)
    assert.equal(pktMov.length, 55);
    const dec = decodeVehicleUpdate05(pktMov);
    assert.ok(dec);
    assert.ok(dec.velocity);
    assertClose(dec.velocity.x, 0.4);
    assert.ok(dec.angularVelocity);
    assertClose(dec.angularVelocity.z, 0.5);
  });

  it("0x05 packs H_VEH sequenceNumber (+0x05), baselineId (+0x04), ms time (+0x08), updateBaseline=true (+0x06), and atRest=0 wake bit", () => {
    const pktWake = encodeVehicleUpdate05({
      objectIndex: 35,
      sequenceNumber: 17,
      baselineId: 0,
      time: 987654,
      atRest: false,
      position: { x: 80.25, y: -120.5, z: 3.125 },
      velocity: { x: 0.35, y: -0.15, z: 0.08 },
      angularVelocity: { x: 0.02, y: 0.01, z: 0.12 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });

    const hdr = parseBitstreamHeader(pktWake);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_VEHICLE_UPDATE);
    assert.equal(hdr.headerFlag, 0, "0x05 full sync must set hf=0");

    // Exact haloce.exe:0x00636050 / haloceded.exe:0x005aba28 H_VEH wire order:
    // [seq (+0x05, 8b), baseline_id (+0x04, 8b), object_index (+0x00, 9b), time_ms (+0x08, 32b), update_baseline (+0x06, 1b)]
    assert.equal(hdr.reader.readUint8(), 17, "H_VEH[0] (+0x05) must carry sequenceNumber");
    assert.equal(hdr.reader.readUint8(), 0, "H_VEH[1] (+0x04) must carry baselineId");
    assert.equal(hdr.reader.readBits(9), 35, "H_VEH[2] (+0x00) must carry 9-bit objectIndex");
    assert.equal(hdr.reader.readUint32(), 987654, "H_VEH[3] (+0x08) must carry 32-bit ms timestamp");
    assert.equal(
      hdr.reader.readBoolean(),
      true,
      "H_VEH[4] (+0x06) update_baseline must default to true on hf=0 full sync",
    );
    // Body[0] (+0x00): at_rest boolean (0 clears vehi+0x10 & 0x20 in haloce.exe:0x00575f86)
    assert.equal(hdr.reader.readBoolean(), false, "Body[0] at_rest must be false (0) to wake vehicle");

    const dec = decodeVehicleUpdate05(pktWake);
    assert.ok(dec);
    assert.equal(dec.objectIndex, 35);
    assert.equal(dec.sequenceNumber, 17);
    assert.equal(dec.baselineId, 0);
    assert.equal(dec.time, 987654);
    assert.equal(dec.updateBaseline, true);
    assert.equal(dec.atRest, false);
  });

  it("0x1e thrown grenade encodes proj datum and non-zero throw velocity", () => {
    const pkt = encodeVehicleCreate1e({
      definitionIndex: 0xe7aa0636,
      objectIndex: 120,
      playerIndex: 1,
      parentObjectIndex: 0,
      position: { x: 98.0, y: -157.0, z: 2.3 },
      velocity: { x: 0.33, y: 0.0, z: 0.1 },
    });
    const dec = decodeVehicleCreate1e(pkt);
    assert.ok(dec);
    assert.equal(dec.definitionIndex, 0xe7aa0636);
    assert.equal(dec.objectIndex, 120);
    assert.ok(dec.velocity);
    assertClose(dec.velocity.x, 0.33);
    assertClose(dec.velocity.z, 0.1);
  });

  it("0x28 (headered H_RPOS remote player vehicle physics update) round-trips", () => {
    const pkt = encodeRemotePlayerVehiclePos28({
      playerIndex: 4,
      updateId: 21,
      remoteSeq: 6,
      objectIndex: 60,
      position: { x: 12.0, y: 34.0, z: 5.0 },
      velocity: { x: -1.0, y: 2.0, z: 0.0 },
      angularVelocity: { x: 0.1, y: -0.1, z: 0.2 },
      forward: { x: 0, y: 1, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_REMOTE_PLAYER_VEHICLE_POS);

    const dec = decodeRemotePlayerVehiclePos28(pkt);
    assert.ok(dec);
    assert.equal(dec.playerIndex, 4);
    assert.equal(dec.updateId, 21);
    assert.equal(dec.remoteSeq, 6);
    assert.equal(dec.objectIndex, 60);
    assertClose(dec.position.x, 12.0, 1e-3);
    assertClose(dec.position.y, 34.0, 1e-3);
    assertClose(dec.position.z, 5.0, 1e-3);
    assert.ok(dec.velocity);
    assertClose(dec.velocity.x, -1.0);
    assertClose(dec.velocity.y, 2.0);
  });

  it("0x2a (headered H_RP vehicle-seated remote player update) round-trips", () => {
    const pkt = encodeRemotePlayerVehicleState2a({
      playerIndex: 5,
      updateId: 33,
      baselineId: 1,
      remoteSeq: 5,
      updateTickCount: 15,
      controlFlags: CONTROL_FLAG_PRIMARY_TRIGGER,
      aimNormal: { x: 1, y: 0, z: 0 },
      digitalThrottle: { forward: true, back: false, left: true, right: false },
      fixed1Bit: 1,
      weaponIndex: 2,
      grenadeIndex: 1,
      objectIndex: 62,
      position: { x: 70.0, y: -90.0, z: 2.0 },
      velocity: { x: 0.5, y: 0.25, z: -0.1 },
      angularVelocity: { x: 0.0, y: 0.5, z: -0.5 },
      forward: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 0, z: 1 },
    });
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_REMOTE_PLAYER_VEHICLE_STATE);

    const dec = decodeRemotePlayerVehicleState2a(pkt);
    assert.ok(dec);
    assert.equal(dec.playerIndex, 5);
    assert.equal(dec.updateId, 33);
    assert.equal(dec.baselineId, 1);
    assert.equal(dec.remoteSeq, 5);
    assert.equal(dec.updateTickCount, 15);
    assert.equal(dec.controlFlags, CONTROL_FLAG_PRIMARY_TRIGGER);
    assert.deepEqual(dec.digitalThrottle, {
      forward: true,
      back: false,
      left: true,
      right: false,
    });
    assert.equal(dec.fixed1Bit, 1);
    assert.equal(dec.weaponIndex, 2);
    assert.equal(dec.grenadeIndex, 1);
    assert.equal(dec.objectIndex, 62);
    assertClose(dec.position.x, 70.0, 1e-3);
    assertClose(dec.position.y, -90.0, 1e-3);
    assertClose(dec.position.z, 2.0, 1e-3);
    assert.ok(dec.velocity);
    assertClose(dec.velocity.x, 0.5);
    assertClose(dec.velocity.y, 0.25);
  });
});

describe("WorldState Vehicle Lifecycle Events, Splatter Attribution & Sync Cadences", () => {
  it("exports verified 30 Hz vehicle sync cadence constants (15 / 15 / 4 ticks)", () => {
    assert.equal(LOCAL_PLAYER_VEHICLE_UPDATE_RATE, 15);
    assert.equal(REMOTE_PLAYER_VEHICLE_UPDATE_RATE, 15);
    assert.equal(VEHICLE_INCREMENTAL_RATE, 4);
  });

  it("emits vehicle_entered, vehicle_exited (with baseline reset), and vehicle_flipped events", () => {
    const world = new WorldState(null);
    const veh = world.spawnVehicle({
      typeIndex: 0,
      flags: 0,
      position: { x: 10, y: 10, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      def: makeVehicleDef(),
    });
    const p = world.spawnPlayer(0, "Driver", 0);
    p.position = { x: 10.5, y: 10, z: 0 };
    p.updateId = 12;

    // Enter vehicle
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    let events = world.drainEvents();
    const entered = events.find((e) => e.type === "vehicle_entered");
    assert.ok(entered && entered.type === "vehicle_entered");
    assert.equal(entered.playerIndex, 0);
    assert.equal(entered.vehicleObjectIndex, veh.objectIndex);
    assert.equal(entered.seatIndex, 0);

    // Wait out post-enter cooldown, then exit vehicle (animated 0x1b: emits 0x09 immediateExit=false immediately, detaches on timer completion)
    p.controlFlags = 0;
    for (let i = 0; i < 15; i++) {
      world.stepPlayer(0);
    }
    world.drainEvents();
    p.updateId = 25;
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    events = world.drainEvents();
    const exited = events.find((e) => e.type === "vehicle_exited");
    assert.ok(exited && exited.type === "vehicle_exited");
    assert.equal(exited.playerIndex, 0);
    assert.equal(exited.vehicleObjectIndex, veh.objectIndex);
    assert.equal(exited.seatIndex, 0);
    assert.equal(exited.immediateExit, false);
    // Complete 0x1b animation
    p.controlFlags = 0;
    for (let i = 0; i < 20 && p.vehicleId !== null; i++) {
      world.stepPlayer(0);
    }
    assert.equal(p.vehicleId, null);
    assert.equal(p.prevUpdateId, 25);
    assert.equal(
      world.drainEvents().some((e) => e.type === "vehicle_exited"),
      false,
      "no second vehicle_exited on 0x1b completion",
    );

    // Flip vehicle
    veh.up = { x: 0, y: 0, z: -1 };
    p.position = { x: 10.5, y: 10, z: 0 };
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    events = world.drainEvents();
    const flipped = events.find((e) => e.type === "vehicle_flipped");
    assert.ok(flipped && flipped.type === "vehicle_flipped");
    assert.equal(flipped.playerIndex, 0);
    assert.equal(flipped.vehicleObjectIndex, veh.objectIndex);
    assert.equal(flipped.flipDir, 1);
  });

  it("splatter deaths emit damaged and died with attackerId = driverId and cause = 'splatter'", () => {
    const world = new WorldState(null);
    const veh = world.spawnVehicle({
      typeIndex: 0,
      flags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      def: makeVehicleDef(),
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    const victim = world.spawnPlayer(1, "Victim", 1);

    // Seat driver
    driver.position = { x: 0, y: 0, z: 0 };
    world.handleVehicleAction(driver);
    world.drainEvents();

    // High-speed impact
    veh.throttle = 0.25;
    veh.velocity = { x: 0.25, y: 0, z: 0 };
    victim.position = { x: 0.5, y: 0, z: 0 };
    victim.floorZ = 0;

    world.stepVehicles();
    const events = world.drainEvents();
    const damaged = events.find((e) => e.type === "damaged");
    assert.ok(damaged && damaged.type === "damaged");
    assert.equal(damaged.playerIndex, victim.playerIndex);
    assert.equal(damaged.attackerId, driver.playerIndex);
    assert.equal(damaged.cause, "splatter");

    const died = events.find((e) => e.type === "died");
    assert.ok(died && died.type === "died");
    assert.equal(died.playerIndex, victim.playerIndex);
    assert.equal(died.attackerId, driver.playerIndex);
    assert.equal(died.cause, "splatter");
    assert.equal(driver.kills, 1);
    assert.equal(victim.deaths, 1);
  });

  it("detaches occupant and emits vehicle_exited before died when a seated player dies (FUN_00519430)", () => {
    const world = new WorldState(null);
    const veh = world.spawnVehicle({
      typeIndex: 0,
      flags: 0,
      position: { x: 15, y: 25, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      def: makeVehicleDef(),
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    driver.position = { x: 15, y: 25, z: 0 };
    world.handleVehicleAction(driver);
    world.drainEvents();
    assert.equal(veh.occupants[0], driver.playerIndex);

    world.applyDamage(driver, 9999, { cause: "rocket", instantKill: true });
    const events = world.drainEvents();
    const exitIdx = events.findIndex((e) => e.type === "vehicle_exited");
    const diedIdx = events.findIndex((e) => e.type === "died");
    assert.ok(exitIdx >= 0, "expected vehicle_exited event on seated death");
    assert.ok(diedIdx > exitIdx, "vehicle_exited must precede died");
    assert.equal(veh.occupants[0], null);
    assert.equal(driver.vehicleId, null);
    assert.equal(driver.seatIndex, -1);
  });

  it("gates 0x24 driver-only, lets passengers fall through to 0x23 with vehicle pos, shares mod-32 localSeq, and suppresses delta 0x05 while driven", () => {
    const world = new WorldState(null);
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 42.5, y: -18.25, z: 2.35 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: 0xe3d40260,
      def: makeVehicleDef(),
    });

    const driver = world.spawnPlayer(0, "Driver", 0);
    const passenger = world.spawnPlayer(1, "Passenger", 0);

    // Unoccupied vehicle: delta 0x05 is NOT suppressed
    assert.equal(world.shouldSuppressDeltaVehicleUpdate05(veh), false);

    // On-foot 0x23 advances localSeq -> 1
    driver.inputTickCounter = 15;
    const onFoot23 = world.consumeLocalPos23Update(driver.playerIndex);
    assert.ok(onFoot23);
    assert.equal(onFoot23.localSeq, 1);

    // Seat passenger ONLY in seat 1 (flags = 0x60, non-driver)
    veh.occupants[1] = passenger.playerIndex;
    passenger.vehicleId = veh.id;
    passenger.seatIndex = 1;
    passenger.inputTickCounter = 15;

    // Passenger-only: no active driver, so delta 0x05 is NOT suppressed; 0x24 is NEVER sent to passenger;
    // 0x23 falls through carrying parent vehicle position.
    assert.equal(world.shouldSuppressDeltaVehicleUpdate05(veh), false);
    assert.equal(world.consumeLocalVehicle24Update(passenger.playerIndex), null);
    const pass23 = world.consumeLocalPos23Update(passenger.playerIndex);
    assert.ok(pass23);
    assert.equal(pass23.localSeq, 1);
    assertClose(pass23.position.x, 42.5, 1e-4);
    assertClose(pass23.position.y, -18.25, 1e-4);
    assertClose(pass23.position.z, 2.35, 1e-4);

    // Seat driver in seat 0 (flags = 0x14, driver bit 0x04 set)
    veh.occupants[0] = driver.playerIndex;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;

    // Active driver: delta 0x05 IS suppressed globally; 0x23 is suppressed for driver;
    // 0x24 emits for driver sharing mod-32 localSeq (1 -> 2).
    assert.equal(world.shouldSuppressDeltaVehicleUpdate05(veh), true);
    assert.equal(world.consumeLocalPos23Update(driver.playerIndex), null);
    const drv24 = world.consumeLocalVehicle24Update(driver.playerIndex);
    assert.ok(drv24);
    assert.equal(drv24.localSeq, 2);
    assert.equal(drv24.objectIndex, veh.objectIndex);

    // Exit driver seat -> on-foot 0x23 continues shared mod-32 localSeq (2 -> 3)
    veh.occupants[0] = null;
    driver.vehicleId = null;
    driver.seatIndex = -1;
    driver.inputTickCounter = 30;
    const afterExit23 = world.consumeLocalPos23Update(driver.playerIndex);
    assert.ok(afterExit23);
    assert.equal(afterExit23.localSeq, 3);
  });

  it("arms forceImmediateSync05 when the driver detaches via forceEjectFromVehicle or animated exit completion", () => {
    const world = new WorldState(null);
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 20.0, y: -10.0, z: 1.5 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: 0xe3d40260,
      def: makeVehicleDef(),
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    driver.position = { x: 20.0, y: -10.0, z: 1.5 };

    // Enter driver seat
    world.applyInput(0, { updateId: 1, controlFlags: CONTROL_FLAG_ACTION });
    world.stepPlayer(0);
    assert.equal(driver.vehicleId, veh.id);
    assert.equal(world.shouldSuppressDeltaVehicleUpdate05(veh), true);

    // Clear flag while driven, then force-eject -> must arm forceImmediateSync05
    veh.forceImmediateSync05 = false;
    world.forceEjectFromVehicle(driver);
    assert.equal(driver.vehicleId, null);
    assert.equal(world.shouldSuppressDeltaVehicleUpdate05(veh), false);
    assert.equal(
      veh.forceImmediateSync05,
      true,
      "driver detach must arm forceImmediateSync05 for immediate post-exit 0x05 sync",
    );

    // Wait out post-exit cooldown, then re-enter and exit voluntarily via animated exit (0x1b)
    driver.position = { x: 20.0, y: -10.0, z: 1.5 };
    for (let t = 0; t < 15; t++) {
      world.applyInput(0, { updateId: (2 + t) & 0x3f, controlFlags: 0 });
      world.stepPlayer(0);
    }
    world.applyInput(0, { updateId: 18, controlFlags: CONTROL_FLAG_ACTION });
    world.stepPlayer(0);
    assert.equal(driver.vehicleId, veh.id);

    veh.forceImmediateSync05 = false;
    for (let t = 0; t < 15; t++) {
      world.applyInput(0, { updateId: (19 + t) & 0x3f, controlFlags: 0 });
      world.stepPlayer(0);
    }
    world.applyInput(0, { updateId: 35, controlFlags: CONTROL_FLAG_ACTION });
    world.stepPlayer(0);
    assert.ok(driver.vehicleExitAnimTicks > 0, "voluntary exit starts exit animation");
    for (let t = 0; t < 40 && driver.vehicleId !== null; t++) {
      world.applyInput(0, { updateId: (36 + t) & 0x3f, controlFlags: 0 });
      world.stepPlayer(0);
    }
    assert.equal(driver.vehicleId, null);
    assert.equal(
      veh.forceImmediateSync05,
      true,
      "animated driver exit completion must arm forceImmediateSync05",
    );
  });
});
