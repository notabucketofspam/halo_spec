import { appendCrc32, verifyAndStripCrc32 } from "../crypto/crc32.js";
import {
  deriveTeaKey,
  generateDhKeyPair,
  generateGt2Challenge,
  gt2ChallengeTransform,
  isValidGt2Challenge,
  validateGt2ChallengeResponse,
  type DhKeyPair,
} from "../crypto/gt2_auth.js";
import { teaDecryptPacket, teaEncryptPacket, type TeaKey } from "../crypto/tea.js";

export const GT2_MAGIC_0 = 0xfe;
export const GT2_MAGIC_1 = 0xfe;

// Reliable / Handshake message types (7-byte outer header)
export const GT2_MSG_RELIABLE_DATA = 0x00;
export const GT2_MSG_CLIENT_CHALLENGE = 0x01;
export const GT2_MSG_SERVER_CHALLENGE = 0x02;
export const GT2_MSG_CLIENT_RESPONSE = 0x03;
export const GT2_MSG_CONNECT_ACCEPT = 0x04;
export const GT2_MSG_CONNECT_REJECT = 0x05;
export const GT2_MSG_CONNECT_CLOSE = 0x06;

// Control / Keepalive message types (3-byte outer header)
export const GT2_CTRL_ACK = 0x64;
export const GT2_CTRL_RANGE_ACK = 0x65;
export const GT2_CTRL_PING = 0x66;
export const GT2_CTRL_PONG = 0x67;
export const GT2_CTRL_CLOSE = 0x68;

// 15-bit GT2 serial arithmetic & reliable transport bounds
export const GT2_SERIAL_MASK = 0x7fff;
export const GT2_SERIAL_HALF = 0x4000;
export const GT2_RETRANSMIT_BASE_MS = 500;
export const GT2_RETRANSMIT_MAX_MS = 2000;
export const GT2_RETRANSMIT_MAX_PER_TICK = 8;
export const GT2_PACED_SEND_MAX_PER_TICK = 10;
export const GT2_RECV_REORDER_WINDOW = 32;

/** Normalizes a 15-bit GT2 serial into [0, 0x7fff]. */
export function normalizeGt2Serial(serial: number): number {
  return serial & GT2_SERIAL_MASK;
}

/** Returns true iff `a < b` in 15-bit modular half-window arithmetic. */
export function gt2SerialLessThan(a: number, b: number): boolean {
  const diff = (b - a) & GT2_SERIAL_MASK;
  return diff > 0 && diff < GT2_SERIAL_HALF;
}

/** Returns true iff `a <= b` in 15-bit modular half-window arithmetic. */
export function gt2SerialLessOrEqual(a: number, b: number): boolean {
  const diff = (b - a) & GT2_SERIAL_MASK;
  return diff < GT2_SERIAL_HALF;
}

interface PendingReliableFrame {
  encryptedPayload: Buffer;
  firstSentAtMs: number;
  lastSentAtMs: number;
  retransmitCount: number;
}

export type Gt2State = "closed" | "awaiting_response" | "connected";

export interface Gt2StateChangeInfo {
  reason: string;
  pendingReliable: number;
  idleMs: number;
  connectedMs?: number;
}

export interface Gt2TransportPollOptions {
  nowMs?: number;
  inactivityTimeoutMs?: number;
  drainPaced?: boolean;
  maxPacedPerPeer?: number;
  maxRetransmitsPerPeer?: number;
  onInactivityTimeout?: (peer: Gt2PeerSession) => void;
}

export interface Gt2TransportPollResult {
  timedOutPeers: number;
  drainedPackets: number;
  retransmittedPackets: number;
}

/**
 * Polls all active GT2 peers for inactivity timeouts, paced reliable queue
 * draining, and reliable retransmission timers independently of game-world
 * readiness (`SLOT_FLAG_READY`).
 */
