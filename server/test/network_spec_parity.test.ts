import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tryLoadMapFloorSampler } from "../src/game/bsp.js";
import {
  MSG_ITEM_CREATE,
  MSG_MOTD,
  MSG_PLAYER_ADD,
  MSG_PLAYER_STATS,
  MSG_PLAYER_UNIT_BIND,
  MSG_REMOTE_PLAYER_ACTION_UPDATE,
  MSG_REMOTE_PLAYER_STATE,
  MSG_REMOTE_PLAYER_VEHICLE_POS,
  MSG_REMOTE_PLAYER_VEHICLE_STATE,
  MSG_SLAYER_SCOREBOARD,
  MSG_UNIT_ACTIVE_WEAPON,
  MSG_UNIT_CREATE,
  MSG_VEHICLE_CREATE,
  MSG_VEHICLE_CREATE_1C,
  MSG_WEAPON_CREATE,
  decodeSlayerScoreboard10,
  decodeUnitUpdate04,
  encodeItemCreate1f,
  encodeMotd36,
  encodePlayerAdd07,
  encodePlayerStats15,
  encodePlayerUnitBind08,
  encodeRemotePlayerActionUpdate26,
  encodeRemotePlayerState29,
  encodeRemotePlayerVehiclePos28,
  encodeRemotePlayerVehicleState2a,
  encodeSlayerScoreboard10,
  encodeUnitActiveWeapon1b,
  encodeUnitCreate1d,
  encodeUnitUpdate04,
  encodeVehicleCreate1c,
  encodeVehicleCreate1e,
  encodeWeaponCreate20,
} from "../src/game/messages.js";
import { buildInitialSnapshotPlan } from "../src/game/snapshot.js";
import { WorldState } from "../src/game/world.js";
import { BitReader, BitWriter, parseBitstreamHeader } from "../src/net/bitstream.js";
import {
  CONTROL_FLAG_GRENADE,
  CONTROL_FLAG_SECONDARY_TRIGGER,
  readAngularVelocity,
  readLocalityPosition,
  readNormal8,
  readTranslationalVelocity,
  writeAngularVelocity,
  writeLocalityPosition,
  writeNormal8,
  writeTranslationalVelocity,
} from "../src/net/codecs.js";

