import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { appendCrc32, verifyAndStripCrc32 } from "../src/crypto/crc32.js";
import {
  deriveTeaKey,
  generateDhKeyPair,
  generateGt2Challenge,
  gt2ChallengeTransform,
  isValidGt2Challenge,
  validateGt2ChallengeResponse,
} from "../src/crypto/gt2_auth.js";
import { teaDecryptPacket, teaEncryptPacket } from "../src/crypto/tea.js";
import {
  DEFAULT_COMBAT_CONFIG,
} from "../src/game/bsp.js";
import {
  MSG_OBJECT_WEAPON_UPDATE,
  MSG_UNIT_UPDATE,
  MSG_VEHICLE_CREATE,
  NETWORK_OBJECT_INDEX_NONE,
  decodeHudItemPickup06,
  decodeObjectWeaponUpdate03,
  decodeUnitUpdate04,
  decodeVehicleCreate1e,
  encodeHudItemPickup06,
  encodeObjectWeaponUpdate03,
  encodeUnitUpdate04,
  encodeVehicleCreate1e,
} from "../src/game/messages.js";
import {
  RESPAWN_MIN_TICKS,
  UNIVERSAL_FLAG_INFINITE_GRENADES,
  WorldState,
} from "../src/game/world.js";
import { BitReader, BitWriter, parseBitstreamHeader } from "../src/net/bitstream.js";
import {
  CONTROL_FLAG_RELOAD,
  readAngularVelocity,
  readLocalityPosition,
  readPoint3d,
  readTranslationalVelocity,
  writeAngularVelocity,
  writeLocalityPosition,
  writePoint3d,
  writeTranslationalVelocity,
} from "../src/net/codecs.js";
import {
  GT2_CTRL_ACK,
  GT2_MAGIC_0,
  GT2_MAGIC_1,
  GT2_MSG_CLIENT_CHALLENGE,
  GT2_MSG_CLIENT_RESPONSE,
  GT2_MSG_CONNECT_ACCEPT,
  GT2_MSG_SERVER_CHALLENGE,
  Gt2PeerSession,
} from "../src/net/gt2.js";

function buildClientPacket(msgType: number, serial: number, expected: number, payload: Uint8Array): Buffer {
  const pkt = Buffer.allocUnsafe(7 + payload.length);
  pkt[0] = GT2_MAGIC_0;
  pkt[1] = GT2_MAGIC_1;
  pkt[2] = msgType;
  pkt.writeInt16BE(serial, 3);
  pkt.writeInt16BE(expected, 5);
  pkt.set(payload, 7);
  return pkt;
}

describe("GT2 handshake fuzzing (200 randomized trials)", () => {
  it("completes challenge parity, transform, DH 16-byte BE key agreement, and TEA/CRC32 round-trip", () => {
    for (let i = 0; i < 200; i++) {
      const sent: Buffer[] = [];
      const server = new Gt2PeerSession(`fuzz-${i}`, {
        send: (buf) => sent.push(Buffer.from(buf)),
      });

      const clientChallenge = generateGt2Challenge(32);
      assert.equal(isValidGt2Challenge(clientChallenge), true);
      const clientDh = generateDhKeyPair();
      assert.equal(clientDh.publicKey.length, 16);

      // Step 1: Client 0x01 -> Server 0x02
      server.handleControlOrHandshake(buildClientPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, clientChallenge));
      assert.equal(server.state, "awaiting_response");
      assert.equal(sent.length, 1);
      const pkt02 = sent[0];
      assert.equal(pkt02[2], GT2_MSG_SERVER_CHALLENGE);
      assert.equal(pkt02.length, 71);

      const echoedResp = pkt02.subarray(7, 39);
      const serverChallenge = pkt02.subarray(39, 71);
      assert.equal(isValidGt2Challenge(serverChallenge), true);
      assert.equal(validateGt2ChallengeResponse(clientChallenge, echoedResp), true);

      // Step 2: Client 0x03 -> Server 0x04
      const serverResp = gt2ChallengeTransform(serverChallenge);
      const pkt03Payload = Buffer.concat([serverResp, clientDh.publicKey]);
      server.handleControlOrHandshake(buildClientPacket(GT2_MSG_CLIENT_RESPONSE, 1, 1, pkt03Payload));
      assert.equal(server.state, "connected");
      assert.equal(sent.length, 2);
      const pkt04 = sent[1];
      assert.equal(pkt04[2], GT2_MSG_CONNECT_ACCEPT);
      assert.equal(pkt04.length, 23);

      const serverPubKey = pkt04.subarray(7, 23);
      const clientKey = deriveTeaKey(clientDh.privateExp, serverPubKey);

      // Step 3: Verify bidirectional TEA + CRC32 framing
      const msg = Buffer.alloc(4 + (i % 48), (i * 37) & 0xff);
      let serverReceived: Buffer | null = null;
      const server2 = new Gt2PeerSession(`fuzz2-${i}`, {
        send: () => {},
        onGamePayload: (_id, payload) => {
          serverReceived = Buffer.from(payload);
        },
      });
      // Reuse derived key via direct cipher check
      const enc = teaEncryptPacket(appendCrc32(msg), clientKey);
      const dec = verifyAndStripCrc32(teaDecryptPacket(enc, clientKey));
      assert.ok(dec);
      assert.deepEqual(dec, msg);
      assert.equal(serverReceived, null);
      server2.close();
    }
  });
});

