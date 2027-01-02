/**
 * In-game Channel 1 & Channel 2 bitstream message serializers and decoders.
 *
 * Reference: docs/HALO_CE_NETWORK_SPEC.md §§4.1, 4.2, 5.2, 5.3, 5.4, 5.6.
 */

import {
  BitReader,
  frameBitstreamPacket,
  parseBitstreamHeader,
} from "../net/bitstream.js";
import {
  DEFAULT_CHANGE_COLORS,
  readAngularVelocity,
  readControlFlags,
  readDigitalThrottle,
  readGrenadeCounts,
  readLocalityPosition,
  readNormal8,
  readObjectChangeColors,
  readPoint3d,
  readTranslationalVelocity,
  writeAngularVelocity,
  writeControlFlags,
  writeDigitalThrottle,
  writeGrenadeCounts,
  writeLocalityPosition,
  writeNormal8,
  writeObjectChangeColors,
  writePoint3d,
  writeTranslationalVelocity,
  type DigitalThrottle,
  type GrenadeCounts,
  type Vec3,
} from "../net/codecs.js";

export const MSG_OBJECT_DELETE = 0x00;
export const MSG_OBJECT_PROJECTILE_UPDATE = 0x01;
export const MSG_OBJECT_WEAPON_UPDATE = 0x03;
export const MSG_UNIT_UPDATE = 0x04;
export const MSG_VEHICLE_UPDATE = 0x05;
export const MSG_HUD_ITEM_PICKUP = 0x06;
export const MSG_PLAYER_ADD = 0x07;
export const MSG_PLAYER_UNIT_BIND = 0x08;
export const MSG_UNIT_VEHICLE_ENTER_EXIT = 0x09;
export const MSG_PLAYER_ACTION_EVENT = 0x0a;
export const MSG_DAMAGE_EVENT = 0x0b;
export const MSG_UNIT_STATE_UPDATE = 0x0c;
export const MSG_CLIENT_INPUT = 0x0d;
export const MSG_HUD_CHAT = 0x0f;
export const MSG_SLAYER_SCOREBOARD = 0x10;
export const MSG_CTF_SCOREBOARD = 0x11;
export const MSG_ODDBALL_SCOREBOARD = 0x12;
export const MSG_KOTH_SCOREBOARD = 0x13;
export const MSG_RACE_SCOREBOARD = 0x14;
export const MSG_PLAYER_STATS = 0x15;
export const MSG_GAME_ENGINE_STATE = 0x16;
export const MSG_MAP_RESET = 0x17;
export const MSG_HUD_GAME_EVENT = 0x18;
export const MSG_SOUND_EVENT = 0x19;
export const MSG_PLAYER_TEAM_CHANGE = 0x1a;
export const MSG_UNIT_DROP_WEAPON = 0x1b;
/** @deprecated Renamed to `MSG_UNIT_DROP_WEAPON` per §5.3 (`haloce.exe` `FUN_005714b0`). */
export const MSG_UNIT_ACTIVE_WEAPON = MSG_UNIT_DROP_WEAPON;
export const MSG_VEHICLE_CREATE_1C = 0x1c;
export const MSG_UNIT_CREATE = 0x1d;
export const MSG_VEHICLE_CREATE = 0x1e;
export const MSG_PROJECTILE_CREATE = 0x1e;
export const MSG_ITEM_CREATE = 0x1f;
export const MSG_WEAPON_CREATE = 0x20;
export const MSG_LOCAL_PLAYER_POS = 0x23;
export const MSG_LOCAL_PLAYER_VEHICLE_UPDATE = 0x24;
export const MSG_REMOTE_PLAYER_ACTION_UPDATE = 0x26;
export const MSG_REMOTE_PLAYER_VEHICLE_POS = 0x28;
export const MSG_REMOTE_PLAYER_STATE = 0x29;
export const MSG_REMOTE_PLAYER_VEHICLE_STATE = 0x2a;
export const MSG_WEAPON_RELOAD_START = 0x2b;
/** @deprecated Alias for `MSG_WEAPON_RELOAD_START`. */
export const MSG_WEAPON_RELOAD_EVENT = MSG_WEAPON_RELOAD_START;
export const MSG_WEAPON_RELOAD_SCAVENGE = 0x2c;
export const MSG_WEAPON_RELOAD_COMPLETE = 0x2d;
export const MSG_WEAPON_RELOAD_INTERRUPT = 0x2e;
export const MSG_PROJECTILE_DETONATE = 0x30;
export const MSG_HIT_CONFIRM = 0x32;
export const MSG_PLAYER_PING_REPLY = 0x34;
export const MSG_PLAYER_PING_BATCH = 0x35;
export const MSG_MOTD = 0x36;

/** Retail `haloceded.exe:0x004c97d0` `0x35` ping broadcast cadence (3000 ms). */
export const PING_BROADCAST_INTERVAL_MS = 3000;
export const PING_MIN_MS = 0;
export const PING_MAX_MS = 9999;
export const PING_EWMA_ALPHA = 0.5;

/** `0x06` `message_index_offset` signed int8 values (spec §5.5). */
export const HUD_PICKUP_OFFSET_STANDARD = 0;
export const HUD_PICKUP_OFFSET_AMMO = 1;
export const HUD_PICKUP_OFFSET_GRENADE = -1;

/** `0x0a` `action_type` values (spec §5.4). */
export const ACTION_EVENT_USE = 5;
export const ACTION_EVENT_WEAPON_SWAP = 6;
export const ACTION_EVENT_PICKUP = 7;
export const ACTION_EVENT_ENTER_VEHICLE_A = 8;
export const ACTION_EVENT_ENTER_VEHICLE_B = 9;
export const ACTION_EVENT_FLIP_VEHICLE = 11;
export const ACTION_EVENT_MELEE = 12;
export const ACTION_EVENT_GRENADE = 13;

/** Default `0x18` `event_id` values (`ui\multiplayer_game_text`, spec §5.5). */
export const HUD_EVENT_WELCOME = 0x00;
export const HUD_EVENT_DIED = 0x01;
export const HUD_EVENT_GUARDIANS = 0x02;
export const HUD_EVENT_VEHICLE = 0x03;
export const HUD_EVENT_KILLED = 0x04;
export const HUD_EVENT_BETRAYED = 0x05;
export const HUD_EVENT_SUICIDE = 0x06;
export const HUD_EVENT_DOUBLE_KILL = 0x07;
export const HUD_EVENT_YOU_KILLED = 0x08;
export const HUD_EVENT_TRIPLE_KILL = 0x09;
export const HUD_EVENT_KILLTACULAR = 0x0a;
export const HUD_EVENT_KILLING_SPREE = 0x0b;
export const HUD_EVENT_RUNNING_RIOT = 0x0c;
export const HUD_EVENT_YOU_BETRAYED = 0x0d;
export const HUD_EVENT_KILLTACULAR_TEAM = 0x0e;
export const HUD_EVENT_TRIPLE_KILL_TEAM = 0x0f;
export const HUD_EVENT_DOUBLE_KILL_TEAM = 0x10;
export const HUD_EVENT_RUNNING_RIOT_TEAM = 0x11;
export const HUD_EVENT_KILLING_SPREE_TEAM = 0x12;
export const HUD_EVENT_YOU_KILLED_TEAM = 0x13;
export const HUD_EVENT_RACE_LAP = 0x16;
export const HUD_EVENT_KOTH_ODDBALL = 0x26;
export const HUD_EVENT_CTF = 0x2d;
export const HUD_EVENT_NONE_HANDLE = 0xffffffff;

/**
 * Verified `0x19` `sound_id` indices into `globals\globals.globals`
 * `multiplayer_information.sounds` (`0x00..0x2b`, spec §5.5).
 */
export const MP_SOUND_ODDBALL_START = 0x00;
export const MP_SOUND_GAME_OVER = 0x02;
export const MP_SOUND_LOST_LEAD = 0x03;
export const MP_SOUND_CTF_FLAG_CAPTURED = 0x08;
export const MP_SOUND_CTF_FLAG_TAKEN = 0x0b;
export const MP_SOUND_CTF_FLAG_RETURNED = 0x0c;
export const MP_SOUND_CTF_FLAG_RESET = 0x0d;
export const MP_SOUND_DOUBLE_KILL = 0x0e;
export const MP_SOUND_TRIPLE_KILL = 0x0f;
export const MP_SOUND_KILLTACULAR = 0x10;
export const MP_SOUND_RUNNING_RIOT = 0x11;
export const MP_SOUND_KILLING_SPREE = 0x12;
export const MP_SOUND_OBJECTIVE_RESET = 0x20;
export const MP_SOUND_SCORE_CHIME = 0x2a;
export const MP_SOUND_HIT_CONFIRM = 0x2b;

/** `jpt!` tag datum IDs from `maps/bloodgulch.map` (`matg+0x188` `falling_damage`). */
export const DEFAULT_FALLING_DAMAGE_DEF_ID = 0xe8d1075b;
export const DEFAULT_DISTANCE_DAMAGE_DEF_ID = 0xe8d2075c;

export const OBJECT_INDEX_NONE = 0x1ff;
export const NETWORK_OBJECT_INDEX_NONE = 0;
export const PLAYER_INDEX_SERVER = 0xff;
/** Real `characters\cyborg_mp\cyborg_mp` biped tag definition ID from `maps/bloodgulch.map` (index 147). */
export const DEFAULT_CYBORG_BIPED_DEF_ID = 0xe2070093;

// ---------------------------------------------------------------------------
// Channel 1 Serializers (header_flag = 0 full sync)
// ---------------------------------------------------------------------------

/** `0x00` (Object Delete): `[object_index (9b)]`. */
export function encodeObjectDelete00(objectIndex: number): Buffer {
  return frameBitstreamPacket(MSG_OBJECT_DELETE, 0, (w) => {
    w.writeBits(objectIndex & 0x1ff, 9);
  });
}

export interface UnitUpdate04 {
  // H_UNIT header (0x00636430, 27 bits)
  objectIndex: number; // 9b
  headerField1?: number; // 8b (integer_small)
  headerField2?: number; // 8b (integer_small)
  headerFlag1?: boolean; // 1b
  headerFlag2?: boolean; // 1b
  // Body (0x00636498, 16 bits)
  grenades: GrenadeCounts; // 6b: (frag << 3) | plasma
  healthQuantized?: number; // 3b (0x7 = 100%)
  shieldQuantized?: number; // 6b (0x15 = 100%)
  /** 1b (`unit+0x104 > 0`): `true` (`1`) = shield stunned / recharge delayed, `false` (`0`) = not stunned. */
  shieldStunned?: boolean;
  /** @deprecated Alias for `shieldStunned` (`1` = shield stunned, `0` = not stunned). */
  flag?: boolean;
}

/**
 * `0x04` (Headered Unit Vitality / Grenade Count Update, `H_UNIT` 27b + 16b body):
 * `[object_index (9b), u8 (baseline_id), u8 (seq), bool (update_baseline), bool (apply_shield)]`
 * `+ [grenade_counts (6b), health (3b), shield (6b), bool (shield_stunned)]`.
 * Matches `haloce.exe` `FUN_0055eab0` (`0x00636498`, `H_UNIT` at `0x00636430`):
 * - `grenades` is always written to `unit+0x31e`.
 * - `healthQuantized` is always written to `unit+0xe0`.
 * - `shieldQuantized` is written to `unit+0xe4` (`val * 3.0`) only when `headerFlag2 == true`.
 * - `shieldStunned` is written to `unit+0x104` (`1` = stunned / recharge delayed, `0` = not stunned).
 */
export function encodeUnitUpdate04(u: UnitUpdate04): Buffer {
  return frameBitstreamPacket(MSG_UNIT_UPDATE, 0, (w) => {
    w.writeBits(u.objectIndex & 0x1ff, 9);
    w.writeUint8((u.headerField1 ?? 0) & 0xff);
    w.writeUint8((u.headerField2 ?? 0) & 0xff);
    w.writeBoolean(u.headerFlag1 ?? false);
    w.writeBoolean(u.headerFlag2 ?? false);
    writeGrenadeCounts(w, u.grenades);
    w.writeBits((u.healthQuantized ?? 0x7) & 0x7, 3);
    w.writeBits((u.shieldQuantized ?? 0x15) & 0x3f, 6);
    w.writeBoolean(u.shieldStunned ?? u.flag ?? false);
  });
}

/** Decodes `0x04` (Headered Unit Vitality / Grenade Count Update). */
export function decodeUnitUpdate04(buf: Uint8Array): UnitUpdate04 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_UNIT_UPDATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const objectIndex = r.readBits(9);
  const headerField1 = r.readUint8();
  const headerField2 = r.readUint8();
  const headerFlag1 = r.readBoolean();
  const headerFlag2 = r.readBoolean();
  const grenades = readGrenadeCounts(r);
  const healthQuantized = r.readBits(3);
  const shieldQuantized = r.readBits(6);
  const shieldStunned = r.readBoolean();
  return {
    objectIndex,
    headerField1,
    headerField2,
    headerFlag1,
    headerFlag2,
    grenades,
    healthQuantized,
    shieldQuantized,
    shieldStunned,
    flag: shieldStunned,
  };
}

export interface PlayerAdd07 {
  machineSlot: number; // 8b (0..15 index into 0x21 network_game_players[16])
  playerDatum: number; // 32b (player datum handle, e.g. 0xe1000000 + slot)
  playerIndex: number; // 5b (1-based network player_index: 1..16)
  playerInfo: number; // 32b (team index written to player+0x20 & u8 player+0x66)
}

/**
 * `0x07` (Player Add / Sync, 77b body / 96b = 12B framed, `hf=0` mandatory).
 * Verified against `haloce.exe:0x0047a400` (`FUN_004e1d10` -> `FUN_004e1110`) and
 * `haloceded.exe:0x00471f70`: `0x07` carries no `local_player_index` wire field;
 * `haloce.exe` resolves local (`0`) vs remote (`-1`) by comparing
 * `roster[machineSlot].machineIndex` (from `0x21`) against `*DAT_006b7368` (from `CH0 0x04` `fieldA`).
 */
export function encodePlayerAdd07(p: PlayerAdd07): Buffer {
  return frameBitstreamPacket(MSG_PLAYER_ADD, 0, (w) => {
    w.writeUint8(p.machineSlot & 0xff);
    w.writeUint32(p.playerDatum >>> 0);
    w.writeBits(p.playerIndex & 0x1f, 5);
    w.writeUint32(p.playerInfo >>> 0);
  });
}

