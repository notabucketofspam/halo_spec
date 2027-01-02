import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { appendCrc32, verifyAndStripCrc32 } from "../src/crypto/crc32.js";
import {
  deriveTeaKey,
  generateDhKeyPair,
  generateGt2Challenge,
  gt2ChallengeTransform,
} from "../src/crypto/gt2_auth.js";
import { teaDecryptPacket, teaEncryptPacket, type TeaKey } from "../src/crypto/tea.js";
import { resolveMapChecksum, xorMapChecksum } from "../src/game/checksum.js";
import {
  encodeHudGameEvent18,
  encodeLocalPlayerPos23,
  encodeObjectDelete00,
  encodePlayerAdd07,
  encodePlayerStats15,
  encodeSlayerScoreboard10,
  encodeUnitCreate1d,
  encodeVehicleUpdate05,
  encodeWeaponCreate20,
} from "../src/game/messages.js";
import {
  BITSTREAM_MSG_PROTOCOL_PARAMS,
  BITSTREAM_MSG_SERVER_INFO,
  checkPreReadyPayloadGate,
  encodeProtocolParams22,
  encodeServerInfo21,
  type RosterPlayer,
} from "../src/game/pregame.js";
import { buildInitialSnapshotPlan } from "../src/game/snapshot.js";
import { WorldState } from "../src/game/world.js";
import { parseBitstreamHeader } from "../src/net/bitstream.js";
import {
  CH0_FLAGS_NIBBLE,
  CH0_PKT_BEGIN_GAME,
  CH0_PKT_CLIENT_LOADED,
  CH0_PKT_JOIN_REQUEST,
  CH0_PKT_SERVER_CHALLENGE,
  JOIN_MAGIC_CONSTANT,
  decodeChannel0Frame,
  encodeBeginGame0a,
  encodeClientLoaded1a,
  encodeJoinGameRequest0e,
  encodeMachineRejected06,
  encodeServerChallenge04,
  encodeServerPong03,
  parseBeginGame0a,
  parseClientLoaded1a,
  parseJoinGameRequest0e,
  parseServerChallenge04,
} from "../src/net/channel0.js";
import { CONTROL_FLAG_PRIMARY_TRIGGER, CONTROL_FLAG_THROW_GRENADE } from "../src/net/codecs.js";
import {
  GT2_MAGIC_0,
  GT2_MAGIC_1,
  GT2_MSG_CLIENT_CHALLENGE,
  GT2_MSG_CLIENT_RESPONSE,
  GT2_MSG_CONNECT_ACCEPT,
  GT2_MSG_RELIABLE_DATA,
  GT2_MSG_SERVER_CHALLENGE,
  Gt2PeerSession,
} from "../src/net/gt2.js";

function buildReliableHeaderPacket(
  msgType: number,
  serial: number,
  expected: number,
  payload: Uint8Array,
): Buffer {
  const pkt = Buffer.allocUnsafe(7 + payload.length);
  pkt[0] = GT2_MAGIC_0;
  pkt[1] = GT2_MAGIC_1;
  pkt[2] = msgType;
  pkt.writeInt16BE(serial & 0x7fff, 3);
  pkt.writeInt16BE(expected & 0x7fff, 5);
  pkt.set(payload, 7);
  return pkt;
}

function connectGt2Peer(peerId: string): {
  peer: Gt2PeerSession;
  teaKey: TeaKey;
  sent: Buffer[];
} {
  const sent: Buffer[] = [];
  const peer = new Gt2PeerSession(peerId, {
    send: (buf) => sent.push(Buffer.from(buf)),
  });

  const clientChallenge = generateGt2Challenge(32);
  const clientDh = generateDhKeyPair();
  peer.handleControlOrHandshake(
    buildReliableHeaderPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, clientChallenge),
  );
  assert.equal(peer.state, "awaiting_response");
  const pkt02 = sent[0];
  assert.equal(pkt02[2], GT2_MSG_SERVER_CHALLENGE);
  const serverChallenge = pkt02.subarray(39, 71);

  peer.handleControlOrHandshake(
    buildReliableHeaderPacket(
      GT2_MSG_CLIENT_RESPONSE,
      1,
      1,
      Buffer.concat([gt2ChallengeTransform(serverChallenge), clientDh.publicKey]),
    ),
  );
  assert.equal(peer.state, "connected");
  const pkt04 = sent[1];
  assert.equal(pkt04[2], GT2_MSG_CONNECT_ACCEPT);
  const teaKey = deriveTeaKey(clientDh.privateExp, pkt04.subarray(7, 23));
  sent.length = 0;
  return { peer, teaKey, sent };
}

