// Halo CE 1.10 (1.0.10.0621) GameSpy QR2 master-server heartbeat client.
// Verified against haloceded.exe:
//   - FUN_0052cd60: master host "s1.master.hosthpc.com", UDP port 27900 (0x6cfc)
//   - FUN_004fed60 -> FUN_00528060: gamename "halom" (0x00569e3c), secret key "e4Rd9J"
//   - FUN_0052d0a0: QR2 binary heartbeat (0x03) with startup/periodic/statechanged/shutdown (2)
//   - FUN_0052ccf0: 5-byte keepalive (0x08) every 20,000 ms
//   - FUN_0052d570: periodic heartbeat every 60,000 ms; challenge retry (statechanged=3) every 10,000 ms (max 3 retries)
//   - FUN_0052c230 -> FUN_0052c0e0 + FUN_0052c020: QR2 challenge (0x01) gsseckey response

import crypto from "node:crypto";
import os from "node:os";
import type { Qr1PlayerEntry } from "./qr1.js";
import {
  QR2_MAGIC_0,
  QR2_MAGIC_1,
  QR2_PACKET_ADDERROR,
  QR2_PACKET_CHALLENGE,
  QR2_PACKET_HEARTBEAT,
  QR2_PACKET_KEEPALIVE,
  type Qr2ServerInfo,
} from "./qr2.js";

export const MASTER_SERVER_HOST = "s1.master.hosthpc.com";
export const MASTER_SERVER_PORT = 27900; // haloceded.exe:0x0052cd60 htons(0x6cfc)
export const HALO_CE_GAMENAME = "halom"; // haloceded.exe:0x00569e3c
export const HALO_CE_SECRET_KEY = "e4Rd9J"; // haloceded.exe:0x004ff0f0..0x004ff108

export const HEARTBEAT_INTERVAL_MS = 60_000; // haloceded.exe:0x0052d570 (60000 < now - last_hb)
export const KEEPALIVE_INTERVAL_MS = 20_000; // haloceded.exe:0x0052d570 (20000 < now - last_ka)
export const CHALLENGE_RETRY_INTERVAL_MS = 10_000; // haloceded.exe:0x0052d570 (0x2711 ms)
export const CHALLENGE_MAX_RETRIES = 3; // haloceded.exe:0x0052d570 (listed_state < 4)
export const STATECHANGED_MIN_INTERVAL_MS = 10_000; // haloceded.exe:0x0052d620 (9999 < now - last_hb)

export const STATECHANGED_NONE = 0;
export const STATECHANGED_UPDATE = 1;
export const STATECHANGED_SHUTDOWN = 2;
export const STATECHANGED_RETRY = 3;

export const DEFAULT_PLAYER_FLAGS = "1128271876,2";
export const DEFAULT_GAME_FLAGS = 26;

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function writeCString(chunks: Buffer[], value: string): void {
  chunks.push(Buffer.from(value, "ascii"), Buffer.from([0x00]));
}

function writeKeyValue(chunks: Buffer[], key: string, value: string | number): void {
  writeCString(chunks, key);
  writeCString(chunks, String(value));
}

/**
 * Generates a 4-byte QR2 instance key matching haloceded.exe:0x0052cd60 (`rand() % 0xff`).
 */
export function generateInstanceKey(): Buffer {
  const key = Buffer.allocUnsafe(4);
  for (let i = 0; i < 4; i++) {
    key[i] = crypto.randomInt(0, 0xff);
  }
  return key;
}

/**
 * Enumerates up to 5 non-loopback local IPv4 addresses (matching haloceded.exe:0x0052cd60).
 */
export function getLocalIpv4Addresses(): string[] {
  const out: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal && entry.address) {
        out.push(entry.address);
        if (out.length >= 5) {
          return out;
        }
      }
    }
  }
  return out;
}

/**
 * GameSpy QR2 challenge solver (`gsseckey`), bit-exact with haloceded.exe
 * `FUN_0052c0e0` (RC4-like stream cipher) + `FUN_0052c020` (GameSpy base64).
 */