export function pollGt2TransportPeers(
  peers: Iterable<Gt2PeerSession>,
  options: Gt2TransportPollOptions = {},
): Gt2TransportPollResult {
  const nowMs = options.nowMs ?? Date.now();
  const inactivityTimeoutMs = options.inactivityTimeoutMs;
  const drainPaced = options.drainPaced ?? true;
  const maxPacedPerPeer = options.maxPacedPerPeer ?? GT2_PACED_SEND_MAX_PER_TICK;
  const maxRetransmitsPerPeer =
    options.maxRetransmitsPerPeer ?? GT2_RETRANSMIT_MAX_PER_TICK;

  let timedOutPeers = 0;
  let drainedPackets = 0;
  let retransmittedPackets = 0;

  for (const peer of [...peers]) {
    if (
      inactivityTimeoutMs !== undefined &&
      peer.state !== "closed" &&
      peer.isTimedOut(inactivityTimeoutMs, nowMs)
    ) {
      options.onInactivityTimeout?.(peer);
      peer.timeoutClose(nowMs);
      timedOutPeers += 1;
    } else if (peer.state === "connected") {
      if (drainPaced && peer.getPacedReliableQueueLength() > 0) {
        drainedPackets += peer.drainPacedReliableQueue(maxPacedPerPeer, nowMs);
      }
      retransmittedPackets += peer.pollRetransmits(nowMs, maxRetransmitsPerPeer);
    }
  }

  return { timedOutPeers, drainedPackets, retransmittedPackets };
}

export interface Gt2RetransmitInfo {
  serial: number;
  retransmitCount: number;
  ageMs: number;
  expectedSerial: number;
  pendingReliable: number;
}

export interface Gt2PeerCallbacks {
  send(data: Buffer): void;
  onStateChange?(peerId: string, prev: Gt2State, next: Gt2State, info: Gt2StateChangeInfo): void;
  onRetransmit?(peerId: string, info: Gt2RetransmitInfo): void;
  onGamePayload?(peerId: string, payload: Buffer, reliable: boolean): void;
  verbose?: boolean;
  onLog?(line: string): void;
}

function formatHex48(buf: Uint8Array): string {
  const slice = buf.subarray(0, 48);
  return Buffer.from(slice).toString("hex");
}

function fmtHexByte(n: number): string {
  return `0x${(n & 0xff).toString(16).padStart(2, "0")}`;
}

/**
 * Per-peer GT2 session state machine implementing:
 * - Handshake 0x01 -> 0x02 -> 0x03 -> 0x04 (DH + challenge transform)
 * - Reliable 0x00 framing (7-byte plaintext header + TEA + CRC-32)
 * - Control messages (0x64 ACK, 0x65 Range ACK, 0x66 Ping -> 0x67 Pong, 0x68 Close)
 * - Unreliable encrypted game datagrams with 0xFE 0xFE escape prefix handling
 */
export class Gt2PeerSession {
  readonly id: string;
  private readonly callbacks: Gt2PeerCallbacks;

  state: Gt2State = "closed";
  private lastClientChallenge: Buffer | null = null;
  private serverChallenge: Buffer | null = null;
  private dhKeyPair: DhKeyPair | null = null;
  private teaKey: TeaKey | null = null;

  private sendSerial = 0;
  private peerExpectedSerial = 0;
  private expectedRecvSerial = 0;
  private pendingReliable = new Map<number, PendingReliableFrame>();
  private pacedReliableQueue: Buffer[] = [];
  private recvReorderBuffer = new Map<number, Buffer>();
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRecvTime: number;
  private connectedAtMs: number | null = null;

  /** Next reliable serial number that will be assigned (15-bit, wraps at 0x8000). */
  getNextSendSerial(): number {
    return this.sendSerial;
  }

  /** Highest `expected_serial` ACKed by the remote peer so far. */
  getPeerExpectedSerial(): number {
    return this.peerExpectedSerial;
  }

  /** Next incoming reliable serial expected from the remote peer (15-bit, wraps at 0x8000). */
  getExpectedRecvSerial(): number {
    return this.expectedRecvSerial;
  }

  /** Number of unacknowledged outgoing reliable `0x00` frames awaiting ACK. */
  getPendingReliableCount(): number {
    return this.pendingReliable.size;
  }