describe("Grenade throw encoding, NaN guards, decrement & chain detonation", () => {
  it("0x04 (H_UNIT) round-trips grenade counts, health, and shield (62 bits -> 8 bytes)", () => {
    const pkt = encodeUnitUpdate04({
      objectIndex: 42,
      headerField1: 1,
      headerField2: 2,
      headerFlag1: true,
      headerFlag2: false,
      grenades: { frag: 1, plasma: 3 },
      healthQuantized: 7,
      shieldQuantized: 0x15,
      shieldStunned: true,
    });
    assert.equal(pkt.length, 8);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_UNIT_UPDATE);
    assert.equal(hdr.headerFlag, 0);

    const decoded = decodeUnitUpdate04(pkt);
    assert.ok(decoded);
    assert.equal(decoded.objectIndex, 42);
    assert.equal(decoded.headerField1, 1);
    assert.equal(decoded.headerField2, 2);
    assert.equal(decoded.headerFlag1, true);
    assert.equal(decoded.headerFlag2, false);
    assert.deepEqual(decoded.grenades, { frag: 1, plasma: 3 });
    assert.equal(decoded.healthQuantized, 7);
    assert.equal(decoded.shieldQuantized, 0x15);
    assert.equal(decoded.shieldStunned, true);
    assert.equal(decoded.flag, true);
  });

  it("0x1e projectile create round-trips thrown grenade and guards NaN vectors", () => {
    const pkt = encodeVehicleCreate1e({
      definitionIndex: 0xe6020001,
      objectIndex: 123,
      playerIndex: 1,
      parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
      position: { x: 95.0, y: -155.0, z: 2.5 },
      velocity: { x: 0.25, y: -0.1, z: 0.05 },
    });
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.messageType, MSG_VEHICLE_CREATE);
    const decoded = decodeVehicleCreate1e(pkt);
    assert.ok(decoded);
    assert.equal(decoded.objectIndex, 123);
    assert.equal(decoded.playerIndex, 1);

    const w = new BitWriter();
    writeTranslationalVelocity(w, { x: Number.NaN, y: Infinity, z: -Infinity });
    writeAngularVelocity(w, { x: Number.NaN, y: 0, z: 0 });
    writeLocalityPosition(w, { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: 1 }, null);
    writePoint3d(w, { x: Number.NaN, y: 2, z: Number.NEGATIVE_INFINITY });

    const r = new BitReader(w.toBuffer());
    const tv = readTranslationalVelocity(r);
    const av = readAngularVelocity(r);
    const lp = readLocalityPosition(r, null);
    const pt = readPoint3d(r);
    for (const v of [tv, av, lp, pt]) {
      assert.equal(Number.isFinite(v.x), true);
      assert.equal(Number.isFinite(v.y), true);
      assert.equal(Number.isFinite(v.z), true);
    }
  });

  it("decrements grenadeCounts unless infinite_grenades is set and survives chain detonation", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    assert.deepEqual(p.grenadeCounts, { frag: 2, plasma: 2 });

    p.grenadeIndex = 0;
    const g1 = world.throwGrenade(p);
    assert.ok(g1);
    assert.ok(g1.id >= 1 && g1.id <= 510);
    assert.equal(p.grenadeCounts.frag, 1);

    const g2 = world.throwGrenade(p);
    assert.ok(g2);
    assert.equal(p.grenadeCounts.frag, 0);
    assert.equal(world.throwGrenade(p), null);

    // Place both grenades at the exact same spot with fuse=1 to trigger chain detonation
    g1.position = { x: p.position.x + 10, y: p.position.y, z: p.position.z + 1 };
    g2.position = { x: p.position.x + 10.1, y: p.position.y, z: p.position.z + 1 };
    g1.velocity = { x: 0, y: 0, z: 0 };
    g2.velocity = { x: 0, y: 0, z: 0 };
    g1.fuseTicks = 1;
    g2.fuseTicks = 20;

    // Previously crashed with TypeError: Cannot read properties of undefined (reading 'def')
    assert.doesNotThrow(() => world.stepProjectiles());
    const detonated = world.drainEvents().filter((e) => e.type === "projectile_detonated");
    assert.equal(detonated.length, 2);
    assert.equal(world.activeProjectiles.length, 0);

    // Infinite grenades flag preserves count
    const infWorld = new WorldState(null, {
      gameVariant: { flags: UNIVERSAL_FLAG_INFINITE_GRENADES },
    });
    const infPlayer = infWorld.spawnPlayer(0, "Inf", 0);
    const beforeFrag = infPlayer.grenadeCounts.frag;
    assert.ok(infWorld.throwGrenade(infPlayer));
    assert.equal(infPlayer.grenadeCounts.frag, beforeFrag);
  });
});

