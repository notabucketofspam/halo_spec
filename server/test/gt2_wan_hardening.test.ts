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
  isValidGt2Challenge,
} from "../src/crypto/gt2_auth.js";
import { teaDecryptPacket, teaEncryptPacket, type TeaKey } from "../src/crypto/tea.js";
import { decodeVehicleUpdate05, encodeVehicleUpdate05 } from "../src/game/messages.js";
import {
  GT2_CTRL_ACK,
  GT2_CTRL_CLOSE,
  GT2_CTRL_RANGE_ACK,
  GT2_MAGIC_0,
  GT2_MAGIC_1,
  GT2_MSG_CLIENT_CHALLENGE,
  GT2_MSG_CLIENT_RESPONSE,
  GT2_MSG_CONNECT_ACCEPT,
  GT2_MSG_RELIABLE_DATA,
  GT2_MSG_SERVER_CHALLENGE,
  GT2_PACED_SEND_MAX_PER_TICK,
  GT2_RECV_REORDER_WINDOW,
  GT2_RETRANSMIT_BASE_MS,
  GT2_RETRANSMIT_MAX_MS,
  GT2_RETRANSMIT_MAX_PER_TICK,
  Gt2PeerSession,
  type Gt2RetransmitInfo,
  type Gt2StateChangeInfo,
  gt2SerialLessOrEqual,
  gt2SerialLessThan,
  pollGt2TransportPeers,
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

function buildAck0x64(expectedSerial: number): Buffer {
  const pkt = Buffer.allocUnsafe(5);
  pkt[0] = GT2_MAGIC_0;
  pkt[1] = GT2_MAGIC_1;
  pkt[2] = GT2_CTRL_ACK;
  pkt.writeInt16BE(expectedSerial & 0x7fff, 3);
  return pkt;
}

function buildRangeAck0x65(start: number, end?: number): Buffer {
  const pkt = Buffer.allocUnsafe(end === undefined ? 5 : 7);
  pkt[0] = GT2_MAGIC_0;
  pkt[1] = GT2_MAGIC_1;
  pkt[2] = GT2_CTRL_RANGE_ACK;
  pkt.writeInt16BE(start & 0x7fff, 3);
  if (end !== undefined) {
    pkt.writeInt16BE(end & 0x7fff, 5);
  }
  return pkt;
}

function buildEncryptedReliable0x00(
  serial: number,
  expected: number,
  plaintextBody: Uint8Array,
  teaKey: TeaKey,
): Buffer {
  const withCrc = appendCrc32(plaintextBody);
  const encrypted = teaEncryptPacket(withCrc, teaKey);
  return buildReliableHeaderPacket(GT2_MSG_RELIABLE_DATA, serial, expected, encrypted);
}

/** Performs a full valid GT2 0x01->0x02->0x03->0x04 handshake and returns the connected session + shared TEA key. */
function connectPeer(initialClientSerial = 0): {
  peer: Gt2PeerSession;
  teaKey: TeaKey;
  sent: Buffer[];
  received: Buffer[];
} {
  const sent: Buffer[] = [];
  const received: Buffer[] = [];
  const peer = new Gt2PeerSession("198.51.100.10:2302", {
    send: (buf) => sent.push(Buffer.from(buf)),
    onGamePayload: (_id, payload, reliable) => {
      if (reliable) {
        received.push(Buffer.from(payload));
      }
    },
  });

  const clientChallenge = generateGt2Challenge(32);
  const clientDh = generateDhKeyPair();

  peer.handleControlOrHandshake(
    buildReliableHeaderPacket(GT2_MSG_CLIENT_CHALLENGE, initialClientSerial, 0, clientChallenge),
  );
  assert.equal(peer.state, "awaiting_response");
  const pkt02 = sent[0];
  assert.equal(pkt02[2], GT2_MSG_SERVER_CHALLENGE);
  const serverChallenge = pkt02.subarray(39, 71);

  const serverResp = gt2ChallengeTransform(serverChallenge);
  const pkt03Payload = Buffer.concat([serverResp, clientDh.publicKey]);
  peer.handleControlOrHandshake(
    buildReliableHeaderPacket(
      GT2_MSG_CLIENT_RESPONSE,
      (initialClientSerial + 1) & 0x7fff,
      1,
      pkt03Payload,
    ),
  );
  assert.equal(peer.state, "connected");
  const pkt04 = sent[1];
  assert.equal(pkt04[2], GT2_MSG_CONNECT_ACCEPT);
  const serverPubKey = pkt04.subarray(7, 23);
  const teaKey = deriveTeaKey(clientDh.privateExp, serverPubKey);

  // Clear handshake packets from `sent` for cleaner assertions in tests
  sent.length = 0;
  return { peer, teaKey, sent, received };
}

describe("GT2 reliable retransmission timer", () => {
  it("retransmits unacked 0x00 frames after 500 ms with backoff up to 2000 ms and stops on 0x64 ACK", () => {
    const { peer, sent } = connectPeer();
    const t0 = 10_000;

    assert.equal(GT2_RETRANSMIT_BASE_MS, 500);
    assert.equal(GT2_RETRANSMIT_MAX_MS, 2000);

    // Handshake used serials 0 (0x02) and 1 (0x04), so first 0x00 is serial 2.
    assert.equal(peer.getNextSendSerial(), 2);
    peer.sendReliablePayload(Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]), t0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][2], GT2_MSG_RELIABLE_DATA);
    assert.equal(sent[0].readInt16BE(3), 2);
    assert.equal(peer.getPendingReliableCount(), 1);

    // Before 500 ms: no retransmit
    assert.equal(peer.pollRetransmits(t0 + GT2_RETRANSMIT_BASE_MS - 1), 0);
    assert.equal(sent.length, 1);

    // At +500 ms: 1st retransmit (retransmitCount -> 1, next backoff 1000 ms)
    const t1 = t0 + GT2_RETRANSMIT_BASE_MS;
    assert.equal(peer.pollRetransmits(t1), 1);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].readInt16BE(3), 2);

    // At t1 + 999 ms: still waiting for 1000 ms backoff
    assert.equal(peer.pollRetransmits(t1 + GT2_RETRANSMIT_BASE_MS * 2 - 1), 0);
    assert.equal(sent.length, 2);

    // At t1 + 1000 ms: 2nd retransmit (retransmitCount -> 2, next backoff 2000 ms)
    const t2 = t1 + GT2_RETRANSMIT_BASE_MS * 2;
    assert.equal(peer.pollRetransmits(t2), 1);
    assert.equal(sent.length, 3);

    // At t2 + 1999 ms: waiting for 2000 ms cap
    assert.equal(peer.pollRetransmits(t2 + GT2_RETRANSMIT_MAX_MS - 1), 0);
    assert.equal(peer.pollRetransmits(t2 + GT2_RETRANSMIT_MAX_MS), 1);
    assert.equal(sent.length, 4);

    // 0x64 ACK with expected_serial=3 clears serial 2 and stops retransmits
    peer.handleControlOrHandshake(buildAck0x64(3));
    assert.equal(peer.getPendingReliableCount(), 0);
    assert.equal(peer.pollRetransmits(t0 + 20_000), 0);
    assert.equal(sent.length, 4);
  });

  it("retransmitted 0x00 frame decrypts cleanly with peer TEA key, passes CRC, and refreshes expected_serial without mutating original buffer", () => {
    const rawSent: Buffer[] = [];
    const retransmits: Gt2RetransmitInfo[] = [];
    const peer = new Gt2PeerSession("172.56.32.185:1031", {
      // Retain raw reference (no copy) to also verify pollRetransmits never mutates prior buffers in place
      send: (buf) => rawSent.push(buf),
      onRetransmit: (_id, info) => retransmits.push(info),
    });

    const clientChallenge = generateGt2Challenge(32);
    const clientDh = generateDhKeyPair();
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, clientChallenge),
    );
    const serverChallenge = rawSent[0].subarray(39, 71);
    const serverResp = gt2ChallengeTransform(serverChallenge);
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(
        GT2_MSG_CLIENT_RESPONSE,
        1,
        1,
        Buffer.concat([serverResp, clientDh.publicKey]),
      ),
    );
    const serverPubKey = rawSent[1].subarray(7, 23);
    const teaKey = deriveTeaKey(clientDh.privateExp, serverPubKey);
    rawSent.length = 0;

    const t0 = 100_000;
    const originalPayload = Buffer.from("wan-retransmit-payload-check-0123456789", "ascii");
    peer.sendReliablePayload(originalPayload, t0);
    assert.equal(rawSent.length, 1);
    const firstDatagram = rawSent[0];
    assert.equal(firstDatagram[0], GT2_MAGIC_0);
    assert.equal(firstDatagram[1], GT2_MAGIC_1);
    assert.equal(firstDatagram[2], GT2_MSG_RELIABLE_DATA);
    assert.equal(firstDatagram.readInt16BE(3), 2);
    assert.equal(firstDatagram.readInt16BE(5), 2);

    // Advance peer's expectedRecvSerial from 2 -> 3 by sending an incoming reliable 0x00
    // with peerExpected=2 (so server's serial 2 remains unacked)
    peer.handleControlOrHandshake(
      buildEncryptedReliable0x00(2, 2, Buffer.from("client-msg", "ascii"), teaKey),
    );
    assert.equal(peer.getExpectedRecvSerial(), 3);
    assert.equal(peer.getPendingReliableCount(), 1);
    rawSent.length = 0; // discard 0x64 ACK

    // Trigger 1st retransmit at +500 ms
    const resentCount = peer.pollRetransmits(t0 + GT2_RETRANSMIT_BASE_MS);
    assert.equal(resentCount, 1);
    assert.equal(rawSent.length, 1);
    assert.equal(retransmits.length, 1);
    assert.equal(retransmits[0].serial, 2);
    assert.equal(retransmits[0].retransmitCount, 1);
    assert.equal(retransmits[0].ageMs, GT2_RETRANSMIT_BASE_MS);

    const retransmitted = rawSent[0];
    // Original buffer's expected_serial must NOT have been mutated in place
    assert.equal(firstDatagram.readInt16BE(5), 2);
    // Retransmitted datagram has valid GT2 header, same serial, refreshed expected_serial=3
    assert.equal(retransmitted[0], GT2_MAGIC_0);
    assert.equal(retransmitted[1], GT2_MAGIC_1);
    assert.equal(retransmitted[2], GT2_MSG_RELIABLE_DATA);
    assert.equal(retransmitted.readInt16BE(3), 2);
    assert.equal(retransmitted.readInt16BE(5), 3);

    // Single-pass TEA decrypt + CRC-32 validation recovers exact original payload
    const decrypted = teaDecryptPacket(retransmitted.subarray(7), teaKey);
    const verified = verifyAndStripCrc32(decrypted);
    assert.ok(verified, "retransmitted 0x00 frame must pass TEA decrypt + CRC-32");
    assert.deepEqual(verified, originalPayload);
  });

  it("stops retransmitting frames ACKed by 0x65 Range ACK and enforces per-tick burst cap", () => {
    const { peer, sent } = connectPeer();
    const t0 = 50_000;

    // Queue 12 reliable frames (serials 2..13)
    for (let i = 0; i < 12; i++) {
      peer.sendReliablePayload(Buffer.from([0x10, i, 0x00, 0x01]), t0);
    }
    assert.equal(peer.getPendingReliableCount(), 12);
    sent.length = 0;

    // Single pollRetransmits should cap at GT2_RETRANSMIT_MAX_PER_TICK (8)
    const resent1 = peer.pollRetransmits(t0 + GT2_RETRANSMIT_BASE_MS);
    assert.equal(resent1, GT2_RETRANSMIT_MAX_PER_TICK);
    assert.equal(sent.length, GT2_RETRANSMIT_MAX_PER_TICK);

    // Next tick immediately sends the remaining 4 frames
    const resent2 = peer.pollRetransmits(t0 + GT2_RETRANSMIT_BASE_MS + 16);
    assert.equal(resent2, 4);
    assert.equal(sent.length, 12);

    // 0x65 Range ACK [2..13] clears all 12 frames
    peer.handleControlOrHandshake(buildRangeAck0x65(2, 13));
    assert.equal(peer.getPendingReliableCount(), 0);
    assert.equal(peer.pollRetransmits(t0 + 60_000), 0);
  });
});