/** Decodes `0x07` (Player Add / Sync). */
export function decodePlayerAdd07(buf: Uint8Array): PlayerAdd07 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PLAYER_ADD || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    machineSlot: r.readUint8(),
    playerDatum: r.readUint32(),
    playerIndex: r.readBits(5),
    playerInfo: r.readUint32(),
  };
}

export interface PlayerUnitBind08 {
  playerIndex: number; // 5b
  bipedObjectIndex: number; // 9b
  field2?: number; // u32
  parentObjectIndex?: number; // 9b (0 = none in FUN_00472020)
  field4?: number; // u16 (seat index, unit+0x2f0, 0xffff = none)
  weaponObjectIndices?: [number, number, number, number]; // 4 × 9b (0 = none in FUN_00472020)
  activeWeaponIndex?: number; // u16 (unit+0x2f2, 0xffff = unarmed)
  field7?: number; // u16 (player+0x68)
  field8?: number; // u16 (player+0x6a)
}

/** `0x08` (Player Unit / Vehicle / Weapon Bind). Matches haloceded.exe `FUN_00472020`. */
export function encodePlayerUnitBind08(b: PlayerUnitBind08): Buffer {
  const weapons = b.weaponObjectIndices ?? [
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
  ];
  return frameBitstreamPacket(MSG_PLAYER_UNIT_BIND, 0, (w) => {
    w.writeBits(b.playerIndex & 0x1f, 5);
    w.writeBits(b.bipedObjectIndex & 0x1ff, 9);
    w.writeUint32(b.field2 ?? 0);
    w.writeBits((b.parentObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    w.writeUint16(b.field4 ?? 0xffff);
    for (let i = 0; i < 4; i++) {
      w.writeBits((weapons[i] ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    }
    w.writeUint16(b.activeWeaponIndex ?? 0xffff);
    w.writeUint16(b.field7 ?? 0);
    w.writeUint16(b.field8 ?? 0);
  });
}

/** Decodes `0x08` (Player Unit / Vehicle / Weapon Bind). */
export function decodePlayerUnitBind08(buf: Uint8Array): Required<PlayerUnitBind08> | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PLAYER_UNIT_BIND || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const playerIndex = r.readBits(5);
  const bipedObjectIndex = r.readBits(9);
  const field2 = r.readUint32();
  const parentObjectIndex = r.readBits(9);
  const field4 = r.readUint16();
  const weaponObjectIndices: [number, number, number, number] = [
    r.readBits(9),
    r.readBits(9),
    r.readBits(9),
    r.readBits(9),
  ];
  const activeWeaponIndex = r.readUint16();
  const field7 = r.readUint16();
  const field8 = r.readUint16();
  return {
    playerIndex,
    bipedObjectIndex,
    field2,
    parentObjectIndex,
    field4,
    weaponObjectIndices,
    activeWeaponIndex,
    field7,
    field8,
  };
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface DamageEvent0b {
  damageEffectTag?: number; // integer_large (32b, +0x00: jpt! tag datum ID)
  causerObjectIndex?: number; // object_index (9b, +0x04: attacker/causer network object index, 0 = NONE)
  damageDataFlags?: number; // damage_data_flags (8b, +0x08: s_damage_data+0x04 bitmask)
  damageDirection?: Vec3; // vector3d (96b: 3 × float32, +0x0c)
  damageScale?: number; // real (32b float, +0x18)
  damageAmount?: number; // real (32b float, +0x1c)
}

/**
 * `0x0b` (Local Player Damage Feedback / HUD Indicator, unicast, 209b body / 228b = 29B framed, `hf=0`):
 * `[damage_effect_tag (32b), causer_object_index (9b), damage_data_flags (8b), damage_direction (96b), damage_scale (32b), damage_amount (32b)]`.
 * Verified against `haloce.exe:0x00622878` / `0x00457440` and `haloceded.exe:0x00598230` / `0x004557e0` (§5.5).
 */
export function encodeDamageEvent0b(d: DamageEvent0b): Buffer {
  const dir: Vec3 = d.damageDirection ?? { x: 0, y: 0, z: -1 };
  return frameBitstreamPacket(MSG_DAMAGE_EVENT, 0, (w) => {
    w.writeUint32((d.damageEffectTag ?? DEFAULT_FALLING_DAMAGE_DEF_ID) >>> 0);
    w.writeBits((d.causerObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    w.writeUint8((d.damageDataFlags ?? 0) & 0xff);
    writePoint3d(w, dir);
    w.writeFloat32(d.damageScale ?? 1.0);
    w.writeFloat32(d.damageAmount ?? 0.0);
  });
}

export interface UnitStateUpdate0c {
  unitObjectIndex: number; // object_index (9b, +0x00)
  playDeathAnimation?: boolean; // boolean (1b, +0x04, default true)
  isDead?: boolean; // boolean (1b, +0x05, default true)
  isFeigningDeath?: boolean; // boolean (1b, +0x06, default false)
  dropWeaponImmediately?: boolean; // boolean (1b, +0x07, default false)
  hardPingAllowed?: boolean; // boolean (1b, +0x08, default false)
  isViolent?: boolean; // boolean (1b, +0x09, default false)
  ignoreFacingVector?: boolean; // boolean (1b, +0x0a; forced true when damageDirection2d is zero/unavailable)
  damageRegionIndex?: number; // integer_medium (16b, +0x0c, default 0)
  damageYawAngle?: number; // real (32b float radians, +0x10, default 0.0)
  damageDirection2d?: Vec2; // vector2d (2 × 32b float, +0x14)
  respawnTimerTicks?: number; // integer_large (32b uint, +0x1c, default 0)
}

/**
 * `0x0c` (Unit Kill / Death Event, broadcast, 160b body / 179b = 23B framed, `hf=0`):
 * `[unit_object_index (9b), boolean × 7 (7b), damage_region_index (16b), damage_yaw_angle (32b), damage_direction_2d (64b), respawn_timer_ticks (32b)]`.
 * Verified against `haloce.exe:0x006362d0` / `0x0056a150` and `haloceded.exe:0x005abca8` / `0x00518b90` (§5.5).
 */
export function encodeUnitStateUpdate0c(u: UnitStateUpdate0c): Buffer {
  const dir2d = u.damageDirection2d;
  const hasValidDir2d =
    dir2d !== undefined &&
    Number.isFinite(dir2d.x) &&
    Number.isFinite(dir2d.y) &&
    Math.hypot(dir2d.x, dir2d.y) > 1e-6;
  // Never emit ignoreFacingVector = false with a zero/unavailable 2D vector,
  // or haloce.exe:0x00573bd0 overwrites unit.forward with (0, 0, 0).
  const ignoreFacingVector = hasValidDir2d ? (u.ignoreFacingVector ?? false) : true;
  return frameBitstreamPacket(MSG_UNIT_STATE_UPDATE, 0, (w) => {
    w.writeBits(u.unitObjectIndex & 0x1ff, 9);
    w.writeBoolean(u.playDeathAnimation ?? true);
    w.writeBoolean(u.isDead ?? true);
    w.writeBoolean(u.isFeigningDeath ?? false);
    w.writeBoolean(u.dropWeaponImmediately ?? false);
    w.writeBoolean(u.hardPingAllowed ?? false);
    w.writeBoolean(u.isViolent ?? false);
    w.writeBoolean(ignoreFacingVector);
    w.writeUint16((u.damageRegionIndex ?? 0) & 0xffff);
    w.writeFloat32(u.damageYawAngle ?? 0.0);
    w.writeFloat32(hasValidDir2d ? dir2d.x : 0.0);
    w.writeFloat32(hasValidDir2d ? dir2d.y : 0.0);
    w.writeUint32((u.respawnTimerTicks ?? 0) >>> 0);
  });
}

export interface DeathSequencePacket {
  msgId: number;
  scope: "unicast_victim" | "unicast_all" | "broadcast";
  payload: Buffer;
}

export interface PlayerDeathPacketParams {
  victimNetPlayerIndex: number; // 1-based network player index
  victimObjectIndex: number; // 9-bit network object index of dying biped
  victimKills: number;
  victimAssists?: number;
  victimBetrayals?: number;
  victimDeaths: number; // >= 1
  victimSuicides: number;
  respawnTimerTicks: number;
  eventId: number; // 0x18 HUD event ID
  targetHandle: number; // 0x18 target handle (0-based player slot for player-datum events)
  damage0bAlreadySent: boolean;
  damageEffectTag?: number;
  causerObjectIndex?: number;
  isViolent?: boolean;
  damageDirection2d?: Vec2;
  damageYawAngle?: number;
  attackerStats?: {
    netPlayerIndex: number;
    kills: number;
    assists?: number;
    betrayals?: number;
    deaths: number;
    suicides: number;
  };
}

/**
 * Builds `haloceded.exe`'s exact player-death packet sequence (§5.5):
 * 1. Unicast `0x0b` to victim (if not already sent for the lethal hit)
 * 2. Broadcast `0x15` (victim stats with `deaths >= 1` at `stats14[9]`, plus optional attacker stats) BEFORE `0x0c`
 * 3. Unicast `0x18` (killfeed HUD event)
 * 4. Broadcast `0x0c` (unit kill with `respawnTimerTicks` and safe `ignoreFacingVector`)
 * Never emits `0x00` (Object Delete) or `0x04` for the dead biped.
 */
export function buildPlayerDeathPackets(p: PlayerDeathPacketParams): DeathSequencePacket[] {
  const out: DeathSequencePacket[] = [];

  if (!p.damage0bAlreadySent) {
    out.push({
      msgId: MSG_DAMAGE_EVENT,
      scope: "unicast_victim",
      payload: encodeDamageEvent0b({
        damageEffectTag: p.damageEffectTag ?? DEFAULT_FALLING_DAMAGE_DEF_ID,
        causerObjectIndex: p.causerObjectIndex ?? NETWORK_OBJECT_INDEX_NONE,
        damageDataFlags: 0x04, // kill_instantly
        damageDirection: { x: 0, y: 0, z: -1 },
        damageScale: 1.0,
        damageAmount: 1.0,
      }),
    });
  }

  // Verified haloce.exe:0x00469840 stats14 layout (§5.6):
  // [0]=kills (+0x9c), [4]=assists (+0xa4), [8]=betrayals (+0xac), [9]=deaths (+0xae), [10]=suicides (+0xb0)
  const victimStats = new Array<number>(14).fill(0);
  victimStats[0] = p.victimKills;
  victimStats[4] = p.victimAssists ?? 0;
  victimStats[8] = p.victimBetrayals ?? 0;
  victimStats[9] = Math.max(1, p.victimDeaths);
  victimStats[10] = p.victimSuicides;
  out.push({
    msgId: MSG_PLAYER_STATS,
    scope: "broadcast",
    payload: encodePlayerStats15({
      playerIndex: p.victimNetPlayerIndex,
      stats14: victimStats,
    }),
  });

  if (p.attackerStats) {
    const attackerStats = new Array<number>(14).fill(0);
    attackerStats[0] = p.attackerStats.kills;
    attackerStats[4] = p.attackerStats.assists ?? 0;
    attackerStats[8] = p.attackerStats.betrayals ?? 0;
    attackerStats[9] = p.attackerStats.deaths;
    attackerStats[10] = p.attackerStats.suicides;
    out.push({
      msgId: MSG_PLAYER_STATS,
      scope: "broadcast",
      payload: encodePlayerStats15({
        playerIndex: p.attackerStats.netPlayerIndex,
        stats14: attackerStats,
      }),
    });
  }

  out.push({
    msgId: MSG_HUD_GAME_EVENT,
    scope: "unicast_all",
    payload: encodeHudGameEvent18({
      playerIndex: p.victimNetPlayerIndex,
      eventId: p.eventId,
      targetHandle: p.targetHandle,
    }),
  });

  out.push({
    msgId: MSG_UNIT_STATE_UPDATE,
    scope: "broadcast",
    payload: encodeUnitStateUpdate0c({
      unitObjectIndex: p.victimObjectIndex,
      playDeathAnimation: true,
      isDead: true,
      isFeigningDeath: false,
      dropWeaponImmediately: false,
      hardPingAllowed: false,
      isViolent: p.isViolent ?? false,
      ignoreFacingVector: p.damageDirection2d ? false : true,
      damageRegionIndex: 0,
      damageYawAngle: p.damageYawAngle ?? 0,
      damageDirection2d: p.damageDirection2d,
      respawnTimerTicks: p.respawnTimerTicks,
    }),
  });

  return out;
}

export interface HudGameEvent18 {
  playerIndex: number; // player_index (5b)
  eventId: number; // integer_large (32b)
  targetHandle?: number; // integer_large (32b)
}

/**
 * `0x18` (Multiplayer Kill / Death / Betrayal / HUD Event, 69 bits, unicast):
 * `[player_index (5b), event_id (32b), target_handle (32b)]`.
 */
export function encodeHudGameEvent18(e: HudGameEvent18): Buffer {
  return frameBitstreamPacket(MSG_HUD_GAME_EVENT, 0, (w) => {
    w.writeBits(e.playerIndex & 0x1f, 5);
    w.writeUint32(e.eventId >>> 0);
    w.writeUint32((e.targetHandle ?? HUD_EVENT_NONE_HANDLE) >>> 0);
  });
}

export interface SoundEvent19 {
  /** `integer_large` (32b, `globals.globals` `multiplayer_information.sounds` index `0x00..0x2b`). */
  soundId: number;
}

/**
 * `0x19` (Multiplayer Sound Event, 32b body / 51b = 7B framed, `hf == 0` mandatory, Channel 1):
 * `[sound_id (integer_large, 32b)]`.
 * Verified against `haloce.exe:0x00623918`, `0x0046e810`, `0x0046e840` (§5.5).
 */
export function encodeSoundEvent19(e: SoundEvent19 | number): Buffer {
  const soundId = typeof e === "number" ? e : e.soundId;
  return frameBitstreamPacket(MSG_SOUND_EVENT, 0, (w) => {
    w.writeUint32(soundId >>> 0);
  });
}

/** Decodes `0x19` (Multiplayer Sound Event). */
export function decodeSoundEvent19(buf: Uint8Array): SoundEvent19 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_SOUND_EVENT || hdr.headerFlag !== 0) {
    return null;
  }
  return {
    soundId: hdr.reader.readUint32(),
  };
}

export interface HitConfirm32 {
  /** Victim unit network `object_index` (9b, `0..511`). */
  objectIndex: number;
  /** `fixed_width_6bits` (6b quantized float in `[0.0, 1.0]`, `q = clamp(round(v * 63), 0, 63)`). */
  shieldDamageFraction: number;
  /** `boolean` (1b): `true` if this hit depleted the victim's shields. */
  shieldDepleted: boolean;
}

/**
 * `0x32` (Unit Hit Confirmation & Shield Damage Flash, 16b body / 35b = 5B framed, `hf == 0` mandatory):
 * `[object_index (9b), shield_damage_fraction (fixed_width_6bits, 6b), shield_depleted (boolean, 1b)]`.
 * Verified against `haloce.exe:0x00636780`, `0x004f1de0`, `0x004f1420`, `0x004f1c80` (§5.3).
 */
export function encodeHitConfirm32(h: HitConfirm32): Buffer {
  const frac = Number.isFinite(h.shieldDamageFraction)
    ? Math.max(0, Math.min(1, h.shieldDamageFraction))
    : 0;
  const q = Math.max(0, Math.min(63, Math.round(frac * 63)));
  return frameBitstreamPacket(MSG_HIT_CONFIRM, 0, (w) => {
    w.writeBits(h.objectIndex & 0x1ff, 9);
    w.writeBits(q & 0x3f, 6);
    w.writeBoolean(Boolean(h.shieldDepleted));
  });
}

/** Decodes `0x32` (Unit Hit Confirmation & Shield Damage Flash). */
export function decodeHitConfirm32(buf: Uint8Array): HitConfirm32 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_HIT_CONFIRM || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const objectIndex = r.readBits(9);
  const q = r.readBits(6);
  const shieldDepleted = r.readBoolean();
  return {
    objectIndex,
    shieldDamageFraction: q / 63,
    shieldDepleted,
  };
}

/** `0x0f` (HUD / Chat Text): `[channel (8b), sender_player_index (8b), hud_chat_message_ptr (8b len + UTF-16LE)]`. */
export function encodeChat0f(
  channel: number,
  senderPlayerIndex: number,
  message: string,
): Buffer {
  return frameBitstreamPacket(MSG_HUD_CHAT, 0, (w) => {
    w.writeUint8(channel);
    w.writeUint8(senderPlayerIndex);
    w.writeUtf16LePrefixed(message, 8, 255);
  });
}

/**
 * `0x10` (Slayer Scoreboard, `haloce.exe:0x00623c30`, `haloceded.exe:0x005995f0`):
 * - Field 0 (`+0x40`): **team scores** (`16 × u32`)
 * - Field 1 (`+0x00`): **player scores** (`16 × u32`)
 */
export function encodeSlayerScoreboard10(
  teamScores?: readonly number[],
  playerScores?: readonly number[],
): Buffer {
  return frameBitstreamPacket(MSG_SLAYER_SCOREBOARD, 0, (w) => {
    for (let i = 0; i < 16; i++) {
      w.writeUint32(teamScores && i < teamScores.length ? teamScores[i] : 0);
    }
    for (let i = 0; i < 16; i++) {
      w.writeUint32(playerScores && i < playerScores.length ? playerScores[i] : 0);
    }
  });
}

export interface SlayerScoreboard10 {
  teamScores: number[]; // Field 0 (+0x40): 16 × u32
  playerScores: number[]; // Field 1 (+0x00): 16 × u32
}

/** Decodes `0x10` (Slayer Scoreboard). */
export function decodeSlayerScoreboard10(buf: Uint8Array): SlayerScoreboard10 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_SLAYER_SCOREBOARD || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const teamScores: number[] = [];
  const playerScores: number[] = [];
  for (let i = 0; i < 16; i++) teamScores.push(r.readUint32());
  for (let i = 0; i < 16; i++) playerScores.push(r.readUint32());
  return { teamScores, playerScores };
}

export interface HudItemPickup06 {
  definitionIndex: number; // 32b (+0x00: item/weapon tag datum -> slot+0x84)
  /** 8b signed int8 (+0x04: HUD string index offset: 0 = standard, 1 = ammo, -1 = grenade auto-plural). */
  messageIndexOffset?: number;
  /** @deprecated Alias for `messageIndexOffset`. */
  pickupType?: number;
  count: number; // 16b signed int16 (+0x06: `%d` count accumulated into slot+0x88)
}

/**
 * `0x06` (HUD Item / Pickup Notification, unicast, 56b body / 75b = 10B framed, `hf=0`):
 * `[definition_index (32b), message_index_offset (signed int8, 8b), count (signed int16, 16b)]`.
 * Verified against `haloce.exe` `FUN_004b15f0` -> `FUN_004b17f0` -> `FUN_004b1870` -> `FUN_004b1940` (§5.5):
 * - `messageIndexOffset = 0`: standard weapon/equipment pickup
 * - `messageIndexOffset = 1`: ammo pickup
 * - `messageIndexOffset = -1` (`0xff`): grenade pickup (auto-pluralizes `"Picked up %d frag grenades"`)
 */
export function encodeHudItemPickup06(p: HudItemPickup06): Buffer {
  const offset = p.messageIndexOffset ?? p.pickupType ?? HUD_PICKUP_OFFSET_STANDARD;
  return frameBitstreamPacket(MSG_HUD_ITEM_PICKUP, 0, (w) => {
    w.writeUint32(p.definitionIndex >>> 0);
    w.writeUint8(offset & 0xff);
    w.writeUint16(p.count & 0xffff);
  });
}

/** Decodes `0x06` (HUD Item / Pickup Notification). */
export function decodeHudItemPickup06(buf: Uint8Array): HudItemPickup06 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_HUD_ITEM_PICKUP || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const definitionIndex = r.readUint32();
  const messageIndexOffset = (r.readUint8() << 24) >> 24;
  const count = (r.readUint16() << 16) >> 16;
  return {
    definitionIndex,
    messageIndexOffset,
    pickupType: messageIndexOffset,
    count,
  };
}

export interface CtfScoreboard11 {
  ctfHeader?: number; // H_CTF integer_large (32b)
  teamScores: [number, number]; // 2 × u32
  flagState?: number; // integer_small (8b)
}

/**
 * `0x11` (CTF Scoreboard, `H_CTF`, 104 bits):
 * `[H_CTF: integer_large (32b), ctf_score_array (2 × u32), integer_small (8b)]`.
 */
export function encodeCtfScoreboard11(s: CtfScoreboard11): Buffer {
  return frameBitstreamPacket(MSG_CTF_SCOREBOARD, 0, (w) => {
    w.writeUint32((s.ctfHeader ?? 0) >>> 0);
    w.writeUint32((s.teamScores[0] ?? 0) >>> 0);
    w.writeUint32((s.teamScores[1] ?? 0) >>> 0);
    w.writeUint8((s.flagState ?? 0) & 0xff);
  });
}

/** Decodes `0x11` (CTF Scoreboard). */
export function decodeCtfScoreboard11(buf: Uint8Array): CtfScoreboard11 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_CTF_SCOREBOARD || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    ctfHeader: r.readUint32(),
    teamScores: [r.readUint32(), r.readUint32()],
    flagState: r.readUint8(),
  };
}

