import crypto from "node:crypto";
import dgram from "node:dgram";
import { formatCliHelp, parseCliArgs } from "./cli.js";
import { tryLoadMapFloorSampler } from "./game/bsp.js";
import { createLogger, type LogTopic } from "./logger.js";
import { resolveMapChecksum, xorMapChecksum } from "./game/checksum.js";
import {
  REJECT_REASON_BAD_HASH,
  REJECT_REASON_BAD_PASSWORD,
  REJECT_REASON_GAME_FULL,
  REJECT_REASON_LABELS,
  REJECT_REASON_MAP_CHECKSUM,
  checkPreReadyPayloadGate,
  encodeServerInfo21,
  type RosterPlayer,
} from "./game/pregame.js";
import { parseBitstreamHeader } from "./net/bitstream.js";
import {
  ACTION_EVENT_ENTER_VEHICLE_A,
  ACTION_EVENT_FLIP_VEHICLE,
  ACTION_EVENT_MELEE,
  ACTION_EVENT_PICKUP,
  ACTION_EVENT_WEAPON_SWAP,
  DEFAULT_DISTANCE_DAMAGE_DEF_ID,
  DEFAULT_FALLING_DAMAGE_DEF_ID,
  HUD_EVENT_BETRAYED,
  HUD_EVENT_KILLED,
  HUD_EVENT_NONE_HANDLE,
  HUD_EVENT_SUICIDE,
  HUD_PICKUP_OFFSET_AMMO,
  HUD_PICKUP_OFFSET_GRENADE,
  HUD_PICKUP_OFFSET_STANDARD,
  MSG_CLIENT_INPUT,
  MSG_HUD_CHAT,
  MSG_PLAYER_PING_REPLY,
  MSG_PLAYER_TEAM_CHANGE,
  NETWORK_OBJECT_INDEX_NONE,
  PING_BROADCAST_INTERVAL_MS,
  buildPlayerDeathPackets,
  createPeerRttState,
  decodeChat0fFromReader,
  decodeClientInput0dFromReader,
  decodePlayerPingReply34FromReader,
  decodePlayerTeamChange1a,
  encodeChat0f,
  encodeCtfScoreboard11,
  encodeDamageEvent0b,
  encodeGameEngineState16,
  encodeHitConfirm32,
  encodeHudGameEvent18,
  encodeHudItemPickup06,
  encodeItemCreate1f,
  encodeKothScoreboard13,
  encodeLocalPlayerPos23,
  encodeLocalPlayerVehicleUpdate24,
  encodeMapReset17,
  encodeObjectDelete00,
  encodeObjectProjectileUpdate01,
  encodeCarriedWeaponUpdate03,
  encodeOddballScoreboard12,
  encodePlayerActionEvent0a,
  encodePlayerPingBatch35,
  encodePlayerStats15,
  encodePlayerTeamChange1a,
  encodePlayerUnitBind08,
  encodeProjectileCreate1e,
  encodeProjectileDetonate30,
  encodeRaceScoreboard14,
  encodeSlayerScoreboard10,
  encodeSoundEvent19,
  encodeUnitCreate1d,
  encodeUnitUpdate04,
  encodeUnitVehicleEnterExit09,
  encodeUnitVehicleExit09,
  encodeVehicleUpdate05,
  encodeWeaponCreate20,
  encodeWeaponReload2b,
  encodeWeaponReloadComplete2d,
  encodeWeaponReloadInterrupt2e,
  encodeWeaponReloadScavenge2c,
  recordPeerRttSample,
  resolvePlayerArmorChangeColors,
  type PeerRttState,
  type PlayerPingEntry35,
} from "./game/messages.js";
import {
  buildInitialSnapshotPlan,
  buildPlayerRespawnPackets,
  buildPlayerWeaponCreatePackets,
  buildWeaponBindFields,
} from "./game/snapshot.js";
import {
  LOCAL_PLAYER_VEHICLE_UPDATE_RATE,
  REMOTE_PLAYER_VEHICLE_UPDATE_RATE,
  TICK_INTERVAL_MS,
  VEHICLE_FLAG_FLIPPING,
  VEHICLE_INCREMENTAL_RATE,
  WorldState,
  computeRespawnTimerTicksFor0c,
  type PlayerWorldState,
} from "./game/world.js";
import {
  CH0_PKT_CLIENT_LOADED,
  CH0_PKT_CLIENT_PING,
  CH0_PKT_JOIN_REQUEST,
  JOIN_MAGIC_CONSTANT,
  decodeChannel0Frame,
  encodeBeginGame0a,
  encodeMachineRejected06,
  encodeServerChallenge04,
  encodeServerPong03,
  parseClientLoaded1a,
  parseClientPing01,
  parseJoinGameRequest0e,
} from "./net/channel0.js";
import {
  GT2_CTRL_CLOSE,
  GT2_MAGIC_0,
  GT2_MAGIC_1,
  GT2_MSG_CLIENT_CHALLENGE,
  GT2_PACED_SEND_MAX_PER_TICK,
  Gt2PeerSession,
  pollGt2TransportPeers,
} from "./net/gt2.js";
import {
  MasterHeartbeatController,
  MASTER_SERVER_HOST,
  MASTER_SERVER_PORT,
} from "./net/master.js";
import { QR1_MAGIC, handleQr1Packet, type Qr1PlayerEntry } from "./net/qr1.js";
import {
  DEFAULT_SERVER_INFO,
  QR2_MAGIC_0,
  QR2_MAGIC_1,
  handleQr2Packet,
} from "./net/qr2.js";

const MAX_SLOTS = 16;
const SLOT_FLAG_CONNECTED = 0x02; // Bit 1: pre-game 0x0e accepted
const SLOT_FLAG_READY = 0x04; // Bit 2: map loaded / class 5 ready received
const PEER_INACTIVITY_TIMEOUT_MS = 15_000; // retail 0x3a98 ms

interface ClientSlot {
  index: number;
  peerId: string;
  flags: number;
  challenge: Buffer;
  player: RosterPlayer | null;
  snapshotEndSerial?: number;
  postSnapshotSeen?: boolean;
  rtt: PeerRttState;
  lastPingReplyCycleId: number;
}

const cli = parseCliArgs(process.argv.slice(2));
if (cli.help) {
  console.log(formatCliHelp());
  process.exit(0);
}

const serverInfo = {
  ...DEFAULT_SERVER_INFO,
  hostname: cli.name,
  gamever: cli.gamever,
  hostport: cli.port,
  password: cli.password.length > 0 ? 1 : 0,
};

let simTickCount = 0;
let lastPingBroadcastPerfMs: number | null = null;
let currentPingCycleId = 0;

function getServerTimeMs(): number {
  return Math.floor(performance.now()) >>> 0;
}
const logger = createLogger({
  level: cli.logLevel,
  topics: cli.logTopics,
  getTick: () => simTickCount,
});

function logPacket(
  topic: LogTopic,
  direction: "<-" | "->",
  peerId: string,
  len: number,
  category: "QR1" | "QR2" | "GT2" | "CH0" | "CH1" | "CH2" | "UNKNOWN",
  detail?: string,
): void {
  if (!logger.isEnabled("debug", topic)) {
    return;
  }
  const suffix = detail ? ` ${detail}` : "";
  logger.debug(topic, `[${direction}] ${peerId} len=${len} ${category}${suffix}`);
}
const mapChecksum = resolveMapChecksum(serverInfo.mapname, cli.checksumOverride);

const MOTD_TEXT = "Welcome to Clean-Room Halo CE TS Server";

let serverState = 0; // 0 = loading, 1 = active
const slots: (ClientSlot | null)[] = Array.from({ length: MAX_SLOTS }, () => null);
const peers = new Map<string, Gt2PeerSession>();
const pendingChallenges = new Map<string, Buffer>();
const floorSampler = tryLoadMapFloorSampler(serverInfo.mapname);
if (floorSampler) {
  logger.info(
    "lifecycle",
    `[BSP] Loaded ${serverInfo.mapname} (${floorSampler.triangleCount} floor tris, ${floorSampler.spawnPoints.length} spawns, ${floorSampler.teleporterPairs.length} teleporters, physics=${floorSampler.physicsConfig ? "map" : "default"})`,
  );
} else {
  logger.info(
    "lifecycle",
    `[BSP] No floor sampler found for ${serverInfo.mapname}; using flat spawn floorZ`,
  );
}
const world = new WorldState(floorSampler, { debugSpawn: cli.debugSpawn });

const socket = dgram.createSocket("udp4");

function getConnectedQr1Players(): Qr1PlayerEntry[] {
  return slots
    .filter(
      (s): s is ClientSlot => s !== null && (s.flags & SLOT_FLAG_CONNECTED) !== 0,
    )
    .map((s) => ({
      name: s.player?.name ?? `Player${s.index + 1}`,
      score: world.getPlayer(s.index)?.kills ?? 0,
      ping: s.rtt.pingMs,
      team: s.player?.team ?? 0,
    }));
}

const masterClient: MasterHeartbeatController | null = cli.public
  ? new MasterHeartbeatController({
      host: MASTER_SERVER_HOST,
      port: MASTER_SERVER_PORT,
      getServerInfo: () => serverInfo,
      getPlayers: getConnectedQr1Players,
      send: (payload, port, host, cb) => {
        socket.send(payload, port, host, (err) => {
          if (err) {
            logger.warn(
              "lifecycle",
              `[MASTER] Failed to send UDP datagram to ${host}:${port}: ${err.message}`,
            );
          }
          cb?.();
        });
      },
      onLog: (level, message) => {
        if (level === "warn") {
          logger.warn("lifecycle", message);
        } else {
          logger.info("lifecycle", message);
        }
      },
    })
  : null;

function generateJoinChallenge(): Buffer {
  // 8-byte null-padded printable ASCII challenge
  const chars = "0123456789ABCDEF";
  const out = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) {
    out[i] = chars.charCodeAt(crypto.randomInt(chars.length));
  }
  return out;
}

function findSlotByPeer(peerId: string): ClientSlot | null {
  for (const slot of slots) {
    if (slot && slot.peerId === peerId) {
      return slot;
    }
  }
  return null;
}

function allocateFreeSlot(peerId: string, challenge: Buffer): ClientSlot | null {
  for (let i = 0; i < Math.min(MAX_SLOTS, serverInfo.maxplayers); i++) {
    if (!slots[i]) {
      const slot: ClientSlot = {
        index: i,
        peerId,
        flags: 0,
        challenge,
        player: null,
        rtt: createPeerRttState(),
        lastPingReplyCycleId: -1,
      };
      slots[i] = slot;
      return slot;
    }
  }
  return null;
}

function updateNumPlayers(): void {
  serverInfo.numplayers = slots.filter(
    (s) => s !== null && (s.flags & SLOT_FLAG_CONNECTED) !== 0,
  ).length;
}

function buildRosterArray(): (RosterPlayer | null)[] {
  return slots.map((s) => (s && s.player ? s.player : null));
}