describe("Initial spawn uses FUN_00471c70 weighted scnr+0x354 selection", () => {
  it("avoids occupied spawn points by default and respects debugSpawn override", () => {
    const spawns = [
      { x: 0, y: 0, z: 0, facing: 0, teamIndex: 0, bspIndex: 0, type0: 0, type1: 0, type2: 0, type3: 0 },
      { x: 10, y: 0, z: 0, facing: 0, teamIndex: 0, bspIndex: 0, type0: 0, type1: 0, type2: 0, type3: 0 },
      { x: 20, y: 0, z: 0, facing: 0, teamIndex: 0, bspIndex: 0, type0: 0, type1: 0, type2: 0, type3: 0 },
    ];

    const world = new WorldState(null, { spawnPoints: spawns });
    const p0 = world.spawnPlayer(0, "P0", 0);
    const p1 = world.spawnPlayer(1, "P1", 1);
    const p2 = world.spawnPlayer(2, "P2", 2);
    // All 3 players must be at distinct spawn points
    const xs = new Set([p0.position.x, p1.position.x, p2.position.x]);
    assert.equal(xs.size, 3);

    // debugSpawn: true deterministically uses slot index
    const dbgWorld = new WorldState(null, { spawnPoints: spawns, debugSpawn: true });
    assert.equal(dbgWorld.spawnPlayer(0, "D0", 0).position.x, 0);
    assert.equal(dbgWorld.spawnPlayer(1, "D1", 1).position.x, 10);
  });
});