export interface OddballScoreboard12 {
  scoresA?: readonly number[]; // 16 × u32
  scoresB?: readonly number[]; // 16 × u32
  scoresC?: readonly number[]; // 16 × u32
}

/**
 * `0x12` (Oddball Scoreboard):
 * `[oddball_score_array (16 × u32) × 3]`.
 */
export function encodeOddballScoreboard12(s: OddballScoreboard12): Buffer {
  return frameBitstreamPacket(MSG_ODDBALL_SCOREBOARD, 0, (w) => {
    for (let i = 0; i < 16; i++) {
      w.writeUint32(s.scoresA && i < s.scoresA.length ? s.scoresA[i] : 0);
    }
    for (let i = 0; i < 16; i++) {
      w.writeUint32(s.scoresB && i < s.scoresB.length ? s.scoresB[i] : 0);
    }
    for (let i = 0; i < 16; i++) {
      w.writeUint32(s.scoresC && i < s.scoresC.length ? s.scoresC[i] : 0);
    }
  });
}

/** Decodes `0x12` (Oddball Scoreboard). */
export function decodeOddballScoreboard12(buf: Uint8Array): OddballScoreboard12 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_ODDBALL_SCOREBOARD || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const scoresA: number[] = [];
  const scoresB: number[] = [];
  const scoresC: number[] = [];
  for (let i = 0; i < 16; i++) scoresA.push(r.readUint32());
  for (let i = 0; i < 16; i++) scoresB.push(r.readUint32());
  for (let i = 0; i < 16; i++) scoresC.push(r.readUint32());
  return { scoresA, scoresB, scoresC };
}

export interface KothScoreboard13 {
  scores?: readonly number[]; // 16 × u32
  hillState?: number; // integer_large (32b)
}

/**
 * `0x13` (King of the Hill Scoreboard):
 * `[king_score_array (16 × u32), integer_large (32b)]`.
 */
export function encodeKothScoreboard13(s: KothScoreboard13): Buffer {
  return frameBitstreamPacket(MSG_KOTH_SCOREBOARD, 0, (w) => {
    for (let i = 0; i < 16; i++) {
      w.writeUint32(s.scores && i < s.scores.length ? s.scores[i] : 0);
    }
    w.writeUint32((s.hillState ?? 0) >>> 0);
  });
}

/** Decodes `0x13` (King of the Hill Scoreboard). */
export function decodeKothScoreboard13(buf: Uint8Array): KothScoreboard13 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_KOTH_SCOREBOARD || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const scores: number[] = [];
  for (let i = 0; i < 16; i++) scores.push(r.readUint32());
  const hillState = r.readUint32();
  return { scores, hillState };
}

export interface RaceScoreboard14 {
  laps: number[]; // 16 × u32
  bestLapTicks: number[]; // 16 × u32
  checkpoints: number[]; // 16 × u32
  field3?: number; // integer_large (32b)
  field4?: number; // integer_large (32b)
}

/**
 * `0x14` (Race Scoreboard):
 * `[race_score_array (16 × u32) × 3, integer_large (32b), integer_large (32b)]`.
 */
export function encodeRaceScoreboard14(s: RaceScoreboard14): Buffer {
  return frameBitstreamPacket(MSG_RACE_SCOREBOARD, 0, (w) => {
    for (let i = 0; i < 16; i++) {
      w.writeUint32((s.laps && i < s.laps.length ? s.laps[i] : 0) >>> 0);
    }
    for (let i = 0; i < 16; i++) {
      w.writeUint32((s.bestLapTicks && i < s.bestLapTicks.length ? s.bestLapTicks[i] : 0) >>> 0);
    }
    for (let i = 0; i < 16; i++) {
      w.writeUint32((s.checkpoints && i < s.checkpoints.length ? s.checkpoints[i] : 0) >>> 0);
    }
    w.writeUint32((s.field3 ?? 0) >>> 0);
    w.writeUint32((s.field4 ?? 0) >>> 0);
  });
}

/** Decodes `0x14` (Race Scoreboard). */
export function decodeRaceScoreboard14(buf: Uint8Array): RaceScoreboard14 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_RACE_SCOREBOARD || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const laps: number[] = [];
  const bestLapTicks: number[] = [];
  const checkpoints: number[] = [];
  for (let i = 0; i < 16; i++) laps.push(r.readUint32());
  for (let i = 0; i < 16; i++) bestLapTicks.push(r.readUint32());
  for (let i = 0; i < 16; i++) checkpoints.push(r.readUint32());
  const field3 = r.readUint32();
  const field4 = r.readUint32();
  return { laps, bestLapTicks, checkpoints, field3, field4 };
}

/**
 * `0x16` (Game-Engine State Transition, `integer_large` 32b, Channel 1, priority 3):
 * `0` = active, `1` = Game Over / Pre-PGCR (210t), `2` = PGCR Active (150t), `3` = Post-PGCR.
 */
export function encodeGameEngineState16(state: number): Buffer {
  return frameBitstreamPacket(MSG_GAME_ENGINE_STATE, 0, (w) => {
    w.writeUint32(state >>> 0);
  });
}

/** Decodes `0x16` (Game-Engine State Transition). */
export function decodeGameEngineState16(buf: Uint8Array): number | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_GAME_ENGINE_STATE || hdr.headerFlag !== 0) {
    return null;
  }
  return hdr.reader.readUint32();
}

/**
 * `0x17` (`sv_map_reset` trigger, `boolean` 1b hardcoded `1`, Channel 1, priority 3).
 */
export function encodeMapReset17(reset = true): Buffer {
  return frameBitstreamPacket(MSG_MAP_RESET, 0, (w) => {
    w.writeBoolean(reset);
  });
}

/** Decodes `0x17` (`sv_map_reset`). */
export function decodeMapReset17(buf: Uint8Array): boolean | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_MAP_RESET || hdr.headerFlag !== 0) {
    return null;
  }
  return hdr.reader.readBoolean();
}

export interface PlayerTeamChange1a {
  playerIndex: number; // integer_small (8b)
  team: number; // integer_small (8b)
}

/**
 * `0x1a` (Player Team Change, broadcast):
 * `[integer_small (8b), integer_small (8b)]`.
 */
export function encodePlayerTeamChange1a(msg: PlayerTeamChange1a): Buffer {
  return frameBitstreamPacket(MSG_PLAYER_TEAM_CHANGE, 0, (w) => {
    w.writeUint8(msg.playerIndex & 0xff);
    w.writeUint8(msg.team & 0xff);
  });
}

/** Decodes `0x1a` (Player Team Change). */
export function decodePlayerTeamChange1a(buf: Uint8Array): PlayerTeamChange1a | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PLAYER_TEAM_CHANGE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    playerIndex: r.readUint8(),
    team: r.readUint8(),
  };
}

/** Decodes `0x15` (Player Stats, `H_PSTAT` 5b `player_index`). */
export function decodePlayerStats15(buf: Uint8Array): PlayerStats15 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PLAYER_STATS || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const playerIndex = r.readBits(5);
  const stats14: number[] = [];
  for (let i = 0; i < 14; i++) stats14.push(r.readUint16());
  const field14 = r.readUint32();
  const flag = r.readBoolean();
  const realVal = r.readFloat32();
  return { playerIndex, stats14, field14, flag, realVal };
}