describe("HALO_CE_NETWORK_SPEC Parity: Wire Codecs (§4.2)", () => {
  it("writeNormal8 uses +0.5f rounding instead of truncation", () => {
    const w = new BitWriter();
    writeNormal8(w, { x: 1, y: 0, z: 0 }); // ang1 = pi/2 -> 0.5 * 0xfffff = 524287.5 -> 524288 (0x80000)
    assert.equal(w.bitLength, 40);
    const r = new BitReader(w.toBuffer());
    assert.equal(r.readBits(20), 0x80000);
    const decoded = readNormal8(new BitReader(w.toBuffer()));
    assert.ok(Math.abs(decoded.x - 1) < 1e-4);
    assert.ok(Math.abs(decoded.y) < 1e-4);
    assert.ok(Math.abs(decoded.z) < 1e-4);
  });

  it("writeLocalityPosition checks 3D Euclidean distance <= 0.01 and writes 0 bits when skipped", () => {
    const base = { x: 10.0, y: 20.0, z: 30.0 };

    // Inside 0.01 Euclidean sphere -> returns false and writes 0 bits (no stray 0 bit)
    const wSkip = new BitWriter();
    const writtenSkip = writeLocalityPosition(
      wSkip,
      { x: 10.005, y: 20.005, z: 30.005 }, // hypot = 0.00866 <= 0.01
      base,
    );
    assert.equal(writtenSkip, false);
    assert.equal(wSkip.bitLength, 0);

    // Per-axis <= 0.01 on each axis, but 3D Euclidean > 0.01 -> MUST write delta (31 bits)
    const wCorner = new BitWriter();
    const corner = { x: 10.008, y: 20.008, z: 30.0 }; // hypot = 0.01131 > 0.01
    const writtenCorner = writeLocalityPosition(wCorner, corner, base);
    assert.equal(writtenCorner, true);
    assert.equal(wCorner.bitLength, 31);
    const decoded = readLocalityPosition(new BitReader(wCorner.toBuffer()), base);
    assert.ok(Math.abs(decoded.x - corner.x) < 0.02);
    assert.ok(Math.abs(decoded.y - corner.y) < 0.02);
  });

  it("translational_velocity and angular_velocity omit 1-bit preset flag when hasBaseline=true", () => {
    // param_2 == 0: 1-bit preset flag for zero
    const wZeroT = new BitWriter();
    writeTranslationalVelocity(wZeroT, { x: 0, y: 0, z: 0 }, false);
    assert.equal(wZeroT.bitLength, 1);
    assert.deepEqual(readTranslationalVelocity(new BitReader(wZeroT.toBuffer()), false), {
      x: 0,
      y: 0,
      z: 0,
    });

    // param_2 != 0 (LAN): raw 93 bits, even for (0,0,0)
    const wBaseTLan = new BitWriter();
    writeTranslationalVelocity(wBaseTLan, { x: 0, y: 0, z: 0 }, true);
    assert.equal(wBaseTLan.bitLength, 93);
    const decTLan = readTranslationalVelocity(new BitReader(wBaseTLan.toBuffer()), true);
    assert.ok(Math.abs(decTLan.x) < 1e-5);
    assert.ok(Math.abs(decTLan.y) < 1e-5);
    assert.ok(Math.abs(decTLan.z) < 1e-5);

    // param_2 != 0 (public): raw 48 bits
    const wBaseTPub = new BitWriter();
    writeTranslationalVelocity(
      wBaseTPub,
      { x: 12.5, y: -25.0, z: 3.25 },
      { hasBaseline: true, publicMode: true },
    );
    assert.equal(wBaseTPub.bitLength, 48);
    const decTPub = readTranslationalVelocity(new BitReader(wBaseTPub.toBuffer()), {
      hasBaseline: true,
      publicMode: true,
    });
    assert.ok(Math.abs(decTPub.x - 12.5) < 0.01);
    assert.ok(Math.abs(decTPub.y - -25.0) < 0.01);
    assert.ok(Math.abs(decTPub.z - 3.25) < 0.01);

    // Angular velocity param_2 != 0 (LAN 93b, public 48b)
    const wBaseALan = new BitWriter();
    writeAngularVelocity(wBaseALan, { x: 1.5, y: -2.25, z: 0.75 }, true);
    assert.equal(wBaseALan.bitLength, 93);
    const decALan = readAngularVelocity(new BitReader(wBaseALan.toBuffer()), true);
    assert.ok(Math.abs(decALan.x - 1.5) < 1e-5);
    assert.ok(Math.abs(decALan.y - -2.25) < 1e-5);
    assert.ok(Math.abs(decALan.z - 0.75) < 1e-5);

    const wBaseAPub = new BitWriter();
    writeAngularVelocity(
      wBaseAPub,
      { x: -0.5, y: 0.25, z: 1.0 },
      { hasBaseline: true, publicMode: true },
    );
    assert.equal(wBaseAPub.bitLength, 48);
    const decAPub = readAngularVelocity(new BitReader(wBaseAPub.toBuffer()), {
      hasBaseline: true,
      publicMode: true,
    });
    assert.ok(Math.abs(decAPub.x - -0.5) < 0.01);
    assert.ok(Math.abs(decAPub.y - 0.25) < 0.01);
    assert.ok(Math.abs(decAPub.z - 1.0) < 0.01);
  });
});