export function computeGsSecKey(
  challenge: string,
  secretKey: string = HALO_CE_SECRET_KEY,
): string {
  const keyBytes = Buffer.from(secretKey, "ascii");
  const challengeBytes = Buffer.from(challenge, "ascii");
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    s[i] = i;
  }

  let keyIdx = 0;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    const k = keyIdx & 0xff;
    keyIdx = (k + 1) % keyBytes.length;
    j = (keyBytes[k] + j + s[i]) & 0xff;
    const tmp = s[i];
    s[i] = s[j];
    s[j] = tmp;
  }

  let a = 0;
  let b = 0;
  const enc = new Uint8Array(challengeBytes.length);
  for (let i = 0; i < challengeBytes.length; i++) {
    const c = challengeBytes[i];
    a = (c + 1 + a) & 0xff;
    b = (s[a] + b) & 0xff;
    const tmp = s[a];
    s[a] = s[b];
    s[b] = tmp;
    enc[i] = s[(s[a] + s[b]) & 0xff] ^ c;
  }

  let out = "";
  for (let i = 0; i < enc.length; i += 3) {
    const b0 = i < enc.length ? enc[i] : 0;
    const b1 = i + 1 < enc.length ? enc[i + 1] : 0;
    const b2 = i + 2 < enc.length ? enc[i + 2] : 0;
    const c0 = b0 >> 2;
    const c1 = ((b0 & 0x03) << 4) | (b1 >> 4);
    const c2 = ((b1 & 0x0f) << 2) | (b2 >> 6);
    const c3 = b2 & 0x3f;
    out +=
      BASE64_ALPHABET[c0] +
      BASE64_ALPHABET[c1] +
      BASE64_ALPHABET[c2] +
      BASE64_ALPHABET[c3];
  }
  return out;
}

export interface HeartbeatBuildOptions {
  instanceKey: Uint8Array;
  info: Qr2ServerInfo;
  players?: ReadonlyArray<Qr1PlayerEntry>;
  statechanged?: number;
  localIps?: ReadonlyArray<string>;
  natneg?: boolean;
  gamename?: string;
}

/**
 * Builds a retail Halo CE 1.10 QR2 master-server heartbeat datagram (`0x03`),
 * matching `haloceded.exe:FUN_0052d0a0` + `FUN_0052c2e0` + `0x00529ee0`.
 *
 * When `statechanged === 2` (shutdown), terminates immediately after `gamename\0halom\0\0`
 * without appending server/player/team key sections (exact retail behavior).
 */
