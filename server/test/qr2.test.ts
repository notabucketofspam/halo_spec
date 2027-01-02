import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SERVER_INFO,
  handleQr2Packet,
  parseQr2QueryBody,
  QR2_MAGIC_0,
  QR2_MAGIC_1,
  QR2_PACKET_QUERY,
  type Qr2ServerInfo,
} from "../src/net/qr2.js";

function splitNullStrings(buf: Buffer): string[] {
  const out: string[] = [];
  let start = 0;
  while (start < buf.length) {
    const nul = buf.indexOf(0x00, start);
    assert.ok(nul >= start, `missing NUL terminator starting at offset ${start}`);
    out.push(buf.subarray(start, nul).toString("ascii"));
    start = nul + 1;
  }
  return out;
}

describe("GameSpy QR2 type=0x00 selective vs. full query responses", () => {
  it("answers retail 20-byte haloce.exe Get List selective query with values only in exact key-ID order", () => {
    const info: Qr2ServerInfo = {
      ...DEFAULT_SERVER_INFO,
      hostname: "waluigi-servebeer.com",
      gamever: "01.00.10.0621",
      numplayers: 0,
      maxplayers: 16,
      mapname: "bloodgulch",
      gametype: "Slayer",
      password: 0,
      dedicated: 1,
      game_classic: 0,
      teamplay: 0,
    };

    // Exact 20-byte Get List query from haloce.exe:0x00630a14:
    // FE FD 00 <4-byte request_key> 0A [01 03 08 0A 05 06 13 33 36 0C] 00 00
    const requestKey = [0x12, 0x34, 0x56, 0x78];
    const query = Buffer.from([
      QR2_MAGIC_0,
      QR2_MAGIC_1,
      QR2_PACKET_QUERY,
      ...requestKey,
      0x0a,
      0x01, // hostname
      0x03, // gamever
      0x08, // numplayers
      0x0a, // maxplayers
      0x05, // mapname
      0x06, // gametype
      0x13, // password
      0x33, // dedicated
      0x36, // game_classic
      0x0c, // teamplay
      0x00, // playerKeyCount = 0
      0x00, // teamKeyCount = 0
    ]);
    assert.equal(query.length, 20);

    const resp = handleQr2Packet(query, info);
    assert.ok(resp !== null);

    // Header: 0x00 + 4-byte request_key
    assert.equal(resp[0], QR2_PACKET_QUERY);
    assert.deepEqual(resp.subarray(1, 5), Buffer.from(requestKey));

    // Payload: exactly 10 NUL-terminated values in requested key-ID order, zero key-name prefixes,
    // and no trailing player/team bytes when playerKeyCount=0 and teamKeyCount=0.
    const values = splitNullStrings(resp.subarray(5));
    assert.deepEqual(values, [
      "waluigi-servebeer.com",
      "01.00.10.0621",
      "0",
      "16",
      "bloodgulch",
      "Slayer",
      "0",
      "1",
      "0",
      "0",
    ]);

    const bodyText = resp.subarray(5).toString("ascii");
    assert.equal(bodyText.includes("hostname"), false);
    assert.equal(bodyText.includes("mapname"), false);
    assert.equal(bodyText.includes("gametype"), false);
  });

  it("handles selective server + player + team sub-sections and unknown key IDs", () => {
    const info: Qr2ServerInfo = {
      ...DEFAULT_SERVER_INFO,
      hostname: "Team Server",
      teamplay: 1,
      numplayers: 2,
    };
    const players = [
      { name: "Chief", score: 12, ping: 35, team: 0 },
      { name: "Cortana", score: 9, ping: 48, team: 1 },
    ];
    const teams = [
      { name: "Red", score: 12 },
      { name: "Blue", score: 9 },
    ];

    const query = Buffer.from([
      QR2_MAGIC_0,
      QR2_MAGIC_1,
      QR2_PACKET_QUERY,
      0xaa,
      0xbb,
      0xcc,
      0xdd,
      0x04,
      0x34, // player_flags
      0x35, // game_flags
      0x01, // hostname
      0x99, // unknown -> ""
      0x03,
      0x15, // player_
      0x16, // score_
      0x19, // team_
      0x02,
      0x1c, // team_t
      0x1d, // score_t
    ]);

    const resp = handleQr2Packet(query, info, players, teams);
    assert.ok(resp !== null);
    assert.equal(resp[0], QR2_PACKET_QUERY);
    assert.deepEqual(resp.subarray(1, 5), Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]));

    // Parse server values (4 C-strings)
    let offset = 5;
    const serverVals: string[] = [];
    for (let i = 0; i < 4; i++) {
      const nul = resp.indexOf(0x00, offset);
      serverVals.push(resp.subarray(offset, nul).toString("ascii"));
      offset = nul + 1;
    }
    assert.deepEqual(serverVals, ["1128271876,2", "26", "Team Server", ""]);

    // Player section: uint16be count (2), then 2 * 3 C-strings (no key names)
    assert.equal(resp.readUInt16BE(offset), 2);
    offset += 2;
    const playerVals: string[] = [];
    for (let i = 0; i < 6; i++) {
      const nul = resp.indexOf(0x00, offset);
      playerVals.push(resp.subarray(offset, nul).toString("ascii"));
      offset = nul + 1;
    }
    assert.deepEqual(playerVals, ["Chief", "12", "0", "Cortana", "9", "1"]);

    // Team section: uint16be count (2), then 2 * 2 C-strings (no key names)
    assert.equal(resp.readUInt16BE(offset), 2);
    offset += 2;
    const teamVals: string[] = [];
    for (let i = 0; i < 4; i++) {
      const nul = resp.indexOf(0x00, offset);
      teamVals.push(resp.subarray(offset, nul).toString("ascii"));
      offset = nul + 1;
    }
    assert.deepEqual(teamVals, ["Red", "12", "Blue", "9"]);
    assert.equal(offset, resp.length);
  });

  it("preserves full QR2 type=0x00 (0xFF 0xFF 0xFF) key\\0value\\0 response format", () => {
    const info: Qr2ServerInfo = {
      ...DEFAULT_SERVER_INFO,
      hostname: "waluigi-servebeer.com",
      mapname: "bloodgulch",
      gametype: "Slayer",
      numplayers: 0,
      maxplayers: 16,
      password: 0,
    };

    const query = Buffer.from([
      QR2_MAGIC_0,
      QR2_MAGIC_1,
      QR2_PACKET_QUERY,
      0xde,
      0xad,
      0xbe,
      0xef,
      0xff,
      0xff,
      0xff,
    ]);

    const resp = handleQr2Packet(query, info);
    assert.ok(resp !== null);
    assert.equal(resp[0], QR2_PACKET_QUERY);
    assert.deepEqual(resp.subarray(1, 5), Buffer.from([0xde, 0xad, 0xbe, 0xef]));
    assert.deepEqual(resp.subarray(resp.length - 3), Buffer.from([0x00, 0x00, 0x00]));

    const tokens = splitNullStrings(resp.subarray(5, resp.length - 3));
    assert.equal(tokens.length % 2, 0);
    const kv = new Map<string, string>();
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      kv.set(tokens[i], tokens[i + 1]);
    }

    assert.equal(kv.get("hostname"), "waluigi-servebeer.com");
    assert.equal(kv.get("gamever"), "01.00.10.0621");
    assert.equal(kv.get("hostport"), "2302");
    assert.equal(kv.get("mapname"), "bloodgulch");
    assert.equal(kv.get("gametype"), "Slayer");
    assert.equal(kv.get("numplayers"), "0");
    assert.equal(kv.get("maxplayers"), "16");
    assert.equal(kv.get("password"), "0");
    assert.equal(kv.get("dedicated"), "1");
    assert.equal(kv.get("game_classic"), "0");
  });

  it("rejects truncated selective query bodies in parseQr2QueryBody", () => {
    assert.equal(parseQr2QueryBody(Buffer.from([0x01, 0x02])), null);
    assert.equal(parseQr2QueryBody(Buffer.from([0x05, 0x01, 0x02, 0x00, 0x00])), null);
  });
});