describe("HALO_CE_NETWORK_SPEC Parity: Headers, 0x10, 0x04, control_flags (§5.2, §5.4, §5.6)", () => {
  it("0x29 (H_RP 15b) is exact 192 bits / 24 bytes in PC LAN mode and 0x2a stationary is 36 bytes", () => {
    const p29 = encodeRemotePlayerState29({
      playerIndex: 15,
      updateId: 63,
      baselineId: 1,
      remoteSeq: 7,
      updateTickCount: 3,
      controlFlags: 0,
      aimNormal: { x: 1, y: 0, z: 0 },
      digitalThrottle: { forward: false, back: false, left: false, right: false },
      weaponIndex: 0,
      grenadeIndex: 0,
      position: { x: 10, y: 20, z: 3 },
    });
    assert.equal(p29.length, 24);
    const h29 = parseBitstreamHeader(p29);
    assert.ok(h29);
    assert.equal(h29.frameLength, 24);
    assert.equal(h29.messageType, MSG_REMOTE_PLAYER_STATE);
    assert.equal(h29.reader.readBits(5), 15);
    assert.equal(h29.reader.readBits(6), 63);
    assert.equal(h29.reader.readBits(1), 1);
    assert.equal(h29.reader.readBits(3), 7);

    const p2a = encodeRemotePlayerVehicleState2a({
      playerIndex: 16,
      updateId: 10,
      baselineId: 1,
      remoteSeq: 7,
      updateTickCount: 2,
      controlFlags: 0,
      aimNormal: { x: 1, y: 0, z: 0 },
      digitalThrottle: { forward: false, back: false, left: false, right: false },
      weaponIndex: 0,
      grenadeIndex: 0,
      objectIndex: 55,
      position: { x: 10, y: 20, z: 3 },
    });
    assert.equal(p2a.length, 36); // 283 bits -> 36 bytes (5 pad bits)
    const h2a = parseBitstreamHeader(p2a);
    assert.ok(h2a);
    assert.equal(h2a.frameLength, 36);
    assert.equal(h2a.messageType, MSG_REMOTE_PLAYER_VEHICLE_STATE);
  });

  it("0x10 Slayer scoreboard puts team scores first (+0x40) and player scores second (+0x00)", () => {
    const world = new WorldState(null);
    const p0 = world.spawnPlayer(0, "RedOne", 0);
    p0.score = 7;
    world.teamScores[0] = 12;
    world.teamScores[1] = 5;

    const { teamScores, playerScores } = world.getSlayerScores();
    assert.equal(teamScores[0], 12);
    assert.equal(teamScores[1], 5);
    assert.equal(playerScores[0], 7);

    const pkt = encodeSlayerScoreboard10(teamScores, playerScores);
    const dec = decodeSlayerScoreboard10(pkt);
    assert.ok(dec);
    assert.equal(dec.teamScores[0], 12);
    assert.equal(dec.teamScores[1], 5);
    assert.equal(dec.playerScores[0], 7);
  });

  it("0x04 encodes shield_stunned polarity (1 = stunned / recharge delayed, 0 = not stunned)", () => {
    const stunnedPkt = encodeUnitUpdate04({
      objectIndex: 10,
      grenades: { frag: 2, plasma: 1 },
      shieldStunned: true,
    });
    const notStunnedPkt = encodeUnitUpdate04({
      objectIndex: 10,
      grenades: { frag: 2, plasma: 1 },
      shieldStunned: false,
    });
    assert.equal(decodeUnitUpdate04(stunnedPkt)?.shieldStunned, true);
    assert.equal(decodeUnitUpdate04(notStunnedPkt)?.shieldStunned, false);
  });

  it("control_flags bit 13 (0x2000) throws grenade while bit 12 (0x1000) secondary_trigger does not", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const initialFrags = p.grenadeCounts.frag;

    // Bit 12 (secondary_trigger) must NOT throw a grenade
    p.controlFlags = CONTROL_FLAG_SECONDARY_TRIGGER;
    world.stepPlayer(0);
    assert.equal(p.grenadeCounts.frag, initialFrags);
    assert.equal(
      world.drainEvents().filter((e) => e.type === "grenade_thrown").length,
      0,
    );

    // Clear and press bit 13 (throw_grenade) -> MUST throw a grenade
    p.controlFlags = 0;
    world.stepPlayer(0);
    p.controlFlags = CONTROL_FLAG_GRENADE;
    world.stepPlayer(0);
    assert.equal(p.grenadeCounts.frag, initialFrags - 1);
    assert.equal(
      world.drainEvents().filter((e) => e.type === "grenade_thrown").length,
      1,
    );
  });
});