export function buildMasterHeartbeatPacket(opts: HeartbeatBuildOptions): Buffer {
  if (opts.instanceKey.length !== 4) {
    throw new Error(`instanceKey must be 4 bytes, got ${opts.instanceKey.length}`);
  }
  const statechanged = opts.statechanged ?? STATECHANGED_NONE;
  const localIps = opts.localIps ?? [];
  const natneg = opts.natneg ?? true;
  const gamename = opts.gamename ?? HALO_CE_GAMENAME;
  const players = opts.players ?? [];

  const chunks: Buffer[] = [
    Buffer.from([QR2_PACKET_HEARTBEAT]),
    Buffer.from(opts.instanceKey),
  ];

  for (let i = 0; i < localIps.length; i++) {
    writeKeyValue(chunks, `localip${i}`, localIps[i]);
  }
  writeKeyValue(chunks, "localport", opts.info.hostport);
  writeKeyValue(chunks, "natneg", natneg ? "1" : "0");
  if (statechanged !== STATECHANGED_NONE) {
    writeKeyValue(chunks, "statechanged", statechanged);
  }
  writeKeyValue(chunks, "gamename", gamename);

  // Retail FUN_0052d0a0: statechanged == 2 appends a single 0x00 terminator and stops.
  if (statechanged === STATECHANGED_SHUTDOWN) {
    chunks.push(Buffer.from([0x00]));
    return Buffer.concat(chunks);
  }

  // Server keys in exact haloceded.exe:0x00529ee0 order
  const serverPairs: ReadonlyArray<readonly [string, string | number]> = [
    ["hostname", opts.info.hostname],
    ["gamever", opts.info.gamever],
    ["hostport", opts.info.hostport],
    ["maxplayers", opts.info.maxplayers],
    ["password", opts.info.password],
    ["mapname", opts.info.mapname],
    ["dedicated", opts.info.dedicated],
    ["gamemode", opts.info.gamemode],
    ["game_classic", opts.info.game_classic],
    ["numplayers", opts.info.numplayers],
    ["gametype", opts.info.gametype],
    ["teamplay", opts.info.teamplay],
    ["gamevariant", opts.info.gamevariant],
    ["fraglimit", opts.info.fraglimit],
    ["player_flags", DEFAULT_PLAYER_FLAGS],
    ["game_flags", DEFAULT_GAME_FLAGS],
  ];
  for (const [k, v] of serverPairs) {
    writeKeyValue(chunks, k, v);
  }
  // End of server keys
  chunks.push(Buffer.from([0x00]));

  // Player section (FUN_0052c2e0 param_2 = 1): uint16be count, key names + \0, then values
  const playerCountBuf = Buffer.allocUnsafe(2);
  playerCountBuf.writeUInt16BE(players.length, 0);
  chunks.push(playerCountBuf);
  writeCString(chunks, "player_");
  writeCString(chunks, "score_");
  writeCString(chunks, "ping_");
  writeCString(chunks, "team_");
  chunks.push(Buffer.from([0x00]));
  for (const p of players) {
    writeCString(chunks, p.name);
    writeCString(chunks, String(p.score ?? 0));
    writeCString(chunks, String(p.ping ?? 0));
    writeCString(chunks, String(p.team ?? 0));
  }

  // Team section (FUN_0052c2e0 param_2 = 2): uint16be count (0 for FFA), key names + \0
  const teamCountBuf = Buffer.allocUnsafe(2);
  teamCountBuf.writeUInt16BE(0, 0);
  chunks.push(teamCountBuf);
  writeCString(chunks, "team_t");
  writeCString(chunks, "score_t");
  chunks.push(Buffer.from([0x00]));

  return Buffer.concat(chunks);
}

/**
 * Builds a retail 5-byte QR2 keepalive datagram (`0x08` + 4-byte instanceKey),
 * matching `haloceded.exe:FUN_0052ccf0`.
 */
export function buildMasterKeepalivePacket(instanceKey: Uint8Array): Buffer {
  if (instanceKey.length !== 4) {
    throw new Error(`instanceKey must be 4 bytes, got ${instanceKey.length}`);
  }
  const out = Buffer.allocUnsafe(5);
  out[0] = QR2_PACKET_KEEPALIVE;
  out.set(instanceKey, 1);
  return out;
}

export interface ParsedMasterPacket {
  type: "challenge" | "adderror";
  instanceKey: Buffer;
  challenge?: string;
  errorCode?: number;
  errorMessage?: string;
}

/**
 * Parses an incoming master-server QR2 control datagram (`0xFE 0xFD 0x01` challenge or `0x04` adderror).
 */