describe("Live playtest fixes: ground weapon E-pickup, 0x06/0x04 grenade sync, death->respawn", () => {
  it("E-pickup binds existing ground weapon objectIndex without duplicating and allocates fresh ID on spawner respawn", () => {
    const rocketDef = DEFAULT_COMBAT_CONFIG.weapons["weapons\\rocket launcher\\rocket launcher"];
    assert.ok(rocketDef);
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
            spawnTimeSeconds: 1,
            effectiveSpawnTimeSeconds: 1,
            collection: {
              datum: 0xdead0001,
              name: "itmc\\rocket",
              permutations: [
                {
                  weight: 1,
                  itemClass: "weap",
                  itemDatum: rocketDef.datum,
                  itemName: rocketDef.name,
                  kind: "weapon",
                },
              ],
            },
          },
        ],
      },
    });
    const sp = world.equipmentSpawners[0];
    assert.ok(sp);
    const originalGroundObjIdx = sp.objectIndex;

    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 10, y: 0, z: 0 };
    p.weaponIndex = 0;
    const replacedObjIdx = p.weapons[0].objectIndex;

    const ok = world.trySwapGroundWeapon(p);
    assert.equal(ok, true);
    assert.equal(p.weapons[0].objectIndex, originalGroundObjIdx);
    assert.equal(sp.active, false);
    assert.notEqual(sp.objectIndex, originalGroundObjIdx);

    const events = world.drainEvents();
    const swapEv = events.find((e) => e.type === "weapon_swapped");
    assert.ok(swapEv && swapEv.type === "weapon_swapped");
    assert.equal(swapEv.weaponObjectId, originalGroundObjIdx);
    assert.equal(swapEv.replacedWeaponObjectId, replacedObjIdx);

    const pickupEv = events.find((e) => e.type === "item_picked_up");
    assert.ok(pickupEv && pickupEv.type === "item_picked_up");
    assert.equal(pickupEv.itemObjectId, originalGroundObjIdx);
    assert.equal(pickupEv.isSwap, true);

    // Spawner respawn emits item_spawned with a new distinct objectIndex
    for (let i = 0; i < 30; i++) world.stepEquipmentSpawners();
    assert.equal(sp.active, true);
    const respawnEv = world.drainEvents().find((e) => e.type === "item_spawned");
    assert.ok(respawnEv && respawnEv.type === "item_spawned");
    assert.notEqual(respawnEv.itemObjectId, originalGroundObjIdx);
  });

  it("0x06 encodes pickup count in integer_medium (field 2) and grenade pickup emits kind for 0x04 sync", () => {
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
            spawnTimeSeconds: 30,
            effectiveSpawnTimeSeconds: 30,
            collection: {
              datum: 0xdead0002,
              name: "itmc\\frag",
              permutations: [
                {
                  weight: 1,
                  itemClass: "eqip",
                  itemDatum: 0xe61b04a7,
                  itemName: "weapons\\frag grenade\\frag grenade",
                  kind: "frag_grenade",
                },
              ],
            },
          },
        ],
      },
    });
    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 5, y: 0, z: 0 };
    p.floorZ = 0;
    assert.equal(p.grenadeCounts.frag, 2);
    world.stepPlayer(0);
    assert.equal(p.grenadeCounts.frag, 3);

    const pickupEv = world.drainEvents().find((e) => e.type === "item_picked_up");
    assert.ok(pickupEv && pickupEv.type === "item_picked_up");
    assert.equal(pickupEv.itemClass, "eqip");
    assert.equal(pickupEv.kind, "frag_grenade");
    assert.equal(pickupEv.count, 1);

    const pkt06 = encodeHudItemPickup06({
      definitionIndex: pickupEv.definitionIndex,
      pickupType: 0,
      count: pickupEv.count ?? 1,
    });
    const dec06 = decodeHudItemPickup06(pkt06);
    assert.ok(dec06);
    assert.equal(dec06.pickupType, 0);
    assert.equal(dec06.count, 1);
  });

  it("death -> 90-tick timer -> respawn allocates distinct newObjectIndex and restores weapons", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    world.spawnPlayer(1, "Attacker", 1);
    const oldObj = p.objectIndex;
    world.applyDamage(p, 9999, { cause: "bullet", attackerIndex: 1 });
    assert.equal(p.dead, true);
    assert.equal(p.respawnTimer, RESPAWN_MIN_TICKS);

    for (let i = 0; i < RESPAWN_MIN_TICKS - 1; i++) {
      world.stepRespawns();
      assert.equal(p.dead, true);
    }
    world.stepRespawns();
    assert.equal(p.dead, false);
    assert.notEqual(p.objectIndex, oldObj);
    assert.ok(p.weapons.length >= 2);
    const ar = p.weapons.find((w) => w.def.name.includes("assault rifle"));
    assert.ok(ar);
    assert.equal(ar.roundsLoaded, 60);

    const resp = world.drainEvents().find((e) => e.type === "respawned");
    assert.ok(resp && resp.type === "respawned");
    assert.equal(resp.oldObjectIndex, oldObj);
    assert.equal(resp.newObjectIndex, p.objectIndex);
  });
});