  /** Number of queued paced reliable payloads waiting to be drained across sim ticks. */
  getPacedReliableQueueLength(): number {
    return this.pacedReliableQueue.length;
  }

  /** Clears any queued paced reliable payloads without sending them. */
  clearPacedReliableQueue(): void {
    this.pacedReliableQueue.length = 0;
  }

  /**
   * Cancels timers and clears all reliable/reorder/paced queues without firing `onStateChange`.
   * Used when tearing down a superseded session on a same-port reconnect.
   */
  dispose(): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    this.pendingReliable.clear();
    this.recvReorderBuffer.clear();
    this.pacedReliableQueue.length = 0;
    this.connectedAtMs = null;
  }

  /** Returns true once the peer has ACKed `serial` (i.e. `expected_serial > serial` mod 0x8000). */
  hasAckedThrough(serial: number): boolean {
    const needed = (serial + 1) & GT2_SERIAL_MASK;
    return gt2SerialLessOrEqual(needed, this.peerExpectedSerial);
  }

  constructor(id: string, callbacks: Gt2PeerCallbacks, nowMs = Date.now()) {
    this.id = id;
    this.callbacks = callbacks;
    this.lastRecvTime = nowMs;
  }

  /** Timestamp (ms) of the last incoming packet from this peer. */
  getLastRecvTime(): number {
    return this.lastRecvTime;
  }

  /** Returns true when no incoming packet has been received for at least `timeoutMs`. */
  isTimedOut(timeoutMs: number, now = Date.now()): boolean {
    return now - this.lastRecvTime >= timeoutMs;
  }

  /**
   * Transitions a dead/timed-out peer to `closed` without waiting for a remote ACK,
   * triggering `onStateChange` so server-side player/biped cleanup runs immediately.
   */
  timeoutClose(nowMs = Date.now()): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    if (this.state === "closed") {
      return;
    }
    this.setState("closed", "inactivity_timeout", nowMs);
  }

  /**
   * Immediately sends a GT2 Connect Close (0x06) and transitions to closed.
   */
  close(nowMs = Date.now()): void {
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
    if (this.state === "closed") {
      return;
    }
    const pkt = this.buildReliablePacket(GT2_MSG_CONNECT_CLOSE, Buffer.alloc(0), nowMs);
    this.callbacks.send(pkt);
    this.setState("closed", "local_close", nowMs);
  }

  /**
   * Schedules a delayed GT2 close (e.g., 1000 ms after sending Channel 0 `0x06` rejection).
   */
  scheduleClose(delayMs = 1000): void {
    if (this.closeTimer) {
      return;
    }
    this.closeTimer = setTimeout(() => {
      this.closeTimer = null;
      this.close();
    }, delayMs);
    this.closeTimer.unref?.();
  }

  private setState(
    next: Gt2State,
    reason: string,
    nowMs = Date.now(),
    idleMsOverride?: number,
  ): void {
    if (this.state !== next) {
      const prev = this.state;
      const pendingBeforeClear = this.pendingReliable.size;
      const idleMs = Math.max(0, idleMsOverride ?? nowMs - this.lastRecvTime);
      let connectedMs: number | undefined;
      if (next === "connected") {
        this.connectedAtMs = nowMs;
      } else if (next === "closed") {
        if (prev === "connected" && this.connectedAtMs !== null) {
          connectedMs = Math.max(0, nowMs - this.connectedAtMs);
        }
        this.connectedAtMs = null;
      }
      this.state = next;
      if (next === "closed") {
        this.pendingReliable.clear();
        this.recvReorderBuffer.clear();
        this.pacedReliableQueue.length = 0;
        const elapsedPart = connectedMs !== undefined ? ` connectedMs=${connectedMs}` : "";
        this.logVerbose(
          `[!] ${this.id} GT2 ${prev} -> closed reason=${reason} pendingReliable=${pendingBeforeClear} idleMs=${idleMs}${elapsedPart}`,
        );
      }
      const info: Gt2StateChangeInfo = {
        reason,
        pendingReliable: pendingBeforeClear,
        idleMs,
        ...(connectedMs !== undefined ? { connectedMs } : {}),
      };
      this.callbacks.onStateChange?.(this.id, prev, next, info);
    }
  }

  private logVerbose(msg: string): void {
    if (!this.callbacks.verbose) {
      return;
    }
    if (this.callbacks.onLog) {
      this.callbacks.onLog(msg);
    } else {
      console.log(msg);
    }
  }

  private buildReliablePacket(msgType: number, payload: Uint8Array, nowMs = Date.now()): Buffer {
    const serial = this.sendSerial;
    this.sendSerial = (this.sendSerial + 1) & GT2_SERIAL_MASK;

    const pkt = Buffer.allocUnsafe(7 + payload.length);
    pkt[0] = GT2_MAGIC_0;
    pkt[1] = GT2_MAGIC_1;
    pkt[2] = msgType;
    pkt.writeInt16BE(serial, 3);
    pkt.writeInt16BE(this.expectedRecvSerial, 5);
    pkt.set(payload, 7);

    if (msgType === GT2_MSG_RELIABLE_DATA) {
      this.pendingReliable.set(serial, {
        encryptedPayload: Buffer.from(payload),
        firstSentAtMs: nowMs,
        lastSentAtMs: nowMs,
        retransmitCount: 0,
      });
    }

    this.logVerbose(
      `[->] ${this.id} len=${pkt.length} GT2 msg_type=${fmtHexByte(msgType)} serial=${serial} expected_serial=${this.expectedRecvSerial}`,
    );

    return pkt;
  }

  private sendAck(): void {
    const pkt = Buffer.allocUnsafe(5);
    pkt[0] = GT2_MAGIC_0;
    pkt[1] = GT2_MAGIC_1;
    pkt[2] = GT2_CTRL_ACK;
    pkt.writeInt16BE(this.expectedRecvSerial, 3);
    this.logVerbose(
      `[->] ${this.id} len=${pkt.length} GT2 msg_type=${fmtHexByte(GT2_CTRL_ACK)} expected_serial=${this.expectedRecvSerial}`,
    );
    this.callbacks.send(pkt);
  }

  private dropAckedUpTo(expectedSerial: number): void {
    const norm = normalizeGt2Serial(expectedSerial);
    if (gt2SerialLessThan(this.peerExpectedSerial, norm)) {
      this.peerExpectedSerial = norm;
    }
    for (const serial of this.pendingReliable.keys()) {
      if (gt2SerialLessThan(serial, norm)) {
        this.pendingReliable.delete(serial);
      }
    }
  }

  /**
   * Resends unacknowledged reliable `0x00` frames whose age exceeds their backoff
   * timeout (500 ms base, backed off to 1000 ms and capped at 2000 ms), limited to
   * `maxPerTick` frames per call to avoid burst flooding.
   * Rebuilds a fresh 7-byte plaintext GT2 header with refreshed `expected_serial`
   * around the immutable single-pass TEA-encrypted payload (whose inner CRC-32
   * covers only the plaintext game payload).
   */
  pollRetransmits(nowMs = Date.now(), maxPerTick = GT2_RETRANSMIT_MAX_PER_TICK): number {
    if (this.state !== "connected" || this.pendingReliable.size === 0 || maxPerTick <= 0) {
      return 0;
    }
    let resent = 0;
    for (const [serial, entry] of this.pendingReliable) {
      const timeoutMs = Math.min(
        GT2_RETRANSMIT_MAX_MS,
        GT2_RETRANSMIT_BASE_MS << Math.min(entry.retransmitCount, 2),
      );
      if (nowMs - entry.lastSentAtMs >= timeoutMs) {
        const pkt = Buffer.allocUnsafe(7 + entry.encryptedPayload.length);
        pkt[0] = GT2_MAGIC_0;
        pkt[1] = GT2_MAGIC_1;
        pkt[2] = GT2_MSG_RELIABLE_DATA;
        pkt.writeInt16BE(serial, 3);
        pkt.writeInt16BE(this.expectedRecvSerial, 5);
        entry.encryptedPayload.copy(pkt, 7);

        const ageMs = Math.max(0, nowMs - entry.firstSentAtMs);
        entry.lastSentAtMs = nowMs;
        entry.retransmitCount += 1;
        this.logVerbose(
          `[->] ${this.id} len=${pkt.length} GT2 retransmit #${entry.retransmitCount} serial=${serial} expected_serial=${this.expectedRecvSerial} ageMs=${ageMs}`,
        );
        this.callbacks.onRetransmit?.(this.id, {
          serial,
          retransmitCount: entry.retransmitCount,
          ageMs,
          expectedSerial: this.expectedRecvSerial,
          pendingReliable: this.pendingReliable.size,
        });
        this.callbacks.send(pkt);
        resent += 1;
        if (resent >= maxPerTick) {
          break;
        }
      }
    }
    return resent;
  }

  private sendReliablePayloadNow(payload: Uint8Array, nowMs = Date.now()): void {
    if (this.state !== "connected" || !this.teaKey) {
      return;
    }
    const withCrc = appendCrc32(payload);
    const encrypted = teaEncryptPacket(withCrc, this.teaKey);
    const pkt = this.buildReliablePacket(GT2_MSG_RELIABLE_DATA, encrypted, nowMs);
    this.callbacks.send(pkt);
  }

  /**
   * Sends a reliable encrypted game payload (msg_type 0x00).
   * If a paced reliable burst (e.g., initial world snapshot) is currently draining,
   * appends to the paced queue to preserve strict FIFO serial order.
   */
  sendReliablePayload(payload: Uint8Array, nowMs = Date.now()): void {
    if (this.state !== "connected" || !this.teaKey) {
      return;
    }
    if (this.pacedReliableQueue.length > 0) {
      this.pacedReliableQueue.push(Buffer.from(payload));
      return;
    }
    this.sendReliablePayloadNow(payload, nowMs);
  }

  /**
   * Enqueues one reliable payload for paced transmission across sim ticks.
   * Returns the 15-bit GT2 serial number that will be assigned to it when drained,
   * or -1 if the session is not connected.
   */
  enqueuePacedReliablePayload(payload: Uint8Array): number {
    if (this.state !== "connected" || !this.teaKey) {
      return -1;
    }
    this.pacedReliableQueue.push(Buffer.from(payload));
    return (this.sendSerial + this.pacedReliableQueue.length - 1) & GT2_SERIAL_MASK;
  }

  /**
   * Enqueues a batch of reliable payloads (e.g., initial world snapshot) for paced
   * transmission in strict serial order. Returns the 15-bit serial number of the
   * final enqueued packet, or undefined if empty / not connected.
   */
  enqueuePacedReliablePayloads(payloads: readonly Uint8Array[]): number | undefined {
    if (this.state !== "connected" || !this.teaKey || payloads.length === 0) {
      return undefined;
    }
    let lastSerial: number | undefined;
    for (const payload of payloads) {
      lastSerial = this.enqueuePacedReliablePayload(payload);
    }
    return lastSerial;
  }

  /**
   * Drains up to `maxPackets` queued paced reliable payloads in strict serial order.
   * Returns the number of packets transmitted on this call.
   */
  drainPacedReliableQueue(
    maxPackets = GT2_PACED_SEND_MAX_PER_TICK,
    nowMs = Date.now(),
  ): number {
    if (
      this.state !== "connected" ||
      !this.teaKey ||
      this.pacedReliableQueue.length === 0 ||
      maxPackets <= 0
    ) {
      return 0;
    }
    let sent = 0;
    while (sent < maxPackets && this.pacedReliableQueue.length > 0) {
      const payload = this.pacedReliableQueue.shift()!;
      this.sendReliablePayloadNow(payload, nowMs);
      sent += 1;
    }
    return sent;
  }

  /**
   * Sends an unreliable encrypted game datagram.
   * Prepends 0xFE 0xFE escape prefix if ciphertext begins with 0xFE 0xFE.
   */
  sendUnreliablePayload(payload: Uint8Array): void {
    if (this.state !== "connected" || !this.teaKey) {
      return;
    }
    const withCrc = appendCrc32(payload);
    const encrypted = teaEncryptPacket(withCrc, this.teaKey);
    if (
      encrypted.length >= 2 &&
      encrypted[0] === GT2_MAGIC_0 &&
      encrypted[1] === GT2_MAGIC_1
    ) {
      const escaped = Buffer.allocUnsafe(encrypted.length + 2);
      escaped[0] = GT2_MAGIC_0;
      escaped[1] = GT2_MAGIC_1;
      escaped.set(encrypted, 2);
      this.callbacks.send(escaped);
    } else {
      this.callbacks.send(encrypted);
    }
  }

  /**
   * Handles a GT2 control or handshake datagram (starting with 0xFE 0xFE).
   */
  handleControlOrHandshake(buf: Uint8Array, nowMs = Date.now()): void {
    if (buf.length < 3 || buf[0] !== GT2_MAGIC_0 || buf[1] !== GT2_MAGIC_1) {
      return;
    }
    const prevLastRecvTime = this.lastRecvTime;
    const idleMsBeforeRecv = Math.max(0, nowMs - prevLastRecvTime);
    this.lastRecvTime = nowMs;

    const msgType = buf[2];

    // Control messages (0x64..0x68)
    if (msgType === GT2_CTRL_ACK) {
      if (buf.length >= 5) {
        const expected = normalizeGt2Serial(Buffer.from(buf).readInt16BE(3));
        this.logVerbose(
          `[<-] ${this.id} len=${buf.length} GT2 msg_type=${fmtHexByte(GT2_CTRL_ACK)} expected_serial=${expected}`,
        );
        this.dropAckedUpTo(expected);
      }
      return;
    }

    if (msgType === GT2_CTRL_RANGE_ACK) {
      if (buf.length >= 5) {
        const view = Buffer.from(buf);
        const start = normalizeGt2Serial(view.readInt16BE(3));
        const end = buf.length >= 7 ? normalizeGt2Serial(view.readInt16BE(5)) : start;
        this.logVerbose(
          `[<-] ${this.id} len=${buf.length} GT2 msg_type=${fmtHexByte(GT2_CTRL_RANGE_ACK)} range=[${start}..${end}]`,
        );
        if (gt2SerialLessOrEqual(start, end)) {
          for (const serial of this.pendingReliable.keys()) {
            if (gt2SerialLessOrEqual(start, serial) && gt2SerialLessOrEqual(serial, end)) {
              this.pendingReliable.delete(serial);
            }
          }
        }
      }
      return;
    }

    if (msgType === GT2_CTRL_PING) {
      const pong = Buffer.from(buf);
      pong[2] = GT2_CTRL_PONG;
      this.logVerbose(
        `[<-] ${this.id} len=${buf.length} GT2 msg_type=${fmtHexByte(GT2_CTRL_PING)} -> ${fmtHexByte(GT2_CTRL_PONG)}`,
      );
      this.callbacks.send(pong);
      return;
    }

    if (msgType === GT2_CTRL_CLOSE) {
      if (this.state !== "connected") {
        this.logVerbose(
          `[!] ${this.id} GT2 0x68 ignored in state=${this.state} (stale close)`,
        );
        return;
      }
      this.setState("closed", "incoming_0x68_ctrl_close", nowMs, idleMsBeforeRecv);
      return;
    }

    // Reliable / handshake messages require at least the 7-byte header
    if (buf.length < 7) {
      return;
    }

    const view = Buffer.from(buf);
    const serial = normalizeGt2Serial(view.readInt16BE(3));
    const peerExpected = normalizeGt2Serial(view.readInt16BE(5));
    const payload = view.subarray(7);

    this.logVerbose(
      `[<-] ${this.id} len=${buf.length} GT2 msg_type=${fmtHexByte(msgType)} serial=${serial} expected_serial=${peerExpected}`,
    );

    this.dropAckedUpTo(peerExpected);

    if (msgType === GT2_MSG_CLIENT_CHALLENGE) {
      if (payload.length < 32) {
        return;
      }
      const clientChallenge = payload.subarray(0, 32);
      if (!isValidGt2Challenge(clientChallenge)) {
        this.logVerbose(
          `[!] ${this.id} GT2 0x01 ignored: invalid client challenge parity`,
        );
        return;
      }
      const clientChallengeResponse = gt2ChallengeTransform(clientChallenge);
      if (
        this.state === "awaiting_response" &&
        this.serverChallenge &&
        this.dhKeyPair &&
        this.lastClientChallenge &&
        this.lastClientChallenge.equals(clientChallenge)
      ) {
        this.logVerbose(
          `[!] ${this.id} GT2 0x01 duplicate in awaiting_response: reusing serverChallenge`,
        );
      } else {
        if (this.closeTimer) {
          clearTimeout(this.closeTimer);
          this.closeTimer = null;
        }
        this.teaKey = null;
        this.sendSerial = 0;
        this.peerExpectedSerial = 0;
        this.expectedRecvSerial = (serial + 1) & GT2_SERIAL_MASK;
        this.pendingReliable.clear();
        this.recvReorderBuffer.clear();
        this.pacedReliableQueue.length = 0;
        this.connectedAtMs = null;
        this.lastClientChallenge = Buffer.from(clientChallenge);
        this.serverChallenge = generateGt2Challenge(32);
        this.dhKeyPair = generateDhKeyPair();
      }

      const respPayload = Buffer.concat([clientChallengeResponse, this.serverChallenge]);
      const pkt = this.buildReliablePacket(GT2_MSG_SERVER_CHALLENGE, respPayload, nowMs);
      this.logVerbose(
        `[->] ${this.id} len=${pkt.length} GT2 msg_type=${fmtHexByte(GT2_MSG_SERVER_CHALLENGE)} [7:39]=${pkt.subarray(7, 39).toString("hex")} [39:71]=${pkt.subarray(39, 71).toString("hex")}`,
      );
      this.setState("awaiting_response", "client_challenge_0x01", nowMs, idleMsBeforeRecv);
      this.callbacks.send(pkt);
      return;
    }

    if (msgType === GT2_MSG_CLIENT_RESPONSE) {
      if (this.state !== "awaiting_response" || !this.serverChallenge || !this.dhKeyPair) {
        return;
      }
      if (payload.length < 48) {
        return;
      }
      const serverChallengeResponse = payload.subarray(0, 32);
      const clientPubKey = payload.subarray(32, 48);

      if (!validateGt2ChallengeResponse(this.serverChallenge, serverChallengeResponse)) {
        const expected = gt2ChallengeTransform(this.serverChallenge);
        const mismatches: string[] = [];
        for (let i = 0; i < 32; i++) {
          if (i === 0 || i === 0x0d) {
            continue;
          }
          if (serverChallengeResponse[i] !== expected[i]) {
            mismatches.push(
              `[${i}] exp=${fmtHexByte(expected[i])} got=${fmtHexByte(serverChallengeResponse[i])}`,
            );
          }
        }
        this.logVerbose(
          `[!] ${this.id} GT2 0x05 Connect Reject: challenge response mismatch (${mismatches.length} byte(s)) challenge=${this.serverChallenge.toString("hex")} expected=${expected.toString("hex")} received=${Buffer.from(serverChallengeResponse).toString("hex")} diffs=${mismatches.join(", ")}`,
        );
        const rejectPkt = this.buildReliablePacket(GT2_MSG_CONNECT_REJECT, Buffer.alloc(0), nowMs);
        this.callbacks.send(rejectPkt);
        this.setState("closed", "challenge_response_mismatch", nowMs, idleMsBeforeRecv);
        return;
      }

      this.teaKey = deriveTeaKey(this.dhKeyPair.privateExp, clientPubKey);
      this.expectedRecvSerial = (serial + 1) & 0x7fff;

      const acceptPkt = this.buildReliablePacket(
        GT2_MSG_CONNECT_ACCEPT,
        this.dhKeyPair.publicKey,
        nowMs,
      );
      this.callbacks.send(acceptPkt);
      this.setState("connected", "client_response_0x03", nowMs, idleMsBeforeRecv);
      return;
    }

    if (msgType === GT2_MSG_CONNECT_CLOSE) {
      this.setState("closed", "incoming_0x06_connect_close", nowMs, idleMsBeforeRecv);
      return;
    }

    if (msgType === GT2_MSG_RELIABLE_DATA) {
      if (this.state !== "connected" || !this.teaKey) {
        return;
      }
      const diff = (serial - this.expectedRecvSerial) & GT2_SERIAL_MASK;
      if (diff >= GT2_SERIAL_HALF) {
        // Duplicate or already-delivered serial: ACK so remote peer clears resend queue, do not re-dispatch.
        this.logVerbose(
          `[<-] ${this.id} len=${buf.length} GT2 duplicate 0x00 serial=${serial} expected=${this.expectedRecvSerial} (suppressed)`,
        );
        this.sendAck();
        return;
      }

      if (diff > 0) {
        // Future out-of-order frame: buffer within bounded window and ACK current expected serial.
        if (diff <= GT2_RECV_REORDER_WINDOW && !this.recvReorderBuffer.has(serial)) {
          const decrypted = teaDecryptPacket(payload, this.teaKey);
          const body = verifyAndStripCrc32(decrypted);
          this.logVerbose(
            `[<-] ${this.id} len=${buf.length} GT2 ooo 0x00 serial=${serial} expected=${this.expectedRecvSerial} crc=${body ? "ok" : "FAIL"} (buffered)`,
          );
          if (body) {
            this.recvReorderBuffer.set(serial, body);
          }
        } else {
          this.logVerbose(
            `[<-] ${this.id} len=${buf.length} GT2 ooo 0x00 serial=${serial} expected=${this.expectedRecvSerial} (dropped/already-buffered)`,
          );
        }
        this.sendAck();
        return;
      }

      const decrypted = teaDecryptPacket(payload, this.teaKey);
      const body = verifyAndStripCrc32(decrypted);
      this.logVerbose(
        `[<-] ${this.id} len=${buf.length} GT2 msg_type=${fmtHexByte(msgType)} serial=${serial} expected_serial=${peerExpected} crc=${body ? "ok" : "FAIL"} payload=${formatHex48(decrypted)}`,
      );
      if (!body) {
        return;
      }

      this.expectedRecvSerial = (this.expectedRecvSerial + 1) & GT2_SERIAL_MASK;
      const toDeliver: Buffer[] = [body];
      while (this.recvReorderBuffer.has(this.expectedRecvSerial)) {
        const nextBody = this.recvReorderBuffer.get(this.expectedRecvSerial)!;
        this.recvReorderBuffer.delete(this.expectedRecvSerial);
        toDeliver.push(nextBody);
        this.expectedRecvSerial = (this.expectedRecvSerial + 1) & GT2_SERIAL_MASK;
      }
      this.sendAck();

      for (const item of toDeliver) {
        if (this.state !== "connected") {
          break;
        }
        this.callbacks.onGamePayload?.(this.id, item, true);
      }
    }
  }

  /**
   * Handles an unreliable encrypted game datagram (escape prefix already stripped).
   */
  handleEncryptedDatagram(buf: Uint8Array, nowMs = Date.now()): void {
    if (this.state !== "connected" || !this.teaKey) {
      return;
    }
    this.lastRecvTime = nowMs;
    const decrypted = teaDecryptPacket(buf, this.teaKey);
    const body = verifyAndStripCrc32(decrypted);
    this.logVerbose(
      `[<-] ${this.id} len=${buf.length} GT2 msg_type=unreliable crc=${body ? "ok" : "FAIL"} payload=${formatHex48(decrypted)}`,
    );
    if (body) {
      this.callbacks.onGamePayload?.(this.id, body, false);
    }
  }
}