export function parseMasterQr2Packet(buf: Uint8Array): ParsedMasterPacket | null {
  if (buf.length < 7 || buf[0] !== QR2_MAGIC_0 || buf[1] !== QR2_MAGIC_1) {
    return null;
  }
  const packetType = buf[2];
  const instanceKey = Buffer.from(buf.subarray(3, 7));

  if (packetType === QR2_PACKET_CHALLENGE) {
    const body = buf.subarray(7);
    if (body.length === 0 || body.length >= 0x42) {
      return null;
    }
    const nulIdx = body.indexOf(0x00);
    const challengeBytes = nulIdx >= 0 ? body.subarray(0, nulIdx) : body;
    return {
      type: "challenge",
      instanceKey,
      challenge: Buffer.from(challengeBytes).toString("ascii"),
    };
  }

  if (packetType === QR2_PACKET_ADDERROR) {
    if (buf.length < 9) {
      return null;
    }
    const errorCode = buf[7];
    const msgBytes = buf.subarray(8);
    const nulIdx = msgBytes.indexOf(0x00);
    const errorMessage = Buffer.from(
      nulIdx >= 0 ? msgBytes.subarray(0, nulIdx) : msgBytes,
    ).toString("ascii");
    return {
      type: "adderror",
      instanceKey,
      errorCode,
      errorMessage,
    };
  }

  return null;
}

/**
 * Builds the QR2 challenge response datagram (`0x01` + 4-byte instanceKey + gsseckey + `\0`),
 * matching `haloceded.exe:FUN_0052ca70` case `0x01` -> `FUN_0052c230`.
 */
export function buildMasterChallengeResponse(
  instanceKey: Uint8Array,
  challenge: string,
  secretKey: string = HALO_CE_SECRET_KEY,
): Buffer {
  const encoded = computeGsSecKey(challenge, secretKey);
  return Buffer.concat([
    Buffer.from([QR2_PACKET_CHALLENGE]),
    Buffer.from(instanceKey),
    Buffer.from(encoded, "ascii"),
    Buffer.from([0x00]),
  ]);
}

export interface MasterHeartbeatControllerOptions {
  host?: string;
  port?: number;
  instanceKey?: Buffer;
  localIps?: ReadonlyArray<string>;
  getServerInfo: () => Qr2ServerInfo;
  getPlayers: () => ReadonlyArray<Qr1PlayerEntry>;
  send: (payload: Buffer, port: number, host: string, cb?: () => void) => void;
  onLog?: (level: "info" | "warn", message: string) => void;
  now?: () => number;
}

/**
 * Manages the retail Halo CE 1.10 master-server heartbeat lifecycle:
 * - Immediate startup heartbeat (`statechanged=0`)
 * - Challenge retry (`statechanged=3`) every 10s up to 3 times if no `0x01` challenge received
 * - Periodic full heartbeat (`statechanged=0`) every 60s
 * - 5-byte keepalive (`0x08`) every 20s
 * - Clean shutdown heartbeat (`statechanged=2`) on stop/SIGINT/SIGTERM
 */
export class MasterHeartbeatController {
  readonly host: string;
  readonly port: number;
  readonly instanceKey: Buffer;
  private readonly localIps: ReadonlyArray<string>;
  private readonly getServerInfo: () => Qr2ServerInfo;
  private readonly getPlayers: () => ReadonlyArray<Qr1PlayerEntry>;
  private readonly sendFn: (
    payload: Buffer,
    port: number,
    host: string,
    cb?: () => void,
  ) => void;
  private readonly onLog?: (level: "info" | "warn", message: string) => void;
  private readonly now: () => number;

  private listedState = 1; // 1..3 awaiting challenge, 0 registered, -1 error
  private lastHeartbeatMs = 0;
  private lastKeepaliveMs = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private stopped = false;

  constructor(opts: MasterHeartbeatControllerOptions) {
    this.host = opts.host ?? MASTER_SERVER_HOST;
    this.port = opts.port ?? MASTER_SERVER_PORT;
    this.instanceKey = opts.instanceKey ?? generateInstanceKey();
    this.localIps = opts.localIps ?? getLocalIpv4Addresses();
    this.getServerInfo = opts.getServerInfo;
    this.getPlayers = opts.getPlayers;
    this.sendFn = opts.send;
    this.onLog = opts.onLog;
    this.now = opts.now ?? (() => Date.now());
  }

  start(): void {
    if (this.started || this.stopped) {
      return;
    }
    this.started = true;
    this.listedState = 1;
    this.sendHeartbeat(STATECHANGED_NONE, "startup");

    this.pollTimer = setInterval(() => {
      this.tick();
    }, 1000);
    this.pollTimer.unref?.();
  }