function isPeerReadyForChannel1(peerId: string): boolean {
  const slot = findSlotByPeer(peerId);
  return slot !== null && (slot.flags & SLOT_FLAG_READY) !== 0;
}

/**
 * Single outbound reliable gate: blocks any in-game Channel 1 payload until
 * `CH0 0x1a` (`SLOT_FLAG_READY`) is received (HALO_CE_NETWORK_SPEC.md §4.1).
 */
function sendPeerReliable(peer: Gt2PeerSession, payload: Uint8Array, nowMs?: number): boolean {
  const gate = checkPreReadyPayloadGate(isPeerReadyForChannel1(peer.id), payload);
  if (!gate.allowed) {
    const opHex =
      gate.opcode !== null ? `0x${gate.opcode.toString(16).padStart(2, "0")}` : "unknown";
    logger.warn(
      "lifecycle",
      `[GUARD] blocked pre-ready reliable CH1 ${opHex} to ${peer.id} len=${payload.length}`,
    );
    return false;
  }
  peer.sendReliablePayload(payload, nowMs);
  return true;
}

/**
 * Single outbound unreliable gate: blocks any in-game Channel 1 payload until
 * `CH0 0x1a` (`SLOT_FLAG_READY`) is received (HALO_CE_NETWORK_SPEC.md §4.1).
 */
function sendPeerUnreliable(peer: Gt2PeerSession, payload: Uint8Array): boolean {
  const gate = checkPreReadyPayloadGate(isPeerReadyForChannel1(peer.id), payload);
  if (!gate.allowed) {
    const opHex =
      gate.opcode !== null ? `0x${gate.opcode.toString(16).padStart(2, "0")}` : "unknown";
    logger.warn(
      "lifecycle",
      `[GUARD] blocked pre-ready unreliable CH1 ${opHex} to ${peer.id} len=${payload.length}`,
    );
    return false;
  }
  peer.sendUnreliablePayload(payload);
  return true;
}

function rejectClient(peer: Gt2PeerSession, reasonCode: number): void {
  const label = REJECT_REASON_LABELS[reasonCode] ?? "UNKNOWN";
  logger.warn("lifecycle", `[REJECT] ${peer.id} reason=0x${reasonCode.toString(16).padStart(2, "0")} (${label})`);
  sendPeerReliable(peer, encodeMachineRejected06(reasonCode));
  peer.scheduleClose(1000);
}

function isPeerSnapshotSynced(slot: ClientSlot, peer: Gt2PeerSession): boolean {
  if (peer.getPacedReliableQueueLength() > 0) {
    return false;
  }
  if (slot.postSnapshotSeen) {
    return true;
  }
  if (slot.snapshotEndSerial === undefined) {
    return false;
  }
  return peer.hasAckedThrough(slot.snapshotEndSerial);
}

function logUnreliableTx(
  msgId: number,
  peerId: string,
  payload: Buffer,
  objectIndex?: number,
): void {
  if (!logger.isEnabled("debug", "wire")) {
    return;
  }
  const msgHex = `0x${msgId.toString(16).padStart(2, "0")}`;
  const objPart = objectIndex !== undefined ? ` obj=${objectIndex}` : "";
  logger.debug(
    "wire",
    `[tx] ${peerId} ${msgHex}${objPart} len=${payload.length} wireLen=${payload.length + 4} hex=${payload.toString("hex")}`,
  );
}

function cleanupPeerSlot(id: string): void {
  pendingChallenges.delete(id);
  const existingPeer = peers.get(id);
  existingPeer?.dispose();
  const slot = findSlotByPeer(id);
  if (slot) {
    const wasConnected = (slot.flags & SLOT_FLAG_CONNECTED) !== 0;
    const removed = world.removePlayer(slot.index);
    slot.flags = 0;
    slot.snapshotEndSerial = undefined;
    slot.postSnapshotSeen = false;
    slots[slot.index] = null;
    updateNumPlayers();
    if (removed) {
      if (!removed.dead) {
        broadcastReliable(encodeObjectDelete00(removed.objectIndex));
      }
      for (const w of removed.weapons) {
        broadcastReliable(encodeObjectDelete00(w.objectIndex));
      }
    }
    if (wasConnected) {
      broadcastConnectedReliable(buildServerInfo21Packet());
    }
  }
  peers.delete(id);
}

function getConnectedSlots(): ClientSlot[] {
  return slots.filter(
    (s): s is ClientSlot => s !== null && (s.flags & SLOT_FLAG_CONNECTED) !== 0,
  );
}

function getReadySlots(): ClientSlot[] {
  return slots.filter(
    (s): s is ClientSlot => s !== null && (s.flags & SLOT_FLAG_READY) !== 0,
  );
}

function buildServerInfo21Packet(): Buffer {
  return encodeServerInfo21({
    serverName: serverInfo.hostname,
    mapName: serverInfo.mapname,
    variantName: world.gameVariant.name ?? world.gametype,
    gameVariant: world.gameVariant,
    serverState,
    maxPlayers: serverInfo.maxplayers,
    flagsWord: serverInfo.password,
    players: buildRosterArray(),
  });
}

function broadcastConnectedReliable(
  payload: Buffer,
  filter?: (slot: ClientSlot) => boolean,
): void {
  for (const slot of getConnectedSlots()) {
    if (filter && !filter(slot)) {
      continue;
    }
    const peer = peers.get(slot.peerId);
    if (peer) {
      sendPeerReliable(peer, payload);
    }
  }
}

function broadcastReliable(payload: Buffer, filter?: (slot: ClientSlot) => boolean): void {
  for (const slot of getReadySlots()) {
    if (filter && !filter(slot)) {
      continue;
    }
    const peer = peers.get(slot.peerId);
    if (peer) {
      sendPeerReliable(peer, payload);
    }
  }
}

const weaponAgeSyncState = new Map<
  number,
  { lastQuantizedAge: number; lastSyncTick: number; seq: number }
>();

