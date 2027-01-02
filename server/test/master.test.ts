import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatCliHelp, parseCliArgs } from "../src/cli.js";
import {
  buildMasterChallengeResponse,
  buildMasterHeartbeatPacket,
  buildMasterKeepalivePacket,
  CHALLENGE_RETRY_INTERVAL_MS,
  computeGsSecKey,
  HALO_CE_GAMENAME,
  HALO_CE_SECRET_KEY,
  HEARTBEAT_INTERVAL_MS,
  KEEPALIVE_INTERVAL_MS,
  MASTER_SERVER_HOST,
  MASTER_SERVER_PORT,
  MasterHeartbeatController,
  parseMasterQr2Packet,
  STATECHANGED_NONE,
  STATECHANGED_RETRY,
  STATECHANGED_SHUTDOWN,
} from "../src/net/master.js";
import { handleQr1Packet } from "../src/net/qr1.js";
import {
  DEFAULT_SERVER_INFO,
  QR2_MAGIC_0,
  QR2_MAGIC_1,
  QR2_PACKET_ADDERROR,
  QR2_PACKET_CHALLENGE,
  QR2_PACKET_HEARTBEAT,
  QR2_PACKET_KEEPALIVE,
} from "../src/net/qr2.js";

function parseNullDelimitedPairs(buf: Buffer, startOffset: number): {
  pairs: Map<string, string>;
  nextOffset: number;
} {
  const pairs = new Map<string, string>();
  let offset = startOffset;
  while (offset < buf.length) {
    if (buf[offset] === 0x00) {
      return { pairs, nextOffset: offset + 1 };
    }
    const keyEnd = buf.indexOf(0x00, offset);
    assert.ok(keyEnd > offset, `unterminated key at offset ${offset}`);
    const key = buf.subarray(offset, keyEnd).toString("ascii");
    offset = keyEnd + 1;

    const valEnd = buf.indexOf(0x00, offset);
    assert.ok(valEnd >= offset, `unterminated value for key ${key}`);
    const val = buf.subarray(offset, valEnd).toString("ascii");
    offset = valEnd + 1;

    pairs.set(key, val);
  }
  return { pairs, nextOffset: offset };
}