  tick(): void {
    if (!this.started || this.stopped) {
      return;
    }
    const nowMs = this.now();

    if (
      this.listedState >= 1 &&
      nowMs - this.lastHeartbeatMs >= CHALLENGE_RETRY_INTERVAL_MS
    ) {
      if (this.listedState <= CHALLENGE_MAX_RETRIES) {
        this.sendHeartbeat(STATECHANGED_RETRY, `retry#${this.listedState}`);
        this.listedState += 1;
      } else {
        this.listedState = 0;
        this.onLog?.(
          "warn",
          `[MASTER] No challenge value received from ${this.host}:${this.port} after ${CHALLENGE_MAX_RETRIES} retries`,
        );
      }
    } else if (
      this.lastHeartbeatMs === 0 ||
      nowMs - this.lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS
    ) {
      this.sendHeartbeat(STATECHANGED_NONE, "periodic");
    }

    if (nowMs - this.lastKeepaliveMs >= KEEPALIVE_INTERVAL_MS) {
      this.sendKeepalive();
    }
  }

  /**
   * Handles an incoming master-server QR2 packet (`0x01` challenge or `0x04` adderror).
   * Returns true if the packet was consumed.
   */
  handleIncomingQr2(
    buf: Uint8Array,
    remoteAddress: string,
    remotePort: number,
  ): boolean {
    const parsed = parseMasterQr2Packet(buf);
    if (!parsed) {
      return false;
    }

    if (parsed.type === "challenge" && parsed.challenge !== undefined) {
      if (this.listedState > 0) {
        this.listedState = 0;
      }
      const reply = buildMasterChallengeResponse(parsed.instanceKey, parsed.challenge);
      this.sendFn(reply, remotePort, remoteAddress);
      this.onLog?.(
        "info",
        `[MASTER] Answered QR2 challenge from ${remoteAddress}:${remotePort} (len=${reply.length})`,
      );
      return true;
    }

    if (parsed.type === "adderror") {
      if (!parsed.instanceKey.equals(this.instanceKey)) {
        return false;
      }
      this.listedState = -1;
      this.onLog?.(
        "warn",
        `[MASTER] Master server error from ${remoteAddress}:${remotePort} code=${parsed.errorCode} msg=${JSON.stringify(parsed.errorMessage ?? "")}`,
      );
      return true;
    }

    return false;
  }

  /**
   * Sends the retail clean shutdown heartbeat (`statechanged=2`) and stops all timers.
   */
  shutdown(onSent?: () => void): void {
    if (this.stopped) {
      onSent?.();
      return;
    }
    this.stopped = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (!this.started) {
      onSent?.();
      return;
    }
    this.sendHeartbeat(STATECHANGED_SHUTDOWN, "shutdown", onSent);
  }

  private sendHeartbeat(
    statechanged: number,
    reason: string,
    cb?: () => void,
  ): void {
    const pkt = buildMasterHeartbeatPacket({
      instanceKey: this.instanceKey,
      info: this.getServerInfo(),
      players: this.getPlayers(),
      statechanged,
      localIps: this.localIps,
    });
    const nowMs = this.now();
    this.lastHeartbeatMs = nowMs;
    this.lastKeepaliveMs = nowMs;
    this.sendFn(pkt, this.port, this.host, cb);
    this.onLog?.(
      "info",
      `[MASTER] Sent ${reason} heartbeat (statechanged=${statechanged}, len=${pkt.length}) to ${this.host}:${this.port}`,
    );
  }

  private sendKeepalive(): void {
    const pkt = buildMasterKeepalivePacket(this.instanceKey);
    this.lastKeepaliveMs = this.now();
    this.sendFn(pkt, this.port, this.host);
    this.onLog?.(
      "info",
      `[MASTER] Sent keepalive (len=${pkt.length}) to ${this.host}:${this.port}`,
    );
  }
}