describe("GT2 strict in-order 0x00 delivery & duplicate suppression", () => {
  it("ACKs duplicate 0x00 serials without dispatching them twice to onGamePayload", () => {
    const { peer, teaKey, sent, received } = connectPeer(0);
    // After handshake (0x01 serial=0, 0x03 serial=1), expectedRecvSerial is 2.
    assert.equal(peer.getExpectedRecvSerial(), 2);

    const payloadA = Buffer.from("first-reliable-msg", "ascii");
    const pkt2 = buildEncryptedReliable0x00(2, 2, payloadA, teaKey);

    peer.handleControlOrHandshake(pkt2);
    assert.equal(received.length, 1);
    assert.deepEqual(received[0], payloadA);
    assert.equal(peer.getExpectedRecvSerial(), 3);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][2], GT2_CTRL_ACK);
    assert.equal(sent[0].readInt16BE(3), 3);

    // Re-deliver serial 2 (duplicate) -> must ACK with expected=3, must NOT re-dispatch
    peer.handleControlOrHandshake(pkt2);
    assert.equal(received.length, 1);
    assert.equal(sent.length, 2);
    assert.equal(sent[1][2], GT2_CTRL_ACK);
    assert.equal(sent[1].readInt16BE(3), 3);
  });

  it("buffers out-of-order 0x00 frames (serial+1 before serial) and delivers in exact order", () => {
    const { peer, teaKey, sent, received } = connectPeer(0);
    assert.equal(peer.getExpectedRecvSerial(), 2);

    const body2 = Buffer.from("frame-2", "ascii");
    const body3 = Buffer.from("frame-3", "ascii");
    const body4 = Buffer.from("frame-4", "ascii");

    // Arrive 3 and 4 before 2
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(3, 2, body3, teaKey));
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(4, 2, body4, teaKey));
    assert.equal(received.length, 0);
    assert.equal(peer.getExpectedRecvSerial(), 2);
    assert.equal(sent.length, 2);
    assert.equal(sent[0][2], GT2_CTRL_ACK);
    assert.equal(sent[0].readInt16BE(3), 2);
    assert.equal(sent[1].readInt16BE(3), 2);

    // Duplicate of buffered future frame 3 must not cause double delivery
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(3, 2, body3, teaKey));
    assert.equal(received.length, 0);

    // Frame far beyond bounded window is ignored (still ACKs expected=2)
    const farBody = Buffer.from("too-far", "ascii");
    peer.handleControlOrHandshake(
      buildEncryptedReliable0x00(2 + GT2_RECV_REORDER_WINDOW + 5, 2, farBody, teaKey),
    );
    assert.equal(received.length, 0);

    // Now gap-filling frame 2 arrives -> flushes 2, 3, 4 in exact order and ACKs 5
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(2, 2, body2, teaKey));
    assert.deepEqual(received, [body2, body3, body4]);
    assert.equal(peer.getExpectedRecvSerial(), 5);
    const lastAck = sent[sent.length - 1];
    assert.equal(lastAck[2], GT2_CTRL_ACK);
    assert.equal(lastAck.readInt16BE(3), 5);
  });
});