describe("HALO_CE_NETWORK_SPEC Parity: Snapshot Padding & Two-Pass Order (§3.3, §4.1)", () => {
  it("all snapshot encoders satisfy frameLength === buf.length and 0 <= padBits <= 7", () => {
    const cases: Array<{ label: string; buf: Buffer; expectedMsg: number; expectedBits: number }> = [
      {
        label: "0x36 MOTD",
        buf: encodeMotd36("Welcome"),
        expectedMsg: MSG_MOTD,
        expectedBits: 19 + 8 + 7 * 8,
      },
      {
        label: "0x20 WeaponCreate (vel=0)",
        buf: encodeWeaponCreate20({
          definitionIndex: 0xe6000001,
          objectIndex: 10,
          playerIndex: 1,
          position: { x: 1, y: 2, z: 3 },
        }),
        expectedMsg: MSG_WEAPON_CREATE,
        expectedBits: 377,
      },
      {
        label: "0x1d UnitCreate (vel=0)",
        buf: encodeUnitCreate1d({
          objectIndex: 11,
          playerIndex: 1,
          position: { x: 1, y: 2, z: 3 },
        }),
        expectedMsg: MSG_UNIT_CREATE,
        expectedBits: 682,
      },
      {
        label: "0x1c VehicleCreate (0-vel)",
        buf: encodeVehicleCreate1c({
          definitionIndex: 0xe6000002,
          objectIndex: 12,
          position: { x: 1, y: 2, z: 3 },
        }),
        expectedMsg: MSG_VEHICLE_CREATE_1C,
        expectedBits: 312,
      },
      {
        label: "0x1f ItemCreate (0-vel)",
        buf: encodeItemCreate1f({
          definitionIndex: 0xe6000003,
          objectIndex: 13,
          playerIndex: 0,
          position: { x: 1, y: 2, z: 3 },
        }),
        expectedMsg: MSG_ITEM_CREATE,
        expectedBits: 308,
      },
      {
        label: "0x1e ProjectileCreate (0-vel)",
        buf: encodeVehicleCreate1e({
          definitionIndex: 0xe6000004,
          objectIndex: 14,
          position: { x: 1, y: 2, z: 3 },
        }),
        expectedMsg: MSG_VEHICLE_CREATE,
        expectedBits: 273,
      },
      {
        label: "0x07 PlayerAdd",
        buf: encodePlayerAdd07({
          machineSlot: 0,
          playerDatum: 0xe1000000,
          playerIndex: 1,
          playerInfo: 0,
        }),
        expectedMsg: MSG_PLAYER_ADD,
        expectedBits: 96,
      },
      {
        label: "0x15 PlayerStats",
        buf: encodePlayerStats15({ playerIndex: 1 }),
        expectedMsg: MSG_PLAYER_STATS,
        expectedBits: 313,
      },
      {
        label: "0x08 PlayerUnitBind",
        buf: encodePlayerUnitBind08({ playerIndex: 1, bipedObjectIndex: 11 }),
        expectedMsg: MSG_PLAYER_UNIT_BIND,
        expectedBits: 174,
      },
      {
        label: "0x1b UnitActiveWeapon",
        buf: encodeUnitActiveWeapon1b({ unitObjectIndex: 11, weaponObjectIndex: 10, flag: true }),
        expectedMsg: MSG_UNIT_ACTIVE_WEAPON,
        expectedBits: 38,
      },
      {
        label: "0x10 SlayerScoreboard",
        buf: encodeSlayerScoreboard10(),
        expectedMsg: MSG_SLAYER_SCOREBOARD,
        expectedBits: 1043,
      },
      {
        label: "0x26 ActionUpdate (N=1)",
        buf: encodeRemotePlayerActionUpdate26(0, 0, 0, { playerIndex: 1, updateTickCount: 1 }),
        expectedMsg: MSG_REMOTE_PLAYER_ACTION_UPDATE,
        expectedBits: 100,
      },
      {
        label: "0x28 RemoteVehiclePos (0-vel)",
        buf: encodeRemotePlayerVehiclePos28({
          playerIndex: 2,
          updateId: 1,
          remoteSeq: 3,
          objectIndex: 12,
          position: { x: 1, y: 2, z: 3 },
        }),
        expectedMsg: MSG_REMOTE_PLAYER_VEHICLE_POS,
        expectedBits: 19 + 14 + 9 + 93 + 1 + 1 + 40 + 40,
      },
    ];

    for (const c of cases) {
      const hdr = parseBitstreamHeader(c.buf);
      assert.ok(hdr, `${c.label}: failed to parse header`);
      assert.equal(hdr.messageType, c.expectedMsg, `${c.label}: messageType mismatch`);
      assert.equal(hdr.frameLength, c.buf.length, `${c.label}: frameLength !== buf.length`);
      const padBits = c.buf.length * 8 - c.expectedBits;
      assert.ok(
        padBits >= 0 && padBits <= 7,
        `${c.label}: padBits=${padBits} out of [0, 7] (bytes=${c.buf.length}, bits=${c.expectedBits})`,
      );
    }
  });

  it("buildInitialSnapshotPlan enforces §3.3 two-pass weapon-before-vehicle order", () => {
    const floorSampler = tryLoadMapFloorSampler("bloodgulch");
    const world = new WorldState(floorSampler);
    // Spawn an existing player before a second player joins
    world.spawnPlayer(0, "HostPlayer", 0);

    const plan = buildInitialSnapshotPlan(world, 1, "JoiningPlayer", 1, "Welcome", 7);
    const unicastIds = plan.unicastPackets.map((p) => p.msgId);
    const broadcastIds = plan.broadcastPackets.map((p) => p.msgId);

    // 1. MOTD (0x36) is first
    assert.equal(unicastIds[0], MSG_MOTD);

    // 2. All Pass 1 weapons (0x20) strictly precede ANY Pass 2 object (0x1d, 0x1c, 0x1f, 0x1e)
    const lastWeaponIdx = unicastIds.lastIndexOf(MSG_WEAPON_CREATE);
    assert.ok(lastWeaponIdx > 0, "expected at least one 0x20 weapon in Pass 1");
    const pass2Ids = new Set([
      MSG_UNIT_CREATE,
      MSG_VEHICLE_CREATE_1C,
      MSG_ITEM_CREATE,
      MSG_VEHICLE_CREATE,
    ]);
    const firstPass2Idx = unicastIds.findIndex((id) => pass2Ids.has(id));
    assert.ok(firstPass2Idx > lastWeaponIdx, `Pass 1 0x20 (last=${lastWeaponIdx}) must precede Pass 2 (first=${firstPass2Idx})`);

    // If vehicles exist on bloodgulch, verify 0x20 strictly precedes 0x1c
    const firstVehicleIdx = unicastIds.indexOf(MSG_VEHICLE_CREATE_1C);
    if (firstVehicleIdx !== -1) {
      assert.ok(lastWeaponIdx < firstVehicleIdx, "all 0x20 weapons must precede 0x1c vehicles");
    }

    // 3. Existing player 0x07 -> 0x15 -> 0x08 comes after Pass 2, followed by 0x10 scoreboard
    const lastPass2Idx = unicastIds.reduce((acc, id, i) => (pass2Ids.has(id) ? i : acc), -1);
    const existing07Idx = unicastIds.indexOf(MSG_PLAYER_ADD);
    const existing15Idx = unicastIds.indexOf(MSG_PLAYER_STATS);
    const existing08Idx = unicastIds.indexOf(MSG_PLAYER_UNIT_BIND);
    const scoreboard10Idx = unicastIds.indexOf(MSG_SLAYER_SCOREBOARD);
    assert.ok(existing07Idx > lastPass2Idx);
    assert.ok(existing15Idx > existing07Idx);
    assert.ok(existing08Idx > existing15Idx);
    assert.ok(scoreboard10Idx > existing08Idx);

    // 4. Broadcast new player: 0x07 -> 0x15 -> 0x20 (weapons) -> 0x1d (biped) -> 0x08 (bind)
    const new07Idx = broadcastIds.indexOf(MSG_PLAYER_ADD);
    const new15Idx = broadcastIds.indexOf(MSG_PLAYER_STATS);
    const newFirst20Idx = broadcastIds.indexOf(MSG_WEAPON_CREATE);
    const newLast20Idx = broadcastIds.lastIndexOf(MSG_WEAPON_CREATE);
    const new1dIdx = broadcastIds.indexOf(MSG_UNIT_CREATE);
    const new08Idx = broadcastIds.indexOf(MSG_PLAYER_UNIT_BIND);
    assert.equal(new07Idx, 0);
    assert.equal(new15Idx, 1);
    assert.ok(newFirst20Idx > new15Idx);
    assert.ok(new1dIdx > newLast20Idx, "new player 0x20 weapons must precede 0x1d biped");
    assert.ok(new08Idx > new1dIdx, "new player 0x1d biped must precede 0x08 bind");

    // 5. Initial 0x26 has joining player's 1-based playerIndex = 2
    assert.ok(plan.initialAction26);
    const h26 = parseBitstreamHeader(plan.initialAction26.payload);
    assert.ok(h26);
    assert.equal(h26.messageType, MSG_REMOTE_PLAYER_ACTION_UPDATE);
    assert.equal(h26.reader.readBits(4), 0);
    assert.equal(h26.reader.readBits(5), 2); // slot 1 -> player_index 2

    // 6. Every generated packet has exact frameLength === payload.length
    for (const pkt of [
      ...plan.unicastPackets,
      ...plan.broadcastPackets,
      plan.initialAction26,
    ]) {
      const hdr = parseBitstreamHeader(pkt.payload);
      assert.ok(hdr);
      assert.equal(hdr.frameLength, pkt.payload.length);
      assert.equal(hdr.messageType, pkt.msgId);
    }
  });
});