export interface PlayerStats15 {
  playerIndex: number; // H_PSTAT (5b)
  stats14?: readonly number[]; // 14 × u16
  field14?: number; // u32
  flag?: boolean; // 1b
  realVal?: number; // float32
}

/**
 * `0x15` (Player Stats, `H_PSTAT` 5b `player_index`): `[14 × u16, u32, bool, float32]`.
 *
 * In `haloce.exe` `FUN_00469840`, `field14` is written to `player + 0x88` (`0xffffffff` = NONE)
 * and `realVal` is written to `player + 0x6c` (the player speed multiplier float). Sending
 * `realVal = 0.0f` overwrites the `1.0f` initialized by `FUN_00476340`/`FUN_00476500`/`FUN_0045cdd0`
 * and causes `FUN_00560490` to zero horizontal client-side velocity. Matches `haloceded.exe`
 * frame 10 in `captures/halo_normal_join.pcap` (`field[14] = 0xffffffff`, `field[16] = 0x3f800000`).
 */
export function encodePlayerStats15(s: PlayerStats15): Buffer {
  return frameBitstreamPacket(MSG_PLAYER_STATS, 0, (w) => {
    // H_PSTAT header table
    w.writeBits(s.playerIndex & 0x1f, 5);
    // Body fields
    for (let i = 0; i < 14; i++) {
      w.writeUint16(s.stats14 && i < s.stats14.length ? s.stats14[i] : 0);
    }
    w.writeUint32(s.field14 ?? 0xffffffff);
    w.writeBoolean(s.flag ?? false);
    w.writeFloat32(s.realVal ?? 1.0);
  });
}

export interface UnitCreate1d {
  definitionIndex?: number; // 32b
  objectIndex: number; // 9b
  field2?: number; // u16
  playerIndex: number; // 5b
  parentObjectIndex?: number; // 9b (0x1ff = none)
  facing?: Vec3; // fixed_width_normal_8bit (forward)
  up?: Vec3; // fixed_width_normal_8bit (up)
  changeColors?: readonly number[]; // 12 × float32
  flag8?: boolean; // 1b
  field9?: number; // 6b
  field10?: number; // u8
  position: Vec3; // point3d (96b)
  velocity?: Vec3; // translational_velocity (48b)
  grenades?: GrenadeCounts; // 6b
  healthQuantized?: number; // 3b (0x7 = 100%)
  shieldQuantized?: number; // 6b (0x15 = 100%)
  flag16?: boolean; // 1b
}

/**
 * Retail Halo CE 18-entry FFA player armor palette (`0x00RRGGBB`, indexed `0..17`),
 * verbatim from `haloceded.exe:0x005ad768` (`FUN_004f8490`).
 * 0=White, 1=Black, 2=Red, 3=Blue, 4=Gray, 5=Yellow, 6=Green, 7=Pink, 8=Purple,
 * 9=Cyan, 10=Cobalt, 11=Orange, 12=Teal, 13=Sage, 14=Brown, 15=Tan, 16=Maroon, 17=Salmon.
 */
export const PLAYER_ARMOR_COLORS_HEX: readonly number[] = [
  0xffffff, // 0: White
  0x000000, // 1: Black
  0xfe0000, // 2: Red
  0x0201e3, // 3: Blue
  0x707e71, // 4: Gray
  0xffff01, // 5: Yellow
  0x00ff01, // 6: Green
  0xff56b9, // 7: Pink
  0xab10f4, // 8: Purple
  0x01ffff, // 9: Cyan
  0x6493ed, // 10: Cobalt
  0xff7f00, // 11: Orange
  0x1ecc91, // 12: Teal
  0x006401, // 13: Sage
  0x603814, // 14: Brown
  0xc69c6c, // 15: Tan
  0x9d0b0e, // 16: Maroon
  0xf5999e, // 17: Salmon
];

/**
 * Retail Halo CE team armor RGB triplets (`haloceded.exe:0x0045e910`):
 * Team 0 (Red) = `0x0054f33c` `(1, 0, 0)`, Team 1 (Blue) = `0x0054f35c` `(0, 0, 1)`.
 */
export const TEAM_ARMOR_COLORS_RGB: readonly [readonly [number, number, number], readonly [number, number, number]] = [
  [1.0, 0.0, 0.0],
  [0.0, 0.0, 1.0],
];

/**
 * Resolves the 12-float `object_change_colors` array for `0x1d` (`UnitCreate`)
 * matching `haloceded.exe:0x0045e910` -> `FUN_004f8490` -> `FUN_00471c10`
 * (copies the resolved RGB triplet into all 4 change-color slots).
 */
export function resolvePlayerArmorChangeColors(
  colorIndex: number,
  team = 0,
  isTeamGame = false,
): number[] {
  let r: number;
  let g: number;
  let b: number;
  if (isTeamGame) {
    const rgb = team === 0 ? TEAM_ARMOR_COLORS_RGB[0] : TEAM_ARMOR_COLORS_RGB[1];
    [r, g, b] = rgb;
  } else {
    const idx =
      Number.isFinite(colorIndex) && colorIndex >= 0
        ? Math.min(PLAYER_ARMOR_COLORS_HEX.length - 1, Math.trunc(colorIndex))
        : 0;
    const hex = PLAYER_ARMOR_COLORS_HEX[idx] ?? 0xffffff;
    const inv255 = Math.fround(1 / 255);
    r = Math.fround(((hex >> 16) & 0xff) * inv255);
    g = Math.fround(((hex >> 8) & 0xff) * inv255);
    b = Math.fround((hex & 0xff) * inv255);
  }
  return [r, g, b, r, g, b, r, g, b, r, g, b];
}

/** `0x1d` (Unit / Biped Create): all 17 fields per §5.3. */
export function encodeUnitCreate1d(u: UnitCreate1d): Buffer {
  const forward: Vec3 = u.facing ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = u.up ?? { x: 0, y: 0, z: 1 };
  const velocity: Vec3 = u.velocity ?? { x: 0, y: 0, z: 0 };
  const grenades: GrenadeCounts = u.grenades ?? { frag: 2, plasma: 2 };

  return frameBitstreamPacket(MSG_UNIT_CREATE, 0, (w) => {
    w.writeUint32(u.definitionIndex ?? DEFAULT_CYBORG_BIPED_DEF_ID);
    w.writeBits(u.objectIndex & 0x1ff, 9);
    w.writeUint16(u.field2 ?? 0);
    w.writeBits(u.playerIndex & 0x1f, 5);
    w.writeBits((u.parentObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    writeNormal8(w, forward);
    writeNormal8(w, up);
    writeObjectChangeColors(w, u.changeColors ?? DEFAULT_CHANGE_COLORS);
    w.writeBoolean(u.flag8 ?? false);
    w.writeBits((u.field9 ?? 0) & 0x3f, 6);
    w.writeUint8(u.field10 ?? 0);
    writePoint3d(w, u.position);
    writeTranslationalVelocity(w, velocity);
    writeGrenadeCounts(w, grenades);
    w.writeBits((u.healthQuantized ?? 0x7) & 0x7, 3);
    w.writeBits((u.shieldQuantized ?? 0x15) & 0x3f, 6);
    w.writeBoolean(u.flag16 ?? false);
  });
}

/** Decodes `0x1d` (Unit / Biped Create, `header_flag = 0`). */
export function decodeUnitCreate1d(buf: Uint8Array): Required<UnitCreate1d> | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_UNIT_CREATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const definitionIndex = r.readUint32();
  const objectIndex = r.readBits(9);
  const field2 = r.readUint16();
  const playerIndex = r.readBits(5);
  const parentObjectIndex = r.readBits(9);
  const facing = readNormal8(r);
  const up = readNormal8(r);
  const changeColors = readObjectChangeColors(r);
  const flag8 = r.readBoolean();
  const field9 = r.readBits(6);
  const field10 = r.readUint8();
  const position = readPoint3d(r);
  const velocity = readTranslationalVelocity(r);
  const grenades = readGrenadeCounts(r);
  const healthQuantized = r.readBits(3);
  const shieldQuantized = r.readBits(6);
  const flag16 = r.readBoolean();
  return {
    definitionIndex,
    objectIndex,
    field2,
    playerIndex,
    parentObjectIndex,
    facing,
    up,
    changeColors,
    flag8,
    field9,
    field10,
    position,
    velocity,
    grenades,
    healthQuantized,
    shieldQuantized,
    flag16,
  };
}

export interface PlayerPingReply34 {
  /** 0-based `g_players_table` slot index (`player+0x67`, 8b `integer_small`). */
  playerSlotIndex: number;
}

/**
 * `0x34` (Player Ping Reply, Client -> Server, unreliable, 8b body / 27b = 4B framed, `hf=0`):
 * `[player_slot_index (integer_small, 8b)]`.
 * Verified against `haloce.exe:0x00633480` / `0x004deef0` and `haloceded.exe:0x005a8e18` / `0x004cca60`.
 */
export function encodePlayerPingReply34(playerSlotIndex: number): Buffer {
  return frameBitstreamPacket(MSG_PLAYER_PING_REPLY, 0, (w) => {
    w.writeUint8(playerSlotIndex & 0xff);
  });
}

/** Decodes `0x34` body from an already-parsed bitstream header reader (`hf == 0`). */
export function decodePlayerPingReply34FromReader(r: BitReader): PlayerPingReply34 {
  return {
    playerSlotIndex: r.readUint8(),
  };
}

/** Decodes a framed `0x34` (Player Ping Reply) packet. Rejects `hf != 0` per `haloceded.exe:0x004cca60`. */
export function decodePlayerPingReply34(buf: Uint8Array): PlayerPingReply34 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PLAYER_PING_REPLY || hdr.headerFlag !== 0) {
    return null;
  }
  return decodePlayerPingReply34FromReader(hdr.reader);
}

export interface PlayerPingEntry35 {
  /** 0-based `g_players_table` slot index (`player+0x67`, 8b `integer_small`). */
  playerSlotIndex: number;
  /** Player RTT in ms (`player+0xdc`, 32b `integer_large`). */
  pingMs: number;
}

/**
 * `0x35` (Batch Player Ping Update, Server -> Client, unreliable, `max_count = 16`, `hf=0`):
 * `[count - 1 (4b)] + N × [player_slot_index (8b), ping_ms (32b)]` (`23 + 40×N` bits framed).
 * Verified against `haloce.exe:0x00634b10` / `0x004deef0` / `0x004682b0` and
 * `haloceded.exe:0x005aa4a8` / `0x004c9710` / `0x004c97d0`.
 */
export function encodePlayerPingBatch35(entries: readonly PlayerPingEntry35[]): Buffer {
  if (entries.length < 1 || entries.length > 16) {
    throw new RangeError(
      `encodePlayerPingBatch35 requires 1..16 entries, got ${entries.length}`,
    );
  }
  return frameBitstreamPacket(MSG_PLAYER_PING_BATCH, 0, (w) => {
    w.writeBits((entries.length - 1) & 0x0f, 4);
    for (const entry of entries) {
      const clampedPing = clampRttSampleMs(entry.pingMs);
      w.writeUint8(entry.playerSlotIndex & 0xff);
      w.writeUint32(clampedPing >>> 0);
    }
  });
}

/** Decodes a framed `0x35` (Batch Player Ping Update) packet. */
export function decodePlayerPingBatch35(buf: Uint8Array): PlayerPingEntry35[] | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PLAYER_PING_BATCH || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const count = r.readBits(4) + 1;
  const out: PlayerPingEntry35[] = [];
  for (let i = 0; i < count; i++) {
    const playerSlotIndex = r.readUint8();
    const pingMs = r.readUint32();
    out.push({ playerSlotIndex, pingMs });
  }
  return out;
}

export interface PeerRttState {
  /** EWMA-smoothed RTT in floating-point ms. */
  smoothedMs: number;
  /** Clamped integer ping in ms transmitted in `0x35` (`player+0xdc`). */
  pingMs: number;
  /** Number of `0x34` RTT samples recorded for this peer. */
  sampleCount: number;
}

export function createPeerRttState(): PeerRttState {
  return {
    smoothedMs: 0,
    pingMs: 0,
    sampleCount: 0,
  };
}

/** Clamps a raw RTT measurement (in ms) into `[PING_MIN_MS, PING_MAX_MS]`. */
export function clampRttSampleMs(rawMs: number): number {
  if (!Number.isFinite(rawMs)) {
    return PING_MIN_MS;
  }
  if (rawMs <= PING_MIN_MS) {
    return PING_MIN_MS;
  }
  if (rawMs >= PING_MAX_MS) {
    return PING_MAX_MS;
  }
  return Math.round(rawMs);
}

/**
 * Updates per-peer smoothed RTT from a `0x35` -> `0x34` round-trip sample.
 * Initializes directly on the first sample (so WAN clients show real RTT immediately)
 * and applies EWMA smoothing (`alpha = 0.5` default) on subsequent samples.
 */
export function recordPeerRttSample(
  state: PeerRttState,
  rawMs: number,
  alpha = PING_EWMA_ALPHA,
): number {
  const clamped = Number.isFinite(rawMs)
    ? Math.max(PING_MIN_MS, Math.min(PING_MAX_MS, rawMs))
    : PING_MIN_MS;
  if (state.sampleCount === 0) {
    state.smoothedMs = clamped;
  } else {
    state.smoothedMs = state.smoothedMs * (1 - alpha) + clamped * alpha;
  }
  state.sampleCount += 1;
  state.pingMs = clampRttSampleMs(state.smoothedMs);
  return state.pingMs;
}

/** `0x36` (MOTD): `[motd_text (8b len + ASCII, max 255B)]`. */
export function encodeMotd36(text: string): Buffer {
  return frameBitstreamPacket(MSG_MOTD, 0, (w) => {
    w.writeAsciiPrefixed(text, 8, 255);
  });
}

// ---------------------------------------------------------------------------
// Channel 2 State Serializers
// ---------------------------------------------------------------------------

export interface RemotePlayerActionUpdate26Body {
  playerIndex?: number; // H_ACT player_index (5b, 1..16; 0 = NONE)
  updateTickCount?: number; // 5b (naturally lands at bits 35..39, byte[4] >> 3)
  controlFlags?: number; // 10b
  aimNormal?: Vec3; // fixed_width_normal_8bit (40b PC mode)
  digitalThrottle?: DigitalThrottle; // 4b
  flag1?: number; // 1b
  weaponIndex?: number; // 3b
  grenadeIndex?: number; // 2b
}