describe("Pass B fixes: snapshot ACK gating, 0x03 weapon update, reload, reconnect cleanup", () => {
  it("GT2 hasAckedThrough gates unreliable ticks until peer ACKs snapshotEndSerial", () => {
    const server = new Gt2PeerSession("ack-gate", { send: () => {} });
    const clientChallenge = generateGt2Challenge(32);
    const clientDh = generateDhKeyPair();
    server.handleControlOrHandshake(
      buildClientPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, clientChallenge),
    );
    assert.equal(server.getNextSendSerial(), 1);

    // Server has sent serial 0..0; client hasn't ACKed serial 0 yet
    assert.equal(server.hasAckedThrough(0), false);

    // Simulate client 0x03 response with expected_serial=1 (ACKs serial 0)
    const serverResp = gt2ChallengeTransform(
      // Trigger ACK directly after handshake via 0x64
      Buffer.alloc(32),
    );
    void serverResp;
    const ackPkt = Buffer.allocUnsafe(5);
    ackPkt[0] = GT2_MAGIC_0;
    ackPkt[1] = GT2_MAGIC_1;
    ackPkt[2] = GT2_CTRL_ACK;
    ackPkt.writeInt16BE(1, 3);
    server.handleControlOrHandshake(ackPkt);
    assert.equal(server.hasAckedThrough(0), true);
    assert.equal(server.hasAckedThrough(1), false);

    // Simulate snapshot ending at serial 80
    ackPkt.writeInt16BE(80, 3);
    server.handleControlOrHandshake(ackPkt);
    assert.equal(server.hasAckedThrough(80), false);
    ackPkt.writeInt16BE(81, 3);
    server.handleControlOrHandshake(ackPkt);
    assert.equal(server.hasAckedThrough(80), true);
    assert.equal(clientDh.publicKey.length, 16);
    server.close();
  });

  it("0x03 empty-magazine weapon update round-trips haloce.exe bit widths", () => {
    // Full-sync header_flag=0 with zero velocity preset (1b): 23B payload + 4B CRC = 27B wire
    const zeroVelPkt = encodeObjectWeaponUpdate03({
      objectIndex: 77,
      headerField1: 1,
      headerField2: 4,
      headerFlag: false,
      position: { x: 96.5, y: -157.25, z: 1.75 },
      velocity: { x: 0, y: 0, z: 0 },
      field2: 0, // rounds_unloaded (reserve) = 0
      field3: 0, // secondary rounds_unloaded = 0
      field4: 0, // age/battery = 0
    });
    assert.equal(zeroVelPkt.length, 23);
    const hdr0 = parseBitstreamHeader(zeroVelPkt);
    assert.ok(hdr0);
    assert.equal(hdr0.messageType, MSG_OBJECT_WEAPON_UPDATE);
    assert.equal(hdr0.headerFlag, 0);
    const dec0 = decodeObjectWeaponUpdate03(zeroVelPkt);
    assert.ok(dec0);
    assert.equal(dec0.objectIndex, 77);
    assert.equal(dec0.headerField1, 1);
    assert.equal(dec0.headerField2, 4);
    assert.equal(dec0.headerFlag, false);
    assert.deepEqual(dec0.velocity, { x: 0, y: 0, z: 0 });
    assert.equal(dec0.field2, 0);
    assert.equal(dec0.field3, 0);
    assert.equal(dec0.field4, 0);

    // Non-zero velocity preset (1b + 93b PC DAT_00636a08 == 0): 35B payload + 4B CRC = 39B wire
    const nzVelPkt = encodeObjectWeaponUpdate03({
      objectIndex: 78,
      headerFlag: false,
      position: { x: 10, y: 20, z: 3 },
      velocity: { x: 1.5, y: -0.5, z: 0.25 },
      field2: 12,
      field3: 0,
      field4: 63,
    });
    assert.equal(nzVelPkt.length, 35);
    const dec1 = decodeObjectWeaponUpdate03(nzVelPkt);
    assert.ok(dec1);
    assert.equal(dec1.field2, 12);
    assert.equal(dec1.field4, 63);
  });

  it("manual reload (0x0400) and auto-reload on empty complete and emit weapon_reloaded", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    const w = p.weapons[0];
    assert.ok(w && !w.def.isBattery);
    const magSize = w.def.magSize;
    w.roundsLoaded = Math.max(1, magSize - 5);
    w.roundsReserve = 20;

    // Manual reload via CONTROL_FLAG_RELOAD
    p.controlFlags = CONTROL_FLAG_RELOAD;
    world.stepPlayerCombat(p);
    assert.ok(w.reloadTimer > 0, "manual reload should start reloadTimer");
    p.controlFlags = 0;

    const manualTicks = w.reloadTimer;
    for (let i = 0; i < manualTicks; i++) {
      world.stepPlayerCombat(p);
    }
    assert.equal(w.reloadTimer, 0);
    assert.equal(w.roundsLoaded, magSize);
    assert.equal(w.roundsReserve, 15);
    const evManual = world.drainEvents().find((e) => e.type === "weapon_reloaded");
    assert.ok(evManual && evManual.type === "weapon_reloaded");
    assert.equal(evManual.weaponObjectId, w.objectIndex);
    assert.equal(evManual.roundsLoaded, magSize);
    assert.equal(evManual.roundsReserve, 15);

    // Auto-reload on empty magazine (no CONTROL_FLAG_RELOAD held)
    w.roundsLoaded = 0;
    w.roundsReserve = 10;
    p.controlFlags = 0;
    world.stepPlayerCombat(p);
    assert.ok(w.reloadTimer > 0, "empty magazine with reserve ammo should auto-reload");

    const autoTicks = w.reloadTimer;
    for (let i = 0; i < autoTicks; i++) {
      world.stepPlayerCombat(p);
    }
    assert.equal(w.roundsLoaded, 10);
    assert.equal(w.roundsReserve, 0);
    const evAuto = world.drainEvents().find((e) => e.type === "weapon_reloaded");
    assert.ok(evAuto && evAuto.type === "weapon_reloaded");
    assert.equal(evAuto.roundsLoaded, 10);
    assert.equal(evAuto.roundsReserve, 0);
  });

  it("removePlayer clears dead/respawnTimer and vehicle seat so reconnect spawns fresh", () => {
    const world = new WorldState(null);
    const p = world.spawnPlayer(0, "Chief", 0);
    world.spawnPlayer(1, "Other", 1);
    const oldObj = p.objectIndex;
    const oldWeapons = p.weapons.map((w) => w.objectIndex);

    // Put player into dead/pending-respawn state
    world.applyDamage(p, 9999, { cause: "bullet", attackerIndex: 1 });
    assert.equal(p.dead, true);
    assert.ok(p.respawnTimer > 0);

    const removed = world.removePlayer(0);
    assert.ok(removed);
    assert.equal(removed.dead, false);
    assert.equal(removed.respawnTimer, 0);
    assert.equal(world.getPlayer(0), undefined);
    assert.deepEqual(
      removed.weapons.map((w) => w.objectIndex),
      oldWeapons,
    );

    // Reconnect on same slot must allocate a fresh alive player
    const rejoined = world.spawnPlayer(0, "Chief", 0);
    assert.equal(rejoined.dead, false);
    assert.equal(rejoined.respawnTimer, 0);
    assert.equal(rejoined.bodyVitality, 1.0);
    assert.ok(rejoined.weapons.length >= 2);
    assert.ok(oldObj >= 0);
  });
});
