/**
 * Pre-game Channel 1 bitstream messages `0x22` (protocol parameters) and
 * `0x21` (server info, default Slayer game_variant, and 16-slot roster).
 *
 * Reference: docs/HALO_CE_NETWORK_SPEC.md §§3.3, 3.5, 5.4.
 */

import { BitWriter, frameBitstreamPacket, parseBitstreamHeader } from "../net/bitstream.js";
import type { GameVariantConfig } from "./world.js";

export const BITSTREAM_MSG_SERVER_INFO = 0x21;
export const BITSTREAM_MSG_PROTOCOL_PARAMS = 0x22;

/**
 * Channel 1 opcodes permitted before `CH0 0x1a` (`ready`) is received.
 *
 * In retail `haloce.exe:0x004decc0`, `FUN_004ef910` (the `CH1 0x22` handler) is
 * gated on `DAT_006b8240 == 1`, which is permanently `0` (0 writes in the binary;
 * retail `haloceded.exe:0x004d89f0` likewise has `DAT_00620a10 == 0` and never
 * transmits `0x22`). Sending `0x22` causes `FUN_004ef910` to return without
 * calling `FUN_004efea0`/`FUN_004eff80`, leaving `local_97 == 0` so `FUN_004decc0`
 * calls `FUN_004dc740` and returns `0`. If `0x22` is the last packet drained by
 * `FUN_004de5d0` in a frame (common over WAN jitter, masked on localhost), the
 * client disconnects with GT2 `0x68` ("Lost network connection.").
 * Therefore only `CH1 0x21` (Server Info) is permitted pre-ready.
 */
export const PREGAME_ALLOWED_CH1_OPCODES: ReadonlySet<number> = new Set<number>([
  BITSTREAM_MSG_SERVER_INFO,
]);

export interface PayloadGateResult {
  allowed: boolean;
  outerMode: 0 | 1;
  opcode: number | null;
}

/**
 * Single pre-ready outbound payload gate (HALO_CE_NETWORK_SPEC.md §4.1):
 * - Channel 0 frames (`outer_mode === 0`) are always permitted pre-ready.
 * - Channel 1 frames (`outer_mode === 1`) are blocked while `!isReady` unless the
 *   opcode is in `PREGAME_ALLOWED_CH1_OPCODES` (`0x21` Server Info only).
 */
export function checkPreReadyPayloadGate(
  isReady: boolean,
  payload: Uint8Array,
): PayloadGateResult {
  if (payload.length < 2) {
    return { allowed: isReady, outerMode: 0, opcode: null };
  }
  const outerMode: 0 | 1 = (payload[1] & 0x08) !== 0 ? 1 : 0;
  if (outerMode === 0) {
    return { allowed: true, outerMode: 0, opcode: null };
  }
  const hdr = parseBitstreamHeader(payload);
  const opcode = hdr ? hdr.messageType : null;
  if (isReady) {
    return { allowed: true, outerMode: 1, opcode };
  }
  return {
    allowed: opcode !== null && PREGAME_ALLOWED_CH1_OPCODES.has(opcode),
    outerMode: 1,
    opcode,
  };
}

export const REJECT_REASON_MAP_CHECKSUM = 0x00;
export const REJECT_REASON_BAD_HASH = 0x01;
export const REJECT_REASON_BAD_PASSWORD = 0x02;
export const REJECT_REASON_GAME_FULL = 0x03;
export const REJECT_REASON_BAD_CDKEY = 0x04;
export const REJECT_REASON_BANNED = 0x06;
export const REJECT_REASON_KICKED = 0x07;

export const REJECT_REASON_LABELS: Record<number, string> = {
  0x00: "UNKNOWN (MAP CHECKSUM / STATE)",
  0x01: "UNKNOWN (KEY HASH MISMATCH)",
  0x02: "BAD PASSWORD",
  0x03: "GAME FULL",
  0x04: "BAD CDKEY",
  0x05: "BAD CDKEY",
  0x06: "BANNED",
  0x07: "KICKED",
};

export interface RosterPlayer {
  name: string;
  color: number;
  icon: number;
  machineIndex: number;
  controllerIndex: number;
  team: number;
  playerListIndex: number;
}