function flushWorldEvents(): void {
  const events = world.drainEvents();
  if (events.length === 0) {
    return;
  }
  const sentDamage0bPlayers = new Set<number>();
  for (const ev of events) {
    if (ev.type === "projectile_created") {
      // Only server-replicated projectiles (trigger.flags & 0x2000 == 0) emit 0x1e (§5.3).
      const projObjIndex = ev.projectileId & 0x1ff;
      if (ev.usesObjectIndex === true && projObjIndex >= 1 && projObjIndex <= 510) {
        const vLen = Math.hypot(ev.velocity.x, ev.velocity.y, ev.velocity.z);
        const forward =
          vLen > 1e-6
            ? {
                x: ev.velocity.x / vLen,
                y: ev.velocity.y / vLen,
                z: ev.velocity.z / vLen,
              }
            : { x: 1, y: 0, z: 0 };
        const up =
          Math.abs(forward.z) > 0.99 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
        const pkt1e = encodeProjectileCreate1e({
          definitionIndex: ev.definitionIndex,
          objectIndex: projObjIndex,
          playerIndex: ev.playerIndex + 1,
          parentObjectIndex: ev.parentObjectIndex & 0x1ff,
          forward,
          up,
          position: ev.position,
          velocity: ev.velocity,
        });
        logger.debug(
          "combat",
          `[tx] 0x1e projectileCreate obj=${projObjIndex} def=0x${(ev.definitionIndex >>> 0).toString(16)} p=${ev.playerIndex + 1} len=${pkt1e.length}`,
        );
        broadcastReliable(pkt1e);
      }
      continue;
    }
    if (ev.type === "projectile_updated") {
      // Unreliable 0x01 (H_OBJ) trajectory sync on grenade bounce / flight so haloce.exe
      // tracks the server's exact grenade position before 0x30 fires (§5.3).
      const projObjIndex = ev.projectileId & 0x1ff;
      if (ev.usesObjectIndex === true && projObjIndex >= 1 && projObjIndex <= 510) {
        const pkt01 = encodeObjectProjectileUpdate01({
          objectIndex: projObjIndex,
          baselineId: ev.baselineId,
          sequenceNumber: ev.sequenceNumber,
          updateBaseline: true,
          position: ev.position,
          velocity: ev.velocity,
        });
        for (const slot of getReadySlots()) {
          const peer = peers.get(slot.peerId);
          if (!peer || !isPeerSnapshotSynced(slot, peer)) {
            continue;
          }
          logUnreliableTx(0x01, peer.id, pkt01, projObjIndex);
          sendPeerUnreliable(peer, pkt01);
        }
      }
      continue;
    }
    if (ev.type === "projectile_detonated") {
      // Broadcast reliable 0x30 (Projectile Detonate) — NOT 0x00 Object Delete —
      // strictly for server-replicated projectiles (usesObjectIndex === true, §5.3).
      const projObjIndex = ev.projectileId & 0x1ff;
      if (ev.usesObjectIndex === true && projObjIndex >= 1 && projObjIndex <= 510) {
        const pkt30 = encodeProjectileDetonate30({
          objectIndex: projObjIndex,
          position: ev.position,
        });
        logger.debug(
          "combat",
          `[tx] 0x30 projectileDetonate type=${ev.grenadeType} obj=${projObjIndex} pos=(${ev.position.x.toFixed(2)},${ev.position.y.toFixed(2)},${ev.position.z.toFixed(2)}) len=${pkt30.length}`,
        );
        broadcastReliable(pkt30);
      }
      continue;
    }
    if (ev.type === "item_spawned") {
      const facing = { x: Math.cos(ev.facing), y: Math.sin(ev.facing), z: 0 };
      if (ev.itemClass === "eqip") {
        const pkt1f = encodeItemCreate1f({
          definitionIndex: ev.definitionIndex,
          objectIndex: ev.itemObjectId,
          playerIndex: 0,
          parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
          facing,
          position: ev.position,
        });
        logger.debug(
          "combat",
          `[tx] 0x1f itemCreate obj=${ev.itemObjectId} def=0x${(ev.definitionIndex >>> 0).toString(16)} len=${pkt1f.length}`,
        );
        broadcastReliable(pkt1f);
      } else {
        broadcastReliable(
          encodeWeaponCreate20({
            definitionIndex: ev.definitionIndex,
            objectIndex: ev.itemObjectId,
            playerIndex: 0,
            parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
            facing,
            position: ev.position,
            roundsLoaded: ev.roundsLoaded,
            roundsReserve: ev.roundsReserve,
          }),
        );
      }
      continue;
    }
    if (ev.type === "gametype_event") {
      // 0x18 targetHandle is a raw 32-bit player datum / 0-based slot (not 1-based network index, §5.5).
      const targetHandle =
        ev.playerId >= 0 ? ev.playerId >>> 0 : HUD_EVENT_NONE_HANDLE;
      for (const recipient of getReadySlots()) {
        const peer = peers.get(recipient.peerId);
        if (!peer) continue;
        sendPeerReliable(
          peer,
          encodeHudGameEvent18({
            playerIndex: ev.playerId >= 0 ? ev.playerId + 1 : 0,
            eventId: ev.eventCode,
            targetHandle,
          }),
        );
      }
      continue;
    }
    if (ev.type === "hud_event") {
      const targetSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
      if (targetSlot) {
        const peer = peers.get(targetSlot.peerId);
        if (peer) {
          sendPeerReliable(
            peer,
            encodeHudGameEvent18({
              playerIndex: ev.playerIndex + 1,
              eventId: ev.eventId,
              targetHandle: ev.targetHandle,
            }),
          );
        }
      }
      continue;
    }
    if (ev.type === "hit_confirm") {
      const attackerSlot = getReadySlots().find((s) => s.index === ev.attackerIndex);
      if (attackerSlot) {
        const attackerPeer = peers.get(attackerSlot.peerId);
        if (attackerPeer && isPeerSnapshotSynced(attackerSlot, attackerPeer)) {
          const pkt32 = encodeHitConfirm32({
            objectIndex: ev.victimObjectIndex,
            shieldDamageFraction: ev.shieldDamageFraction,
            shieldDepleted: ev.shieldDepleted,
          });
          logUnreliableTx(0x32, attackerPeer.id, pkt32, ev.victimObjectIndex);
          sendPeerUnreliable(attackerPeer, pkt32);
        }
      }
      continue;
    }
    if (ev.type === "sound_event") {
      const pkt19 = encodeSoundEvent19({ soundId: ev.soundId });
      if (ev.playerIndex !== null) {
        const targetSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
        if (targetSlot) {
          const targetPeer = peers.get(targetSlot.peerId);
          if (targetPeer) {
            sendPeerReliable(targetPeer, pkt19);
          }
        }
      } else {
        broadcastReliable(pkt19);
      }
      continue;
    }
    if (ev.type === "player_betrayal_banned") {
      const bannedSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
      if (bannedSlot) {
        const peer = peers.get(bannedSlot.peerId);
        if (peer) {
          rejectClient(peer, ev.reasonCode);
          setTimeout(() => {
            peers.delete(peer.id);
          }, 1000).unref?.();
        }
      }
      continue;
    }
    if (ev.type === "team_changed") {
      broadcastReliable(
        encodePlayerTeamChange1a({
          playerIndex: ev.playerIndex,
          team: ev.newTeam,
        }),
      );
      continue;
    }
    if (ev.type === "match_state_changed") {
      broadcastReliable(encodeGameEngineState16(ev.state));
      continue;
    }
    if (ev.type === "map_reset") {
      broadcastReliable(encodeMapReset17(true));
      continue;
    }
    if (ev.type === "entity_despawned") {
      // Never send 0x00 Object Delete for a dead player corpse: 0x0c already
      // unregistered its network index and handed corpse ownership to the client (§5.5).
      if (ev.kind !== "corpse") {
        broadcastReliable(encodeObjectDelete00(ev.objectIndex));
      }
      continue;
    }
    if (ev.type === "weapon_reload_started") {
      const pkt2b = encodeWeaponReload2b({
        objectIndex: ev.weaponObjectId,
        magazineIndex: ev.magazineIndex,
        roundsReserve: ev.roundsReserve,
        roundsLoaded: ev.roundsLoaded,
      });
      logger.debug(
        "combat",
        `[tx] 0x2b weaponReloadStart obj=${ev.weaponObjectId} mag=${ev.magazineIndex} loaded=${ev.roundsLoaded} reserve=${ev.roundsReserve} len=${pkt2b.length}`,
      );
      if (logger.isEnabled("debug", "wire")) {
        logger.debug("wire", `[tx] 0x2b obj=${ev.weaponObjectId} len=${pkt2b.length} hex=${pkt2b.toString("hex")}`);
      }
      broadcastReliable(pkt2b);
      continue;
    }
    if (ev.type === "weapon_reloaded") {
      // Broadcast reliable 0x2d (Reload Complete) followed by reliable full (hf=0) 0x03 weapon update (§4.2, §5.3).
      const pkt2d = encodeWeaponReloadComplete2d({
        objectIndex: ev.weaponObjectId,
        magazineIndex: ev.magazineIndex ?? 0,
        roundsUnloaded: ev.roundsReserve,
        roundsLoaded: ev.roundsLoaded,
      });
      logger.debug(
        "combat",
        `[tx] 0x2d weaponReloadComplete obj=${ev.weaponObjectId} mag=${ev.magazineIndex ?? 0} loaded=${ev.roundsLoaded} reserve=${ev.roundsReserve} len=${pkt2d.length}`,
      );
      broadcastReliable(pkt2d);

      const p = ev.playerIndex >= 0 ? world.getPlayer(ev.playerIndex) : undefined;
      let reloadedWeapon = p?.weapons.find((w) => w.objectIndex === ev.weaponObjectId);
      if (!reloadedWeapon) {
        for (const veh of world.getAllVehicles()) {
          const vw = veh.weapons.find((w) => w.objectIndex === ev.weaponObjectId);
          if (vw) {
            reloadedWeapon = vw;
            break;
          }
        }
      }
      // 0x03 age (weap+0x240) is depletion in [0.0=fresh, 1.0=depleted]; hf=0 overwrites weap+0x240
      // and age >= 1.0 blocks FUN_004c72d0 firing sounds. Ballistic weapons must always send 0 (fresh).
      const ageDepletion = reloadedWeapon?.def.isBattery
        ? Math.max(0, Math.min(1, 1 - ev.age))
        : 0;
      const ageQuantized = Math.max(0, Math.min(63, Math.round(ageDepletion * 63)));
      // Carried weapons MUST pack node-local (0,0,0) position/velocity in 0x03 (§5.3).
      const pkt03 = encodeCarriedWeaponUpdate03({
        objectIndex: ev.weaponObjectId,
        headerField1: 0,
        headerField2: 0,
        headerFlag: true,
        field2: ev.roundsReserve,
        field3: 0,
        field4: ageQuantized,
      });
      logger.debug(
        "combat",
        `[tx] 0x03 weaponUpdate (reload) obj=${ev.weaponObjectId} loaded=${ev.roundsLoaded} reserve=${ev.roundsReserve} age=${ageQuantized} len=${pkt03.length}`,
      );
      broadcastReliable(pkt03);
      continue;
    }
    if (ev.type === "weapon_reload_interrupted") {
      const pkt2e = encodeWeaponReloadInterrupt2e({
        objectIndex: ev.weaponObjectId,
        magazineIndex: ev.magazineIndex,
        roundsUnloaded: ev.roundsReserve,
        roundsLoaded: ev.roundsLoaded,
      });
      logger.debug(
        "combat",
        `[tx] 0x2e weaponReloadInterrupt obj=${ev.weaponObjectId} mag=${ev.magazineIndex} loaded=${ev.roundsLoaded} reserve=${ev.roundsReserve} len=${pkt2e.length}`,
      );
      broadcastReliable(pkt2e);
      continue;
    }
    if (ev.type === "weapon_reload_scavenged") {
      const pkt2c = encodeWeaponReloadScavenge2c({
        objectIndex: ev.weaponObjectId,
        magazineIndex: ev.magazineIndex,
        roundsAdded: ev.roundsAdded,
      });
      logger.debug(
        "combat",
        `[tx] 0x2c weaponReloadScavenge obj=${ev.weaponObjectId} mag=${ev.magazineIndex} added=${ev.roundsAdded} len=${pkt2c.length}`,
      );
      broadcastReliable(pkt2c);
      continue;
    }
    if (ev.type === "weapon_ammo_scavenged") {
      const scavSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
      if (scavSlot) {
        const scavPeer = peers.get(scavSlot.peerId);
        if (scavPeer) {
          sendPeerReliable(
            scavPeer,
            encodeHudItemPickup06({
              definitionIndex: ev.definitionIndex,
              messageIndexOffset: HUD_PICKUP_OFFSET_AMMO,
              count: ev.roundsAdded,
            }),
          );
        }
      }
      if (ev.isReloading) {
        const pkt2c = encodeWeaponReloadScavenge2c({
          objectIndex: ev.weaponObjectId,
          magazineIndex: ev.magazineIndex,
          roundsAdded: ev.roundsAdded,
        });
        logger.debug(
          "combat",
          `[tx] 0x2c weaponReloadScavenge (walkover) obj=${ev.weaponObjectId} mag=${ev.magazineIndex} added=${ev.roundsAdded} len=${pkt2c.length}`,
        );
        broadcastReliable(pkt2c);
      } else {
        const pkt03 = encodeCarriedWeaponUpdate03({
          objectIndex: ev.weaponObjectId,
          headerField1: 0,
          headerField2: 0,
          headerFlag: true,
          field2: ev.roundsReserve,
          field3: 0,
          field4: 0,
        });
        logger.debug(
          "combat",
          `[tx] 0x03 weaponUpdate (scavenge) obj=${ev.weaponObjectId} reserve=${ev.roundsReserve} added=${ev.roundsAdded} len=${pkt03.length}`,
        );
        broadcastReliable(pkt03);
      }
      continue;
    }
    if (ev.type === "weapon_age_updated") {
      // Rate-limit reliable full (hf=0) 0x03 battery age updates to 2 Hz (15 ticks,
      // haloceded.exe DAT_0059a448 = 15) and skip redundant updates when quantized 6-bit
      // age has not changed so firing a plasma weapon never spams 0x03 on every shot (§5.3).
      const depletion = Math.max(0, Math.min(1, 1 - ev.age));
      const ageQuantized = Math.max(0, Math.min(63, Math.round(depletion * 63)));
      const state = weaponAgeSyncState.get(ev.weaponObjectId) ?? {
        lastQuantizedAge: 0,
        lastSyncTick: -15,
        seq: 0,
      };
      if (
        ageQuantized !== state.lastQuantizedAge &&
        (simTickCount - state.lastSyncTick >= 15 || ageQuantized >= 63)
      ) {
        state.seq = (state.seq + 1) % 255;
        state.lastQuantizedAge = ageQuantized;
        state.lastSyncTick = simTickCount;
        weaponAgeSyncState.set(ev.weaponObjectId, state);
        // Carried weapons MUST pack node-local (0,0,0) position/velocity in 0x03 (§5.3).
        const pkt03 = encodeCarriedWeaponUpdate03({
          objectIndex: ev.weaponObjectId,
          headerField1: 0,
          headerField2: state.seq,
          headerFlag: true,
          field2: 0,
          field3: 0,
          field4: ageQuantized,
        });
        broadcastReliable(pkt03);
      }
      continue;
    }
    if (ev.type === "vehicle_reset") {
      const v = world.getVehicle(ev.vehicleId);
      if (v) {
        v.sync05Seq = (v.sync05Seq + 1) & 0xff;
        broadcastReliable(
          encodeVehicleUpdate05({
            objectIndex: v.objectIndex,
            sequenceNumber: v.sync05Seq,
            baselineId: 0,
            updateBaseline: true,
            time: getServerTimeMs(),
            atRest: v.atRest,
            position: v.position,
            velocity: v.velocity,
            angularVelocity: v.angularVelocity,
            forward: v.forward,
            up: v.up,
          }),
        );
      }
      continue;
    }
    if (ev.type === "scoreboard_updated") {
      if (ev.gametype === "slayer") {
        const { teamScores, playerScores } = world.getSlayerScores();
        broadcastReliable(encodeSlayerScoreboard10(teamScores, playerScores));
      } else if (ev.gametype === "ctf") {
        broadcastReliable(
          encodeCtfScoreboard11({
            teamScores: [ev.teamScores[0] ?? 0, ev.teamScores[1] ?? 0],
            flagState: 0,
          }),
        );
      } else if (ev.gametype === "oddball") {
        broadcastReliable(
          encodeOddballScoreboard12({
            scoresA: ev.playerScores,
            scoresB: ev.playerScores,
            scoresC: ev.playerScores,
          }),
        );
      } else if (ev.gametype === "koth") {
        broadcastReliable(
          encodeKothScoreboard13({
            scores: ev.playerScores,
            hillState: ev.hillState ?? 0,
          }),
        );
      } else if (ev.gametype === "race") {
        broadcastReliable(
          encodeRaceScoreboard14({
            laps: ev.playerScores,
            bestLapTicks: ev.raceBestLapTicks ?? new Array<number>(16).fill(0),
            checkpoints: ev.raceCheckpoints ?? new Array<number>(16).fill(0),
          }),
        );
      }
      continue;
    }
    const netPlayerIndex = ev.playerIndex + 1;
    if (ev.type === "item_picked_up") {
      if (ev.itemClass === "eqip") {
        broadcastReliable(encodeObjectDelete00(ev.itemObjectId));
        const pickerSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
        if (pickerSlot) {
          const pickerPeer = peers.get(pickerSlot.peerId);
          const isGrenade = ev.kind === "frag_grenade" || ev.kind === "plasma_grenade";
          if (pickerPeer) {
            sendPeerReliable(
              pickerPeer,
              encodeHudItemPickup06({
                definitionIndex: ev.definitionIndex,
                messageIndexOffset: isGrenade
                  ? HUD_PICKUP_OFFSET_GRENADE
                  : HUD_PICKUP_OFFSET_STANDARD,
                count: ev.count ?? 1,
              }),
            );
          }
        }
        // Sync updated grenade counts to the client HUD via 0x04 (H_UNIT).
        if (ev.kind === "frag_grenade" || ev.kind === "plasma_grenade") {
          const picker = world.getPlayer(ev.playerIndex);
          if (picker) {
            const healthQ = Math.max(0, Math.min(7, Math.round(picker.bodyVitality * 7)));
            const shieldQ = Math.max(0, Math.min(63, Math.round(picker.shieldVitality * 0x15)));
            const pkt04 = encodeUnitUpdate04({
              objectIndex: picker.objectIndex & 0x1ff,
              grenades: picker.grenadeCounts,
              healthQuantized: healthQ,
              shieldQuantized: shieldQ,
              shieldStunned: picker.shieldRechargeDelay > 0,
            });
            logger.debug(
              "combat",
              `[tx] 0x04 unitUpdate (pickup) obj=${picker.objectIndex & 0x1ff} frag=${picker.grenadeCounts.frag} plasma=${picker.grenadeCounts.plasma} len=${pkt04.length}`,
            );
            broadcastReliable(pkt04);
          }
        }
      } else if (!ev.isSwap) {
        // Non-swap ground weapon pickup: do NOT delete the ground weapon object;
        // tell haloce.exe to pick up the existing objectIndex (0x0a actionType=7, subParam=1).
        // Do NOT send 0x08 mid-life (FUN_00472020 is spawn/late-join only; §5.4) or 0x1b.
        const pkt0a = encodePlayerActionEvent0a({
          playerIndex: netPlayerIndex,
          subParam: 1,
          actionType: ACTION_EVENT_PICKUP,
          targetObjectIndex: ev.itemObjectId,
          secondaryObjectIndex: NETWORK_OBJECT_INDEX_NONE,
        });
        logger.debug(
          "combat",
          `[tx] 0x0a actionEvent type=pickup p=${netPlayerIndex} target=${ev.itemObjectId} len=${pkt0a.length}`,
        );
        broadcastReliable(pkt0a);
      }
    } else if (ev.type === "speed_multiplier_changed") {
      const p = world.getPlayer(ev.playerIndex);
      const stats14 = new Array<number>(14).fill(0);
      if (p) {
        stats14[0] = p.kills;
        stats14[4] = 0;
        stats14[8] = p.betrayals;
        stats14[9] = p.deaths;
        stats14[10] = p.suicides;
      }
      broadcastReliable(
        encodePlayerStats15({
          playerIndex: netPlayerIndex,
          stats14,
          realVal: ev.speedMultiplier,
        }),
      );
    } else if (ev.type === "damaged") {
      const damageEffectTag =
        ev.damageDefinition ??
        (ev.cause === "distance"
          ? DEFAULT_DISTANCE_DAMAGE_DEF_ID
          : DEFAULT_FALLING_DAMAGE_DEF_ID);
      const causerObjectIndex =
        ev.attackerId !== null
          ? (world.getPlayer(ev.attackerId)?.objectIndex ?? NETWORK_OBJECT_INDEX_NONE)
          : NETWORK_OBJECT_INDEX_NONE;
      const victimSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
      if (victimSlot) {
        const victimPeer = peers.get(victimSlot.peerId);
        if (victimPeer) {
          sendPeerReliable(
            victimPeer,
            encodeDamageEvent0b({
              damageEffectTag,
              causerObjectIndex,
              damageDataFlags: ev.damageFlags & 0xff,
              damageDirection: { x: 0, y: 0, z: -1 },
              damageScale: 1.0,
              damageAmount: ev.rawDamage,
            }),
          );
        }
        sentDamage0bPlayers.add(ev.playerIndex);
      }
      if (ev.applyShield || ev.shieldStunned) {
        const victim = world.getPlayer(ev.playerIndex);
        if (victim && !victim.dead && victim.objectIndex === ev.objectIndex) {
          const healthQ = Math.max(0, Math.min(7, Math.round(ev.bodyVitality * 7)));
          const shieldQ = Math.max(0, Math.min(63, Math.round(ev.shieldVitality * 0x15)));
          broadcastReliable(
            encodeUnitUpdate04({
              objectIndex: ev.objectIndex,
              headerFlag2: ev.applyShield ?? false,
              grenades: victim.grenadeCounts,
              healthQuantized: healthQ,
              shieldQuantized: shieldQ,
              shieldStunned: ev.shieldStunned ?? false,
            }),
          );
        }
      }
    } else if (ev.type === "vitality") {
      const vitalityUnit = world.getPlayer(ev.playerIndex);
      if (vitalityUnit && !vitalityUnit.dead && vitalityUnit.objectIndex === ev.objectIndex) {
        const healthQ = Math.max(0, Math.min(7, Math.round(ev.bodyVitality * 7)));
        const shieldQ = Math.max(0, Math.min(63, Math.round(ev.shieldVitality * 0x15)));
        broadcastReliable(
          encodeUnitUpdate04({
            objectIndex: ev.objectIndex,
            headerFlag2: ev.applyShield ?? false,
            grenades: vitalityUnit.grenadeCounts,
            healthQuantized: healthQ,
            shieldQuantized: shieldQ,
            shieldStunned: ev.shieldStunned ?? vitalityUnit.shieldRechargeDelay > 0,
          }),
        );
      }
    } else if (ev.type === "weapon_swapped") {
      // Only ground weapon swaps (E within range) emit 0x0a (actionType=6, subParam=1).
      // Carried weapon slot switches (X / 0x4000) are handled via client prediction and
      // normal 0x26/0x29 state updates — never send 0x0a or mid-life 0x08 (which resets
      // camera pitch to 0 and corrupts unit+0x2f2 per HALO_CE_NETWORK_SPEC.md §5.4).
      if (ev.isGroundSwap) {
        const pkt0a = encodePlayerActionEvent0a({
          playerIndex: netPlayerIndex,
          subParam: 1,
          actionType: ACTION_EVENT_WEAPON_SWAP,
          targetObjectIndex: ev.weaponObjectId,
          secondaryObjectIndex: ev.replacedWeaponObjectId,
        });
        logger.debug(
          "combat",
          `[tx] 0x0a actionEvent type=swap p=${netPlayerIndex} target=${ev.weaponObjectId} secondary=${ev.replacedWeaponObjectId} len=${pkt0a.length}`,
        );
        broadcastReliable(pkt0a);
      }
    } else if (ev.type === "melee_attack") {
      const pkt0a = encodePlayerActionEvent0a({
        playerIndex: netPlayerIndex,
        actionType: ACTION_EVENT_MELEE,
        targetObjectIndex: ev.objectIndex,
        seatOrParam: ev.isBackSmack ? 1 : 0,
      });
      logger.debug(
        "combat",
        `[tx] 0x0a actionEvent type=melee p=${netPlayerIndex} target=${ev.objectIndex} len=${pkt0a.length}`,
      );
      broadcastReliable(pkt0a);
    } else if (ev.type === "grenade_thrown") {
      // Thrown grenades are `proj` datums: haloce.exe / haloceded.exe sync them
      // via message 0x1e (`FUN_004c3ed0` -> `FUN_004c4060`), NOT 0x1f (`eqip`
      // item create, `FUN_004bf210`, which writes item fields at obj+0x244..0x268).
      // Do NOT send 0x0a with actionType=13 (no-op default in `FUN_0047bee0`).
      const projObjIndex = ev.projectileId & 0x1ff;
      if (projObjIndex >= 1 && projObjIndex <= 510) {
        const vLen = Math.hypot(ev.velocity.x, ev.velocity.y, ev.velocity.z);
        const forward =
          vLen > 1e-6
            ? {
                x: ev.velocity.x / vLen,
                y: ev.velocity.y / vLen,
                z: ev.velocity.z / vLen,
              }
            : { x: 1, y: 0, z: 0 };
        const up =
          Math.abs(forward.z) > 0.99 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 };
        const pkt1e = encodeProjectileCreate1e({
          definitionIndex: ev.definitionIndex,
          objectIndex: projObjIndex,
          playerIndex: netPlayerIndex,
          parentObjectIndex: ev.objectIndex & 0x1ff,
          forward,
          up,
          position: ev.position,
          velocity: ev.velocity,
        });
        logger.debug(
          "combat",
          `[tx] 0x1e projectileCreate type=${ev.grenadeType} obj=${projObjIndex} def=0x${(ev.definitionIndex >>> 0).toString(16)} p=${netPlayerIndex} len=${pkt1e.length}`,
        );
        broadcastReliable(pkt1e);
      }
      // Sync updated grenade counts to the client HUD via 0x04 (`H_UNIT`).
      const thrower = world.getPlayer(ev.playerIndex);
      if (thrower) {
        const healthQ = Math.max(0, Math.min(7, Math.round(thrower.bodyVitality * 7)));
        const shieldQ = Math.max(0, Math.min(63, Math.round(thrower.shieldVitality * 0x15)));
        const pkt04 = encodeUnitUpdate04({
          objectIndex: thrower.objectIndex & 0x1ff,
          grenades: thrower.grenadeCounts,
          healthQuantized: healthQ,
          shieldQuantized: shieldQ,
          shieldStunned: thrower.shieldRechargeDelay > 0,
        });
        logger.debug(
          "combat",
          `[tx] 0x04 unitUpdate obj=${thrower.objectIndex & 0x1ff} frag=${thrower.grenadeCounts.frag} plasma=${thrower.grenadeCounts.plasma} len=${pkt04.length}`,
        );
        broadcastReliable(pkt04);
      }
    } else if (ev.type === "died") {
      const deadPlayer = world.getPlayer(ev.playerIndex);
      logger.debug(
        "combat",
        `[death] p=${netPlayerIndex} obj=${ev.objectIndex} cause=${ev.cause} respawnTimer=${deadPlayer?.respawnTimer ?? "?"}`,
      );
      const isAttackerKill = ev.attackerId !== null && ev.attackerId !== ev.playerIndex;
      const attacker = isAttackerKill ? world.getPlayer(ev.attackerId as number) : undefined;
      const eventId = isAttackerKill
        ? ev.isBetrayal
          ? HUD_EVENT_BETRAYED
          : HUD_EVENT_KILLED
        : HUD_EVENT_SUICIDE;
      // 0x18 targetHandle is a raw 32-bit player datum / 0-based slot (not 1-based network index, §5.5).
      const targetHandle = isAttackerKill
        ? (ev.attackerId as number) >>> 0
        : HUD_EVENT_NONE_HANDLE;
      const deathPackets = buildPlayerDeathPackets({
        victimNetPlayerIndex: netPlayerIndex,
        victimObjectIndex: ev.objectIndex,
        victimKills: ev.kills,
        victimBetrayals: ev.betrayals,
        victimDeaths: ev.deaths,
        victimSuicides: ev.suicides,
        respawnTimerTicks: computeRespawnTimerTicksFor0c(
          ev.respawnTimer ?? deadPlayer?.respawnTimer ?? 0,
        ),
        eventId,
        targetHandle,
        damage0bAlreadySent: sentDamage0bPlayers.has(ev.playerIndex),
        damageEffectTag:
          ev.cause === "distance"
            ? DEFAULT_DISTANCE_DAMAGE_DEF_ID
            : DEFAULT_FALLING_DAMAGE_DEF_ID,
        causerObjectIndex: attacker?.objectIndex ?? NETWORK_OBJECT_INDEX_NONE,
        isViolent: ev.cause === "headshot" || ev.cause === "splatter",
        attackerStats: attacker
          ? {
              netPlayerIndex: attacker.playerIndex + 1,
              kills: attacker.kills,
              betrayals: attacker.betrayals,
              deaths: attacker.deaths,
              suicides: attacker.suicides,
            }
          : undefined,
      });
      const victimSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
      for (const pkt of deathPackets) {
        if (pkt.scope === "unicast_victim") {
          if (victimSlot) {
            const victimPeer = peers.get(victimSlot.peerId);
            if (victimPeer) {
              sendPeerReliable(victimPeer, pkt.payload);
            }
          }
        } else if (pkt.scope === "unicast_all") {
          for (const recipient of getReadySlots()) {
            const recipientPeer = peers.get(recipient.peerId);
            if (recipientPeer) {
              sendPeerReliable(recipientPeer, pkt.payload);
            }
          }
        } else {
          broadcastReliable(pkt.payload);
        }
      }
    } else if (ev.type === "vehicle_entered") {
      // Matches haloceded.exe FUN_00473940 -> FUN_00473590: send ONLY 0x0a
      // (actionType = 8, subParam = 0, target = vehicleObjectIndex, seat = seatIndex).
      // NEVER send 0x09 (which is strictly vehicle exit FUN_0056fb00) or 0x08
      // (FUN_0047a7b0 wipes unit+0x2f2 = 0xffff without detaching drawn weapons,
      // corrupting biped->first_child into a self-loop on subsequent 0x09 exit).
      const pkt0a = encodePlayerActionEvent0a({
        playerIndex: netPlayerIndex,
        subParam: 0,
        actionType: ACTION_EVENT_ENTER_VEHICLE_A,
        targetObjectIndex: ev.vehicleObjectIndex,
        seatOrParam: ev.seatIndex,
        secondaryObjectIndex: NETWORK_OBJECT_INDEX_NONE,
      });
      logger.debug(
        "vehicle",
        `[tx] 0x0a vehicleEnter p=${netPlayerIndex} biped=${ev.playerObjectIndex} veh=${ev.vehicleObjectIndex} seat=${ev.seatIndex} len=${pkt0a.length}`,
      );
      if (logger.isEnabled("debug", "wire")) {
        logger.debug("wire", `[tx] 0x0a vehicleEnter len=${pkt0a.length} hex=${pkt0a.toString("hex")}`);
      }
      broadcastReliable(pkt0a);
    } else if (ev.type === "vehicle_exited") {
      // Matches haloceded.exe FUN_0051e400 / FUN_0051e5d0 -> FUN_0051e300:
      // send reliable 0x09 with immediateExit=false for voluntary 0x1b animated exit,
      // or immediateExit=true strictly for forced ejections (death, overturned, teleport).
      // Do NOT send 0x08 (FUN_00472020 is spawn/late-join only).
      const exited = world.getPlayer(ev.playerIndex);
      const pkt09 = encodeUnitVehicleExit09({
        objectIndex: ev.playerObjectIndex,
        immediateExit: ev.immediateExit,
      });
      logger.debug(
        "vehicle",
        `[tx] 0x09 vehicleExit p=${netPlayerIndex} biped=${ev.playerObjectIndex} veh=${ev.vehicleObjectIndex} seat=${ev.seatIndex} immediate=${ev.immediateExit ? 1 : 0} len=${pkt09.length}`,
      );
      if (logger.isEnabled("debug", "wire")) {
        logger.debug("wire", `[tx] 0x09 vehicleExit len=${pkt09.length} hex=${pkt09.toString("hex")}`);
      }
      broadcastReliable(pkt09);
      if (exited && ev.immediateExit) {
        exited.prevPosition = {
          x: ev.exitPosition.x,
          y: ev.exitPosition.y,
          z: ev.exitPosition.z,
        };
        exited.prevUpdateId = exited.updateId;
      }
    } else if (ev.type === "vehicle_flipped") {
      const pkt0a = encodePlayerActionEvent0a({
        playerIndex: netPlayerIndex,
        actionType: ACTION_EVENT_FLIP_VEHICLE,
        targetObjectIndex: ev.vehicleObjectIndex,
        seatOrParam: ev.flipDir,
      });
      logger.debug(
        "vehicle",
        `[tx] 0x0a vehicleFlip p=${netPlayerIndex} veh=${ev.vehicleObjectIndex} dir=${ev.flipDir} len=${pkt0a.length}`,
      );
      if (logger.isEnabled("debug", "wire")) {
        logger.debug("wire", `[tx] 0x0a vehicleFlip len=${pkt0a.length} hex=${pkt0a.toString("hex")}`);
      }
      broadcastReliable(pkt0a);
    } else if (ev.type === "respawned") {
      const respawned = world.getPlayer(ev.playerIndex);
      logger.debug(
        "combat",
        `[respawn] p=${netPlayerIndex} oldObj=${ev.oldObjectIndex} newObj=${ev.newObjectIndex} pos=(${ev.spawnPoint.x.toFixed(3)},${ev.spawnPoint.y.toFixed(3)},${ev.spawnPoint.z.toFixed(3)})`,
      );
      // Never send 0x00 Object Delete for ev.oldObjectIndex: 0x0c already unregistered
      // the dead biped's network index and transferred corpse ownership to haloce.exe (§5.5).
      // Emit starting weapons (0x20) -> biped (0x1d) -> bind (0x08) -> full-vitality 0x04
      // matching initial spawn (`snapshot.ts`) and `haloceded.exe:0x00472440`.
      if (respawned) {
        const respawnPackets = buildPlayerRespawnPackets(
          world,
          respawned,
          ev.newObjectIndex,
          ev.spawnPoint,
        );
        for (const pkt of respawnPackets) {
          if (pkt.msgId === 0x08) {
            logger.debug(
              "combat",
              `[tx] 0x08 playerUnitBind (respawn) p=${netPlayerIndex} biped=${ev.newObjectIndex} len=${pkt.payload.length}`,
            );
            if (logger.isEnabled("debug", "wire")) {
              logger.debug(
                "wire",
                `[tx] 0x08 playerUnitBind len=${pkt.payload.length} hex=${pkt.payload.toString("hex")}`,
              );
            }
          }
          sendSnapshotPacket((b) => broadcastReliable(b), pkt.msgId, pkt.payload);
        }
      } else {
        broadcastReliable(
          encodeUnitCreate1d({
            objectIndex: ev.newObjectIndex,
            playerIndex: netPlayerIndex,
            changeColors: resolvePlayerArmorChangeColors(0, 0, world.teamPlay),
            position: {
              x: ev.spawnPoint.x,
              y: ev.spawnPoint.y,
              z: ev.spawnPoint.z,
            },
            velocity: { x: 0, y: 0, z: 0 },
            grenades: { frag: 2, plasma: 2 },
            healthQuantized: 7,
            shieldQuantized: 0x15,
            flag16: false,
          }),
        );
        broadcastReliable(
          encodePlayerUnitBind08({
            playerIndex: netPlayerIndex,
            bipedObjectIndex: ev.newObjectIndex,
          }),
        );
      }
      if (respawned) {
        const respawnSlot = getReadySlots().find((s) => s.index === ev.playerIndex);
        if (respawnSlot) {
          const respawnPeer = peers.get(respawnSlot.peerId);
          if (respawnPeer && isPeerSnapshotSynced(respawnSlot, respawnPeer)) {
            respawned.localSeq = (respawned.localSeq + 1) & 0x1f;
            const pkt23 = encodeLocalPlayerPos23(
              respawned.localSeq,
              respawned.updateId,
              respawned.position,
            );
            logUnreliableTx(0x23, respawnPeer.id, pkt23, respawned.objectIndex);
            sendPeerUnreliable(respawnPeer, pkt23);
          }
        }
      }
    }
  }
}