/**
 * `0x26` (Remote Player Action Update, descriptor `0x005aabe8`, `max_count = 16`).
 * After 12b outer prefix + 7b base header:
 * - `element_count - 1` (4b: `0` for `N = 1` element)
 * - `H_ACT` (12b): `player_index` (5b) + `update_id` (6b) + `baseline_id` (1b)
 * - 7 body fields (65b PC LAN mode): `update_tick_count` (5b, naturally at bits 35..39 = `byte[4] >> 3`),
 *   `control_flags` (10b), `aim_normal` (40b), `digital_throttle` (4b), `fixed_width_1bit` (1b),
 *   `weapon_index` (3b), `grenade_index` (2b).
 * Total for `N = 1`, `hf = 0`: `12 + 7 + 4 + 12 + 65 = 100` bits (`13` bytes).
 */
export function encodeRemotePlayerActionUpdate26(
  updateId: number,
  baselineId = 0,
  elementCountMinusOne = 0,
  body: RemotePlayerActionUpdate26Body = {},
): Buffer {
  return frameBitstreamPacket(MSG_REMOTE_PLAYER_ACTION_UPDATE, 0, (w) => {
    w.writeBits(elementCountMinusOne & 0xf, 4);
    // H_ACT header table (12 bits)
    w.writeBits((body.playerIndex ?? 0) & 0x1f, 5);
    w.writeBits(updateId & 0x3f, 6);
    w.writeBits(baselineId & 0x1, 1);
    // 7 body fields (65 bits PC LAN)
    w.writeBits((body.updateTickCount ?? 0) & 0x1f, 5);
    writeControlFlags(w, body.controlFlags ?? 0);
    writeNormal8(w, body.aimNormal ?? { x: 1, y: 0, z: 0 });
    if (body.digitalThrottle) {
      writeDigitalThrottle(w, body.digitalThrottle);
    } else {
      w.writeBits(0, 4);
    }
    w.writeBit((body.flag1 ?? 0) & 1);
    w.writeBits((body.weaponIndex ?? 0) & 0x7, 3);
    w.writeBits((body.grenadeIndex ?? 0) & 0x3, 2);
  });
}

export interface DecodedRemotePlayerActionUpdate26 {
  elementCount: number; // 1..16 (wire elementCountMinusOne + 1)
  playerIndex: number; // 5b (1..16)
  updateId: number; // 6b
  baselineId: number; // 1b
  updateTickCount: number; // 5b
  controlFlags: number; // 10b
  aimNormal: Vec3;
  digitalThrottle: DigitalThrottle;
  flag1: number; // 1b
  weaponIndex: number; // 3b
  grenadeIndex: number; // 2b
}

/** Decodes `0x26` (Remote Player Action Update, `hf = 0`, single element). */
export function decodeRemotePlayerActionUpdate26(
  buf: Uint8Array,
): DecodedRemotePlayerActionUpdate26 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_REMOTE_PLAYER_ACTION_UPDATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const elementCount = r.readBits(4) + 1;
  const playerIndex = r.readBits(5);
  const updateId = r.readBits(6);
  const baselineId = r.readBits(1);
  const updateTickCount = r.readBits(5);
  const controlFlags = readControlFlags(r);
  const aimNormal = readNormal8(r);
  const digitalThrottle = readDigitalThrottle(r);
  const flag1 = r.readBit();
  const weaponIndex = r.readBits(3);
  const grenadeIndex = r.readBits(2);
  return {
    elementCount,
    playerIndex,
    updateId,
    baselineId,
    updateTickCount,
    controlFlags,
    aimNormal,
    digitalThrottle,
    flag1,
    weaponIndex,
    grenadeIndex,
  };
}

export interface LocalPlayerPos23 {
  localSeq: number; // 5b
  updateId: number; // 6b
  position: Vec3; // point3d (96b)
}

/** `0x23` (Local Player Position): `[local_seq (5b), update_id (6b), point3d (96b)]`. */
export function encodeLocalPlayerPos23(
  localSeq: number,
  updateId: number,
  position: Vec3,
): Buffer {
  return frameBitstreamPacket(MSG_LOCAL_PLAYER_POS, 0, (w) => {
    w.writeBits(localSeq & 0x1f, 5);
    w.writeBits(updateId & 0x3f, 6);
    writePoint3d(w, position);
  });
}

/** Decodes `0x23` (Local Player Position, `hf = 0`). */
export function decodeLocalPlayerPos23(buf: Uint8Array): LocalPlayerPos23 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_LOCAL_PLAYER_POS || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    localSeq: r.readBits(5),
    updateId: r.readBits(6),
    position: readPoint3d(r),
  };
}

export interface RemotePlayerState29 {
  playerIndex: number; // H_RP (5b)
  updateId: number; // H_RP (6b)
  baselineId: number; // H_RP (1b)
  remoteSeq: number; // H_RP (3b)
  updateTickCount: number; // 5b
  controlFlags: number; // 10b
  aimNormal: Vec3; // fixed_width_normal_8bit (40b PC)
  digitalThrottle: DigitalThrottle; // 4b
  fixed1Bit?: number; // 1b
  weaponIndex: number; // 3b
  grenadeIndex: number; // 2b
  position: Vec3; // locality_reference_position (93b abs PC)
}

/** `0x29` (Remote Player State Update, `H_RP` 15b + 8 body fields = 192b / 24B PC LAN). */
export function encodeRemotePlayerState29(s: RemotePlayerState29): Buffer {
  return frameBitstreamPacket(MSG_REMOTE_PLAYER_STATE, 0, (w) => {
    // H_RP header table (15 bits)
    w.writeBits(s.playerIndex & 0x1f, 5);
    w.writeBits(s.updateId & 0x3f, 6);
    w.writeBits(s.baselineId & 0x1, 1);
    w.writeBits(s.remoteSeq & 0x7, 3);
    // Body fields
    w.writeBits(s.updateTickCount & 0x1f, 5);
    writeControlFlags(w, s.controlFlags);
    writeNormal8(w, s.aimNormal);
    writeDigitalThrottle(w, s.digitalThrottle);
    w.writeBit((s.fixed1Bit ?? 0) & 1);
    w.writeBits(s.weaponIndex & 0x7, 3);
    w.writeBits(s.grenadeIndex & 0x3, 2);
    writeLocalityPosition(w, s.position, null);
  });
}

/** Decodes `0x29` (Remote Player State Update, `hf = 0`). */
export function decodeRemotePlayerState29(buf: Uint8Array): RemotePlayerState29 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_REMOTE_PLAYER_STATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    playerIndex: r.readBits(5),
    updateId: r.readBits(6),
    baselineId: r.readBits(1),
    remoteSeq: r.readBits(3),
    updateTickCount: r.readBits(5),
    controlFlags: readControlFlags(r),
    aimNormal: readNormal8(r),
    digitalThrottle: readDigitalThrottle(r),
    fixed1Bit: r.readBit(),
    weaponIndex: r.readBits(3),
    grenadeIndex: r.readBits(2),
    position: readLocalityPosition(r, null),
  };
}

// ---------------------------------------------------------------------------
// Incoming Decoders
// ---------------------------------------------------------------------------

export interface DecodedClientInput0d {
  updateId: number;
  updateTickCount?: number;
  controlFlags?: number;
  yaw?: number;
  pitch?: number;
  digitalThrottle?: DigitalThrottle;
  fixed1Bit?: number;
  weaponIndex?: number;
  grenadeIndex?: number;
  field8?: number;
}

/**
 * Decodes `0x0d` (Client Input Update, `H_0D` 6b `update_id`).
 * Supports both `header_flag = 0` (full) and `header_flag = 1` (9-bit presence bitmask).
 */
export function decodeClientInput0d(buf: Uint8Array): DecodedClientInput0d | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_CLIENT_INPUT) {
    return null;
  }
  return decodeClientInput0dFromReader(hdr.headerFlag, hdr.reader);
}

export function decodeClientInput0dFromReader(
  headerFlag: number,
  r: BitReader,
): DecodedClientInput0d {
  // Optional 9-bit presence bitmask when header_flag == 1
  const mask = headerFlag === 1 ? r.readBits(9) : 0x1ff;

  // H_0D header table: update_id (6b)
  const updateId = r.readBits(6);

  const out: DecodedClientInput0d = { updateId };
  if (mask & (1 << 0)) out.updateTickCount = r.readBits(5);
  if (mask & (1 << 1)) out.controlFlags = readControlFlags(r);
  if (mask & (1 << 2)) out.yaw = r.readFloat32();
  if (mask & (1 << 3)) out.pitch = r.readFloat32();
  if (mask & (1 << 4)) out.digitalThrottle = readDigitalThrottle(r);
  if (mask & (1 << 5)) out.fixed1Bit = r.readBit();
  if (mask & (1 << 6)) out.weaponIndex = r.readBits(3);
  if (mask & (1 << 7)) out.grenadeIndex = r.readBits(2);
  if (mask & (1 << 8)) out.field8 = r.readUint16();
  return out;
}

export interface DecodedChat0f {
  channel: number;
  senderPlayerIndex: number;
  message: string;
}

/**
 * Decodes incoming `0x0f` (Client Chat) message.
 */
export function decodeChat0f(buf: Uint8Array): DecodedChat0f | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_HUD_CHAT || hdr.headerFlag !== 0) {
    return null;
  }
  return decodeChat0fFromReader(hdr.reader);
}

export function decodeChat0fFromReader(r: BitReader): DecodedChat0f {
  const channel = r.readUint8();
  const senderPlayerIndex = r.readUint8();
  const message = r.readUtf16LePrefixed(8);
  return { channel, senderPlayerIndex, message };
}

export interface DecodedDamageEvent0b {
  damageEffectTag: number;
  causerObjectIndex: number;
  damageDataFlags: number;
  damageDirection: Vec3;
  damageScale: number;
  damageAmount: number;
}

/** Decodes `0x0b` (Local Player Damage Feedback / HUD Indicator, 209 bits). */
export function decodeDamageEvent0b(buf: Uint8Array): DecodedDamageEvent0b | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_DAMAGE_EVENT || hdr.headerFlag !== 0) {
    return null;
  }
  return decodeDamageEvent0bFromReader(hdr.reader);
}

export function decodeDamageEvent0bFromReader(r: BitReader): DecodedDamageEvent0b {
  const damageEffectTag = r.readUint32();
  const causerObjectIndex = r.readBits(9);
  const damageDataFlags = r.readUint8();
  const damageDirection: Vec3 = {
    x: r.readFloat32(),
    y: r.readFloat32(),
    z: r.readFloat32(),
  };
  const damageScale = r.readFloat32();
  const damageAmount = r.readFloat32();
  return {
    damageEffectTag,
    causerObjectIndex,
    damageDataFlags,
    damageDirection,
    damageScale,
    damageAmount,
  };
}

export interface DecodedUnitStateUpdate0c {
  unitObjectIndex: number;
  playDeathAnimation: boolean;
  isDead: boolean;
  isFeigningDeath: boolean;
  dropWeaponImmediately: boolean;
  hardPingAllowed: boolean;
  isViolent: boolean;
  ignoreFacingVector: boolean;
  damageRegionIndex: number;
  damageYawAngle: number;
  damageDirection2d: Vec2;
  respawnTimerTicks: number;
}

/** Decodes `0x0c` (Unit Kill / Death Event, 160 bits). */
export function decodeUnitStateUpdate0c(buf: Uint8Array): DecodedUnitStateUpdate0c | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_UNIT_STATE_UPDATE || hdr.headerFlag !== 0) {
    return null;
  }
  return decodeUnitStateUpdate0cFromReader(hdr.reader);
}

export function decodeUnitStateUpdate0cFromReader(r: BitReader): DecodedUnitStateUpdate0c {
  const unitObjectIndex = r.readBits(9);
  const playDeathAnimation = r.readBoolean();
  const isDead = r.readBoolean();
  const isFeigningDeath = r.readBoolean();
  const dropWeaponImmediately = r.readBoolean();
  const hardPingAllowed = r.readBoolean();
  const isViolent = r.readBoolean();
  const ignoreFacingVector = r.readBoolean();
  const damageRegionIndex = r.readUint16();
  const damageYawAngle = r.readFloat32();
  const damageDirection2d: Vec2 = {
    x: r.readFloat32(),
    y: r.readFloat32(),
  };
  const respawnTimerTicks = r.readUint32();
  return {
    unitObjectIndex,
    playDeathAnimation,
    isDead,
    isFeigningDeath,
    dropWeaponImmediately,
    hardPingAllowed,
    isViolent,
    ignoreFacingVector,
    damageRegionIndex,
    damageYawAngle,
    damageDirection2d,
    respawnTimerTicks,
  };
}

export interface DecodedHudGameEvent18 {
  playerIndex: number;
  eventId: number;
  targetHandle: number;
}

/** Decodes `0x18` (Multiplayer Kill / Death / Betrayal / HUD Event, 69 bits). */
export function decodeHudGameEvent18(buf: Uint8Array): DecodedHudGameEvent18 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_HUD_GAME_EVENT || hdr.headerFlag !== 0) {
    return null;
  }
  return decodeHudGameEvent18FromReader(hdr.reader);
}

export function decodeHudGameEvent18FromReader(r: BitReader): DecodedHudGameEvent18 {
  const playerIndex = r.readBits(5);
  const eventId = r.readUint32();
  const targetHandle = r.readUint32();
  return { playerIndex, eventId, targetHandle };
}

// ---------------------------------------------------------------------------
// Combat Network Codecs: 0x01, 0x03, 0x0a, 0x1b, 0x1f, 0x20
// ---------------------------------------------------------------------------

export interface ObjectProjectileUpdate01 {
  // H_OBJ header (26b)
  objectIndex: number; // 9b (+0x00)
  baselineId?: number; // 8b (+0x04, matches 0x1e baseline_id -> proj+0x27a)
  sequenceNumber?: number; // 8b (+0x05, wraps 0..254 skipping 0xff -> proj+0x27b)
  updateBaseline?: boolean; // 1b (+0x06, true when hf==0)
  // Body (2 fields, hf=0 full sync)
  position: Vec3; // locality_reference_position (93b abs LAN)
  velocity?: Vec3; // translational_velocity (1b zero / 94b LAN)
}

/**
 * `0x01` (Headered Projectile / Object Position & Velocity Update, `hf=0` full sync):
 * `H_OBJ` (26b) + `[locality_reference_position, translational_velocity]`.
 * Verified against `HALO_CE_NETWORK_SPEC.md` §5.3 (`haloce.exe:0x006316d8`, `0x004c4430`).
 */