function decryptServerDatagram(datagram: Buffer, teaKey: TeaKey): Buffer {
  let cipher: Uint8Array;
  if (
    datagram.length >= 7 &&
    datagram[0] === GT2_MAGIC_0 &&
    datagram[1] === GT2_MAGIC_1 &&
    datagram[2] === GT2_MSG_RELIABLE_DATA
  ) {
    cipher = datagram.subarray(7);
  } else if (
    datagram.length >= 4 &&
    datagram[0] === GT2_MAGIC_0 &&
    datagram[1] === GT2_MAGIC_1 &&
    datagram[2] === GT2_MAGIC_0 &&
    datagram[3] === GT2_MAGIC_1
  ) {
    cipher = datagram.subarray(2);
  } else {
    cipher = datagram;
  }
  const decrypted = teaDecryptPacket(cipher, teaKey);
  const verified = verifyAndStripCrc32(decrypted);
  assert.ok(verified, "GT2 datagram must pass TEA decrypt + CRC-32");
  return verified;
}

describe("Pre-game CH0/CH1 handshake decode & exact 3-packet [JOIN] trace", () => {
  it("encodes and decodes CH0 0x04, CH0 0x0e, CH1 0x22, CH1 0x21, CH0 0x0a, and CH0 0x1a cleanly per HALO_CE_NETWORK_SPEC.md", () => {
    const challenge = Buffer.from("A8282BBF", "ascii");
    const mapChecksum = resolveMapChecksum("bloodgulch");

    // 1. CH0 0x04 Server Challenge
    const pkt04 = encodeServerChallenge04({
      challenge,
      fieldA: 0,
      fieldB: 0,
      mapName: "bloodgulch",
    });
    const frame04 = decodeChannel0Frame(pkt04);
    assert.ok(frame04);
    assert.equal(frame04.outerMode, 0);
    assert.equal(frame04.flagsNibble, CH0_FLAGS_NIBBLE);
    assert.equal(frame04.version, 1);
    assert.equal(frame04.packetType, CH0_PKT_SERVER_CHALLENGE);
    const parsed04 = parseServerChallenge04(frame04.payload);
    assert.ok(parsed04);
    assert.equal(parsed04.challenge.toString("ascii"), "A8282BBF");
    assert.equal(parsed04.fieldA, 0);
    assert.equal(parsed04.mapName, "bloodgulch");

    // 2. CH0 0x0e Client Join Request
    const pkt0e = encodeJoinGameRequest0e({
      magic: JOIN_MAGIC_CONSTANT,
      password: "",
      cdKeyResponse: "0".repeat(72),
      playerFlag: 0,
      playerName: "4k my dude",
      color0: 5,
      color1: 0xffff,
      metadata: Buffer.alloc(4),
      xoredMapChecksum: xorMapChecksum(mapChecksum, challenge),
    });
    const frame0e = decodeChannel0Frame(pkt0e);
    assert.ok(frame0e);
    assert.equal(frame0e.outerMode, 0);
    assert.equal(frame0e.packetType, CH0_PKT_JOIN_REQUEST);
    const parsed0e = parseJoinGameRequest0e(frame0e.payload);
    assert.ok(parsed0e);
    assert.equal(parsed0e.magic, JOIN_MAGIC_CONSTANT);
    assert.equal(parsed0e.playerName, "4k my dude");
    assert.equal(parsed0e.xoredMapChecksum >>> 0, xorMapChecksum(mapChecksum, challenge) >>> 0);

    // 3a. Join-accept packet 1: CH1 0x22 Protocol Params
    const pkt22 = encodeProtocolParams22(0);
    const hdr22 = parseBitstreamHeader(pkt22);
    assert.ok(hdr22);
    assert.equal(hdr22.outerMode, 1);
    assert.equal(hdr22.headerFlag, 0);
    assert.equal(hdr22.messageType, BITSTREAM_MSG_PROTOCOL_PARAMS);
    assert.equal(hdr22.frameLength, pkt22.length);
    assert.equal(hdr22.reader.readUint8(), 0);
    for (let i = 0; i < 64; i++) {
      assert.equal(hdr22.reader.readUint32(), 0);
    }
    assert.ok(
      hdr22.reader.bitsRemaining <= 7,
      `0x22 must have <=7 pad bits to avoid FUN_004de5d0 trailing-bytes 0x68, got ${hdr22.reader.bitsRemaining}`,
    );

    // 3b. Join-accept packet 2: CH1 0x21 Server Info & 16-slot Roster
    const world = new WorldState(null, { debugSpawn: true });
    const players: (RosterPlayer | null)[] = Array.from({ length: 16 }, () => null);
    players[0] = {
      name: "4k my dude",
      color: 5,
      icon: 0xffff,
      machineIndex: 0,
      controllerIndex: 0,
      team: 0,
      playerListIndex: 0,
    };
    const pkt21 = encodeServerInfo21({
      serverName: "HALO SERVER",
      mapName: "bloodgulch",
      variantName: world.gameVariant.name ?? world.gametype,
      gameVariant: world.gameVariant,
      serverState: 0,
      maxPlayers: 16,
      flagsWord: 0,
      players,
    });
    const hdr21 = parseBitstreamHeader(pkt21);
    assert.ok(hdr21);
    assert.equal(hdr21.outerMode, 1);
    assert.equal(hdr21.headerFlag, 0);
    assert.equal(hdr21.messageType, BITSTREAM_MSG_SERVER_INFO);
    assert.equal(hdr21.frameLength, pkt21.length);
    const r = hdr21.reader;
    assert.equal(r.readUtf16LePrefixed(7), "HALO SERVER");
    assert.equal(r.readUint32(), 0);
    assert.equal(r.readAsciiPrefixed(8), "bloodgulch");
    assert.equal(r.readUtf16LePrefixed(5), world.gameVariant.name ?? world.gametype);
    assert.equal(r.readUint32(), 2); // Slayer engine
    // universal_variant (484 bits)
    r.readBoolean();
    r.readUint8();
    r.readUint8();
    r.readUint8();
    r.readBits(9);
    r.readUint32();
    r.readBoolean();
    r.readUint8();
    r.readUint8();
    r.readUint8();
    for (let i = 0; i < 4; i++) r.readUint32();
    r.readFloat32();
    for (let i = 0; i < 5; i++) r.readUint32();
    r.readUint8();
    r.readUint32();
    r.readBoolean();
    r.readUint32();
    // game_engine_variant (56 bytes) + game_variant_flags (1 bit)
    for (let i = 0; i < 56; i++) r.readUint8();
    assert.equal(r.readBoolean(), true);
    // server_state, max_players, flagsWord, activeCount
    assert.equal(r.readUint8(), 0);
    assert.equal(r.readUint8(), 16);
    assert.equal(r.readUint16(), 0);
    assert.equal(r.readUint16(), 1);
    // 16 x network_player
    for (let i = 0; i < 16; i++) {
      const name = r.readUtf16LePrefixed(4);
      const color = r.readUint16();
      const icon = r.readUint16();
      const machineIndex = r.readUint8();
      const controllerIndex = r.readUint8();
      const team = r.readUint8();
      const playerListIndex = r.readUint8();
      if (i === 0) {
        assert.equal(name, "4k my dude");
        assert.equal(color, 5);
        assert.equal(icon, 0xffff);
        assert.equal(machineIndex, 0);
        assert.equal(controllerIndex, 0);
        assert.equal(team, 0);
        assert.equal(playerListIndex, 0);
      } else {
        assert.equal(name, "");
        assert.equal(machineIndex, 0xff);
        assert.equal(playerListIndex, 0xff);
      }
    }
    // field8..10
    assert.equal(r.readUint32(), 0);
    assert.equal(r.readUint32(), 0);
    assert.equal(r.readUint32(), 0);
    assert.ok(
      r.bitsRemaining <= 7,
      `0x21 must have <=7 pad bits to avoid FUN_004de5d0 trailing-bytes 0x68, got ${r.bitsRemaining}`,
    );

    // 3c. Join-accept packet 3: CH0 0x0a Begin Game
    const pkt0a = encodeBeginGame0a(0);
    assert.equal(pkt0a.length, 10);
    const frame0a = decodeChannel0Frame(pkt0a);
    assert.ok(frame0a);
    assert.equal(frame0a.outerMode, 0);
    assert.equal(frame0a.flagsNibble, CH0_FLAGS_NIBBLE);
    assert.equal(frame0a.packetType, CH0_PKT_BEGIN_GAME);
    const parsed0a = parseBeginGame0a(frame0a.payload);
    assert.ok(parsed0a);
    assert.equal(parsed0a.value, 0);

    // 4. CH0 0x1a Client Loaded
    const pkt1a = encodeClientLoaded1a(0);
    const frame1a = decodeChannel0Frame(pkt1a);
    assert.ok(frame1a);
    assert.equal(frame1a.outerMode, 0);
    assert.equal(frame1a.packetType, CH0_PKT_CLIENT_LOADED);
    assert.equal(parseClientLoaded1a(frame1a.payload)?.value, 0);
  });
});