function sendSnapshotPacket(
  send: (payload: Buffer) => void,
  msgId: number,
  payload: Buffer,
): void {
  const hex = `0x${msgId.toString(16).padStart(2, "0")}`;
  logger.debug("lifecycle", `[SNAP ->] ${hex} len=${payload.length}`);
  send(payload);
}

function handleBitstreamGamePayload(peer: Gt2PeerSession, payload: Buffer): void {
  const hdr = parseBitstreamHeader(payload);
  if (!hdr) {
    logPacket("net", "<-", peer.id, payload.length, "CH1", "parse_error=invalid_bitstream_header");
    return;
  }
  logPacket(
    "net",
    "<-",
    peer.id,
    payload.length,
    "CH1",
    `message_type=0x${hdr.messageType.toString(16).padStart(2, "0")} flag=${hdr.headerFlag}`,
  );
  const slot = findSlotByPeer(peer.id);
  if (!slot || (slot.flags & SLOT_FLAG_READY) === 0) {
    return;
  }

  if (hdr.messageType === MSG_CLIENT_INPUT) {
    slot.postSnapshotSeen = true;
    if (world.matchState !== 0) {
      return;
    }
    const input = decodeClientInput0dFromReader(hdr.headerFlag, hdr.reader);
    const inputEnabled = logger.isEnabled("debug", "input");
    const vehicleEnabled = logger.isEnabled("debug", "vehicle");
    world.applyInput(slot.index, input);
    const playerState = world.getPlayer(slot.index);
    if (inputEnabled || (vehicleEnabled && playerState && playerState.vehicleId !== null)) {
      const thr = input.digitalThrottle
        ? `${input.digitalThrottle.forward ? "W" : ""}${input.digitalThrottle.back ? "S" : ""}${input.digitalThrottle.left ? "A" : ""}${input.digitalThrottle.right ? "D" : ""}` || "-"
        : "n/a";
      const effThr = playerState
        ? `${playerState.digitalThrottle.forward ? "W" : ""}${playerState.digitalThrottle.back ? "S" : ""}${playerState.digitalThrottle.left ? "A" : ""}${playerState.digitalThrottle.right ? "D" : ""}` || "-"
        : "n/a";
      const line = `[0x0d <-] ${peer.id} slot=${slot.index} updateId=${input.updateId} flags=0x${(playerState?.controlFlags ?? input.controlFlags ?? 0).toString(16)} yaw=${input.yaw?.toFixed(2) ?? "n/a"} pitch=${input.pitch?.toFixed(2) ?? "n/a"} thr=${thr} effThr=${effThr}`;
      if (inputEnabled) {
        logger.debug("input", line);
      }
      if (vehicleEnabled && playerState && playerState.vehicleId !== null) {
        logger.debug("vehicle", `${line} seat=${playerState.seatIndex}`);
      }
    }
    const self = playerState && !playerState.dead ? world.stepPlayer(slot.index) : playerState;
    flushWorldEvents();
    if (self && !self.dead && cli.snapshotSteps >= 7) {
      const pos23 = world.consumeLocalPos23Update(slot.index);
      if (pos23) {
        if (logger.isEnabled("debug", "sync")) {
          const thr =
            `${self.digitalThrottle.forward ? "W" : ""}${self.digitalThrottle.back ? "S" : ""}${self.digitalThrottle.left ? "A" : ""}${self.digitalThrottle.right ? "D" : ""}` ||
            "-";
          logger.debug(
            "sync",
            `[0x23 ->] ${peer.id} slot=${slot.index} localSeq=${pos23.localSeq} updateId=${pos23.updateId} pos=(${pos23.position.x.toFixed(3)},${pos23.position.y.toFixed(3)},${pos23.position.z.toFixed(3)}) thr=${thr}`,
          );
        }
        const pkt23 = encodeLocalPlayerPos23(pos23.localSeq, pos23.updateId, pos23.position);
        logUnreliableTx(0x23, peer.id, pkt23, self.objectIndex);
        sendPeerUnreliable(peer, pkt23);
      }
    }
    return;
  }

  if (hdr.messageType === MSG_PLAYER_TEAM_CHANGE && hdr.headerFlag === 0) {
    const req = decodePlayerTeamChange1a(payload);
    if (req && req.playerIndex === slot.index) {
      const ok = world.switchPlayerTeam(slot.index, req.team);
      if (ok && slot.player) {
        slot.player.team = req.team;
      }
      flushWorldEvents();
    }
    return;
  }

  if (hdr.messageType === MSG_PLAYER_PING_REPLY && hdr.headerFlag === 0) {
    const reply = decodePlayerPingReply34FromReader(hdr.reader);
    if (
      reply.playerSlotIndex === slot.index &&
      lastPingBroadcastPerfMs !== null &&
      slot.lastPingReplyCycleId !== currentPingCycleId
    ) {
      const rawRttMs = performance.now() - lastPingBroadcastPerfMs;
      const pingMs = recordPeerRttSample(slot.rtt, rawRttMs);
      slot.lastPingReplyCycleId = currentPingCycleId;
      logger.debug(
        "net",
        `[0x34 <-] ${peer.id} slot=${slot.index} rawRtt=${rawRttMs.toFixed(1)}ms ping=${pingMs}ms`,
      );
    }
    return;
  }

  if (hdr.messageType === MSG_HUD_CHAT && hdr.headerFlag === 0) {
    const chat = decodeChat0fFromReader(hdr.reader);
    const senderName = slot.player?.name ?? `Player${slot.index + 1}`;
    const senderTeam = slot.player?.team ?? 0;
    logger.info("lifecycle", `[chat] ${senderName}: ${chat.message}`);
    const out = encodeChat0f(chat.channel, slot.index, chat.message);
    if (chat.channel === 1) {
      broadcastReliable(out, (s) => (s.player?.team ?? 0) === senderTeam);
    } else {
      broadcastReliable(out);
    }
  }
}