export function encodeObjectProjectileUpdate01(u: ObjectProjectileUpdate01): Buffer {
  return frameBitstreamPacket(MSG_OBJECT_PROJECTILE_UPDATE, 0, (w) => {
    w.writeBits(u.objectIndex & 0x1ff, 9);
    w.writeUint8((u.baselineId ?? 0) & 0xff);
    w.writeUint8((u.sequenceNumber ?? 0) & 0xff);
    w.writeBoolean(u.updateBaseline ?? true);
    writeLocalityPosition(w, u.position, null);
    writeTranslationalVelocity(w, u.velocity ?? { x: 0, y: 0, z: 0 });
  });
}

/** Decodes `0x01` (Headered Projectile / Object Position & Velocity Update). */
export function decodeObjectProjectileUpdate01(
  buf: Uint8Array,
): ObjectProjectileUpdate01 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_OBJECT_PROJECTILE_UPDATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    baselineId: r.readUint8(),
    sequenceNumber: r.readUint8(),
    updateBaseline: r.readBoolean(),
    position: readLocalityPosition(r, null),
    velocity: readTranslationalVelocity(r),
  };
}

export interface ObjectWeaponUpdate03 {
  // H_OBJ header (26b)
  objectIndex: number; // 9b
  headerField1?: number; // 8b
  headerField2?: number; // 8b
  headerFlag?: boolean; // 1b
  // Body (5 fields)
  position: Vec3; // point3d (96b)
  velocity?: Vec3; // translational_velocity (1b/49b)
  field2?: number; // 16b
  field3?: number; // 16b
  field4?: number; // 6b
}

/**
 * `0x03` (Headered Weapon / Item Update, `hf=0` full sync): `H_OBJ` (26b) + 5 body fields.
 * `[object_index (9b), baseline_id (u8), sequence_number (u8), update_baseline (bool)]`
 * `+ [point3d, translational_velocity, primary_rounds_unloaded (u16), secondary_rounds_unloaded (u16), age (fixed_width_6bits)]`.
 * Always uses `hf=0` so `haloce.exe` (`FUN_004c9430` @ `0x004c9586`) applies `age` (`weap+0x240`),
 * which is ignored on `hf=1` delta `0x03` packets (§5.3).
 */
export function encodeObjectWeaponUpdate03(u: ObjectWeaponUpdate03): Buffer {
  return frameBitstreamPacket(MSG_OBJECT_WEAPON_UPDATE, 0, (w) => {
    w.writeBits(u.objectIndex & 0x1ff, 9);
    w.writeUint8((u.headerField1 ?? 0) & 0xff);
    w.writeUint8((u.headerField2 ?? 0) & 0xff);
    w.writeBoolean(u.headerFlag ?? false);
    writePoint3d(w, u.position);
    writeTranslationalVelocity(w, u.velocity ?? { x: 0, y: 0, z: 0 });
    w.writeUint16((u.field2 ?? 0) & 0xffff);
    w.writeUint16((u.field3 ?? 0) & 0xffff);
    w.writeBits((u.field4 ?? 0) & 0x3f, 6);
  });
}

/**
 * `0x03` for a weapon carried/attached to a biped or vehicle (`weap+0x11c != -1`).
 * Per HALO_CE_NETWORK_SPEC.md §5.3, `haloce.exe` (`FUN_004c9430` -> `FUN_004f8bd0`)
 * treats `position` as parent-node-local hand space; sending world coordinates
 * displaces the weapon's node matrices and silences firing/reload sounds.
 */
export function encodeCarriedWeaponUpdate03(
  u: Omit<ObjectWeaponUpdate03, "position" | "velocity">,
): Buffer {
  return encodeObjectWeaponUpdate03({
    ...u,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
  });
}

export function decodeObjectWeaponUpdate03(buf: Uint8Array): ObjectWeaponUpdate03 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_OBJECT_WEAPON_UPDATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    headerField1: r.readUint8(),
    headerField2: r.readUint8(),
    headerFlag: r.readBoolean(),
    position: readPoint3d(r),
    velocity: readTranslationalVelocity(r),
    field2: r.readUint16(),
    field3: r.readUint16(),
    field4: r.readBits(6),
  };
}

export interface PlayerActionEvent0a {
  playerIndex: number; // 5b
  subParam?: number; // 32b
  targetObjectIndex?: number; // 9b
  actionType: number; // 16b (5=use, 6=swap, 7=pickup, 8/9=enter vehicle, 11=flip)
  seatOrParam?: number; // 16b
  secondaryObjectIndex?: number; // 9b
}

/**
 * `0x0a` (Player / Unit Action Event, 87 bits):
 * `[player_index (5b), integer_large (32b), object_index (9b), integer_medium (16b), integer_medium (16b), object_index (9b)]`.
 */
export function encodePlayerActionEvent0a(e: PlayerActionEvent0a): Buffer {
  return frameBitstreamPacket(MSG_PLAYER_ACTION_EVENT, 0, (w) => {
    w.writeBits(e.playerIndex & 0x1f, 5);
    w.writeUint32((e.subParam ?? 0) >>> 0);
    w.writeBits((e.targetObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    w.writeUint16((e.actionType ?? 0) & 0xffff);
    w.writeUint16((e.seatOrParam ?? 0) & 0xffff);
    w.writeBits((e.secondaryObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
  });
}

export function decodePlayerActionEvent0a(buf: Uint8Array): PlayerActionEvent0a | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PLAYER_ACTION_EVENT || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    playerIndex: r.readBits(5),
    subParam: r.readUint32(),
    targetObjectIndex: r.readBits(9),
    actionType: r.readUint16(),
    seatOrParam: r.readUint16(),
    secondaryObjectIndex: r.readBits(9),
  };
}

export interface UnitDropWeapon1b {
  unitObjectIndex: number; // 9b (+0x00: unit object_index)
  weaponObjectIndex: number; // 9b (+0x04: weapon object_index)
  forceDrop?: boolean; // 1b (+0x08: force_drop even if no other weapon slot exists)
  /** @deprecated Alias for `forceDrop`. */
  flag?: boolean;
}

/** @deprecated Renamed to `UnitDropWeapon1b` per §5.3. */
export type UnitActiveWeapon1b = UnitDropWeapon1b;

/**
 * `0x1b` (Unit Drop Weapon, 19b body / 38b = 5B framed, `hf=0` only):
 * `[object_index (unit, 9b), object_index (weapon, 9b), boolean (force_drop, 1b)]`.
 * Verified against `haloce.exe` `FUN_005714b0` -> `FUN_005715c0(unit, force_drop)` (§5.3):
 * drops the weapon into the world. Must ONLY be sent when actually dropping a weapon
 * (never on player spawn or passive weapon switch).
 */
export function encodeUnitDropWeapon1b(u: UnitDropWeapon1b): Buffer {
  return frameBitstreamPacket(MSG_UNIT_DROP_WEAPON, 0, (w) => {
    w.writeBits(u.unitObjectIndex & 0x1ff, 9);
    w.writeBits(u.weaponObjectIndex & 0x1ff, 9);
    w.writeBoolean(u.forceDrop ?? u.flag ?? false);
  });
}

export function decodeUnitDropWeapon1b(buf: Uint8Array): UnitDropWeapon1b | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_UNIT_DROP_WEAPON || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const unitObjectIndex = r.readBits(9);
  const weaponObjectIndex = r.readBits(9);
  const forceDrop = r.readBoolean();
  return {
    unitObjectIndex,
    weaponObjectIndex,
    forceDrop,
    flag: forceDrop,
  };
}

/** @deprecated Renamed to `encodeUnitDropWeapon1b` per §5.3. */
export const encodeUnitActiveWeapon1b = encodeUnitDropWeapon1b;
/** @deprecated Renamed to `decodeUnitDropWeapon1b` per §5.3. */
export const decodeUnitActiveWeapon1b = decodeUnitDropWeapon1b;

export interface ItemCreate1f {
  definitionIndex: number; // 32b
  objectIndex: number; // 9b
  field2?: number; // 16b
  playerIndex: number; // 5b
  parentObjectIndex?: number; // 9b
  field5?: number; // 32b
  facing?: Vec3; // fixed_width_normal_8bit (40b PC)
  up?: Vec3; // fixed_width_normal_8bit (40b PC)
  field8?: number; // 8b
  position: Vec3; // point3d (96b)
  velocity?: Vec3; // translational_velocity (1b/49b)
  angularVelocity?: Vec3; // angular_velocity (48b)
}

/**
 * `0x1f` (Item / Equipment Create, 12 fields):
 * `[definition_index, object_index, u16, player_index, object_index, u32, normal8 × 2, u8, point3d, translational_velocity, angular_velocity]`.
 */
export function encodeItemCreate1f(it: ItemCreate1f): Buffer {
  const forward: Vec3 = it.facing ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = it.up ?? { x: 0, y: 0, z: 1 };
  return frameBitstreamPacket(MSG_ITEM_CREATE, 0, (w) => {
    w.writeUint32(it.definitionIndex >>> 0);
    w.writeBits(it.objectIndex & 0x1ff, 9);
    w.writeUint16((it.field2 ?? 0) & 0xffff);
    w.writeBits(it.playerIndex & 0x1f, 5);
    w.writeBits((it.parentObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    w.writeUint32((it.field5 ?? 0) >>> 0);
    writeNormal8(w, forward);
    writeNormal8(w, up);
    w.writeUint8((it.field8 ?? 0) & 0xff);
    writePoint3d(w, it.position);
    writeTranslationalVelocity(w, it.velocity ?? { x: 0, y: 0, z: 0 });
    writeAngularVelocity(w, it.angularVelocity ?? { x: 0, y: 0, z: 0 });
  });
}

export function decodeItemCreate1f(buf: Uint8Array): ItemCreate1f | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_ITEM_CREATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    definitionIndex: r.readUint32(),
    objectIndex: r.readBits(9),
    field2: r.readUint16(),
    playerIndex: r.readBits(5),
    parentObjectIndex: r.readBits(9),
    field5: r.readUint32(),
    facing: readNormal8(r),
    up: readNormal8(r),
    field8: r.readUint8(),
    position: readPoint3d(r),
    velocity: readTranslationalVelocity(r),
    angularVelocity: readAngularVelocity(r),
  };
}

export interface WeaponCreate20 {
  definitionIndex: number; // 32b
  objectIndex: number; // 9b
  field2?: number; // 16b
  playerIndex: number; // 5b
  parentObjectIndex?: number; // 9b
  field5?: number; // 32b
  facing?: Vec3; // fixed_width_normal_8bit (40b PC)
  up?: Vec3; // fixed_width_normal_8bit (40b PC)
  field8?: number; // 8b
  position: Vec3; // point3d (96b)
  velocity?: Vec3; // translational_velocity (1b/49b)
  roundsReserve?: number; // 16b -> weap+0x2b6 (primary magazines[0].rounds_unloaded / spare)
  secondaryRoundsReserve?: number; // 16b -> weap+0x2c2 (secondary magazines[1].rounds_unloaded)
  field13?: number; // 6b -> weap+0x240 (age / battery)
  roundsLoaded?: number; // 16b -> weap+0x2b8 (primary magazines[0].rounds_loaded / magazine)
  secondaryRoundsLoaded?: number; // 16b -> weap+0x2c4 (secondary magazines[1].rounds_loaded)
}

/**
 * `0x20` (Weapon Create, 16 fields):
 * `[definition_index, object_index, u16, player_index, object_index, u32, normal8 × 2, u8, point3d, translational_velocity, rounds_unloaded (u16 -> +0x2b6), secondary_unloaded (u16 -> +0x2c2), age (6b -> +0x240), rounds_loaded (u16 -> +0x2b8), secondary_loaded (u16 -> +0x2c4)]`.
 * Verified against `haloce.exe` `FUN_004c8fd0`.
 */
export function encodeWeaponCreate20(wp: WeaponCreate20): Buffer {
  const forward: Vec3 = wp.facing ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = wp.up ?? { x: 0, y: 0, z: 1 };
  return frameBitstreamPacket(MSG_WEAPON_CREATE, 0, (w) => {
    w.writeUint32(wp.definitionIndex >>> 0);
    w.writeBits(wp.objectIndex & 0x1ff, 9);
    w.writeUint16((wp.field2 ?? 0) & 0xffff);
    w.writeBits(wp.playerIndex & 0x1f, 5);
    w.writeBits((wp.parentObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    w.writeUint32((wp.field5 ?? 0) >>> 0);
    writeNormal8(w, forward);
    writeNormal8(w, up);
    w.writeUint8((wp.field8 ?? 0) & 0xff);
    writePoint3d(w, wp.position);
    writeTranslationalVelocity(w, wp.velocity ?? { x: 0, y: 0, z: 0 });
    w.writeUint16((wp.roundsReserve ?? 0) & 0xffff);
    w.writeUint16((wp.secondaryRoundsReserve ?? 0) & 0xffff);
    w.writeBits((wp.field13 ?? 0) & 0x3f, 6);
    w.writeUint16((wp.roundsLoaded ?? 0) & 0xffff);
    w.writeUint16((wp.secondaryRoundsLoaded ?? 0) & 0xffff);
  });
}

export function decodeWeaponCreate20(buf: Uint8Array): WeaponCreate20 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_WEAPON_CREATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    definitionIndex: r.readUint32(),
    objectIndex: r.readBits(9),
    field2: r.readUint16(),
    playerIndex: r.readBits(5),
    parentObjectIndex: r.readBits(9),
    field5: r.readUint32(),
    facing: readNormal8(r),
    up: readNormal8(r),
    field8: r.readUint8(),
    position: readPoint3d(r),
    velocity: readTranslationalVelocity(r),
    roundsReserve: r.readUint16(),
    secondaryRoundsReserve: r.readUint16(),
    field13: r.readBits(6),
    roundsLoaded: r.readUint16(),
    secondaryRoundsLoaded: r.readUint16(),
  };
}

export interface WeaponReload2b {
  objectIndex: number; // 9b (weapon object index)
  magazineIndex?: number; // 16b (0 = primary magazine, 1 = secondary)
  roundsReserve: number; // 16b (weap+0x2b6 rounds_unloaded)
  /** Alias for `roundsReserve` (`rounds_unloaded`). */
  roundsUnloaded?: number;
  roundsLoaded: number; // 16b (weap+0x2b8 rounds_loaded)
}

/**
 * `0x2b` (Weapon Reload Start, 57b body / 76b = 10B framed, `hf=0` mandatory):
 * `[object_index (9b), magazine_index (16b), rounds_unloaded (16b), rounds_loaded (16b)]`.
 * Verified against `haloce.exe` descriptor `0x00631818`, sender `FUN_004c6830`,
 * and handler `FUN_004c68f0` (sets `weap+0x2d4`, `weap+0x2d8`, and `weap+0x22c |= 8`).
 */
export function encodeWeaponReload2b(e: WeaponReload2b): Buffer {
  const unloaded = e.roundsUnloaded ?? e.roundsReserve ?? 0;
  return frameBitstreamPacket(MSG_WEAPON_RELOAD_START, 0, (w) => {
    w.writeBits(e.objectIndex & 0x1ff, 9);
    w.writeUint16((e.magazineIndex ?? 0) & 0xffff);
    w.writeUint16(unloaded & 0xffff);
    w.writeUint16((e.roundsLoaded ?? 0) & 0xffff);
  });
}

export function decodeWeaponReload2b(buf: Uint8Array): WeaponReload2b | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_WEAPON_RELOAD_START || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    magazineIndex: r.readUint16(),
    roundsReserve: r.readUint16(),
    roundsLoaded: r.readUint16(),
  };
}