describe("GT2 15-bit serial wraparound (0x8000) & 0x01 challenge parity validation", () => {
  it("handles 15-bit modular comparisons across 0x7ffe -> 0x7fff -> 0x0000 -> 0x0001", () => {
    assert.equal(gt2SerialLessThan(0x7ffe, 0x7fff), true);
    assert.equal(gt2SerialLessThan(0x7fff, 0x0000), true);
    assert.equal(gt2SerialLessThan(0x7ffe, 0x0001), true);
    assert.equal(gt2SerialLessThan(0x0001, 0x7fff), false);
    assert.equal(gt2SerialLessOrEqual(0x7fff, 0x0000), true);
    assert.equal(gt2SerialLessOrEqual(0x0000, 0x0000), true);
    assert.equal(gt2SerialLessOrEqual(0x0001, 0x7ffe), false);
  });

  it("wraps outgoing reliable serials across 0x7ffe -> 0x7fff -> 0x0000 -> 0x0001 for 0x64 and 0x65 ACKs", () => {
    const { peer } = connectPeer();
    const t0 = 1_000;

    // Fast-forward sendSerial to 0x7ffe by sending and ACKing in chunks, or directly via send/ACK
    // (Testing public API only: advance sendSerial from 2 to 0x7ffe via 0x64 ACK after sending.)
    // Use private field access only via controlled cast to avoid 32k TEA encryptions in unit test.
    const internal = peer as unknown as {
      sendSerial: number;
      peerExpectedSerial: number;
    };
    internal.sendSerial = 0x7ffe;
    internal.peerExpectedSerial = 0x7ffe;

    // Send 4 frames: 0x7ffe, 0x7fff, 0x0000, 0x0001
    peer.sendReliablePayload(Buffer.from([1, 2, 3, 4]), t0);
    peer.sendReliablePayload(Buffer.from([2, 2, 3, 4]), t0);
    peer.sendReliablePayload(Buffer.from([3, 2, 3, 4]), t0);
    peer.sendReliablePayload(Buffer.from([4, 2, 3, 4]), t0);
    assert.equal(peer.getNextSendSerial(), 0x0002);
    assert.equal(peer.getPendingReliableCount(), 4);

    // 0x64 ACK with expected=0x0000 drops 0x7ffe & 0x7fff, keeps 0x0000 & 0x0001
    peer.handleControlOrHandshake(buildAck0x64(0x0000));
    assert.equal(peer.hasAckedThrough(0x7ffe), true);
    assert.equal(peer.hasAckedThrough(0x7fff), true);
    assert.equal(peer.hasAckedThrough(0x0000), false);
    assert.equal(peer.getPendingReliableCount(), 2);

    // 0x64 ACK with expected=0x0002 drops 0x0000 & 0x0001
    peer.handleControlOrHandshake(buildAck0x64(0x0002));
    assert.equal(peer.hasAckedThrough(0x0001), true);
    assert.equal(peer.getPendingReliableCount(), 0);

    // Now test 0x65 Range ACK across the exact wrap boundary [0x7ffe..0x0001]
    internal.sendSerial = 0x7ffd;
    internal.peerExpectedSerial = 0x7ffd;
    // Queue 0x7ffd, 0x7ffe, 0x7fff, 0x0000, 0x0001, 0x0002
    for (let i = 0; i < 6; i++) {
      peer.sendReliablePayload(Buffer.from([0x20, i, 0, 0]), t0);
    }
    assert.equal(peer.getPendingReliableCount(), 6);

    peer.handleControlOrHandshake(buildRangeAck0x65(0x7ffe, 0x0001));
    // Only 0x7ffd and 0x0002 should remain pending
    assert.equal(peer.getPendingReliableCount(), 2);

    // Acking up to 0x0003 clears both remaining frames
    peer.handleControlOrHandshake(buildAck0x64(0x0003));
    assert.equal(peer.getPendingReliableCount(), 0);
  });

  it("delivers incoming out-of-order and wrapped 0x00 frames across 0x7ffe -> 0x7fff -> 0x0000 -> 0x0001", () => {
    // Handshake with initial client serial 0x7ffc -> 0x03 uses 0x7ffd -> expectedRecvSerial = 0x7ffe
    const { peer, teaKey, received } = connectPeer(0x7ffc);
    assert.equal(peer.getExpectedRecvSerial(), 0x7ffe);

    const b7ffe = Buffer.from("m-7ffe", "ascii");
    const b7fff = Buffer.from("m-7fff", "ascii");
    const b0000 = Buffer.from("m-0000", "ascii");
    const b0001 = Buffer.from("m-0001", "ascii");

    // Arrive 0x0000 and 0x0001 first (across wrap boundary!), then 0x7fff, then 0x7ffe
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(0x0000, 2, b0000, teaKey));
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(0x0001, 2, b0001, teaKey));
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(0x7fff, 2, b7fff, teaKey));
    assert.equal(received.length, 0);

    peer.handleControlOrHandshake(buildEncryptedReliable0x00(0x7ffe, 2, b7ffe, teaKey));
    assert.deepEqual(received, [b7ffe, b7fff, b0000, b0001]);
    assert.equal(peer.getExpectedRecvSerial(), 0x0002);

    // Re-deliver old pre-wrap serial 0x7fff -> must be treated as duplicate and suppressed
    peer.handleControlOrHandshake(buildEncryptedReliable0x00(0x7fff, 2, b7fff, teaKey));
    assert.equal(received.length, 4);
  });

  it("rejects/ignores incoming GT2 0x01 packets whose 32-byte client challenge fails parity validation", () => {
    const sent: Buffer[] = [];
    const peer = new Gt2PeerSession("198.51.100.99:2302", {
      send: (buf) => sent.push(Buffer.from(buf)),
    });

    const badChallenge = generateGt2Challenge(32);
    // Flip LSB of byte 1 to break the parity chain
    badChallenge[1] ^= 0x01;
    assert.equal(isValidGt2Challenge(badChallenge), false);

    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, badChallenge),
    );
    assert.equal(peer.state, "closed");
    assert.equal(sent.length, 0);
  });
});