function handleChannel0GamePayload(peer: Gt2PeerSession, payload: Buffer): void {
  const frame = decodeChannel0Frame(payload);
  if (!frame) {
    logPacket("net", "<-", peer.id, payload.length, "CH0", "parse_error=invalid_channel0_frame");
    return;
  }
  logPacket(
    "net",
    "<-",
    peer.id,
    payload.length,
    "CH0",
    `packet_type=0x${frame.packetType.toString(16).padStart(2, "0")}`,
  );

  if (frame.packetType === CH0_PKT_CLIENT_PING) {
    const pingSlot = findSlotByPeer(peer.id);
    if (
      pingSlot &&
      (pingSlot.flags & SLOT_FLAG_READY) !== 0 &&
      peer.getPacedReliableQueueLength() === 0
    ) {
      pingSlot.postSnapshotSeen = true;
    }
    const ping = parseClientPing01(frame.payload);
    if (!ping) {
      logPacket("net", "<-", peer.id, payload.length, "CH0", "parse_error=invalid_client_ping_01");
      return;
    }
    const serverTime = getServerTimeMs();
    const pong = encodeServerPong03(ping.clientTime, serverTime);
    logger.debug(
      "net",
      `[CH0 ->] ${peer.id} 0x03 pong clientTime=${ping.clientTime} serverTime=${serverTime} len=${pong.length}`,
    );
    sendPeerUnreliable(peer, pong);
    return;
  }

  if (frame.packetType === CH0_PKT_JOIN_REQUEST) {
    const req = parseJoinGameRequest0e(frame.payload);
    if (!req) {
      logPacket("net", "<-", peer.id, payload.length, "CH0", "parse_error=invalid_join_request_0e");
      return;
    }

    const existing = findSlotByPeer(peer.id);
    if (existing && (existing.flags & SLOT_FLAG_CONNECTED) !== 0) {
      // Duplicate join on already-connected slot
      return;
    }

    const challenge = pendingChallenges.get(peer.id) ?? existing?.challenge;
    if (!challenge) {
      rejectClient(peer, REJECT_REASON_MAP_CHECKSUM);
      return;
    }

    // 1. Validate 16-byte magic constant ("message in a bot")
    if (req.magic !== JOIN_MAGIC_CONSTANT) {
      rejectClient(peer, REJECT_REASON_BAD_HASH);
      return;
    }

    // 2. Validate XORed .map checksum
    const expectedChecksum = xorMapChecksum(mapChecksum, challenge);
    if ((req.xoredMapChecksum >>> 0) !== (expectedChecksum >>> 0)) {
      rejectClient(peer, REJECT_REASON_MAP_CHECKSUM);
      return;
    }

    // 3. Validate password if set
    if (cli.password.length > 0 && req.password.slice(0, 8) !== cli.password.slice(0, 8)) {
      rejectClient(peer, REJECT_REASON_BAD_PASSWORD);
      return;
    }

    // 4. Allocate free slot
    const slot = existing ?? allocateFreeSlot(peer.id, challenge);
    if (!slot) {
      rejectClient(peer, REJECT_REASON_GAME_FULL);
      return;
    }

    // Accept join: set connected flag (0x02), add player to roster, update QR2 numplayers
    // Retail `haloceded.exe:0x004ca120`: color0 == 0xffff assigns an unused color index (0..17).
    const resolvedColor =
      req.color0 === 0xffff ? slot.index % 18 : Math.min(17, req.color0);
    slot.flags |= SLOT_FLAG_CONNECTED;
    slot.player = {
      name: req.playerName || `Player${slot.index + 1}`,
      color: resolvedColor,
      icon: req.color1,
      machineIndex: slot.index,
      controllerIndex: 0,
      team: req.playerFlag & 1,
      playerListIndex: slot.index,
    };
    updateNumPlayers();

    logger.info(
      "lifecycle",
      `[JOIN] ${peer.id} slot=${slot.index} player=${slot.player.name} numplayers=${serverInfo.numplayers}/${serverInfo.maxplayers}`,
    );

    // Broadcast updated Channel 1 0x21 roster to ALL connected peers
    // (haloceded.exe:FUN_004cc5b0 -> FUN_004cc380 so existing clients populate
    // roster[slot.index] with the new player's name/color/machineIndex before
    // 0x07 arrives), then send Channel 0 0x0a unicast.
    // Do NOT send CH1 0x22: retail haloceded.exe:FUN_004d89f0 has DAT_00620a10 == 0
    // (never sends 0x22) and retail haloce.exe:FUN_004ef910 has DAT_006b8240 == 0,
    // which leaves local_97 == 0 in FUN_004decc0 and triggers GT2 0x68 disconnect
    // whenever 0x22 lands in its own client frame over WAN.
    const pkt21 = buildServerInfo21Packet();
    const pkt0a = encodeBeginGame0a(0);
    logger.info(
      "lifecycle",
      `[JOIN ->] ${peer.id} CH1 0x21 len=${pkt21.length} players=${serverInfo.numplayers} serverState=${serverState}`,
    );
    broadcastConnectedReliable(pkt21);
    logger.info("lifecycle", `[JOIN ->] ${peer.id} CH0 0x0a len=${pkt0a.length}`);
    sendPeerReliable(peer, pkt0a);
    return;
  }

  if (frame.packetType === CH0_PKT_CLIENT_LOADED) {
    const loaded = parseClientLoaded1a(frame.payload);
    if (!loaded) {
      logPacket("net", "<-", peer.id, payload.length, "CH0", "parse_error=invalid_client_loaded_1a");
      return;
    }
    const slot = findSlotByPeer(peer.id);
    // §4.1 0x68 guard: require accepted pre-game join (SLOT_FLAG_CONNECTED) and ignore duplicate 0x1a.
    if (!slot || (slot.flags & SLOT_FLAG_CONNECTED) === 0 || (slot.flags & SLOT_FLAG_READY) !== 0) {
      return;
    }
    serverState = 1;
    const playerName = slot.player?.name ?? `Player${slot.index + 1}`;
    const playerTeam = slot.player?.team ?? 0;
    const playerColor = slot.player?.color ?? 0;
    logger.info(
      "lifecycle",
      `[ready] player=${playerName} slot=${slot.index} color=${playerColor} sending initial world snapshot (steps=${cli.snapshotSteps})`,
    );

    // Build and emit §3.3 two-pass initial world snapshot:
    // 0x36 MOTD -> Pass 1 (all 0x20 weapons) -> Pass 2 (0x1d/0x1c/0x1f/0x1e) ->
    // existing players (0x07 -> 0x15 -> 0x08) -> 0x10 scoreboard ->
    // new player (0x07 + 0x15) -> new player spawn (0x20 -> 0x1d -> 0x08) -> initial 0x26.
    const plan = buildInitialSnapshotPlan(
      world,
      slot.index,
      playerName,
      playerTeam,
      MOTD_TEXT,
      cli.snapshotSteps,
      playerColor,
    );
    const pacedPayloads: Buffer[] = [];
    for (const pkt of plan.unicastPackets) {
      sendSnapshotPacket((b) => pacedPayloads.push(b), pkt.msgId, pkt.payload);
    }
    for (const pkt of plan.broadcastPackets) {
      sendSnapshotPacket(
        (b) => {
          pacedPayloads.push(b);
          broadcastReliable(b);
        },
        pkt.msgId,
        pkt.payload,
      );
    }
    // Queue the initial world snapshot for paced WAN-safe draining (8-10 pkts per 30 Hz sim tick)
    // in strict serial order instead of blasting all ~80 UDP packets synchronously at t=0.
    // Unreliable ticks remain gated until the paced snapshot finishes draining AND is ACKed
    // (or client post-snapshot traffic arrives after the queue drains).
    const snapshotEndSerial = peer.enqueuePacedReliablePayloads(pacedPayloads);
    slot.snapshotEndSerial =
      snapshotEndSerial !== undefined
        ? snapshotEndSerial
        : (peer.getNextSendSerial() - 1) & 0x7fff;
    slot.postSnapshotSeen = false;
    slot.flags |= SLOT_FLAG_READY;
  }
}