describe("Halo CE 1.10 Master Server Heartbeats & CLI flags", () => {
  it("uses verified haloceded.exe 1.0.10.0621 master server constants", () => {
    assert.equal(MASTER_SERVER_HOST, "s1.master.hosthpc.com");
    assert.equal(MASTER_SERVER_PORT, 27900);
    assert.equal(HALO_CE_GAMENAME, "halom");
    assert.equal(HALO_CE_SECRET_KEY, "e4Rd9J");
    assert.equal(HEARTBEAT_INTERVAL_MS, 60_000);
    assert.equal(KEEPALIVE_INTERVAL_MS, 20_000);
    assert.equal(CHALLENGE_RETRY_INTERVAL_MS, 10_000);
  });

  it("populates QR1 hostport with the listening UDP port", () => {
    const customInfo = { ...DEFAULT_SERVER_INFO, hostname: "WAN Test", hostport: 2305 };
    const resp = handleQr1Packet(Buffer.from("\\query", "ascii"), customInfo);
    assert.ok(resp !== null);
    const text = resp.toString("ascii");
    assert.ok(text.includes("\\hostname\\WAN Test\\"));
    assert.ok(text.includes("\\hostport\\2305\\"));
  });

  it("defaults --public to false and parses --public and --name flags", () => {
    const defaults = parseCliArgs([]);
    assert.equal(defaults.public, false);
    assert.equal(defaults.name, DEFAULT_SERVER_INFO.hostname);

    const enabled = parseCliArgs(["--public", "--name", "My Halo CE Server", "--port", "2304"]);
    assert.equal(enabled.public, true);
    assert.equal(enabled.name, "My Halo CE Server");
    assert.equal(enabled.port, 2304);

    const equalsForm = parseCliArgs(["--name=Blood Gulch 24/7"]);
    assert.equal(equalsForm.public, false);
    assert.equal(equalsForm.name, "Blood Gulch 24/7");

    const help = formatCliHelp();
    assert.match(help, /--public/);
    assert.match(help, /--name/);
  });

  it("encodes startup/periodic heartbeat matching haloceded.exe:FUN_0052d0a0 wire format", () => {
    const instanceKey = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    const info = { ...DEFAULT_SERVER_INFO, hostname: "Halo CE Public", hostport: 2302 };
    const pkt = buildMasterHeartbeatPacket({
      instanceKey,
      info,
      players: [{ name: "Chief", score: 5, ping: 42, team: 0 }],
      localIps: ["192.168.1.50"],
      statechanged: STATECHANGED_NONE,
    });

    assert.equal(pkt[0], QR2_PACKET_HEARTBEAT);
    assert.deepEqual(pkt.subarray(1, 5), instanceKey);

    const { pairs, nextOffset } = parseNullDelimitedPairs(pkt, 5);
    assert.equal(pairs.get("localip0"), "192.168.1.50");
    assert.equal(pairs.get("localport"), "2302");
    assert.equal(pairs.get("natneg"), "1");
    assert.equal(pairs.has("statechanged"), false);
    assert.equal(pairs.get("gamename"), "halom");
    assert.equal(pairs.get("hostname"), "Halo CE Public");
    assert.equal(pairs.get("gamever"), "01.00.10.0621");
    assert.equal(pairs.get("hostport"), "2302");
    assert.equal(pairs.get("mapname"), "bloodgulch");
    assert.equal(pairs.get("dedicated"), "1");
    assert.equal(pairs.get("gamemode"), "openplaying");
    assert.equal(pairs.get("player_flags"), "1128271876,2");
    assert.equal(pairs.get("game_flags"), "26");

    // Player section begins with uint16be playerCount = 1
    assert.equal(pkt.readUInt16BE(nextOffset), 1);
    const tailText = pkt.subarray(nextOffset + 2).toString("ascii");
    assert.ok(tailText.startsWith("player_\x00score_\x00ping_\x00team_\x00\x00Chief\x005\x0042\x000\x00"));
  });

  it("encodes clean shutdown heartbeat (statechanged=2) terminating after gamename", () => {
    const instanceKey = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);
    const pkt = buildMasterHeartbeatPacket({
      instanceKey,
      info: DEFAULT_SERVER_INFO,
      statechanged: STATECHANGED_SHUTDOWN,
    });

    assert.equal(pkt[0], QR2_PACKET_HEARTBEAT);
    assert.deepEqual(pkt.subarray(1, 5), instanceKey);

    const expectedBody = Buffer.from(
      "localport\x002302\x00natneg\x001\x00statechanged\x002\x00gamename\x00halom\x00\x00",
      "ascii",
    );
    assert.deepEqual(pkt.subarray(5), expectedBody);
  });

  it("encodes 5-byte keepalive packet (0x08 + 4-byte instanceKey)", () => {
    const instanceKey = Buffer.from([0x01, 0x02, 0x03, 0x04]);
    const ka = buildMasterKeepalivePacket(instanceKey);
    assert.equal(ka.length, 5);
    assert.equal(ka[0], QR2_PACKET_KEEPALIVE);
    assert.deepEqual(ka.subarray(1, 5), instanceKey);
  });

  it("solves QR2 master challenge (0x01) deterministically and parses adderror (0x04)", () => {
    const instanceKey = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    const challenge = "ABCDEFGH";
    const incoming = Buffer.concat([
      Buffer.from([QR2_MAGIC_0, QR2_MAGIC_1, QR2_PACKET_CHALLENGE]),
      instanceKey,
      Buffer.from(challenge, "ascii"),
      Buffer.from([0x00]),
    ]);
    const parsed = parseMasterQr2Packet(incoming);
    assert.ok(parsed !== null);
    assert.equal(parsed.type, "challenge");
    assert.equal(parsed.challenge, challenge);

    const sec = computeGsSecKey(challenge, HALO_CE_SECRET_KEY);
    assert.equal(sec.length, 12); // 8 bytes -> 3 groups of 3 -> 12 base64 chars
    assert.match(sec, /^[A-Za-z0-9+/]+$/);

    const reply = buildMasterChallengeResponse(instanceKey, challenge);
    assert.equal(reply[0], QR2_PACKET_CHALLENGE);
    assert.deepEqual(reply.subarray(1, 5), instanceKey);
    assert.equal(reply[reply.length - 1], 0x00);
    assert.equal(reply.subarray(5, reply.length - 1).toString("ascii"), sec);

    const errPkt = Buffer.concat([
      Buffer.from([QR2_MAGIC_0, QR2_MAGIC_1, QR2_PACKET_ADDERROR]),
      instanceKey,
      Buffer.from([0x01]),
      Buffer.from("Invalid gamename\0", "ascii"),
    ]);
    const parsedErr = parseMasterQr2Packet(errPkt);
    assert.ok(parsedErr !== null);
    assert.equal(parsedErr.type, "adderror");
    assert.equal(parsedErr.errorCode, 1);
    assert.equal(parsedErr.errorMessage, "Invalid gamename");
  });

  it("drives startup, retry, challenge, keepalive, periodic, and shutdown lifecycle", () => {
    let fakeNow = 1_000;
    const sent: Array<{ payload: Buffer; port: number; host: string }> = [];
    const logs: string[] = [];
    const instanceKey = Buffer.from([0x10, 0x20, 0x30, 0x40]);

    const ctrl = new MasterHeartbeatController({
      instanceKey,
      localIps: [],
      getServerInfo: () => DEFAULT_SERVER_INFO,
      getPlayers: () => [],
      send: (payload, port, host, cb) => {
        sent.push({ payload, port, host });
        cb?.();
      },
      onLog: (_level, msg) => logs.push(msg),
      now: () => fakeNow,
    });

    ctrl.start();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].host, MASTER_SERVER_HOST);
    assert.equal(sent[0].port, MASTER_SERVER_PORT);
    assert.equal(sent[0].payload[0], QR2_PACKET_HEARTBEAT);

    // After 10s with no challenge -> retry with statechanged=3
    fakeNow += CHALLENGE_RETRY_INTERVAL_MS;
    ctrl.tick();
    assert.equal(sent.length, 2);
    assert.equal(sent[1].payload[0], QR2_PACKET_HEARTBEAT);
    assert.ok(
      sent[1].payload.toString("ascii").includes(`statechanged\0${STATECHANGED_RETRY}\0`),
    );

    // Master responds with 0x01 challenge
    const challengePkt = Buffer.concat([
      Buffer.from([QR2_MAGIC_0, QR2_MAGIC_1, QR2_PACKET_CHALLENGE]),
      instanceKey,
      Buffer.from("TESTCHAL\0", "ascii"),
    ]);
    const consumed = ctrl.handleIncomingQr2(challengePkt, "34.197.71.170", 27900);
    assert.equal(consumed, true);
    assert.equal(sent.length, 3);
    assert.equal(sent[2].payload[0], QR2_PACKET_CHALLENGE);
    assert.equal(sent[2].host, "34.197.71.170");

    // After 20s -> 5-byte keepalive
    fakeNow += KEEPALIVE_INTERVAL_MS;
    ctrl.tick();
    assert.equal(sent.length, 4);
    assert.equal(sent[3].payload[0], QR2_PACKET_KEEPALIVE);
    assert.equal(sent[3].payload.length, 5);

    // After 60s total since last heartbeat -> periodic heartbeat
    fakeNow += HEARTBEAT_INTERVAL_MS;
    ctrl.tick();
    assert.equal(sent.length, 5);
    assert.equal(sent[4].payload[0], QR2_PACKET_HEARTBEAT);

    // Shutdown -> statechanged=2
    let shutdownCalled = false;
    ctrl.shutdown(() => {
      shutdownCalled = true;
    });
    assert.equal(shutdownCalled, true);
    assert.equal(sent.length, 6);
    assert.equal(sent[5].payload[0], QR2_PACKET_HEARTBEAT);
    assert.ok(
      sent[5].payload.toString("ascii").includes(`statechanged\0${STATECHANGED_SHUTDOWN}\0`),
    );
    assert.ok(logs.some((l) => l.includes("[MASTER]")));
  });
});