describe("WAN hygiene: sync05Seq 8-bit wrap & remote vehicle bandwidth trim", () => {
  it("wraps sync05Seq cleanly across 254 -> 255 -> 0 in 0x05 wire encoding and index.ts", () => {
    let seq = 254;
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      const pkt = encodeVehicleUpdate05({
        objectIndex: 12,
        sequenceNumber: seq,
        baselineId: 0,
        updateBaseline: true,
        time: 1000 + i,
        atRest: true,
        position: { x: 1, y: 2, z: 3 },
        velocity: { x: 0, y: 0, z: 0 },
        angularVelocity: { x: 0, y: 0, z: 0 },
        forward: { x: 1, y: 0, z: 0 },
        up: { x: 0, y: 0, z: 1 },
      });
      const decoded = decodeVehicleUpdate05(pkt);
      assert.ok(decoded);
      seen.push(decoded.sequenceNumber);
      seq = (seq + 1) & 0xff;
    }
    assert.deepEqual(seen, [254, 255, 0]);

    // Verify index.ts uses & 0xff for sync05Seq (never % 255) and trims redundant 0x28 / seated-driver 0x29
    const indexSrc = readFileSync(resolve(import.meta.dirname, "../src/index.ts"), "utf8");
    const worldSrc = readFileSync(resolve(import.meta.dirname, "../src/game/world.ts"), "utf8");
    assert.doesNotMatch(indexSrc, /sync05Seq\s*=\s*\([^)]+\)\s*%\s*255/);
    assert.match(indexSrc, /sync05Seq\s*=\s*\([^)]+\)\s*&\s*0xff/);
    assert.doesNotMatch(indexSrc, /encodeRemotePlayerVehiclePos28\(/);
    assert.match(indexSrc + "\n" + worldSrc, /isPlayerDrivingVehicle\(other\)/);
  });
});