function getOrCreatePeer(peerId: string, address: string, rport: number): Gt2PeerSession {
  let peer = peers.get(peerId);
  if (!peer) {
    peer = new Gt2PeerSession(peerId, {
      verbose: logger.isEnabled("debug", "wire"),
      onLog(line) {
        logger.debug("wire", line);
      },
      send(data) {
        logPacket("wire", "->", peerId, data.length, "GT2");
        socket.send(data, rport, address);
      },
      onStateChange(id, prev, next, info) {
        const elapsedPart =
          info.connectedMs !== undefined ? ` connectedMs=${info.connectedMs}` : "";
        logger.info(
          "lifecycle",
          `[GT2] ${id}: ${prev} -> ${next} reason=${info.reason} pendingReliable=${info.pendingReliable} idleMs=${info.idleMs}${elapsedPart}`,
        );
        if (peers.get(id) !== peer) {
          return;
        }
        if (next === "connected") {
          const challenge = generateJoinChallenge();
          pendingChallenges.set(id, challenge);
          // Allocate the client's machine slot BEFORE CH0 0x04 so fieldA carries its
          // unique machineIndex (haloceded.exe:FUN_004cb290 -> haloce.exe:FUN_004dc8c0
          // stores *DAT_006b7368 = fieldA, used by FUN_004e1110 to distinguish local vs
          // remote players when 0x07 indexes into the 0x21 roster).
          const existingSlot = findSlotByPeer(id);
          let assignedSlot = existingSlot;
          if (assignedSlot) {
            assignedSlot.challenge = challenge;
          } else {
            assignedSlot = allocateFreeSlot(id, challenge);
          }
          const assignedMachineIndex = assignedSlot ? assignedSlot.index : 0;
          const session = peers.get(id);
          if (session) {
            const pkt04 = encodeServerChallenge04({
              challenge,
              fieldA: assignedMachineIndex,
              fieldB: 0,
              mapName: serverInfo.mapname,
            });
            logger.info(
              "lifecycle",
              `[CH0 ->] 0x04 challenge=${challenge.toString("ascii")} slot=${assignedMachineIndex} map=${serverInfo.mapname} len=${pkt04.length}`,
            );
            sendPeerReliable(session, pkt04);
          }
        } else if (next === "closed") {
          cleanupPeerSlot(id);
        }
      },
      onRetransmit(id, info) {
        logger.info(
          "lifecycle",
          `[GT2] ${id}: retransmit serial=${info.serial} retransmitCount=${info.retransmitCount} ageMs=${info.ageMs}`,
        );
      },
      onGamePayload(id, payload, _reliable) {
        const session = peers.get(id);
        if (!session || payload.length < 2) {
          return;
        }
        // Route by outer_mode (bit 11 = bit 3 of byte 1), not reliability:
        // 0 = Channel 0 nibble-shifted frame, 1 = Channel 1/2 bitstream frame.
        const outerMode = (payload[1] & 0x08) !== 0 ? 1 : 0;
        if (outerMode === 0) {
          handleChannel0GamePayload(session, payload);
        } else {
          handleBitstreamGamePayload(session, payload);
        }
      },
    });
    peers.set(peerId, peer);
  }
  return peer;
}