export interface WeaponReloadScavenge2c {
  objectIndex: number; // 9b (weapon object index)
  magazineIndex?: number; // 16b (0 = primary magazine)
  roundsAdded: number; // 16b (added to weap+0x2b6 + mag*0x0c)
}

/**
 * `0x2c` (Weapon Mid-Reload Scavenge, 41b body / 60b = 8B framed, `hf=0` mandatory):
 * `[object_index (weapon, 9b), magazine_index (16b), rounds_added (16b)]`.
 * Verified against `haloce.exe` `0x006317b0` / `FUN_004c5960`, `haloceded.exe` `FUN_004af300` (§5.3).
 */
export function encodeWeaponReloadScavenge2c(e: WeaponReloadScavenge2c): Buffer {
  return frameBitstreamPacket(MSG_WEAPON_RELOAD_SCAVENGE, 0, (w) => {
    w.writeBits(e.objectIndex & 0x1ff, 9);
    w.writeUint16((e.magazineIndex ?? 0) & 0xffff);
    w.writeUint16((e.roundsAdded ?? 0) & 0xffff);
  });
}

export function decodeWeaponReloadScavenge2c(buf: Uint8Array): WeaponReloadScavenge2c | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_WEAPON_RELOAD_SCAVENGE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    magazineIndex: r.readUint16(),
    roundsAdded: r.readUint16(),
  };
}

export interface WeaponReloadComplete2d {
  objectIndex: number; // 9b (weapon object index)
  magazineIndex?: number; // 16b (0 = primary magazine)
  roundsUnloaded: number; // 16b (new_rounds_unloaded -> weap+0x2b6 + mag*0x0c)
  roundsLoaded: number; // 16b (new_rounds_loaded -> weap+0x2b8 + mag*0x0c)
}

/**
 * `0x2d` (Weapon Reload Complete, 57b body / 76b = 10B framed, `hf=0` mandatory):
 * `[object_index (weapon, 9b), magazine_index (16b), new_rounds_unloaded (16b), new_rounds_loaded (16b)]`.
 * Verified against `haloce.exe` `0x00631890` / `FUN_004c6c30`, `haloceded.exe` `FUN_004b05a0` (§5.3).
 */
export function encodeWeaponReloadComplete2d(e: WeaponReloadComplete2d): Buffer {
  return frameBitstreamPacket(MSG_WEAPON_RELOAD_COMPLETE, 0, (w) => {
    w.writeBits(e.objectIndex & 0x1ff, 9);
    w.writeUint16((e.magazineIndex ?? 0) & 0xffff);
    w.writeUint16((e.roundsUnloaded ?? 0) & 0xffff);
    w.writeUint16((e.roundsLoaded ?? 0) & 0xffff);
  });
}

export function decodeWeaponReloadComplete2d(buf: Uint8Array): WeaponReloadComplete2d | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_WEAPON_RELOAD_COMPLETE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    magazineIndex: r.readUint16(),
    roundsUnloaded: r.readUint16(),
    roundsLoaded: r.readUint16(),
  };
}

export interface WeaponReloadInterrupt2e {
  objectIndex: number; // 9b (weapon object index)
  magazineIndex?: number; // 16b (0 = primary magazine)
  roundsUnloaded: number; // 16b (rounds_unloaded -> weap+0x2b6 + mag*0x0c)
  roundsLoaded: number; // 16b (rounds_loaded -> weap+0x2b8 + mag*0x0c)
}

/**
 * `0x2e` (Weapon Reload Interrupt / Cancel, 57b body / 76b = 10B framed, `hf=0` mandatory):
 * `[object_index (weapon, 9b), magazine_index (16b), rounds_unloaded (16b), rounds_loaded (16b)]`.
 * Verified against `haloce.exe` `0x00631908` / `FUN_004c7e80`, `haloceded.exe` `FUN_004b17f0` (§5.3).
 */
export function encodeWeaponReloadInterrupt2e(e: WeaponReloadInterrupt2e): Buffer {
  return frameBitstreamPacket(MSG_WEAPON_RELOAD_INTERRUPT, 0, (w) => {
    w.writeBits(e.objectIndex & 0x1ff, 9);
    w.writeUint16((e.magazineIndex ?? 0) & 0xffff);
    w.writeUint16((e.roundsUnloaded ?? 0) & 0xffff);
    w.writeUint16((e.roundsLoaded ?? 0) & 0xffff);
  });
}

export function decodeWeaponReloadInterrupt2e(buf: Uint8Array): WeaponReloadInterrupt2e | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_WEAPON_RELOAD_INTERRUPT || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    magazineIndex: r.readUint16(),
    roundsUnloaded: r.readUint16(),
    roundsLoaded: r.readUint16(),
  };
}

export interface ProjectileDetonate30 {
  objectIndex: number; // 9b (+0x00: projectile network object_index)
  position: Vec3; // point3d (96b, +0x04: 3 × float32 detonation world position)
}

/**
 * `0x30` (Projectile / Grenade Detonate, 105b body / 124b = 16B framed, `hf=0` mandatory):
 * `[object_index (9b), point3d (96b)]`.
 * Verified against `haloce.exe` `0x00631518` / `FUN_004c0f00` -> `FUN_004c3a30`,
 * `haloceded.exe` `0x005a6eb8` / `FUN_004aa850` (§5.3).
 */
export function encodeProjectileDetonate30(d: ProjectileDetonate30): Buffer {
  return frameBitstreamPacket(MSG_PROJECTILE_DETONATE, 0, (w) => {
    w.writeBits(d.objectIndex & 0x1ff, 9);
    writePoint3d(w, d.position);
  });
}

export function decodeProjectileDetonate30(buf: Uint8Array): ProjectileDetonate30 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PROJECTILE_DETONATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    position: readPoint3d(r),
  };
}

// ---------------------------------------------------------------------------
// Vehicle Network Codecs: 0x05, 0x09, 0x1e, 0x24, 0x28, 0x2a
// ---------------------------------------------------------------------------

export interface VehicleUpdate05 {
  // H_VEH header (haloce.exe:0x00636050 / haloceded.exe:0x005aba28, 58b):
  // [seq (+0x05, 8b), baseline_id (+0x04, 8b), object_index (+0x00, 9b), time (+0x08, 32b), update_baseline (+0x06, 1b)]
  /** 8b (`H_VEH+0x05` -> `vehi+0x527`, wraps 0..254 skipping 0xff). Preferred alias for `headerField1`. */
  sequenceNumber?: number;
  /** @deprecated Use `sequenceNumber` (`H_VEH+0x05` -> `vehi+0x527`). */
  headerField1?: number;
  /** 8b (`H_VEH+0x04` -> `vehi+0x526`). Preferred alias for `headerField2`. */
  baselineId?: number;
  /** @deprecated Use `baselineId` (`H_VEH+0x04` -> `vehi+0x526`). */
  headerField2?: number;
  objectIndex: number; // 9b (struct +0x00)
  /** 32b QPC milliseconds (`H_VEH+0x08`, same clock domain as CH0 `0x03` pong `serverTime`). */
  time?: number;
  /** 1b (`H_VEH+0x06`: `true` on `hf=0` full sync so `haloce.exe` updates `vehi+0x526` and baseline `vehi+0x528..0x567`). Defaults to `true`. */
  updateBaseline?: boolean;
  /** @deprecated Use `updateBaseline` (`H_VEH+0x06`). */
  headerFlag?: boolean;
  // Body (6 fields, haloce.exe:0x006360b8 / haloceded.exe:0x005aba90)
  /** 1b (`body+0x00`: `false` clears `vehi+0x10 & 0x20` in `haloce.exe:0x00575f86` to wake a sleeping vehicle). Preferred alias for `flag`. */
  atRest?: boolean;
  /** @deprecated Use `atRest` (`body+0x00`). */
  flag?: boolean;
  position: Vec3; // locality_reference_position (93b abs PC)
  velocity?: Vec3; // translational_velocity (1b zero / 94b PC)
  angularVelocity?: Vec3; // angular_velocity (1b zero / 94b PC)
  forward?: Vec3; // fixed_width_normal_8bit (40b PC)
  up?: Vec3; // fixed_width_normal_8bit (40b PC)
}

/**
 * `0x05` (Headered Vehicle / Physics Update, `hf = 0` full sync): `H_VEH` (58b) + 6 body fields.
 * Header (`0x00636050` / `0x005aba28`):
 * `[sequence_number (8b, +0x05), baseline_id (8b, +0x04), object_index (9b, +0x00), time_ms (32b, +0x08), update_baseline (1b, +0x06)]`.
 * Body (`0x006360b8` / `0x005aba90`):
 * `[at_rest (1b), locality_reference_position, translational_velocity, angular_velocity, normal8 × 2]`.
 * Verified against `haloce.exe:0x00575de0` (`ApplyVehicleNetworkUpdate05`) and `haloceded.exe:0x00524430`.
 */
export function encodeVehicleUpdate05(v: VehicleUpdate05): Buffer {
  const forward: Vec3 = v.forward ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = v.up ?? { x: 0, y: 0, z: 1 };
  const seq = (v.sequenceNumber ?? v.headerField1 ?? 0) & 0xff;
  const baselineId = (v.baselineId ?? v.headerField2 ?? 0) & 0xff;
  const updateBaseline = v.updateBaseline ?? v.headerFlag ?? true;
  const atRest = v.atRest ?? v.flag ?? false;
  return frameBitstreamPacket(MSG_VEHICLE_UPDATE, 0, (w) => {
    w.writeUint8(seq);
    w.writeUint8(baselineId);
    w.writeBits(v.objectIndex & 0x1ff, 9);
    w.writeUint32((v.time ?? 0) >>> 0);
    w.writeBoolean(updateBaseline);
    w.writeBoolean(atRest);
    writeLocalityPosition(w, v.position, null);
    writeTranslationalVelocity(w, v.velocity ?? { x: 0, y: 0, z: 0 });
    writeAngularVelocity(w, v.angularVelocity ?? { x: 0, y: 0, z: 0 });
    writeNormal8(w, forward);
    writeNormal8(w, up);
  });
}

export function decodeVehicleUpdate05(buf: Uint8Array): VehicleUpdate05 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_VEHICLE_UPDATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  const sequenceNumber = r.readUint8();
  const baselineId = r.readUint8();
  const objectIndex = r.readBits(9);
  const time = r.readUint32();
  const updateBaseline = r.readBoolean();
  const atRest = r.readBoolean();
  return {
    sequenceNumber,
    headerField1: sequenceNumber,
    baselineId,
    headerField2: baselineId,
    objectIndex,
    time,
    updateBaseline,
    headerFlag: updateBaseline,
    atRest,
    flag: atRest,
    position: readLocalityPosition(r, null),
    velocity: readTranslationalVelocity(r),
    angularVelocity: readAngularVelocity(r),
    forward: readNormal8(r),
    up: readNormal8(r),
  };
}

export interface UnitVehicleEnterExit09 {
  objectIndex: number; // 9b (1-based biped network object_index)
  isExiting?: boolean; // 1b immediate_exit flag (false = animated exit FUN_0056fb70, true = immediate detach FUN_0056fd40)
  immediateExit?: boolean; // alias for isExiting (haloceded.exe FUN_0051e300)
}

/**
 * `0x09` (Unit Vehicle Exit, 10 body bits -> 29 bits / 4 bytes framed;
 * `haloce.exe` `FUN_0056fb00` / `0x00636278`, `haloceded.exe` `FUN_0051e300`):
 * `[object_index (9b, biped), boolean immediate_exit (1b)]`.
 *
 * NOTE: `0x09` is strictly vehicle EXIT — never send `0x09` on vehicle enter
 * (`haloceded.exe` `FUN_00473940` sends ONLY `0x0a` `action_type = 8` on enter).
 */
export function encodeUnitVehicleEnterExit09(u: UnitVehicleEnterExit09): Buffer {
  const immediate = Boolean(u.immediateExit ?? u.isExiting ?? false);
  return frameBitstreamPacket(MSG_UNIT_VEHICLE_ENTER_EXIT, 0, (w) => {
    w.writeBits(u.objectIndex & 0x1ff, 9);
    w.writeBoolean(immediate);
  });
}

export const encodeUnitVehicleExit09 = encodeUnitVehicleEnterExit09;

export function decodeUnitVehicleEnterExit09(buf: Uint8Array): UnitVehicleEnterExit09 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_UNIT_VEHICLE_ENTER_EXIT || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    objectIndex: r.readBits(9),
    isExiting: r.readBoolean(),
  };
}

export interface VehicleCreate1c {
  definitionIndex: number; // 32b
  objectIndex: number; // 9b
  field2?: number; // 16b (integer_medium)
  playerIndex?: number; // 5b
  parentObjectIndex?: number; // 9b
  weaponObjectIndices?: [number, number, number, number]; // 4 × 9b (0 = NONE)
  field9?: number; // 8b (integer_small)
  position: Vec3; // point3d (96b: 3 × float32)
  forward?: Vec3; // fixed_width_normal_8bit (40b PC)
  up?: Vec3; // fixed_width_normal_8bit (40b PC)
  velocity?: Vec3; // translational_velocity (1b zero / 49b)
  angularVelocity?: Vec3; // angular_velocity (1b zero / 49b)
}