export interface ServerInfo21Options {
  serverName: string;
  mapName: string;
  mapFlags?: number;
  variantName?: string;
  gameVariant?: GameVariantConfig;
  serverState: number;
  maxPlayers: number;
  flagsWord?: number;
  players: (RosterPlayer | null)[];
  field8?: number;
  field9?: number;
  field10?: number;
}

/**
 * Encodes Channel 1 `0x22` (protocol parameters):
 * - 2-bit counter (0..3) encoded in the 8-bit `integer_small` field
 * - 64 × uint32 `parameters_protocol_array` (full sync, no presence mask)
 */
export function encodeProtocolParams22(counter: number, params?: Uint32Array): Buffer {
  return frameBitstreamPacket(BITSTREAM_MSG_PROTOCOL_PARAMS, 0, (w) => {
    w.writeUint8(counter & 0x03);
    for (let i = 0; i < 64; i++) {
      w.writeUint32(params && i < params.length ? params[i] : 0);
    }
  });
}

function writeGameVariant(
  w: BitWriter,
  gv: GameVariantConfig | undefined,
  variantName: string,
): void {
  // [2] game_variant (Kind 9, docs/network/28_game_variant_and_21_parser.md & HALO_CE_GAMEPLAY_SPEC.md §5.3):
  //   description (5-bit len + UTF-16LE, max 24)
  w.writeUtf16LePrefixed(variantName, 5, 24);
  //   game_engine_index (uint32: 1=CTF, 2=Slayer, 3=Oddball, 4=King, 5=Race)
  const engineType = gv ? gv.gameEngineType : 2;
  w.writeUint32(engineType >>> 0);
  //   universal_variant (24 fields, 484 bits)
  w.writeBoolean(gv ? gv.teams : false); // +0x00 teams
  w.writeUint8(0); // +0x01 pad
  w.writeUint8(0); // +0x02 pad
  w.writeUint8(0); // +0x03 pad
  w.writeBits(gv ? gv.flags & 0x1ff : 0, 9); // +0x04 universal_variant.flags (9 bits)
  w.writeUint32(gv ? (gv.goalRadar ?? 0) >>> 0 : 0); // +0x08 goal_radar
  w.writeBoolean(gv ? Boolean(gv.oddManOut) : false); // +0x0c odd_man_out
  w.writeUint8(0); // +0x0d pad
  w.writeUint8(0); // +0x0e pad
  w.writeUint8(0); // +0x0f pad
  w.writeUint32(gv ? gv.respawnTimeGrowth >>> 0 : 0); // +0x10 respawn_time_growth
  w.writeUint32(gv ? gv.respawnTime >>> 0 : 0); // +0x14 respawn_time
  w.writeUint32(gv ? gv.suicidePenalty >>> 0 : 0); // +0x18 suicide_penalty
  w.writeUint32(gv ? gv.lives >>> 0 : 0); // +0x1c lives
  w.writeFloat32(gv ? gv.maximumHealth : 1.0); // +0x20 maximum_health
  w.writeUint32(gv ? gv.scoreToWin >>> 0 : 0); // +0x24 score_to_win
  w.writeUint32(gv ? (gv.weaponSet ?? 0) >>> 0 : 0); // +0x28 weapon_set
  w.writeUint32(gv ? (gv.redVehicleSet ?? 0x249240) >>> 0 : 0); // +0x2c red_vehicle_set
  w.writeUint32(gv ? (gv.blueVehicleSet ?? 0x249240) >>> 0 : 0); // +0x30 blue_vehicle_set
  w.writeUint32(gv ? gv.vehicleRespawnTime >>> 0 : 0); // +0x34 vehicle_respawn_time
  w.writeUint8(gv ? gv.friendlyFire & 0xff : 0); // +0x38 friendly_fire
  w.writeUint32(gv ? gv.friendlyFirePenalty >>> 0 : 0); // +0x3c friendly_fire_penalty
  w.writeBoolean(gv ? gv.forceEvenTeams : false); // +0x40 force_even_teams
  w.writeUint32(gv ? gv.timeLimit >>> 0 : 0); // +0x44 time_limit

  //   game_engine_variant (56 × u8 = 448 bits, +0x9c..+0xd3)
  const engineBytes = new Uint8Array(56);
  if (gv) {
    const dv = new DataView(engineBytes.buffer);
    if (engineType === 1 && gv.ctf) {
      engineBytes[0] = gv.ctf.challenge ? 1 : 0;
      engineBytes[1] = gv.ctf.flagMustReset ? 1 : 0;
      engineBytes[2] = gv.ctf.flagAtHomeToScore ? 1 : 0;
      engineBytes[3] = gv.ctf.singleFlag ? 1 : 0;
      dv.setUint32(4, (gv.ctf.flagResetTime ?? 3600) >>> 0, true);
    } else if (engineType === 2 && gv.slayer) {
      engineBytes[0] = gv.slayer.deathBonus ? 1 : 0;
      engineBytes[1] = gv.slayer.killPenalty ? 1 : 0;
      engineBytes[2] = gv.slayer.killInOrder ? 1 : 0;
    } else if (engineType === 3 && gv.oddball) {
      engineBytes[0] = gv.oddball.randomStart ? 1 : 0;
      dv.setUint32(4, (gv.oddball.speedWithBall ?? 1) >>> 0, true);
      dv.setUint32(8, (gv.oddball.traitWithBall ?? 0) >>> 0, true);
      dv.setUint32(12, (gv.oddball.traitWithoutBall ?? 0) >>> 0, true);
      dv.setUint32(16, (gv.oddball.ballType ?? 0) >>> 0, true);
      dv.setUint32(20, (gv.oddball.ballCount ?? 1) >>> 0, true);
    } else if (engineType === 4 && gv.koth) {
      engineBytes[0] = gv.koth.movingHill ? 1 : 0;
    } else if (engineType === 5 && gv.race) {
      dv.setUint32(0, (gv.race.order ?? 0) >>> 0, true);
      dv.setUint32(4, (gv.race.teamScoring ?? 0) >>> 0, true);
    }
  }
  for (let i = 0; i < 56; i++) {
    w.writeUint8(engineBytes[i]);
  }
  //   game_variant_flags (1 bit)
  w.writeBoolean(gv !== undefined);
}