socket.on("message", (msg, rinfo) => {
  if (msg.length === 0) {
    return;
  }

  const peerId = `${rinfo.address}:${rinfo.port}`;

  // 1. GameSpy CD-Key Auth (gcd): leading ';' (0x3B)
  if (msg[0] === 0x3b) {
    logPacket("wire", "<-", peerId, msg.length, "UNKNOWN", "gcd_auth");
    return;
  }

  // 2. Legacy GameSpy QR1: leading '\' (0x5C)
  if (msg[0] === QR1_MAGIC) {
    const queryText = msg.toString("ascii").replace(/\0+$/, "");
    logPacket("net", "<-", peerId, msg.length, "QR1", `query=${JSON.stringify(queryText)}`);
    const isExternal = rinfo.address !== "127.0.0.1" && rinfo.address !== "::1";
    if (isExternal || cli.public) {
      logger.info(
        "lifecycle",
        `[MASTER] Incoming QR1 query from ${rinfo.address}:${rinfo.port} query=${JSON.stringify(queryText)}`,
      );
    }
    const connectedPlayers = getConnectedQr1Players();
    const reply = handleQr1Packet(msg, serverInfo, connectedPlayers);
    if (reply) {
      logPacket("net", "->", peerId, reply.length, "QR1", `reply=${JSON.stringify(reply.toString("ascii"))}`);
      socket.send(reply, rinfo.port, rinfo.address);
    }
    return;
  }

  // 3. GameSpy QR2: len >= 7 && 0xFE 0xFD
  if (msg.length >= 7 && msg[0] === QR2_MAGIC_0 && msg[1] === QR2_MAGIC_1) {
    logPacket("net", "<-", peerId, msg.length, "QR2", `type=0x${msg[2].toString(16).padStart(2, "0")}`);
    if (masterClient && masterClient.handleIncomingQr2(msg, rinfo.address, rinfo.port)) {
      return;
    }
    const reply = handleQr2Packet(msg, serverInfo, getConnectedQr1Players());
    if (reply) {
      logPacket("net", "->", peerId, reply.length, "QR2", `type=0x${reply[0].toString(16).padStart(2, "0")}`);
      socket.send(reply, rinfo.port, rinfo.address);
    }
    return;
  }

  // 4. GT2 Control / Escape: len >= 3 && 0xFE 0xFE
  if (msg.length >= 3 && msg[0] === GT2_MAGIC_0 && msg[1] === GT2_MAGIC_1) {
    // Escaped encrypted game payload: 0xFE 0xFE 0xFE 0xFE ...
    if (msg.length >= 4 && msg[2] === GT2_MAGIC_0 && msg[3] === GT2_MAGIC_1) {
      logPacket("wire", "<-", peerId, msg.length, "GT2", "escaped_encrypted");
      const peer = peers.get(peerId);
      if (peer) {
        peer.handleEncryptedDatagram(msg.subarray(2));
      }
      return;
    }

    // 0x68 ('h') unconnected/stale close: ignore unless peer is actively connected
    if (msg[2] === GT2_CTRL_CLOSE) {
      const existingPeer = peers.get(peerId);
      if (!existingPeer || existingPeer.state !== "connected") {
        logPacket("wire", "<-", peerId, msg.length, "GT2", "unconnected_close");
        return;
      }
    }

    let peer: Gt2PeerSession | undefined;
    if (msg[2] === GT2_MSG_CLIENT_CHALLENGE) {
      const existingPeer = peers.get(peerId);
      if (existingPeer && existingPeer.state === "connected") {
        existingPeer.dispose();
        cleanupPeerSlot(peerId);
      }
      peer = getOrCreatePeer(peerId, rinfo.address, rinfo.port);
    } else {
      peer = peers.get(peerId);
    }

    if (peer) {
      peer.handleControlOrHandshake(msg);
    } else {
      logPacket("wire", "<-", peerId, msg.length, "GT2", `unknown_peer msg_type=0x${msg[2].toString(16).padStart(2, "0")}`);
    }
    return;
  }

  // 5. All other datagrams from connected peers: encrypted game payload
  const peer = peers.get(peerId);
  if (peer) {
    peer.handleEncryptedDatagram(msg);
  } else {
    logPacket("wire", "<-", peerId, msg.length, "UNKNOWN");
  }
});

socket.on("error", (err) => {
  logger.error("lifecycle", `[UDP] Socket error: ${err instanceof Error ? err.message : String(err)}`);
});

socket.on("listening", () => {
  const addr = socket.address();
  logger.info(
    "lifecycle",
    `[SERVER] Halo CE Phase 3 server listening on ${addr.address}:${addr.port} name=${JSON.stringify(serverInfo.hostname)} map=${serverInfo.mapname} checksum=0x${mapChecksum.toString(16).toUpperCase().padStart(8, "0")} public=${cli.public}`,
  );
  masterClient?.start();
});

const EXACT_TICK_MS = 1000 / 30;
let lastSimNowMs = performance.now();
let simAccumMs = 0;
let lastPacedDrainMs = 0;