/**
 * `0x1c` (Vehicle / Unit-with-Weapons Create, 15 fields; `haloce.exe` `FUN_00575810`, descriptor `0x00636150`):
 * `[definition_index, object_index, integer_medium, player_index, object_index (parent), object_index × 4 (weapons), integer_small, point3d (96b), normal8 × 2 (40b PC each), translational_velocity (1b/49b), angular_velocity (1b/49b)]`.
 */
export function encodeVehicleCreate1c(v: VehicleCreate1c): Buffer {
  const forward: Vec3 = v.forward ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = v.up ?? { x: 0, y: 0, z: 1 };
  const weapons = v.weaponObjectIndices ?? [
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
  ];
  return frameBitstreamPacket(MSG_VEHICLE_CREATE_1C, 0, (w) => {
    w.writeUint32(v.definitionIndex >>> 0);
    w.writeBits(v.objectIndex & 0x1ff, 9);
    w.writeUint16((v.field2 ?? 0) & 0xffff);
    w.writeBits((v.playerIndex ?? 0) & 0x1f, 5);
    w.writeBits((v.parentObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    for (let i = 0; i < 4; i++) {
      w.writeBits((weapons[i] ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    }
    w.writeUint8((v.field9 ?? 0) & 0xff);
    writePoint3d(w, v.position);
    writeNormal8(w, forward);
    writeNormal8(w, up);
    writeTranslationalVelocity(w, v.velocity ?? { x: 0, y: 0, z: 0 });
    writeAngularVelocity(w, v.angularVelocity ?? { x: 0, y: 0, z: 0 });
  });
}

export function decodeVehicleCreate1c(buf: Uint8Array): VehicleCreate1c | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_VEHICLE_CREATE_1C || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    definitionIndex: r.readUint32(),
    objectIndex: r.readBits(9),
    field2: r.readUint16(),
    playerIndex: r.readBits(5),
    parentObjectIndex: r.readBits(9),
    weaponObjectIndices: [
      r.readBits(9),
      r.readBits(9),
      r.readBits(9),
      r.readBits(9),
    ],
    field9: r.readUint8(),
    position: readPoint3d(r),
    forward: readNormal8(r),
    up: readNormal8(r),
    velocity: readTranslationalVelocity(r),
    angularVelocity: readAngularVelocity(r),
  };
}

export interface VehicleCreate1e {
  definitionIndex: number; // 32b (+0x00: 'proj' tag datum ID)
  objectIndex: number; // 9b (+0x04: 1-based network object_index)
  field2?: number; // 16b (+0x08: region_permutation)
  regionPermutation?: number; // alias for field2
  playerIndex?: number; // 5b (+0x0c: owner_player_index)
  parentObjectIndex?: number; // 9b (+0x10: owner_object_index)
  forward?: Vec3; // fixed_width_normal_8bit (40b PC, +0x20 before position)
  up?: Vec3; // fixed_width_normal_8bit (40b PC, +0x2c before position)
  angularVelocity?: Vec3; // angular_velocity (1b zero / 94b PC, +0x44)
  field8?: number; // 8b (+0x50: baseline_id, before position)
  baselineId?: number; // alias for field8
  position: Vec3; // locality_reference_position (93b abs PC, +0x14)
  velocity?: Vec3; // translational_velocity (1b zero / 94b PC, +0x38)
}

export type ProjectileCreate1e = VehicleCreate1e;

/**
 * `0x1e` (Projectile / Grenade Create, 11 fields; `haloce.exe` `FUN_004c3ed0` -> `FUN_004c4060`, descriptor `0x006315f0`):
 * `[definition_index, object_index, region_permutation (u16), owner_player_index (5b), owner_object_index (9b), forward (normal8), up (normal8), angular_velocity, baseline_id (u8), position (locality_reference_position), translational_velocity]`.
 * Framed length (LAN mode, `hf=0`): `273`b (`35`B) 0-vel / `366`b (`46`B) 1-vel / `459`b (`58`B) 2-vel.
 */
export function encodeVehicleCreate1e(v: VehicleCreate1e): Buffer {
  const forward: Vec3 = v.forward ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = v.up ?? { x: 0, y: 0, z: 1 };
  return frameBitstreamPacket(MSG_PROJECTILE_CREATE, 0, (w) => {
    w.writeUint32(v.definitionIndex >>> 0);
    w.writeBits(v.objectIndex & 0x1ff, 9);
    w.writeUint16((v.regionPermutation ?? v.field2 ?? 0) & 0xffff);
    w.writeBits((v.playerIndex ?? 0) & 0x1f, 5);
    w.writeBits((v.parentObjectIndex ?? NETWORK_OBJECT_INDEX_NONE) & 0x1ff, 9);
    writeNormal8(w, forward);
    writeNormal8(w, up);
    writeAngularVelocity(w, v.angularVelocity ?? { x: 0, y: 0, z: 0 });
    w.writeUint8((v.baselineId ?? v.field8 ?? 0) & 0xff);
    writeLocalityPosition(w, v.position, null);
    writeTranslationalVelocity(w, v.velocity ?? { x: 0, y: 0, z: 0 });
  });
}

export function decodeVehicleCreate1e(buf: Uint8Array): VehicleCreate1e | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_PROJECTILE_CREATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    definitionIndex: r.readUint32(),
    objectIndex: r.readBits(9),
    field2: r.readUint16(),
    playerIndex: r.readBits(5),
    parentObjectIndex: r.readBits(9),
    forward: readNormal8(r),
    up: readNormal8(r),
    angularVelocity: readAngularVelocity(r),
    field8: r.readUint8(),
    position: readLocalityPosition(r, null),
    velocity: readTranslationalVelocity(r),
  };
}

export const encodeProjectileCreate1e = encodeVehicleCreate1e;
export const decodeProjectileCreate1e = decodeVehicleCreate1e;

export interface LocalPlayerVehicleUpdate24 {
  localSeq: number; // local_player_update_sequence_number (5b)
  updateId: number; // update_id (6b)
  objectIndex: number; // vehicle object_index (9b)
  position: Vec3; // locality_reference_position (93b abs PC)
  velocity?: Vec3; // translational_velocity (1b zero / 94b PC)
  angularVelocity?: Vec3; // angular_velocity (1b zero / 94b PC)
  forward?: Vec3; // fixed_width_normal_8bit (40b PC)
  up?: Vec3; // fixed_width_normal_8bit (40b PC)
}

/**
 * `0x24` (Local Player Vehicle Physics Update, 8 fields):
 * `[local_player_update_sequence_number, update_id, object_index, locality_reference_position, translational_velocity, angular_velocity, normal8 × 2]`.
 */
export function encodeLocalPlayerVehicleUpdate24(v: LocalPlayerVehicleUpdate24): Buffer {
  const forward: Vec3 = v.forward ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = v.up ?? { x: 0, y: 0, z: 1 };
  return frameBitstreamPacket(MSG_LOCAL_PLAYER_VEHICLE_UPDATE, 0, (w) => {
    w.writeBits(v.localSeq & 0x1f, 5);
    w.writeBits(v.updateId & 0x3f, 6);
    w.writeBits(v.objectIndex & 0x1ff, 9);
    writeLocalityPosition(w, v.position, null);
    writeTranslationalVelocity(w, v.velocity ?? { x: 0, y: 0, z: 0 });
    writeAngularVelocity(w, v.angularVelocity ?? { x: 0, y: 0, z: 0 });
    writeNormal8(w, forward);
    writeNormal8(w, up);
  });
}

export function decodeLocalPlayerVehicleUpdate24(
  buf: Uint8Array,
): LocalPlayerVehicleUpdate24 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_LOCAL_PLAYER_VEHICLE_UPDATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    localSeq: r.readBits(5),
    updateId: r.readBits(6),
    objectIndex: r.readBits(9),
    position: readLocalityPosition(r, null),
    velocity: readTranslationalVelocity(r),
    angularVelocity: readAngularVelocity(r),
    forward: readNormal8(r),
    up: readNormal8(r),
  };
}

export interface RemotePlayerVehiclePos28 {
  // H_RPOS header (14b)
  playerIndex: number; // 5b
  updateId: number; // 6b
  remoteSeq: number; // 3b
  // Body (6 fields)
  objectIndex: number; // vehicle object_index (9b)
  position: Vec3; // locality_reference_position (93b abs PC)
  velocity?: Vec3; // translational_velocity (1b zero / 94b PC)
  angularVelocity?: Vec3; // angular_velocity (1b zero / 94b PC)
  forward?: Vec3; // fixed_width_normal_8bit (40b PC)
  up?: Vec3; // fixed_width_normal_8bit (40b PC)
}

/**
 * `0x28` (Remote Player Vehicle Position & Physics Update): `H_RPOS` (14b) + 6 body fields.
 * `[object_index, locality_reference_position, translational_velocity, angular_velocity, normal8 × 2]`.
 */
export function encodeRemotePlayerVehiclePos28(v: RemotePlayerVehiclePos28): Buffer {
  const forward: Vec3 = v.forward ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = v.up ?? { x: 0, y: 0, z: 1 };
  return frameBitstreamPacket(MSG_REMOTE_PLAYER_VEHICLE_POS, 0, (w) => {
    // H_RPOS header table (14 bits)
    w.writeBits(v.playerIndex & 0x1f, 5);
    w.writeBits(v.updateId & 0x3f, 6);
    w.writeBits(v.remoteSeq & 0x07, 3);
    // Body fields
    w.writeBits(v.objectIndex & 0x1ff, 9);
    writeLocalityPosition(w, v.position, null);
    writeTranslationalVelocity(w, v.velocity ?? { x: 0, y: 0, z: 0 });
    writeAngularVelocity(w, v.angularVelocity ?? { x: 0, y: 0, z: 0 });
    writeNormal8(w, forward);
    writeNormal8(w, up);
  });
}

export function decodeRemotePlayerVehiclePos28(buf: Uint8Array): RemotePlayerVehiclePos28 | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_REMOTE_PLAYER_VEHICLE_POS || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    playerIndex: r.readBits(5),
    updateId: r.readBits(6),
    remoteSeq: r.readBits(3),
    objectIndex: r.readBits(9),
    position: readLocalityPosition(r, null),
    velocity: readTranslationalVelocity(r),
    angularVelocity: readAngularVelocity(r),
    forward: readNormal8(r),
    up: readNormal8(r),
  };
}

export interface RemotePlayerVehicleState2a {
  // H_RP header (15b)
  playerIndex: number; // 5b
  updateId: number; // 6b
  baselineId: number; // 1b
  remoteSeq: number; // 3b
  // 7 action fields (same as 0x25 / 0x29)
  updateTickCount: number; // 5b
  controlFlags: number; // 10b
  aimNormal: Vec3; // fixed_width_normal_8bit (40b PC)
  digitalThrottle: DigitalThrottle; // 4b
  fixed1Bit?: number; // 1b
  weaponIndex: number; // 3b
  grenadeIndex: number; // 2b
  // 6 vehicle physics fields
  objectIndex: number; // vehicle object_index (9b)
  position: Vec3; // locality_reference_position (93b abs PC)
  velocity?: Vec3; // translational_velocity (1b zero / 94b PC)
  angularVelocity?: Vec3; // angular_velocity (1b zero / 94b PC)
  forward?: Vec3; // fixed_width_normal_8bit (40b PC)
  up?: Vec3; // fixed_width_normal_8bit (40b PC)
}

/**
 * `0x2a` (Vehicle-Seated Remote Player Update): `H_RP` (15b) + 7 action fields + 6 vehicle fields
 * (`283`b / `36`B stationary in PC LAN mode).
 */
export function encodeRemotePlayerVehicleState2a(v: RemotePlayerVehicleState2a): Buffer {
  const forward: Vec3 = v.forward ?? { x: 1, y: 0, z: 0 };
  const up: Vec3 = v.up ?? { x: 0, y: 0, z: 1 };
  return frameBitstreamPacket(MSG_REMOTE_PLAYER_VEHICLE_STATE, 0, (w) => {
    // H_RP header table (15 bits)
    w.writeBits(v.playerIndex & 0x1f, 5);
    w.writeBits(v.updateId & 0x3f, 6);
    w.writeBits(v.baselineId & 0x01, 1);
    w.writeBits(v.remoteSeq & 0x07, 3);
    // 7 action fields
    w.writeBits(v.updateTickCount & 0x1f, 5);
    writeControlFlags(w, v.controlFlags);
    writeNormal8(w, v.aimNormal);
    writeDigitalThrottle(w, v.digitalThrottle);
    w.writeBit((v.fixed1Bit ?? 0) & 1);
    w.writeBits(v.weaponIndex & 0x07, 3);
    w.writeBits(v.grenadeIndex & 0x03, 2);
    // 6 vehicle physics fields
    w.writeBits(v.objectIndex & 0x1ff, 9);
    writeLocalityPosition(w, v.position, null);
    writeTranslationalVelocity(w, v.velocity ?? { x: 0, y: 0, z: 0 });
    writeAngularVelocity(w, v.angularVelocity ?? { x: 0, y: 0, z: 0 });
    writeNormal8(w, forward);
    writeNormal8(w, up);
  });
}

export function decodeRemotePlayerVehicleState2a(
  buf: Uint8Array,
): RemotePlayerVehicleState2a | null {
  const hdr = parseBitstreamHeader(buf);
  if (!hdr || hdr.messageType !== MSG_REMOTE_PLAYER_VEHICLE_STATE || hdr.headerFlag !== 0) {
    return null;
  }
  const r = hdr.reader;
  return {
    playerIndex: r.readBits(5),
    updateId: r.readBits(6),
    baselineId: r.readBits(1),
    remoteSeq: r.readBits(3),
    updateTickCount: r.readBits(5),
    controlFlags: readControlFlags(r),
    aimNormal: readNormal8(r),
    digitalThrottle: readDigitalThrottle(r),
    fixed1Bit: r.readBit(),
    weaponIndex: r.readBits(3),
    grenadeIndex: r.readBits(2),
    objectIndex: r.readBits(9),
    position: readLocalityPosition(r, null),
    velocity: readTranslationalVelocity(r),
    angularVelocity: readAngularVelocity(r),
    forward: readNormal8(r),
    up: readNormal8(r),
  };
}