describe("WAN snapshot pacing, same-port reconnect guards, and lifecycle reason logging", () => {
  it("drains an 80-packet initial snapshot across multiple sim ticks in exact serial order and preserves snapshotEndSerial gating", () => {
    const { peer, teaKey, sent } = connectPeer();
    const startSerial = peer.getNextSendSerial();
    assert.equal(startSerial, 2);

    const snapshotPayloads: Buffer[] = [];
    for (let i = 0; i < 80; i++) {
      snapshotPayloads.push(Buffer.from(`snap-pkt-${String(i).padStart(2, "0")}`, "ascii"));
    }

    const endSerial = peer.enqueuePacedReliablePayloads(snapshotPayloads);
    assert.equal(endSerial, (startSerial + 79) & 0x7fff);
    // Nothing blasted synchronously at t=0
    assert.equal(sent.length, 0);
    assert.equal(peer.getPacedReliableQueueLength(), 80);
    assert.equal(peer.hasAckedThrough(endSerial!), false);

    // Drain across 30 Hz sim ticks at GT2_PACED_SEND_MAX_PER_TICK (10 packets/tick)
    const ticksExpected = Math.ceil(80 / GT2_PACED_SEND_MAX_PER_TICK);
    let ticksRun = 0;
    let nowMs = 20_000;
    while (peer.getPacedReliableQueueLength() > 0) {
      const drained = peer.drainPacedReliableQueue(GT2_PACED_SEND_MAX_PER_TICK, nowMs);
      assert.ok(drained > 0 && drained <= GT2_PACED_SEND_MAX_PER_TICK);
      ticksRun += 1;
      nowMs += 33;
    }
    assert.equal(ticksRun, ticksExpected);
    assert.equal(sent.length, 80);
    assert.equal(peer.getPacedReliableQueueLength(), 0);
    assert.equal(peer.getPendingReliableCount(), 80);
    assert.equal(peer.hasAckedThrough(endSerial!), false);

    // Verify every packet is in exact serial order and decrypts/verifies to the original payload
    for (let i = 0; i < 80; i++) {
      const pkt = sent[i];
      assert.equal(pkt[0], GT2_MAGIC_0);
      assert.equal(pkt[1], GT2_MAGIC_1);
      assert.equal(pkt[2], GT2_MSG_RELIABLE_DATA);
      assert.equal(pkt.readInt16BE(3), (startSerial + i) & 0x7fff);
      const decrypted = teaDecryptPacket(pkt.subarray(7), teaKey);
      const body = verifyAndStripCrc32(decrypted);
      assert.ok(body);
      assert.deepEqual(body, snapshotPayloads[i]);
    }

    // ACK through endSerial unlocks snapshotEndSerial gating
    peer.handleControlOrHandshake(buildAck0x64((endSerial! + 1) & 0x7fff));
    assert.equal(peer.hasAckedThrough(endSerial!), true);
    assert.equal(peer.getPendingReliableCount(), 0);
  });

  it("clears pendingReliable, recvReorderBuffer, and queued paced snapshot frames on same-port 0x01 reconnect mid-snapshot", () => {
    const { peer, teaKey, sent } = connectPeer();

    // Enqueue 80 snapshot frames and drain 3 ticks (30 sent/pending, 50 still queued)
    const snapshotPayloads = Array.from({ length: 80 }, (_, i) =>
      Buffer.from(`mid-snap-${i}`, "ascii"),
    );
    peer.enqueuePacedReliablePayloads(snapshotPayloads);
    for (let t = 0; t < 3; t++) {
      peer.drainPacedReliableQueue(GT2_PACED_SEND_MAX_PER_TICK, 30_000 + t * 33);
    }
    assert.equal(peer.getPendingReliableCount(), 30);
    assert.equal(peer.getPacedReliableQueueLength(), 50);

    // Buffer an out-of-order incoming reliable frame (serial 3 while expecting 2)
    peer.handleControlOrHandshake(
      buildEncryptedReliable0x00(3, 2, Buffer.from("ooo-frame", "ascii"), teaKey),
    );
    sent.length = 0;

    // Fresh 0x01 reconnect from the same ip:port
    const newChallenge = generateGt2Challenge(32);
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, newChallenge),
    );
    assert.equal(peer.state, "awaiting_response");
    assert.equal(peer.getPendingReliableCount(), 0);
    assert.equal(peer.getPacedReliableQueueLength(), 0);
    assert.equal(peer.getNextSendSerial(), 1); // 0x02 used serial 0
    assert.equal(peer.getExpectedRecvSerial(), 1);

    // Draining paced queue must send 0 old snapshot packets
    assert.equal(peer.drainPacedReliableQueue(), 0);

    // Stale 0x68 close from prior session must NOT tear down awaiting_response
    peer.handleControlOrHandshake(Buffer.from([GT2_MAGIC_0, GT2_MAGIC_1, GT2_CTRL_CLOSE]));
    assert.equal(peer.state, "awaiting_response");

    // Completing the new 0x03 handshake succeeds cleanly
    const pkt02 = sent[0];
    assert.equal(pkt02[2], GT2_MSG_SERVER_CHALLENGE);
    const serverChallenge = pkt02.subarray(39, 71);
    const newDh = generateDhKeyPair();
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(
        GT2_MSG_CLIENT_RESPONSE,
        1,
        1,
        Buffer.concat([gt2ChallengeTransform(serverChallenge), newDh.publicKey]),
      ),
    );
    assert.equal(peer.state, "connected");
    assert.equal(peer.getPacedReliableQueueLength(), 0);
    assert.equal(peer.getPendingReliableCount(), 0);
  });

  it("reports reason, pendingReliable, and idleMs on GT2 state transitions including disconnects", () => {
    const transitions: Array<{ prev: string; next: string; info: Gt2StateChangeInfo }> = [];
    const sent: Buffer[] = [];
    const peer = new Gt2PeerSession("172.56.32.185:1031", {
      send: (buf) => sent.push(Buffer.from(buf)),
      onStateChange: (_id, prev, next, info) => transitions.push({ prev, next, info }),
    });

    const clientChallenge = generateGt2Challenge(32);
    const clientDh = generateDhKeyPair();
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, clientChallenge),
    );
    const serverChallenge = sent[0].subarray(39, 71);
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(
        GT2_MSG_CLIENT_RESPONSE,
        1,
        1,
        Buffer.concat([gt2ChallengeTransform(serverChallenge), clientDh.publicKey]),
      ),
    );

    // Send 3 unacked reliable frames then receive 0x68 close
    peer.sendReliablePayload(Buffer.from([1, 2, 3, 4]));
    peer.sendReliablePayload(Buffer.from([5, 6, 7, 8]));
    peer.sendReliablePayload(Buffer.from([9, 10, 11, 12]));
    peer.handleControlOrHandshake(Buffer.from([GT2_MAGIC_0, GT2_MAGIC_1, GT2_CTRL_CLOSE]));

    assert.equal(transitions.length, 3);
    assert.equal(transitions[0].info.reason, "client_challenge_0x01");
    assert.equal(transitions[1].info.reason, "client_response_0x03");
    assert.equal(transitions[2].prev, "connected");
    assert.equal(transitions[2].next, "closed");
    assert.equal(transitions[2].info.reason, "incoming_0x68_ctrl_close");
    assert.equal(transitions[2].info.pendingReliable, 3);
    assert.ok(transitions[2].info.idleMs >= 0);
  });

  it("polls retransmits at 500 ms for connected pre-ready peers (0x22, 0x21, 0x0a) when 0 players are ready", () => {
    const { peer, sent } = connectPeer();
    const t0 = 10_000;

    // CH0 0x04 uses serial 2 and is ACKed by client before [JOIN]
    peer.sendReliablePayload(Buffer.from([0x04, 0x00, 0x01, 0x02]), t0 - 100);
    peer.handleControlOrHandshake(buildAck0x64(3), t0 - 50);
    assert.equal(peer.getPendingReliableCount(), 0);
    sent.length = 0;

    // Server sends 3 back-to-back pre-ready join frames: serial=3 (0x22), serial=4 (0x21), serial=5 (0x0a)
    peer.sendReliablePayload(Buffer.from([0x22, 0x01, 0x02, 0x03]), t0);
    peer.sendReliablePayload(Buffer.from([0x21, 0x04, 0x05, 0x06]), t0);
    peer.sendReliablePayload(Buffer.from([0x0a, 0x07, 0x08, 0x09]), t0);
    assert.equal(peer.getPendingReliableCount(), 3);
    assert.deepEqual(
      sent.map((p) => p.readInt16BE(3)),
      [3, 4, 5],
    );
    sent.length = 0;

    // Simulate 0 ready players: transport poll runs independently of SLOT_FLAG_READY
    const beforeTimeout = pollGt2TransportPeers([peer], {
      nowMs: t0 + GT2_RETRANSMIT_BASE_MS - 1,
      inactivityTimeoutMs: 15_000,
    });
    assert.equal(beforeTimeout.retransmittedPackets, 0);
    assert.equal(sent.length, 0);

    const atTimeout = pollGt2TransportPeers([peer], {
      nowMs: t0 + GT2_RETRANSMIT_BASE_MS,
      inactivityTimeoutMs: 15_000,
    });
    assert.equal(atTimeout.retransmittedPackets, 3);
    assert.equal(sent.length, 3);
    assert.deepEqual(
      sent.map((p) => p.readInt16BE(3)),
      [3, 4, 5],
    );

    // Verify index.ts runs pollGt2TransportPeers before the 0-ready-players early return
    const indexSrc = readFileSync(resolve(import.meta.dirname, "../src/index.ts"), "utf8");
    const pollIdx = indexSrc.indexOf("pollGt2TransportPeers(");
    const readyReturnIdx = indexSrc.indexOf("if (getReadySlots().length === 0)");
    assert.ok(pollIdx > 0 && readyReturnIdx > 0 && pollIdx < readyReturnIdx);
  });

  it("reports true elapsed idleMs and connectedMs in onStateChange prior to receiving 0x68", () => {
    const transitions: Array<{ prev: string; next: string; info: Gt2StateChangeInfo }> = [];
    const sent: Buffer[] = [];
    const t0 = 50_000;
    const peer = new Gt2PeerSession(
      "198.51.100.77:2302",
      {
        send: (buf) => sent.push(Buffer.from(buf)),
        onStateChange: (_id, prev, next, info) => transitions.push({ prev, next, info }),
      },
      t0,
    );

    const clientChallenge = generateGt2Challenge(32);
    const clientDh = generateDhKeyPair();
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(GT2_MSG_CLIENT_CHALLENGE, 0, 0, clientChallenge),
      t0 + 50,
    );
    const serverChallenge = sent[0].subarray(39, 71);
    peer.handleControlOrHandshake(
      buildReliableHeaderPacket(
        GT2_MSG_CLIENT_RESPONSE,
        1,
        1,
        Buffer.concat([gt2ChallengeTransform(serverChallenge), clientDh.publicKey]),
      ),
      t0 + 100,
    );

    // Client ACKs serial 2 at t0 + 300, then goes silent for 4250 ms before sending 0x68
    peer.sendReliablePayload(Buffer.from([0x04, 0x00]), t0 + 100);
    peer.handleControlOrHandshake(buildAck0x64(3), t0 + 300);

    peer.sendReliablePayload(Buffer.from([0x22, 0x01]), t0 + 300);
    peer.sendReliablePayload(Buffer.from([0x21, 0x02]), t0 + 300);
    peer.sendReliablePayload(Buffer.from([0x0a, 0x03]), t0 + 300);

    peer.handleControlOrHandshake(
      Buffer.from([GT2_MAGIC_0, GT2_MAGIC_1, GT2_CTRL_CLOSE]),
      t0 + 4_550,
    );

    const closeEv = transitions[transitions.length - 1];
    assert.equal(closeEv.prev, "connected");
    assert.equal(closeEv.next, "closed");
    assert.equal(closeEv.info.reason, "incoming_0x68_ctrl_close");
    assert.equal(closeEv.info.pendingReliable, 3);
    assert.equal(closeEv.info.idleMs, 4_250);
    assert.equal(closeEv.info.connectedMs, 4_450);
  });

  it("preserves missing serial in pendingReliable on incoming 0x65 Range ACK with a gap so it gets retransmitted", () => {
    const { peer, sent } = connectPeer();
    const t0 = 80_000;

    // ACK serial 2 (CH0 0x04) so join frames are serials 3, 4, 5
    peer.sendReliablePayload(Buffer.from([0x04, 0x00]), t0);
    peer.handleControlOrHandshake(buildAck0x64(3), t0);
    sent.length = 0;

    // Send serial=3 (0x22), serial=4 (0x21), serial=5 (0x0a)
    peer.sendReliablePayload(Buffer.from([0x22, 0x01]), t0);
    peer.sendReliablePayload(Buffer.from([0x21, 0x02]), t0);
    peer.sendReliablePayload(Buffer.from([0x0a, 0x03]), t0);
    assert.equal(peer.getPendingReliableCount(), 3);
    sent.length = 0;

    // Client missed serial=3, received serial=4 and serial=5 -> sends 0x65 Range ACK [4..5]
    peer.handleControlOrHandshake(buildRangeAck0x65(4, 5), t0 + 100);
    assert.equal(peer.getPendingReliableCount(), 1);

    // At +500 ms, missing serial=3 is retransmitted
    assert.equal(peer.pollRetransmits(t0 + GT2_RETRANSMIT_BASE_MS), 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].readInt16BE(3), 3);

    // Now test missing serial=4 when client ACKs serial=3 (0x64 expected=4) and sends 5-byte 0x65 [5]
    peer.handleControlOrHandshake(buildAck0x64(6), t0 + 600);
    assert.equal(peer.getPendingReliableCount(), 0);
    sent.length = 0;

    const t1 = t0 + 1_000;
    peer.sendReliablePayload(Buffer.from([0x22, 0x11]), t1); // serial=6
    peer.sendReliablePayload(Buffer.from([0x21, 0x22]), t1); // serial=7 (dropped)
    peer.sendReliablePayload(Buffer.from([0x0a, 0x33]), t1); // serial=8
    sent.length = 0;

    peer.handleControlOrHandshake(buildAck0x64(7), t1 + 50);
    peer.handleControlOrHandshake(buildRangeAck0x65(8), t1 + 60);
    assert.equal(peer.getPendingReliableCount(), 1);

    assert.equal(peer.pollRetransmits(t1 + GT2_RETRANSMIT_BASE_MS), 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].readInt16BE(3), 7);
  });
});