function runOneSimTick(): void {
  const ready = getReadySlots();
  if (ready.length === 0) {
    return;
  }

  world.advanceGameTick();
  world.stepRespawns();
  world.stepVehicles();
  world.stepProjectiles();
  world.stepEquipmentSpawners();
  world.stepGametypeWorld();
  flushWorldEvents();

  simTickCount += 1;

  const syncedPeersBySlot = new Map<number, Gt2PeerSession>();
  const syncedObserverSlots: number[] = [];
  for (const slot of ready) {
    const peer = peers.get(slot.peerId);
    if (!peer || !isPeerSnapshotSynced(slot, peer)) {
      continue;
    }
    syncedPeersBySlot.set(slot.index, peer);
    syncedObserverSlots.push(slot.index);
  }

  const sendLocalVehicle = simTickCount % LOCAL_PLAYER_VEHICLE_UPDATE_RATE === 0;
  const sendRemoteVehicle = simTickCount % REMOTE_PLAYER_VEHICLE_UPDATE_RATE === 0;

  // Remote player live sync (0x26 / 0x29 / 0x2a): strictly routed to other synced peers
  // (recipientSlot !== targetPlayerIndex) with updateTickCount = 1 and monotonic
  // remoteUpdateId / remoteSeq so haloce.exe FUN_004e99d0 / FUN_004ea330 / FUN_004798e0
  // never drops position updates or replays remote animations at >1x speed.
  if (cli.snapshotSteps >= 7 && syncedObserverSlots.length >= 2) {
    const remotePackets = world.collectRemotePlayerSyncPackets(
      syncedObserverSlots,
      sendRemoteVehicle,
    );
    for (const rpkt of remotePackets) {
      for (const recipientSlot of rpkt.recipientSlots) {
        const observerPeer = syncedPeersBySlot.get(recipientSlot);
        if (!observerPeer) {
          continue;
        }
        if (rpkt.msgId === 0x2a && logger.isEnabled("debug", "vehicle")) {
          const target = world.getPlayer(rpkt.targetPlayerIndex);
          logger.debug(
            "vehicle",
            `[0x2a ->] ${observerPeer.id} driver=${rpkt.targetPlayerIndex} vehObj=${rpkt.objectIndex} pos=(${target?.position.x.toFixed(3) ?? "?"},${target?.position.y.toFixed(3) ?? "?"},${target?.position.z.toFixed(3) ?? "?"})`,
          );
        } else if (logger.isEnabled("debug", "sync")) {
          const target = world.getPlayer(rpkt.targetPlayerIndex);
          const hex = `0x${rpkt.msgId.toString(16).padStart(2, "0")}`;
          logger.debug(
            "sync",
            `[${hex} ->] ${observerPeer.id} target=${rpkt.targetPlayerIndex} obj=${rpkt.objectIndex} pos=(${target?.position.x.toFixed(3) ?? "?"},${target?.position.y.toFixed(3) ?? "?"},${target?.position.z.toFixed(3) ?? "?"})`,
          );
        }
        logUnreliableTx(rpkt.msgId, observerPeer.id, rpkt.payload, rpkt.objectIndex);
        sendPeerUnreliable(observerPeer, rpkt.payload);
      }
    }
  }

  const allVehicles = world.getAllVehicles();

  if (sendLocalVehicle) {
    for (const veh of allVehicles) {
      const driver = world.getVehicleDriver(veh);
      if (!driver) {
        continue;
      }
      const driverPeer = syncedPeersBySlot.get(driver.playerIndex);
      if (!driverPeer) {
        continue;
      }
      const upd24 = world.consumeLocalVehicle24Update(driver.playerIndex);
      if (upd24) {
        const pkt24 = encodeLocalPlayerVehicleUpdate24(upd24);
        if (logger.isEnabled("debug", "vehicle")) {
          const sampledFloorZ = floorSampler?.sampleFloorZ(
            upd24.position.x,
            upd24.position.y,
            upd24.position.z,
          );
          const floorZStr =
            sampledFloorZ !== null && sampledFloorZ !== undefined
              ? sampledFloorZ.toFixed(3)
              : "n/a";
          logger.debug(
            "vehicle",
            `[0x24 ->] slot=${driver.playerIndex} seq=${upd24.localSeq} updateId=${upd24.updateId} vehObj=${upd24.objectIndex} pos=(${upd24.position.x.toFixed(3)},${upd24.position.y.toFixed(3)},${upd24.position.z.toFixed(3)}) floorZ=${floorZStr} vel=(${upd24.velocity.x.toFixed(3)},${upd24.velocity.y.toFixed(3)},${upd24.velocity.z.toFixed(3)}) angVelZ=${upd24.angularVelocity.z.toFixed(3)} fwd=(${upd24.forward.x.toFixed(3)},${upd24.forward.y.toFixed(3)},${upd24.forward.z.toFixed(3)}) thr=${veh.throttle.toFixed(2)} steer=${veh.steer.toFixed(2)}`,
          );
        }
        logUnreliableTx(0x24, driverPeer.id, pkt24, veh.objectIndex);
        sendPeerUnreliable(driverPeer, pkt24);
      }
    }
  }

  const syncedObserverPeers = Array.from(syncedPeersBySlot.values());

  // Retail haloceded.exe:0x004c97d0 -> 0x004c9710: broadcast unreliable Channel 1 0x35
  // every 3000 ms to ready, snapshot-synced clients with every active player's (slotIndex, pingMs).
  // haloce.exe:0x004deef0 updates player+0xdc (F1 scoreboard) and replies with 0x34.
  if (syncedObserverPeers.length > 0) {
    const nowPerfMs = performance.now();
    if (
      lastPingBroadcastPerfMs === null ||
      nowPerfMs - lastPingBroadcastPerfMs >= PING_BROADCAST_INTERVAL_MS
    ) {
      const pingEntries: PlayerPingEntry35[] = [];
      for (const s of ready) {
        if (pingEntries.length >= 16) {
          break;
        }
        pingEntries.push({
          playerSlotIndex: s.index,
          pingMs: s.rtt.pingMs,
        });
      }
      if (pingEntries.length > 0) {
        const pkt35 = encodePlayerPingBatch35(pingEntries);
        lastPingBroadcastPerfMs = nowPerfMs;
        currentPingCycleId += 1;
        for (const observerPeer of syncedObserverPeers) {
          logUnreliableTx(0x35, observerPeer.id, pkt35);
          sendPeerUnreliable(observerPeer, pkt35);
        }
      }
    }
  }

  if (syncedObserverPeers.length > 0) {
    for (const veh of allVehicles) {
      if (world.shouldSuppressDeltaVehicleUpdate05(veh)) {
        continue;
      }
      // haloceded.exe:0x00458980 / 0x004deee0 / 0x00524990 / 0x00524430:
      // - Do NOT send a redundant initial 0x05 for already-parked (atRest=true)
      //   vehicles: 0x1c already created them and initialized baseline vehi+0x528,
      //   and ApplyVehicleNetworkUpdate05 with atRest=true snaps pos without
      //   setting vehi+0x10 |= 0x20, fighting client-side BSP settling.
      // - Send state-transition 0x05 (wake, forceImmediateSync05, final sleep)
      //   RELIABLY so hf=0 (which bypasses haloce.exe:0x00575e1e seq checks)
      //   never drops wake-up (atRest=false) or final settled (atRest=true) poses.
      // - Send periodic 7.5 Hz awake cadence (every 4 ticks) UNRELIABLY.
      const isImmediate = veh.forceImmediateSync05;
      const isWakeTransition = !veh.atRest && veh.lastSync05AtRest === true;
      const isFinalSleep = veh.pendingSleepSync05;
      const isAwakeCadence =
        !veh.atRest &&
        (veh.lastSync05Tick < 0 ||
          simTickCount >= veh.lastSync05Tick + VEHICLE_INCREMENTAL_RATE);
      if (!isImmediate && !isWakeTransition && !isFinalSleep && !isAwakeCadence) {
        continue;
      }
      const isReliableTransition = isImmediate || isWakeTransition || isFinalSleep;
      veh.sync05Seq = (veh.sync05Seq + 1) & 0xff;
      veh.forceImmediateSync05 = false;
      veh.pendingSleepSync05 = false;
      veh.lastSync05Tick = simTickCount;
      veh.lastSync05AtRest = veh.atRest;

      const nowMs = getServerTimeMs();
      const pkt05 = encodeVehicleUpdate05({
        objectIndex: veh.objectIndex,
        sequenceNumber: veh.sync05Seq,
        baselineId: 0,
        updateBaseline: true,
        time: nowMs,
        atRest: veh.atRest,
        position: veh.position,
        velocity: veh.velocity,
        angularVelocity: veh.angularVelocity,
        forward: veh.forward,
        up: veh.up,
      });
      for (const observerPeer of syncedObserverPeers) {
        if (logger.isEnabled("debug", "vehicle")) {
          logger.debug(
            "vehicle",
            `[0x05 ->] ${observerPeer.id} ${isReliableTransition ? "rel" : "unrel"} vehObj=${veh.objectIndex} seq=${veh.sync05Seq} time=${nowMs} atRest=${veh.atRest ? 1 : 0} pos=(${veh.position.x.toFixed(3)},${veh.position.y.toFixed(3)},${veh.position.z.toFixed(3)}) vel=(${veh.velocity.x.toFixed(3)},${veh.velocity.y.toFixed(3)},${veh.velocity.z.toFixed(3)}) angVel=(${veh.angularVelocity.x.toFixed(3)},${veh.angularVelocity.y.toFixed(3)},${veh.angularVelocity.z.toFixed(3)})`,
          );
        }
        if (isReliableTransition) {
          sendPeerReliable(observerPeer, pkt05);
        } else {
          logUnreliableTx(0x05, observerPeer.id, pkt05, veh.objectIndex);
          sendPeerUnreliable(observerPeer, pkt05);
        }
      }
    }
  }
}

const simTimer = setInterval(() => {
  const now = Date.now();
  if (peers.size > 0) {
    const shouldDrainPaced = now - lastPacedDrainMs >= EXACT_TICK_MS;
    if (shouldDrainPaced) {
      lastPacedDrainMs = now;
    }
    pollGt2TransportPeers(peers.values(), {
      nowMs: now,
      inactivityTimeoutMs: PEER_INACTIVITY_TIMEOUT_MS,
      drainPaced: shouldDrainPaced,
      maxPacedPerPeer: GT2_PACED_SEND_MAX_PER_TICK,
      onInactivityTimeout(peer) {
        logger.info(
          "lifecycle",
          `[GT2] ${peer.id}: inactivity timeout (${PEER_INACTIVITY_TIMEOUT_MS}ms)`,
        );
      },
    });
  }
  const nowPerf = performance.now();
  simAccumMs += Math.min(nowPerf - lastSimNowMs, EXACT_TICK_MS * 4);
  lastSimNowMs = nowPerf;
  if (getReadySlots().length === 0) {
    simAccumMs = 0;
    lastPingBroadcastPerfMs = null;
    return;
  }
  let steps = 0;
  while (simAccumMs >= EXACT_TICK_MS && steps < 4) {
    simAccumMs -= EXACT_TICK_MS;
    runOneSimTick();
    steps += 1;
  }
}, Math.min(16, TICK_INTERVAL_MS));
simTimer.unref?.();

let shuttingDown = false;
function handleGracefulShutdown(signal: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info("lifecycle", `[SERVER] Received ${signal}, shutting down...`);
  clearInterval(simTimer);

  const finalize = (): void => {
    try {
      socket.close(() => {
        process.exit(0);
      });
    } catch {
      process.exit(0);
    }
  };

  if (masterClient) {
    let finalized = false;
    const done = (): void => {
      if (finalized) return;
      finalized = true;
      finalize();
    };
    const fallbackTimer = setTimeout(done, 250);
    fallbackTimer.unref?.();
    masterClient.shutdown(done);
  } else {
    finalize();
  }
}

process.on("SIGINT", () => handleGracefulShutdown("SIGINT"));
process.on("SIGTERM", () => handleGracefulShutdown("SIGTERM"));

socket.bind(cli.port);
