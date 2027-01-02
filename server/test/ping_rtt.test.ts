import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MSG_PLAYER_PING_BATCH,
  MSG_PLAYER_PING_REPLY,
  PING_BROADCAST_INTERVAL_MS,
  PING_MAX_MS,
  PING_MIN_MS,
  clampRttSampleMs,
  createPeerRttState,
  decodePlayerPingBatch35,
  decodePlayerPingReply34,
  encodePlayerPingBatch35,
  encodePlayerPingReply34,
  recordPeerRttSample,
} from "../src/game/messages.js";
import { checkPreReadyPayloadGate } from "../src/game/pregame.js";
import { frameBitstreamPacket, parseBitstreamHeader } from "../src/net/bitstream.js";

describe("Channel 1 0x34 / 0x35 Player Ping & RTT Tracking", () => {
  it("encodes and decodes 0x34 (Player Ping Reply) bit-exact (27b / 4B framed)", () => {
    for (const slot of [0, 1, 7, 15]) {
      const pkt = encodePlayerPingReply34(slot);
      assert.equal(pkt.length, 4, `0x34 must be 4 bytes (27 bits framed), got ${pkt.length}`);

      const hdr = parseBitstreamHeader(pkt);
      assert.ok(hdr, "parseBitstreamHeader must succeed");
      assert.equal(hdr.outerMode, 1);
      assert.equal(hdr.messageType, MSG_PLAYER_PING_REPLY);
      assert.equal(hdr.headerFlag, 0);

      const decoded = decodePlayerPingReply34(pkt);
      assert.deepEqual(decoded, { playerSlotIndex: slot });
    }
  });

  it("rejects 0x34 with header_flag == 1 per haloceded.exe:0x004cca60", () => {
    const hf1 = frameBitstreamPacket(MSG_PLAYER_PING_REPLY, 1, (w) => {
      w.writeUint8(2);
    });
    assert.equal(decodePlayerPingReply34(hf1), null);
  });

  it("encodes and decodes 0x35 (Batch Player Ping) bit-exact for N=1, N=2, N=16", () => {
    // N = 1: 19 + 4 + 40*1 = 63 bits = 8 bytes
    const pkt1 = encodePlayerPingBatch35([{ playerSlotIndex: 0, pingMs: 42 }]);
    assert.equal(pkt1.length, 8);
    assert.deepEqual(decodePlayerPingBatch35(pkt1), [{ playerSlotIndex: 0, pingMs: 42 }]);

    // N = 2: 19 + 4 + 40*2 = 103 bits = 13 bytes
    const pkt2 = encodePlayerPingBatch35([
      { playerSlotIndex: 0, pingMs: 2 },
      { playerSlotIndex: 3, pingMs: 47 },
    ]);
    assert.equal(pkt2.length, 13);
    assert.deepEqual(decodePlayerPingBatch35(pkt2), [
      { playerSlotIndex: 0, pingMs: 2 },
      { playerSlotIndex: 3, pingMs: 47 },
    ]);

    // N = 16: 19 + 4 + 40*16 = 663 bits = 83 bytes
    const entries16 = Array.from({ length: 16 }, (_, i) => ({
      playerSlotIndex: i,
      pingMs: i * 17,
    }));
    const pkt16 = encodePlayerPingBatch35(entries16);
    assert.equal(pkt16.length, 83);
    assert.deepEqual(decodePlayerPingBatch35(pkt16), entries16);
  });

  it("verifies exact LSB-first bit layout of 0x35 header, 4b count-1, 8b slot, 32b ping", () => {
    const pkt = encodePlayerPingBatch35([{ playerSlotIndex: 5, pingMs: 0x0000012c }]);
    const hdr = parseBitstreamHeader(pkt);
    assert.ok(hdr);
    assert.equal(hdr.outerMode, 1);
    assert.equal(hdr.messageType, MSG_PLAYER_PING_BATCH);
    assert.equal(hdr.headerFlag, 0);
    // 4-bit count - 1 = 0 for 1 entry
    assert.equal(hdr.reader.readBits(4), 0);
    // 8-bit player_slot_index = 5
    assert.equal(hdr.reader.readUint8(), 5);
    // 32-bit ping_ms = 300 (0x12c)
    assert.equal(hdr.reader.readUint32(), 300);
  });

  it("rejects invalid 0x35 entry counts and header_flag == 1", () => {
    assert.throws(() => encodePlayerPingBatch35([]), RangeError);
    const tooMany = Array.from({ length: 17 }, (_, i) => ({
      playerSlotIndex: i,
      pingMs: 10,
    }));
    assert.throws(() => encodePlayerPingBatch35(tooMany), RangeError);

    const hf1 = frameBitstreamPacket(MSG_PLAYER_PING_BATCH, 1, (w) => {
      w.writeBits(0, 4);
      w.writeUint8(0);
      w.writeUint32(40);
    });
    assert.equal(decodePlayerPingBatch35(hf1), null);
  });

  it("tracks EWMA-smoothed RTT and clamps extreme/invalid samples", () => {
    assert.equal(PING_BROADCAST_INTERVAL_MS, 3000);

    // Clamping checks
    assert.equal(clampRttSampleMs(-15), PING_MIN_MS);
    assert.equal(clampRttSampleMs(Number.NaN), PING_MIN_MS);
    assert.equal(clampRttSampleMs(0), 0);
    assert.equal(clampRttSampleMs(41.6), 42);
    assert.equal(clampRttSampleMs(25_000), PING_MAX_MS);

    // WAN client (~40 ms): first sample applies immediately, subsequent samples smooth
    const wan = createPeerRttState();
    assert.equal(wan.pingMs, 0);
    assert.equal(wan.sampleCount, 0);

    assert.equal(recordPeerRttSample(wan, 42.2), 42);
    assert.equal(wan.sampleCount, 1);

    // EWMA with alpha=0.5: 42.2*0.5 + 38.0*0.5 = 40.1 -> 40
    assert.equal(recordPeerRttSample(wan, 38.0), 40);
    assert.equal(wan.sampleCount, 2);

    // Spike clamping: raw 50000 clamps to 9999 before EWMA
    const spike = createPeerRttState();
    assert.equal(recordPeerRttSample(spike, 50_000), PING_MAX_MS);

    // Negative sample clamps to 0
    const neg = createPeerRttState();
    assert.equal(recordPeerRttSample(neg, -5), 0);

    // Localhost client stays in 0..5 ms
    const local = createPeerRttState();
    for (const s of [0.8, 1.4, 2.1, 1.2]) {
      const p = recordPeerRttSample(local, s);
      assert.ok(p >= 0 && p <= 5, `expected localhost ping in 0..5 ms, got ${p}`);
    }
  });

  it("blocks 0x35 and 0x34 before SLOT_FLAG_READY and allows them once ready", () => {
    const pkt35 = encodePlayerPingBatch35([{ playerSlotIndex: 0, pingMs: 40 }]);
    const preReady35 = checkPreReadyPayloadGate(false, pkt35);
    assert.equal(preReady35.allowed, false);
    assert.equal(preReady35.outerMode, 1);
    assert.equal(preReady35.opcode, MSG_PLAYER_PING_BATCH);

    const postReady35 = checkPreReadyPayloadGate(true, pkt35);
    assert.equal(postReady35.allowed, true);
    assert.equal(postReady35.opcode, MSG_PLAYER_PING_BATCH);

    const pkt34 = encodePlayerPingReply34(0);
    const preReady34 = checkPreReadyPayloadGate(false, pkt34);
    assert.equal(preReady34.allowed, false);
    assert.equal(preReady34.opcode, MSG_PLAYER_PING_REPLY);

    const postReady34 = checkPreReadyPayloadGate(true, pkt34);
    assert.equal(postReady34.allowed, true);
    assert.equal(postReady34.opcode, MSG_PLAYER_PING_REPLY);
  });
});