describe("Single pre-ready Channel 1 gate across 15+ sim ticks (500+ ms WAN map-load window)", () => {
  it("allows only CH0 frames and CH1 0x21 before ready, and blocks CH1 0x22 and every in-game CH1 opcode", () => {
    const allowedPreReady = [
      encodeServerChallenge04({
        challenge: Buffer.from("A8282BBF", "ascii"),
        fieldA: 0,
        fieldB: 0,
        mapName: "bloodgulch",
      }),
      encodeServerPong03(100, 200),
      encodeMachineRejected06(2),
      encodeBeginGame0a(0),
      encodeServerInfo21({
        serverName: "HALO SERVER",
        mapName: "bloodgulch",
        serverState: 0,
        maxPlayers: 16,
        players: Array.from({ length: 16 }, () => null),
      }),
    ];
    for (const pkt of allowedPreReady) {
      assert.equal(checkPreReadyPayloadGate(false, pkt).allowed, true);
      assert.equal(checkPreReadyPayloadGate(true, pkt).allowed, true);
    }

    // Retail haloce.exe:0x004ef910 has DAT_006b8240 == 0, so CH1 0x22 leaves local_97 == 0
    // in FUN_004decc0 and triggers GT2 0x68 over WAN when split across a client frame boundary.
    const gate22 = checkPreReadyPayloadGate(false, encodeProtocolParams22(0));
    assert.equal(gate22.allowed, false, "CH1 0x22 must be blocked pre-ready");
    assert.equal(gate22.outerMode, 1);
    assert.equal(gate22.opcode, BITSTREAM_MSG_PROTOCOL_PARAMS);

    const blockedPreReady = [
      encodeObjectDelete00(10),
      encodeVehicleUpdate05({
        objectIndex: 12,
        sequenceNumber: 1,
        baselineId: 0,
        updateBaseline: true,
        time: 1000,
        atRest: false,
        position: { x: 1, y: 2, z: 3 },
        velocity: { x: 0, y: 0, z: 0 },
        angularVelocity: { x: 0, y: 0, z: 0 },
        forward: { x: 1, y: 0, z: 0 },
        up: { x: 0, y: 0, z: 1 },
      }),
      encodePlayerAdd07({
        playerIndex: 1,
        machineSlot: 0,
        team: 0,
        name: "P1",
      }),
      encodeSlayerScoreboard10([0, 0], new Array<number>(16).fill(0)),
      encodePlayerStats15({
        playerIndex: 1,
        stats14: new Array<number>(14).fill(0),
        realVal: 1.0,
      }),
      encodeHudGameEvent18({ playerIndex: 1, eventId: 0, targetHandle: 0xffffffff }),
      encodeUnitCreate1d({
        objectIndex: 20,
        playerIndex: 1,
        position: { x: 0, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        grenades: { frag: 2, plasma: 2 },
        healthQuantized: 7,
        shieldQuantized: 0x15,
        flag16: false,
      }),
      encodeWeaponCreate20({
        definitionIndex: 0xe384020f,
        objectIndex: 21,
        playerIndex: 1,
        parentObjectIndex: 0,
        facing: { x: 1, y: 0, z: 0 },
        position: { x: 0, y: 0, z: 0 },
        roundsLoaded: 12,
        roundsReserve: 48,
      }),
      encodeLocalPlayerPos23(1, 1, { x: 1, y: 2, z: 3 }),
    ];

    for (const pkt of blockedPreReady) {
      const pre = checkPreReadyPayloadGate(false, pkt);
      assert.equal(pre.outerMode, 1);
      assert.equal(
        pre.allowed,
        false,
        `expected CH1 0x${pre.opcode?.toString(16)} to be blocked pre-ready`,
      );
      assert.equal(checkPreReadyPayloadGate(true, pkt).allowed, true);
    }
  });

  it("sends zero in-game Channel 1 packets to a joined && !ready peer over 20 sim ticks (667 ms) while another player moves, shoots, and vehicles tick", () => {
    const world = new WorldState(null, { debugSpawn: true });

    // Peer 0: already ready and playing
    const peer0 = connectGt2Peer("198.51.100.1:2302");
    let peer0Ready = true;
    const p0 = world.spawnPlayer(0, "ReadyPlayer", 0);

    // Peer 1: completes [JOIN] (CH0 0x0e), waits 20 sim ticks (667 ms) before CH0 0x1a
    const peer1 = connectGt2Peer("172.56.32.185:58748");
    let peer1Ready = false;

    const sendGated = (
      peer: Gt2PeerSession,
      isReady: boolean,
      payload: Uint8Array,
      reliable: boolean,
    ): boolean => {
      const gate = checkPreReadyPayloadGate(isReady, payload);
      if (!gate.allowed) {
        return false;
      }
      if (reliable) {
        peer.sendReliablePayload(payload);
      } else {
        peer.sendUnreliablePayload(payload);
      }
      return true;
    };

    // Queue exact 3 [JOIN] reliable packets for Peer 1 (pendingReliable = 3)
    const roster: (RosterPlayer | null)[] = Array.from({ length: 16 }, () => null);
    roster[0] = {
      name: "ReadyPlayer",
      color: 0,
      icon: 0,
      machineIndex: 0,
      controllerIndex: 0,
      team: 0,
      playerListIndex: 0,
    };
    roster[1] = {
      name: "4k my dude",
      color: 5,
      icon: 0xffff,
      machineIndex: 1,
      controllerIndex: 0,
      team: 0,
      playerListIndex: 1,
    };
    assert.equal(sendGated(peer1.peer, peer1Ready, encodeProtocolParams22(0), true), false);
    assert.equal(
      sendGated(
        peer1.peer,
        peer1Ready,
        encodeServerInfo21({
          serverName: "HALO SERVER",
          mapName: "bloodgulch",
          variantName: world.gameVariant.name ?? world.gametype,
          gameVariant: world.gameVariant,
          serverState: 1,
          maxPlayers: 16,
          flagsWord: 0,
          players: roster,
        }),
        true,
      ),
      true,
    );
    assert.equal(sendGated(peer1.peer, peer1Ready, encodeBeginGame0a(0), true), true);
    assert.equal(peer1.peer.getPendingReliableCount(), 2);

    // Clear the 2 initial join-accept datagrams; now simulate 20 sim ticks (~667 ms WAN map load)
    peer1.sent.length = 0;
    peer0.sent.length = 0;

    // Wake a vehicle if present so vehicle updates also fire during the window
    const vehicles = world.getAllVehicles();
    if (vehicles.length > 0) {
      vehicles[0].atRest = false;
      vehicles[0].forceImmediateSync05 = true;
    }

    let blockedAttempts = 0;
    for (let tick = 1; tick <= 20; tick++) {
      world.applyInput(0, {
        updateId: tick & 0x3f,
        controlFlags:
          tick === 3
            ? CONTROL_FLAG_PRIMARY_TRIGGER
            : tick === 6
              ? CONTROL_FLAG_THROW_GRENADE
              : 0,
        yaw: 0.25 * tick,
        pitch: 0,
        digitalThrottle: { forward: true, back: false, left: false, right: false },
      });
      world.stepPlayer(0);
      world.advanceGameTick();
      world.stepRespawns();
      world.stepVehicles();
      world.stepProjectiles();
      world.stepEquipmentSpawners();
      world.stepGametypeWorld();

      const events = world.drainEvents();
      for (const _ev of events) {
        const eventPkt = encodeHudGameEvent18({
          playerIndex: 1,
          eventId: 0,
          targetHandle: 0xffffffff,
        });
        sendGated(peer0.peer, peer0Ready, eventPkt, true);
        if (!sendGated(peer1.peer, peer1Ready, eventPkt, true)) {
          blockedAttempts += 1;
        }
      }

      // Local pos 0x23 & vehicle 0x05 ticks
      const pos23 = encodeLocalPlayerPos23(tick & 0x1f, tick & 0x3f, p0.position);
      sendGated(peer0.peer, peer0Ready, pos23, false);
      if (!sendGated(peer1.peer, peer1Ready, pos23, false)) {
        blockedAttempts += 1;
      }

      if (vehicles.length > 0) {
        const v = vehicles[0];
        const pkt05 = encodeVehicleUpdate05({
          objectIndex: v.objectIndex,
          sequenceNumber: tick & 0xff,
          baselineId: 0,
          updateBaseline: true,
          time: tick * 33,
          atRest: v.atRest,
          position: v.position,
          velocity: v.velocity,
          angularVelocity: v.angularVelocity,
          forward: v.forward,
          up: v.up,
        });
        sendGated(peer0.peer, peer0Ready, pkt05, false);
        if (!sendGated(peer1.peer, peer1Ready, pkt05, false)) {
          blockedAttempts += 1;
        }
      }
    }

    // Peer 0 (ready) actively received in-game Channel 1 traffic
    assert.ok(peer0.sent.length >= 20, "ready peer should receive in-game ticks");
    // Peer 1 (joined && !ready) received ZERO in-game Channel 1 packets during the entire 20-tick window
    assert.ok(blockedAttempts >= 20, "gate must actively block attempted pre-ready CH1 sends");
    assert.equal(peer1.sent.length, 0, "joined && !ready peer must receive 0 in-game packets");

    // Now Peer 1 completes CH0 0x1a ([ready]): initial snapshot packets are allowed & decrypt cleanly
    peer1Ready = true;
    const plan = buildInitialSnapshotPlan(world, 1, "4k my dude", 0, "Welcome", 7, 5);
    assert.ok(plan.unicastPackets.length > 0);
    for (const pkt of plan.unicastPackets) {
      assert.equal(sendGated(peer1.peer, peer1Ready, pkt.payload, true), true);
    }
    assert.equal(peer1.sent.length, plan.unicastPackets.length);
    const firstDecrypted = decryptServerDatagram(peer1.sent[0], peer1.teaKey);
    const firstHdr = parseBitstreamHeader(firstDecrypted);
    assert.ok(firstHdr && firstHdr.outerMode === 1 && firstHdr.messageType === 0x36);
  });

  it("enforces the single pre-ready gate and [JOIN ->] lifecycle logging in server/src/index.ts", () => {
    const indexSrc = readFileSync(resolve(import.meta.dirname, "../src/index.ts"), "utf8");
    const directReliableMatches = indexSrc.match(/\.sendReliablePayload\(/g) ?? [];
    const directUnreliableMatches = indexSrc.match(/\.sendUnreliablePayload\(/g) ?? [];
    assert.equal(
      directReliableMatches.length,
      1,
      "only sendPeerReliable should call .sendReliablePayload()",
    );
    assert.equal(
      directUnreliableMatches.length,
      1,
      "only sendPeerUnreliable should call .sendUnreliablePayload()",
    );
    assert.doesNotMatch(
      indexSrc,
      /encodeProtocolParams22\(/,
      "server/src/index.ts must not send CH1 0x22 (retail haloce.exe:0x004ef910 has DAT_006b8240==0 and disconnects with GT2 0x68 over WAN)",
    );
    assert.doesNotMatch(indexSrc, /\[JOIN ->\] .*CH1 0x22/);
    assert.match(indexSrc, /\[JOIN ->\] .*CH1 0x21/);
    assert.match(indexSrc, /\[JOIN ->\] .*CH0 0x0a/);
  });
});