/**
 * Encodes Channel 1 `0x21` (server info & 16-slot initial roster).
 */
export function encodeServerInfo21(opts: ServerInfo21Options): Buffer {
  const activeCount = opts.players.filter((p) => p !== null).length;

  return frameBitstreamPacket(BITSTREAM_MSG_SERVER_INFO, 0, (w) => {
    // [0] network_game_name (Kind 6: 7-bit len + UTF-16LE, max 64 chars)
    w.writeUtf16LePrefixed(opts.serverName, 7, 64);

    // [1] network_map (Kind 9: integer_large + 8-bit len ASCII map_name, max 128)
    w.writeUint32(opts.mapFlags ?? 0);
    w.writeAsciiPrefixed(opts.mapName, 8, 128);

    // [2] game_variant (active variant or default Slayer)
    writeGameVariant(w, opts.gameVariant, opts.variantName ?? opts.gameVariant?.name ?? "Slayer");

    // [3..4] server_state, max_players (integer_small × 2)
    w.writeUint8(opts.serverState & 0xff);
    w.writeUint8(opts.maxPlayers & 0xff);

    // [5..6] flags/password word, current_player_count (integer_medium × 2)
    w.writeUint16(opts.flagsWord ?? 0);
    w.writeUint16(activeCount);

    // [7] network_game_players (Kind 8 array, 16 × network_player)
    for (let i = 0; i < 16; i++) {
      const p = i < opts.players.length ? opts.players[i] : null;
      if (p) {
        w.writeUtf16LePrefixed(p.name, 4, 12);
        w.writeUint16(p.color);
        w.writeUint16(p.icon);
        w.writeUint8(p.machineIndex);
        w.writeUint8(p.controllerIndex);
        w.writeUint8(p.team);
        w.writeUint8(p.playerListIndex);
      } else {
        w.writeUtf16LePrefixed("", 4, 12);
        w.writeUint16(0);
        w.writeUint16(0);
        w.writeUint8(0xff);
        w.writeUint8(0);
        w.writeUint8(0);
        w.writeUint8(0xff);
      }
    }

    // [8..10] integer_large × 3
    w.writeUint32(opts.field8 ?? 0);
    w.writeUint32(opts.field9 ?? 0);
    w.writeUint32(opts.field10 ?? 0);
  });
}
