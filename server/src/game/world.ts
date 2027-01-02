/**
 * World state manager: object index allocation, spawn positions, per-player
 * movement integration from `0x0d` inputs, and 30 Hz state-update packet builders.
 */

import {
  CONTROL_FLAG_CROUCH,
  CONTROL_FLAG_EXCHANGE_WEAPON,
  CONTROL_FLAG_GRENADE,
  CONTROL_FLAG_JUMP,
  CONTROL_FLAG_MELEE,
  CONTROL_FLAG_PRIMARY_TRIGGER,
  CONTROL_FLAG_RELOAD,
  CONTROL_FLAG_SECONDARY_TRIGGER,
  type DigitalThrottle,
  type Vec3,
} from "../net/codecs.js";
import {
  DEFAULT_BIPED_PHYSICS_CONFIG,
  DEFAULT_COMBAT_CONFIG,
  DEFAULT_EQUIPMENT_RESPAWN_SECONDS,
  NETGAME_FLAG_CTF_FLAG,
  NETGAME_FLAG_KING_HILL,
  NETGAME_FLAG_ODDBALL,
  NETGAME_FLAG_RACE_TRACK,
  NETGAME_FLAG_TELEPORT_FROM,
  NETGAME_FLAG_TELEPORT_TO,
  SURFACE_FLAG_BREAKABLE,
  SURFACE_FLAG_CLIMBABLE,
  computePhysicsMassPointClearance,
  computeVehicleBoundingRadius,
  computeVehicleGroundClearance,
  computeVehicleLocalBounds,
  getVehicleCollTriangles,
  isWeaponTriggerClientPredicted,
  type BipedPhysicsConfig,
  type DamageEffectDef,
  type DynamicCapsuleObstacle,
  type DynamicVehicleCollObstacle,
  type EquipmentKind,
  type FloorSample,
  type GametypeFlag,
  type ItemPermutationDef,
  type MapCombatConfig,
  type MapEquipmentData,
  type MapSpawnPoint,
  type MapVehicleData,
  type NetgameEquipmentSpawn,
  type PillHit,
  type ProjectileDef,
  type SbspFloorSampler,
  type TeleporterFlag,
  type VehicleDef,
  type VehicleSpawn,
  type WeaponDef,
} from "./bsp.js";
import {
  MP_SOUND_CTF_FLAG_CAPTURED,
  MP_SOUND_CTF_FLAG_RESET,
  MP_SOUND_CTF_FLAG_RETURNED,
  MP_SOUND_CTF_FLAG_TAKEN,
  MP_SOUND_DOUBLE_KILL,
  MP_SOUND_KILLING_SPREE,
  MP_SOUND_KILLTACULAR,
  MP_SOUND_OBJECTIVE_RESET,
  MP_SOUND_RUNNING_RIOT,
  MP_SOUND_SCORE_CHIME,
  MP_SOUND_TRIPLE_KILL,
  encodeRemotePlayerActionUpdate26,
  encodeRemotePlayerState29,
  encodeRemotePlayerVehicleState2a,
  type DecodedClientInput0d,
} from "./messages.js";

// Exact `matg` player_information (`globals\globals`, reflexive +0x170 -> +0x174)
// values from `maps/bloodgulch.map` consumed by `haloce.exe` `FUN_00560490`:
export const RUN_FORWARD_SPEED = 2.25; // puVar16[0x0d]
export const RUN_BACKWARD_SPEED = 2.0; // puVar16[0x0e]
export const RUN_SIDEWAYS_SPEED = 2.0; // puVar16[0x0f]
export const RUN_ACCEL_PER_SEC = 0.32; // puVar16[0x10]
export const SNEAK_FORWARD_SPEED = 0.9; // puVar16[0x11]
export const SNEAK_BACKWARD_SPEED = 0.65; // puVar16[0x12]
export const SNEAK_SIDEWAYS_SPEED = 0.6; // puVar16[0x13]
export const SNEAK_ACCEL_PER_SEC = 0.16; // puVar16[0x14]
export const AIRBORNE_ACCEL_PER_SEC = 0.035; // puVar16[0x15]

export const TICK_DT = Math.fround(1 / 30); // 0.033333335f (haloceded.exe FUN_0050eff0)
export const WALK_SPEED_PER_TICK = Math.fround(RUN_FORWARD_SPEED * TICK_DT); // ~0.075 world units/tick
export const BACK_STRAFE_MULT = Math.fround(RUN_BACKWARD_SPEED / RUN_FORWARD_SPEED); // 2.0 / 2.25
export const CROUCH_SPEED_MULT = Math.fround(SNEAK_FORWARD_SPEED / RUN_FORWARD_SPEED); // 0.4
export const GROUND_ACCEL_PER_TICK = Math.fround(RUN_ACCEL_PER_SEC * TICK_DT); // 0.32 * TICK_DT
export const SNEAK_ACCEL_PER_TICK = Math.fround(SNEAK_ACCEL_PER_SEC * TICK_DT); // 0.16 * TICK_DT
export const AIR_ACCEL_PER_TICK = Math.fround(AIRBORNE_ACCEL_PER_SEC * TICK_DT); // 0.035 * TICK_DT

// `characters\cyborg_mp\cyborg_mp` biped tag (`maps/bloodgulch.map`, index 147):
export const CROUCH_TRANSITION_PER_TICK = Math.fround(1 / 6); // bipd+0x4cc = 0x3e2aaaab (0.16666667f)
export const STANDING_HEIGHT = Math.fround(0.7); // bipd+0x424 = 0x3f333333 (0.7f)
export const CROUCH_HEIGHT = Math.fround(0.5); // bipd+0x428 = 0x3f000000 (0.5f)
export const MAX_WALKABLE_NORMAL_Z = Math.fround(0.70710677); // bipd+0x4d0 = 0x3f3504f3 (cos 45 deg)
export const SLOPE_DOWN_START = Math.fround(-0.34202012); // bipd+0x4d4 = 0xbeaf1d43 (-sin 20 deg)
export const SLOPE_DOWN_MAX = Math.fround(-0.70710677); // bipd+0x4d8 = 0xbf3504f3 (-sin 45 deg)
export const SLOPE_DOWN_SCALE = Math.fround(1.25); // bipd+0x364 = 0x3fa00000 (downhill max speed scale)
export const SLOPE_UP_START = Math.fround(0.34202012); // bipd+0x4dc = 0x3eaf1d43 (+sin 20 deg)
export const SLOPE_UP_MAX = Math.fround(0.70710677); // bipd+0x4e0 = 0x3f3504f3 (+sin 45 deg)
export const SLOPE_UP_SCALE = Math.fround(0.65); // bipd+0x370 = 0x3f266666 (uphill min speed scale)
export const JUMP_VELOCITY_PER_TICK = Math.fround(0.07); // bipd+0x3b4 (FUN_00510d10 / FUN_005621b0)
export const JUMP_COOLDOWN_TICKS = 5; // FUN_00510cb0 / FUN_00562150 requires jumpTimer > 5 (6-tick cooldown)
export const SOFT_LANDING_VELOCITY = Math.fround(1.5 * TICK_DT); // 0.05 wu/tick; bipd+0x3dc = 0x3fc00000
export const HARD_LANDING_VELOCITY = Math.fround(5.0 * TICK_DT); // 0.16666667 wu/tick; bipd+0x3e0 = 0x40a00000
export const MAX_FALL_VELOCITY = Math.fround(8.0 * TICK_DT); // 0.26666667 wu/tick; bipd+0x3e4 = 0x41000000
export const SOFT_LANDING_MAX_DURATION_TICKS = Math.fround(Math.fround(0.6) * 30.0); // 18.0 ticks; bipd+0x3d4 = 0x3f19999a
export const HARD_LANDING_MAX_DURATION_TICKS = Math.fround(1.0 * 30.0); // 30.0 ticks; bipd+0x3d8 = 0x3f800000
export const STANDING_CAMERA_HEIGHT = Math.fround(0.62); // bipd+0x400 = 0x3f1eb852
export const CROUCHING_CAMERA_HEIGHT = Math.fround(0.35); // bipd+0x404 = 0x3eb33333
export const GRAVITY_PER_TICK_SQ = Math.fround(0.0035651773); // haloceded.exe _DAT_005ad5bc / haloce.exe DAT_00637be4 (0x3b69a5c8)
export const THROTTLE_DEADZONE_SQ = Math.fround(0.010000001); // haloce.exe 0x0055c560 (|t| < 0.1)
export const GROUND_STICK_BIAS = Math.fround(0.0078125); // haloceded.exe DAT_0056b088 (1/128)
export const TICK_INTERVAL_MS = 33; // ~30 Hz
export const LOCAL_POS_UPDATE_INTERVAL_TICKS = 15; // 500 ms = 2 Hz (verified in halo_move.pcap)
export const SHIELD_SYNC_INTERVAL_TICKS = 5; // 6 Hz while shields recharge

export const MELEE_REACH = Math.fround(0.8);
export const MELEE_COOLDOWN_TICKS = 20;
export const BACK_SMACK_COS_THRESHOLD = 0.0; // haloceded.exe FUN_0051dc10 (dot > 0.0f)
export const GRENADE_MAX_COUNT = 4;
export const GRENADE_THROW_SPEED = Math.fround(10.0 / 30.0); // bipd+0x2c0 (10.0f wu/s) * 1/30 = 0.33333334f wu/tick
export const GRENADE_BOUNCE_RESTITUTION = Math.fround(0.5);
export const GRENADE_SPAWN_FORWARD_CLEARANCE = Math.fround(0.05); // spawn outside thrower's pill (bipedRadius + 0.05 = 0.30 wu)
export const GRENADE_SELF_COLLISION_GRACE_TICKS = 6; // ~200 ms grace period ignoring thrower self-collision
export const FRAG_GRENADE_REST_SPEED_SQ = 0.0001; // haloceded.exe:0x004ac180 |v_post|^2 < 0.0001 (|v_post| < 0.01 wu/tick)
export const FRAG_GRENADE_REST_NORMAL_Z = 0.3; // haloceded.exe:0x004ac180 sets obj+0x10 |= 0x20 when normal.z > 0.3
export const VEHICLE_AUTO_RELOAD_DELAY_TICKS = 11; // haloceded.exe:0x004ae320 trig_state+0x24 > 10 before weapon_start_reload
export const PLASMA_GRENADE_ARM_SPEED = Math.fround(0.08); // low-speed ground contact fuse arm threshold (wu/tick)
export const PLASMA_GRENADE_MAX_UNARMED_TICKS = 90; // 3.0s guaranteed fallback fuse arm/settle cap (prevents slope duds)
export const GRENADE_FLIGHT_SYNC_INTERVAL_TICKS = 5; // 6 Hz lightweight 0x01 trajectory sync in flight
export const GRENADE_THROW_COOLDOWN_TICKS = 28; // ~0.93s matching Halo CE 0x21 throw animation recovery
export const HEADSHOT_OFFSET_FROM_TOP = Math.fround(0.22);
export const MAX_PROJECTILE_AGE_TICKS = 150;

export const CONTROL_FLAG_ACTION = 0x0040;
export const VEHICLE_SEAT_FLAG_DRIVER = 0x04; // haloceded.exe 0x004717b0 / 0x0051ec10 (seat.flags & 0x04)
export const VEHICLE_SEAT_FLAG_GUNNER = 0x08; // unit seat.flags & 0x08 (controls vehicle built-in weapon)
export const VEHICLE_FLAG_FLIPPING = 0x0010;
export const VEHICLE_TYPE_TANK = 0;
export const VEHICLE_TYPE_JEEP = 1;
export const VEHICLE_TYPE_GHOST = 4;
export const VEHICLE_TYPE_BANSHEE = 5;
export const VEHICLE_INTERACT_RADIUS = Math.fround(1.5);
export const VEHICLE_FLIP_MAX_TICKS = 30;
export const VEHICLE_FLIP_UPRIGHT_Z = Math.fround(0.9);
export const VEHICLE_SPLATTER_NO_DMG_VEH_SPEED = Math.fround(2.0 / 30.0); // 0.06666667f (FUN_004f24b0)
export const VEHICLE_SPLATTER_MIN_VEH_SPEED = Math.fround(0.08); // ~2.4 wu/s minimum vehicle speed to splatter
export const VEHICLE_SPLATTER_NO_DMG_REL_SPEED_SQ = Math.fround((1.0 / 30.0) * (1.0 / 30.0)); // 0.0011111111f (FUN_004f24b0)
export const VEHICLE_SPLATTER_COOLDOWN_TICKS = 90; // 3.0s same-vehicle anti-splatter cooldown
export const VEHICLE_CONTACT_TIMER_TICKS = 60;
export const MAX_VEHICLE_STEP_UP = Math.fround(0.35); // max vertical floor jump (wu/tick) a vehicle can climb
export const VEHICLE_EXIT_ANIM_TICKS = 18; // ~0.6s matching Halo CE 0x1b seat-exit animation length (`haloceded.exe:0x005173b0`)
export const VEHICLE_EXIT_GRACE_TICKS = 15; // 0.5s grace so exiting a moving vehicle skips push-impulse re-hit
export const VEHICLE_ACTION_COOLDOWN_TICKS = 15; // 0.5s post-enter / post-exit cooldown preventing back-to-back E toggles
export const VEHICLE_OVERTURNED_EJECT_TICKS = 4; // ~133 ms grace hysteresis before overturned auto-eject (0x09 immediate_exit=1)
export const DAMAGE_IMPULSE_LIFT_Z = Math.fround(0.45); // 0x3ee66666 (FUN_004dc790)
export const DAMAGE_IMPULSE_MIN_ACCEL = Math.fround(0.0001);
export const VEHICLE_COLLISION_DAMAGE = Math.fround(1000.0);
export const VEHICLE_FALL_TERM_VEL = Math.fround(0.3430028);
export const VEHICLE_DISTANCE_DAMAGE = Math.fround(105.0);
export const VEHICLE_HIT_ENV_DV_THRESHOLD = Math.fround(0.02); // 0x3ca3d70a (FUN_00526e80)
export const VEHICLE_HIT_ENV_DV_SCALE = Math.fround(45.454544); // 0x4235d174 = 1 / 0.022f
export const VEHICLE_HIT_ENV_DATUM = 0xe8d3075d; // globals\vehicle_hit_environment (fd+0x48)

/** Verified `haloceded.exe` vehicle sync cadence defaults (ticks at 30 Hz, spec §4). */
export const LOCAL_PLAYER_VEHICLE_UPDATE_RATE = 15; // 2.0 Hz / 0.5 s
export const REMOTE_PLAYER_VEHICLE_UPDATE_RATE = 15; // 2.0 Hz / 0.5 s
export const VEHICLE_INCREMENTAL_RATE = 4; // 7.5 Hz / 0.133 s

/** Verified `haloceded.exe:0x004f3120` / `0x005266d0` vehicle sleep & BSP sweep constants. */
export const VEHICLE_SLEEP_VEL_SQ = Math.fround((1.0 / 30.0) * (1.0 / 30.0)); // 0.0011111111f
export const VEHICLE_SLEEP_ANG_VEL_SQ = Math.fround((Math.PI / 60.0) * (Math.PI / 60.0)); // 0.0027415568f
export const VEHICLE_SLEEP_ACCEL_SQ = Math.fround((1.0 / 1800.0) * (1.0 / 1800.0)); // 3.0864197e-7f
export const VEHICLE_SLEEP_ANG_ACCEL_SQ = Math.fround((Math.PI / 1800.0) * (Math.PI / 1800.0)); // 3.0461742e-6f
export const VEHICLE_SLEEP_DECAY = Math.fround(0.835); // 0x005266d0 settle decay per tick
export const VEHICLE_SLEEP_TICKS = 15; // obj+0x4ce settle countdown
export const VEHICLE_HOVER_POWER_RAMP = Math.fround(1.0 / 15.0); // vehi+0x338 hover power ramp per tick
export const VEHICLE_BSP_PULLBACK = Math.fround(0.0078125); // 1/128 wu anti-tunneling pullback
export const VEHICLE_BSP_PULLBACK_FALLBACK = Math.fround(0.03125); // 1/32 fallback when |dot(n, disp)| ~ 0

// Phase 10A: Pickups, powerups, speed multipliers & gametype rules
export const PLASMA_PISTOL_FULL_CHARGE_TICKS = 30; // 1.0 s at 30 Hz
export const PLASMA_PISTOL_HOLD_CHARGE_AGE_PER_SEC = Math.fround(0.05); // 5% battery/sec while holding full overcharge
export const WEAPON_SPREAD_BLOOM_DECAY_TICKS = 15; // 0.5 s trigger-release decay back to min_err
export const EQUIPMENT_PICKUP_RADIUS = Math.fround(0.6);
export const OVERSHIELD_MAX_VITALITY = Math.fround(3.0); // 225.0 raw shields
export const OVERSHIELD_CHARGE_TICKS = 60; // 2.0s charge-up immunity window (FUN_004d9fb0)
export const OVERSHIELD_CHARGE_PER_TICK = Math.fround(1.0 / 30.0); // +1/30 per tick from 1.0 -> 3.0
export const OVERSHIELD_DECAY_PER_TICK = Math.fround(1.0 / 1350.0); // 0.00074074074f (2700 ticks = 90s from 3.0 -> 1.0)
export const ACTIVE_CAMO_DURATION_TICKS = 1350; // 45s at 30 Hz (bloodgulch.map eqip+0x30c)
export const ACTIVE_CAMO_RECOVERY_PER_TICK = Math.fround(1.0 / 120.0); // 0.008333334f (120 ticks = 4.0s)
export const ACTIVE_CAMO_BROKEN_TICKS = 30; // legacy reference constant
export const ODDBALL_SCORE_INTERVAL_TICKS = 150; // 5.0s at 30 Hz (`FUN_0046f010`)
export const ODDBALL_DROP_RESET_TICKS = 1200; // 40.0s at 30 Hz (`FUN_00466b70`)
export const CTF_FLAG_PICKUP_RADIUS = Math.fround(0.8);
export const CTF_FLAG_CAPTURE_RADIUS = Math.fround(1.0); // 1.0 wu 3D sphere (`FUN_004630b0`)
export const CTF_FLAG_AUTO_RESET_TICKS = 511; // 0x1fe < (game_time - drop_tick) (`FUN_00463310`)
export const KOTH_HILL_RADIUS = Math.fround(3.5);
export const KOTH_SCORE_INTERVAL_TICKS = 150; // 5.0s at 30 Hz (`FUN_00465100`)
export const KOTH_WIN_TICKS_PER_POINT = 1800; // 60.0s at 30 Hz per score_to_win point (`FUN_00465100`)
export const KOTH_SCORE_TICKS_PER_SECOND = 30;
export const KOTH_MOVING_HILL_INTERVAL_TICKS = 1800; // 0x708 = 60.0s (`0x004654e0`)
export const KOTH_CONTESTED_STATE = 4;
export const RACE_MAX_CHECKPOINTS = 32; // `DAT_005bdfa0`
export const RACE_VEHICLE_TRIGGER_RADIUS = Math.fround(2.5); // `0x40200000`
export const RACE_FOOT_TRIGGER_RADIUS_H = Math.fround(1.5); // `0x3fc00000`
export const RACE_FOOT_TRIGGER_RADIUS_Z = Math.fround(0.6); // `0x3f19999a`

// Phase 11B: universal_variant.flags (9 wire bits, HALO_CE_GAMEPLAY_SPEC.md §5.3)
export const UNIVERSAL_FLAG_OTHER_PLAYERS_ON_RADAR = 0x001;
export const UNIVERSAL_FLAG_FRIENDS_INDICATE = 0x002;
export const UNIVERSAL_FLAG_INFINITE_GRENADES = 0x004;
export const UNIVERSAL_FLAG_NO_SHIELDS = 0x008;
export const UNIVERSAL_FLAG_INVISIBLE_PLAYERS = 0x010;
export const UNIVERSAL_FLAG_STARTING_EQUIPMENT_GENERIC = 0x020;
export const UNIVERSAL_FLAG_ONLY_FRIENDS_ON_RADAR = 0x040;
export const UNIVERSAL_FLAG_GAME_CLASSIC = 0x080;
export const UNIVERSAL_FLAG_DEFAULT_BIT8 = 0x100;

// Phase 11B: Respawn, GC, Vehicle Reset, Multikill, Assist, TK Ban, Match Lifecycle
export const RESPAWN_MIN_TICKS = 90; // 3.0s (`FUN_0045bba0`)
export const RESPAWN_MAX_TICKS = 9000; // 300.0s (`FUN_0045bba0`)
/**
 * Small tick cushion added to `0x0c` `respawn_timer_ticks` so `haloce.exe`'s
 * local 30 Hz countdown never hits 0 before the server's respawn `0x20 -> 0x1d -> 0x08`
 * arrives (which would otherwise display "Waiting for space to clear").
 */
export const RESPAWN_TIMER_0C_CUSHION_TICKS = 2;

export function computeRespawnTimerTicksFor0c(respawnTimer: number): number {
  if (respawnTimer <= 0) return 0;
  return Math.min(RESPAWN_MAX_TICKS, Math.round(respawnTimer) + RESPAWN_TIMER_0C_CUSHION_TICKS);
}
export const DESPAWN_GC_TICKS = 900; // 30.0s (`FUN_0045ada0`)
export const VEHICLE_RESET_DISTANCE = Math.fround(1.5); // 1.5 wu (`FUN_00522e40`)
export const DEFAULT_VEHICLE_RESPAWN_TICKS = 1800; // 60.0s (`DAT_005f54e0`)
export const MULTIKILL_WINDOW_TICKS = 120; // 4.0s (`FUN_0046a4b0`)
export const ASSIST_WINDOW_TICKS = 180; // 6.0s (`FUN_0046a4b0`)
export const ASSIST_DAMAGE_RATIO = Math.fround(0.4); // > 40% of top attacker
export const DEFAULT_SV_TK_BAN = 4; // `DAT_0059a428`
export const DEFAULT_SV_TK_GRACE_TICKS = 90; // 3.0s (`DAT_005aa504`)
export const MATCH_STATE_ACTIVE = 0;
export const MATCH_STATE_GAME_OVER = 1; // 210 ticks (7.0s)
export const MATCH_STATE_PGCR = 2; // 150 ticks (5.0s)
export const MATCH_STATE_POST_PGCR = 3;
export const MATCH_GAME_OVER_TICKS = 210;
export const MATCH_PGCR_TICKS = 150;

export type GametypeMode = "slayer" | "ctf" | "oddball" | "koth" | "race";
export type OddballSpeedMode = "slow" | "normal" | "fast";

/** Complete `game_variant` config (`0x005f5478`, HALO_CE_GAMEPLAY_SPEC.md §5.3). */
export interface GameVariantConfig {
  name?: string;
  gameEngineType: 1 | 2 | 3 | 4 | 5; // 1=CTF, 2=Slayer, 3=Oddball, 4=King, 5=Race
  teams: boolean;
  flags: number; // 9-bit universal_variant.flags bitmask (0x103 default)
  goalRadar?: number;
  oddManOut?: boolean;
  respawnTimeGrowth: number;
  respawnTime: number;
  suicidePenalty: number;
  lives: number;
  maximumHealth: number;
  scoreToWin: number;
  weaponSet?: number;
  redVehicleSet?: number;
  blueVehicleSet?: number;
  vehicleRespawnTime: number;
  friendlyFire: 0 | 1 | 2 | 3; // 0=off, 1=on, 2=shields_only, 3=explosives_only
  friendlyFirePenalty: number;
  forceEvenTeams: boolean;
  timeLimit: number;
  // Gametype union fields (+0x9c..+0xd3)
  ctf?: {
    challenge?: boolean;
    flagMustReset?: boolean;
    flagAtHomeToScore?: boolean;
    singleFlag?: boolean;
    flagResetTime?: number;
  };
  slayer?: {
    deathBonus?: boolean;
    killPenalty?: boolean;
    killInOrder?: boolean;
  };
  oddball?: {
    randomStart?: boolean;
    speedWithBall?: number;
    traitWithBall?: number;
    traitWithoutBall?: number;
    ballType?: number;
    ballCount?: number;
  };
  koth?: {
    movingHill?: boolean;
  };
  race?: {
    order?: 0 | 1 | 2; // 0=normal, 1=any, 2=rally
    teamScoring?: 0 | 1 | 2;
  };
}

export function createDefaultGameVariant(gametype: GametypeMode, teamPlay = false): GameVariantConfig {
  const engineMap: Record<GametypeMode, 1 | 2 | 3 | 4 | 5> = {
    ctf: 1,
    slayer: 2,
    oddball: 3,
    koth: 4,
    race: 5,
  };
  const engine = engineMap[gametype];
  const isTeam = gametype === "ctf" ? true : teamPlay;
  return {
    name: gametype,
    gameEngineType: engine,
    teams: isTeam,
    flags: 0x103,
    respawnTimeGrowth: 0,
    respawnTime: gametype === "ctf" ? 300 : gametype === "slayer" ? 0 : 150,
    suicidePenalty: gametype === "race" ? 300 : 150,
    lives: 0,
    maximumHealth: 1.0,
    scoreToWin: gametype === "slayer" ? 25 : gametype === "ctf" ? 5 : gametype === "race" ? 3 : 2,
    vehicleRespawnTime: gametype === "ctf" || gametype === "race" ? 900 : DEFAULT_VEHICLE_RESPAWN_TICKS,
    friendlyFire: 1,
    friendlyFirePenalty: gametype === "ctf" || gametype === "race" ? 300 : 0,
    forceEvenTeams: isTeam,
    timeLimit: 36000,
    ctf: { flagAtHomeToScore: false, flagMustReset: false, flagResetTime: 3600 },
    oddball: { speedWithBall: 1, ballCount: 1 },
    koth: { movingHill: false },
    race: { order: 0, teamScoring: 0 },
  };
}

export interface DroppedWeaponEntity {
  objectIndex: number;
  definitionIndex: number;
  position: Vec3;
  held: boolean;
  isNetgameManaged: boolean;
  isObjective: boolean;
  droppedTick: number;
  roundsLoaded?: number;
  roundsReserve?: number;
  age?: number;
}

export interface DeadCorpseEntity {
  objectIndex: number;
  playerIndex: number;
  position: Vec3;
  deathTick: number;
}

export interface RecentAttackerRecord {
  attackerIndex: number;
  damage: number;
  lastTick: number;
}

export interface RaceState {
  checkpoints: Vec3[];
  order: 0 | 1 | 2;
  bestLapTicks: number[]; // per player (0..15)
  laps: number[]; // per player (0..15)
  checkpointIndices: number[]; // per player (0..15)
}

export interface EquipmentSpawnerState {
  index: number;
  objectIndex: number;
  spawn: NetgameEquipmentSpawn;
  active: boolean;
  respawnTicks: number;
  activePermutation: ItemPermutationDef | null;
  activeWeaponDef: WeaponDef | null;
  activeWeaponAmmoLoaded: number;
  activeWeaponAmmoReserve: number;
}

export interface CtfFlagState {
  team: number;
  homePosition: Vec3;
  position: Vec3;
  carrierPlayerIndex: number | null;
  atHome: boolean;
  dropResetTicks: number;
}

export interface OddballState {
  homePosition: Vec3;
  position: Vec3;
  carrierPlayerIndex: number | null;
  dropResetTicks: number;
}

export interface KothState {
  hills: Vec3[];
  activeHillIndex: number;
  hillRadius: number;
  hillMoveTimer: number;
  hillMoveIntervalTicks: number;
  contested: boolean;
  hillState: number; // 0=empty, 1..2=controlled, 4=contested
  controlTicks: Map<number, number>; // playerIndex -> ticks
  teamControlTicks: number[]; // team -> ticks
}

export interface VehicleWorldState {
  id: number;
  objectIndex: number;
  def: VehicleDef;
  spawnPosition: Vec3;
  spawnForward: Vec3;
  spawnUp: Vec3;
  lastOccupiedTick: number;
  position: Vec3;
  velocity: Vec3;
  forward: Vec3;
  up: Vec3;
  angularVelocity: Vec3;
  prevPosition?: Vec3;
  prevVelocity?: Vec3;
  prevForward?: Vec3;
  prevUp?: Vec3;
  prevAngularVelocity?: Vec3;
  lastSimulatedUpdateId?: number;
  prevSimulatedUpdateId?: number;
  driverInputDriven?: boolean;
  throttle: number;
  slide: number;
  steer: number;
  hoverPower: number; // vehi+0x338 (0.0 unoccupied -> 1.0 occupied)
  gunnerPower?: number; // vehi+0x33c (powered_seats[1])
  hoverFrac: number; // obj+0x4ec Ghost antigrav hit fraction
  atRest: boolean; // obj+0x10 & 0x20 (at-rest sleep bit)
  sleepTimer: number; // obj+0x4ce (15-tick 0.835x settle decay)
  groundContacts: number; // count of mass points in ground contact (obj+0x10 & 0x02 when > 0)
  overturnedGroundTicks: number; // consecutive ticks with up.z < 0 && groundContacts > 0
  forceImmediateSync05: boolean; // *(uint8*)(obj + 0x524) == 1 (bypass 4-tick 0x05 throttle)
  pendingSleepSync05: boolean; // emit one final atRest=true 0x05 on sleep transition
  lastSync05Tick: number; // obj+0x0c (-1 until first 0x05 sent)
  lastSync05AtRest?: boolean; // last atRest flag broadcast via 0x05 (detects 1 -> 0 wake flips)
  sync05Seq: number; // obj+0x527 (0..254)
  extForce: Vec3; // obj+0x508..0x510 vehicle-vs-vehicle collision force accumulator
  extTorque: Vec3; // obj+0x514..0x51c vehicle-vs-vehicle collision torque accumulator
  flags: number; // obj+0x4cc (bit 4 = 0x10 flipping)
  flipDir: number; // 1..4
  flipTimer: number; // max 30 ticks
  occupants: Array<number | null>; // seat index -> playerId | null
  weapons: WeaponRuntimeState[]; // server-owned built-in vehicle weapon entities (0x20 -> 0x1c unit+0x2f8)
  weaponObjectIndices: [number, number, number, number]; // 1-based 9-bit object indices (0 = NONE)
}

export type DamageCause =
  | "fall"
  | "distance"
  | "generic"
  | "bullet"
  | "headshot"
  | "melee"
  | "back_smack"
  | "grenade"
  | "rocket"
  | "splash"
  | "splatter";

export interface WeaponRuntimeState {
  objectIndex: number; // allocated 9-bit network object index
  definitionIndex: number; // weapon tag datum
  def: WeaponDef;
  roundsLoaded: number;
  roundsReserve: number;
  heat: number; // 0..1
  age: number; // 0..1
  overheated?: boolean; // true once heat >= overheatThreshold until heat <= heatRecoveryThreshold
  reloadTimer: number; // ticks remaining
  reloadTicksTotal?: number; // total ticks for current reload (for >50% interrupt check)
  magState?: number; // haloceded.exe:0x004ae320: 0=idle, 1=reloading, 2=pending_chamber, 3=chambering
  autoReloadDelayTicks?: number; // ticks elapsed since empty shot (triggers auto-reload when > 10, i.e. 11 ticks)
  chamberTimer?: number; // ticks remaining in chamber state (mag_state=3, Math.round(chamber_time * 30))
  fireCooldown: number; // ticks remaining (trigger 0)
  secondaryFireCooldown?: number; // ticks remaining (trigger 1, e.g. Banshee Fuel Rod / Scorpion MG)
  chargeTicks?: number; // ticks holding primary_trigger on multi-trigger plasma weapons (e.g. Plasma Pistol trg[1])
  triggerRamp?: number; // 0..1 RPS acceleration ramp progress (trg+0x10 acceleration_time)
  spreadError?: number; // 0..1 angular spread bloom progress (min_err -> err_lo)
}

export interface ActiveProjectile {
  id: number;
  ownerIndex: number;
  def: ProjectileDef;
  position: Vec3;
  velocity: Vec3;
  ageTicks: number;
  fuseTicks: number; // -1 if fuse not started
  bounced: boolean;
  bounceCount?: number;
  atRest?: boolean; // haloceded.exe:0x004ac180 obj+0x10 & 0x20 (frag grenade resting on normal.z > 0.3)
  baselineId?: number;
  updateSeq?: number;
  stuckToPlayerIndex: number | null;
  stuckToVehicleId?: number | null;
  sourceVehicleId?: number | null;
  stuckOffset: Vec3;
  usesObjectIndex?: boolean;
  dead?: boolean;
}

export interface PlayerDamagedEvent {
  type: "damaged";
  playerIndex: number;
  objectIndex: number;
  attackerId: number | null;
  rawDamage: number;
  shieldVitality: number;
  bodyVitality: number;
  damageFlags: number;
  cause: DamageCause;
  damageDefinition?: number;
  shieldStunned?: boolean;
  applyShield?: boolean;
}

export interface PlayerDiedEvent {
  type: "died";
  playerIndex: number;
  objectIndex: number;
  attackerId: number | null;
  cause: DamageCause;
  kills: number;
  deaths: number;
  suicides: number;
  betrayals: number;
  isBetrayal: boolean;
  respawnTimer: number;
}

export interface WeaponSwappedEvent {
  type: "weapon_swapped";
  playerIndex: number;
  objectIndex: number;
  activeSlot: number;
  weaponObjectId: number;
  replacedWeaponObjectId: number;
  isGroundSwap?: boolean;
}

export interface MeleeAttackEvent {
  type: "melee_attack";
  playerIndex: number;
  objectIndex: number;
  victimId: number | null;
  isBackSmack: boolean;
}

export interface GrenadeThrownEvent {
  type: "grenade_thrown";
  playerIndex: number;
  objectIndex: number;
  projectileId: number;
  grenadeType: "frag" | "plasma";
  definitionIndex: number;
  position: Vec3;
  velocity: Vec3;
}

export interface ProjectileCreatedEvent {
  type: "projectile_created";
  playerIndex: number;
  parentObjectIndex: number;
  projectileId: number;
  definitionIndex: number;
  position: Vec3;
  velocity: Vec3;
  usesObjectIndex: boolean;
}

export interface ProjectileUpdatedEvent {
  type: "projectile_updated";
  projectileId: number;
  baselineId: number;
  sequenceNumber: number;
  position: Vec3;
  velocity: Vec3;
  usesObjectIndex: boolean;
}

export interface ProjectileDetonatedEvent {
  type: "projectile_detonated";
  projectileId: number;
  position: Vec3;
  grenadeType: "frag" | "plasma" | "rocket";
  usesObjectIndex?: boolean;
}

export interface PlayerRespawnedEvent {
  type: "respawned";
  playerIndex: number;
  oldObjectIndex: number;
  newObjectIndex: number;
  spawnPoint: MapSpawnPoint;
}

export interface PlayerVitalitySyncEvent {
  type: "vitality";
  playerIndex: number;
  objectIndex: number;
  bodyVitality: number;
  shieldVitality: number;
  damageFlags: number;
  shieldStunned?: boolean;
  applyShield?: boolean;
}

export interface VehicleEnteredEvent {
  type: "vehicle_entered";
  playerIndex: number;
  playerObjectIndex: number;
  vehicleId: number;
  vehicleObjectIndex: number;
  seatIndex: number;
}

export interface VehicleExitedEvent {
  type: "vehicle_exited";
  playerIndex: number;
  playerObjectIndex: number;
  vehicleId: number;
  vehicleObjectIndex: number;
  seatIndex: number;
  exitPosition: Vec3;
  immediateExit: boolean; // false = animated 0x1b exit (0x09 immediate_exit=0), true = forced detach (immediate_exit=1)
}

export interface VehicleFlippedEvent {
  type: "vehicle_flipped";
  playerIndex: number;
  playerObjectIndex: number;
  vehicleId: number;
  vehicleObjectIndex: number;
  flipDir: number;
}

export interface ItemSpawnedEvent {
  type: "item_spawned";
  itemObjectId: number;
  itemClass: "eqip" | "weap";
  definitionIndex: number;
  position: Vec3;
  facing: number;
  roundsLoaded?: number;
  roundsReserve?: number;
}

export interface ItemPickedUpEvent {
  type: "item_picked_up";
  playerIndex: number;
  playerObjectIndex: number;
  itemObjectId: number;
  itemClass: "eqip" | "weap";
  definitionIndex: number;
  kind?: EquipmentKind;
  count?: number;
  isSwap: boolean;
  replacedWeaponObjectId?: number;
}

export interface SpeedMultiplierChangedEvent {
  type: "speed_multiplier_changed";
  playerIndex: number;
  speedMultiplier: number;
}

export interface GametypeEvent {
  type: "gametype_event";
  gametype: GametypeMode;
  eventCode: number;
  playerId: number;
  teamIndex: number;
  score: number;
}

export interface ScoreboardUpdatedEvent {
  type: "scoreboard_updated";
  gametype: GametypeMode;
  playerScores: number[];
  teamScores: number[];
  hillState?: number;
  raceBestLapTicks?: number[];
  raceCheckpoints?: number[];
}

export interface HudAnnouncementEvent {
  type: "hud_event";
  playerIndex: number;
  eventId: number;
  targetHandle: number;
}

export interface HitConfirmEvent {
  type: "hit_confirm";
  attackerIndex: number;
  victimIndex: number;
  victimObjectIndex: number;
  shieldDamageFraction: number;
  shieldDepleted: boolean;
}

export interface SoundEvent {
  type: "sound_event";
  /** Unicast recipient `playerIndex`, or `null` to broadcast to all ready players. */
  playerIndex: number | null;
  /** `globals\globals.globals` `multiplayer_information.sounds` index (`0x00..0x2b`). */
  soundId: number;
}

export interface PlayerBetrayalBannedEvent {
  type: "player_betrayal_banned";
  playerIndex: number;
  betrayals: number;
  reasonCode: number; // 0x06 BANNED
}

export interface PlayerTeamChangedEvent {
  type: "team_changed";
  playerIndex: number;
  oldTeam: number;
  newTeam: number;
}

export interface MatchStateChangedEvent {
  type: "match_state_changed";
  state: 0 | 1 | 2 | 3;
}

export interface MapResetEvent {
  type: "map_reset";
}

export interface EntityDespawnedEvent {
  type: "entity_despawned";
  objectIndex: number;
  kind: "weapon" | "corpse";
}

export interface WeaponReloadStartedEvent {
  type: "weapon_reload_started";
  playerIndex: number;
  objectIndex: number;
  weaponObjectId: number;
  magazineIndex: number;
  roundsReserve: number;
  roundsLoaded: number;
}

export interface WeaponReloadedEvent {
  type: "weapon_reloaded";
  playerIndex: number;
  objectIndex: number;
  weaponObjectId: number;
  magazineIndex?: number;
  roundsLoaded: number;
  roundsReserve: number;
  age: number;
}

export interface WeaponReloadInterruptedEvent {
  type: "weapon_reload_interrupted";
  playerIndex: number;
  objectIndex: number;
  weaponObjectId: number;
  magazineIndex: number;
  roundsReserve: number;
  roundsLoaded: number;
}

export interface WeaponReloadScavengedEvent {
  type: "weapon_reload_scavenged";
  playerIndex: number;
  objectIndex: number;
  weaponObjectId: number;
  magazineIndex: number;
  roundsAdded: number;
}

export interface WeaponAmmoScavengedEvent {
  type: "weapon_ammo_scavenged";
  playerIndex: number;
  objectIndex: number;
  weaponObjectId: number;
  definitionIndex: number;
  magazineIndex: number;
  roundsAdded: number;
  roundsReserve: number;
  isReloading: boolean;
}

export interface WeaponAgeUpdatedEvent {
  type: "weapon_age_updated";
  playerIndex: number;
  objectIndex: number;
  weaponObjectId: number;
  age: number;
}

export interface VehicleResetEvent {
  type: "vehicle_reset";
  vehicleId: number;
  objectIndex: number;
  position: Vec3;
}

export type WorldLifecycleEvent =
  | PlayerDamagedEvent
  | PlayerDiedEvent
  | PlayerRespawnedEvent
  | PlayerVitalitySyncEvent
  | WeaponSwappedEvent
  | WeaponReloadStartedEvent
  | WeaponReloadedEvent
  | WeaponReloadInterruptedEvent
  | WeaponReloadScavengedEvent
  | WeaponAmmoScavengedEvent
  | WeaponAgeUpdatedEvent
  | MeleeAttackEvent
  | GrenadeThrownEvent
  | ProjectileCreatedEvent
  | ProjectileUpdatedEvent
  | ProjectileDetonatedEvent
  | VehicleEnteredEvent
  | VehicleExitedEvent
  | VehicleFlippedEvent
  | ItemSpawnedEvent
  | ItemPickedUpEvent
  | SpeedMultiplierChangedEvent
  | GametypeEvent
  | ScoreboardUpdatedEvent
  | HudAnnouncementEvent
  | HitConfirmEvent
  | SoundEvent
  | PlayerBetrayalBannedEvent
  | PlayerTeamChangedEvent
  | MatchStateChangedEvent
  | MapResetEvent
  | EntityDespawnedEvent
  | VehicleResetEvent;

/**
 * Halo CE normal-curve ramp `FUN_004f0d70(val, k0, k1)`: maps `val` linearly
 * from `k0` (0.0) to `k1` (1.0), clamped to `[0, 1]`.
 */
function evalNormalCurve(val: number, k0: number, k1: number): number {
  if (val <= k0) return 0;
  if (val >= k1) return 1;
  const denom = k1 - k0;
  if (Math.abs(denom) < 1e-6) return val >= k1 ? 1 : 0;
  return (val - k0) / denom;
}

/**
 * Builds a right-handed orthonormal vehicle basis `(forward, left, up)` where
 * `left = normalize(up x forward)` and `up` is Gram-Schmidt orthogonalized.
 */
function buildVehicleBasis(forward: Vec3, up: Vec3): {
  fx: number;
  fy: number;
  fz: number;
  lx: number;
  ly: number;
  lz: number;
  ux: number;
  uy: number;
  uz: number;
} {
  const fLen = Math.hypot(forward.x, forward.y, forward.z) || 1;
  const fx = forward.x / fLen;
  const fy = forward.y / fLen;
  const fz = forward.z / fLen;

  // Orthogonalize up against forward
  const dotFU = fx * up.x + fy * up.y + fz * up.z;
  let ux = up.x - fx * dotFU;
  let uy = up.y - fy * dotFU;
  let uz = up.z - fz * dotFU;
  let uLen = Math.hypot(ux, uy, uz);
  if (uLen < 1e-6) {
    // Degenerate fallback: pick world +Z or +X
    const altX = Math.abs(fz) < 0.9 ? 0 : 1;
    const altZ = Math.abs(fz) < 0.9 ? 1 : 0;
    const dotFA = fx * altX + fz * altZ;
    ux = altX - fx * dotFA;
    uy = -fy * dotFA;
    uz = altZ - fz * dotFA;
    uLen = Math.hypot(ux, uy, uz) || 1;
  }
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;

  // left = up x forward
  const lx = uy * fz - uz * fy;
  const ly = uz * fx - ux * fz;
  const lz = ux * fy - uy * fx;
  const lLen = Math.hypot(lx, ly, lz) || 1;
  return { fx, fy, fz, lx: lx / lLen, ly: ly / lLen, lz: lz / lLen, ux, uy, uz };
}

/**
 * Rodrigues rotation of `(forward, up)` by `angVel` followed by Gram-Schmidt
 * orthonormalization (`haloceded.exe:0x004f3030`).
 */
function rodriguesRotateOrientation(
  forward: Vec3,
  up: Vec3,
  angVel: Vec3,
): { forward: Vec3; up: Vec3 } {
  const angle = Math.hypot(angVel.x, angVel.y, angVel.z);
  let nfX = forward.x;
  let nfY = forward.y;
  let nfZ = forward.z;
  let nuX = up.x;
  let nuY = up.y;
  let nuZ = up.z;

  if (angle > 1e-7) {
    const ax = angVel.x / angle;
    const ay = angVel.y / angle;
    const az = angVel.z / angle;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const omc = 1.0 - c;

    // Rotate forward
    const df = ax * forward.x + ay * forward.y + az * forward.z;
    const cfX = ay * forward.z - az * forward.y;
    const cfY = az * forward.x - ax * forward.z;
    const cfZ = ax * forward.y - ay * forward.x;
    nfX = forward.x * c + cfX * s + ax * df * omc;
    nfY = forward.y * c + cfY * s + ay * df * omc;
    nfZ = forward.z * c + cfZ * s + az * df * omc;

    // Rotate up
    const du = ax * up.x + ay * up.y + az * up.z;
    const cuX = ay * up.z - az * up.y;
    const cuY = az * up.x - ax * up.z;
    const cuZ = ax * up.y - ay * up.x;
    nuX = up.x * c + cuX * s + ax * du * omc;
    nuY = up.y * c + cuY * s + ay * du * omc;
    nuZ = up.z * c + cuZ * s + az * du * omc;
  }

  // Gram-Schmidt orthonormalization
  const fLen = Math.hypot(nfX, nfY, nfZ) || 1;
  nfX /= fLen;
  nfY /= fLen;
  nfZ /= fLen;

  const dotFU = nfX * nuX + nfY * nuY + nfZ * nuZ;
  nuX -= nfX * dotFU;
  nuY -= nfY * dotFU;
  nuZ -= nfZ * dotFU;
  const uLen = Math.hypot(nuX, nuY, nuZ) || 1;
  nuX /= uLen;
  nuY /= uLen;
  nuZ /= uLen;

  return {
    forward: { x: Math.fround(nfX), y: Math.fround(nfY), z: Math.fround(nfZ) },
    up: { x: Math.fround(nuX), y: Math.fround(nuY), z: Math.fround(nuZ) },
  };
}

/**
 * `haloceded.exe:0x004f4cb0` single-step control ramp with exact split-tick zero-crossing.
 * `s = |step|`, `a = s * accel`, `d = s * decel`:
 * - `step > 0`: if `val <= -d` -> `val + d`; else if `val < 0` -> `(val / d + 1.0) * a`; else `val + a`; clamped `<= s * maxPos`.
 * - `step < 0`: if `val >= +d` -> `val - d`; else if `val > 0` -> `(val / d - 1.0) * a`; else `val - a`; clamped `>= -s * maxNeg`.
 */
export function stepVehicleControl004f4cb0(
  val: number,
  maxPos: number,
  maxNeg: number,
  accel: number,
  decel: number,
  step: number,
): number {
  const s = Math.abs(step);
  const a = Math.fround(s * accel);
  const d = Math.fround(s * decel);
  let out = val;
  if (step > 0) {
    if (out <= -d) {
      out = Math.fround(out + d);
    } else if (out < 0) {
      out = d > 0 ? Math.fround((out / d + 1.0) * a) : Math.fround(out + a);
    } else {
      out = Math.fround(out + a);
    }
    const hi = Math.fround(s * maxPos);
    if (out > hi) out = hi;
  } else if (step < 0) {
    if (out >= d) {
      out = Math.fround(out - d);
    } else if (out > 0) {
      out = d > 0 ? Math.fround((out / d - 1.0) * a) : Math.fround(out - a);
    } else {
      out = Math.fround(out - a);
    }
    const lo = Math.fround(-s * maxNeg);
    if (out < lo) out = lo;
  }
  return out;
}

/**
 * `haloceded.exe:0x004f4da0` -> `0x004f4cb0` control smoothing toward `target`.
 */
export function smoothVehicleControl004f4da0(
  val: number,
  maxPos: number,
  maxNeg: number,
  accel: number,
  decel: number,
  target: number,
  scale: number,
): number {
  if (val < target) {
    const stepped = stepVehicleControl004f4cb0(val, maxPos, maxNeg, accel, decel, scale);
    return stepped > target ? Math.fround(target) : stepped;
  }
  if (val > target) {
    const stepped = stepVehicleControl004f4cb0(val, maxPos, maxNeg, accel, decel, -scale);
    return stepped < target ? Math.fround(target) : stepped;
  }
  return val;
}

/**
 * Anisotropic friction projection (`haloceded.exe:0x004f1540`):
 * - `frictionType === 0` (`point`): returns `(fx, fy, fz)` unscaled (ignores `fPar`/`fPerp`).
 * - `1` (`mp_fwd`), `2` (`mp_fwd × mp_up`), `3` (`mp_up`): decomposes force into parallel
 *   and perpendicular components along the selected axis and scales by `fPar` / `fPerp`.
 */
export function applyAnisotropicFriction(
  fx: number,
  fy: number,
  fz: number,
  mpFx: number,
  mpFy: number,
  mpFz: number,
  mpLx: number,
  mpLy: number,
  mpLz: number,
  mpUx: number,
  mpUy: number,
  mpUz: number,
  frictionType: number,
  fPar: number,
  fPerp: number,
): Vec3 {
  if (frictionType === 0) {
    return { x: fx, y: fy, z: fz };
  }
  let ax: number;
  let ay: number;
  let az: number;
  if (frictionType === 1) {
    ax = mpFx;
    ay = mpFy;
    az = mpFz;
  } else if (frictionType === 2) {
    ax = mpLx;
    ay = mpLy;
    az = mpLz;
  } else {
    ax = mpUx;
    ay = mpUy;
    az = mpUz;
  }
  const dot = fx * ax + fy * ay + fz * az;
  const parX = ax * dot;
  const parY = ay * dot;
  const parZ = az * dot;
  const perpX = fx - parX;
  const perpY = fy - parY;
  const perpZ = fz - parZ;
  return {
    x: parX * fPar + perpX * fPerp,
    y: parY * fPar + perpY * fPerp,
    z: parZ * fPar + perpZ * fPerp,
  };
}

/**
 * Exact uphill/downhill speed multiplier from `haloce.exe` `FUN_00562490`
 * (`0x005629d4..0x00562a6a`) using `cyborg_mp` `bipd` slope thresholds.
 * `dz` is the Z component of the unit movement vector projected onto the ground plane.
 */
export function computeSlopeSpeedScale(
  dz: number,
  cfg: Pick<
    BipedPhysicsConfig,
    "slopeDownMax" | "slopeDownStart" | "slopeDownScale" | "slopeUpStart" | "slopeUpMax" | "slopeUpScale"
  > = DEFAULT_BIPED_PHYSICS_CONFIG,
): number {
  if (dz <= cfg.slopeDownMax) {
    return cfg.slopeDownScale;
  }
  if (dz < cfg.slopeDownStart) {
    return (
      1.0 +
      ((cfg.slopeDownScale - 1.0) * (dz - cfg.slopeDownStart)) /
        (cfg.slopeDownMax - cfg.slopeDownStart)
    );
  }
  if (dz >= cfg.slopeUpMax) {
    return cfg.slopeUpScale;
  }
  if (dz > cfg.slopeUpStart) {
    return (
      1.0 +
      ((cfg.slopeUpScale - 1.0) * (dz - cfg.slopeUpStart)) /
        (cfg.slopeUpMax - cfg.slopeUpStart)
    );
  }
  return 1.0;
}

/**
 * Real `player_starting_locations` extracted from `maps/bloodgulch.map`
 * scenario (`scnr`) tag reflexive at offset `0x354` (72 entries total).
 */
const BLOODGULCH_SPAWN_POINTS: readonly Vec3[] = [
  { x: 98.493, y: -157.639, z: 1.705 }, // slot 0: Red base (facing 1.328)
  { x: 96.822, y: -156.986, z: 1.705 }, // slot 1: Red base (facing 1.571)
  { x: 94.422, y: -156.704, z: 1.704 }, // slot 2: Red base (facing 2.094)
  { x: 91.894, y: -157.781, z: 1.704 }, // slot 3: Red base (facing 2.322)
  { x: 99.185, y: -146.672, z: 0.139 }, // slot 4: Red base exterior
  { x: 100.961, y: -146.249, z: 0.292 }, // slot 5: Red base exterior
  { x: 43.914, y: -80.679, z: 1.704 }, // slot 6: Blue base (facing -1.047)
  { x: 41.539, y: -82.788, z: 1.705 }, // slot 7: Blue base (facing -1.047)
  { x: 38.126, y: -82.837, z: 1.704 }, // slot 8: Blue base (facing -1.995)
  { x: 44.147, y: -77.478, z: 1.705 }, // slot 9: Blue base (facing 0.411)
  { x: 39.59, y: -89.477, z: 0.085 }, // slot 10: Blue base exterior
  { x: 38.027, y: -89.639, z: 0.035 }, // slot 11: Blue base exterior
  { x: 92.336, y: -160.963, z: 1.704 }, // slot 12: Red base
  { x: 93.965, y: -161.083, z: 1.704 }, // slot 13: Red base
  { x: 97.29, y: -163.536, z: 1.704 }, // slot 14: Red base
  { x: 99.343, y: -161.351, z: 1.704 }, // slot 15: Red base
];
const MAX_OBJECT_INDEX = 511; // 9-bit (0..510; 511 = OBJECT_INDEX_NONE)

export interface PlayerWorldState {
  playerIndex: number;
  name: string;
  team: number;
  colorIndex: number; // player+0x60: 0..17 FFA profile armor color index (from CH0 0x0e color0)
  objectIndex: number;
  position: Vec3;
  floorZ: number;
  groundNx: number;
  groundNy: number;
  groundNz: number;
  vx: number;
  vy: number;
  vz: number;
  crouchScale: number; // puVar4[0x143]: 0 = standing, 1 = crouched
  crouchBlocked: boolean; // param_2[1] / outputFlags & 4: uncrouch blocked by ceiling
  airborne: boolean;
  landingType: -1 | 0 | 1; // obj+0x508: -1 = none, 0 = soft, 1 = hard
  landingTimer: number; // obj+0x4d0: ticks elapsed since landing
  landingDuration: number; // obj+0x4d1: recovery duration in ticks
  jumpTimer: number; // ticks since last jump takeoff; must be > 5 to jump
  wasJumpPressed: boolean;
  lastTeleportFlag: number; // player+0x70: netgame_flags index (-1 = cleared)
  bodyVitality: number; // obj+0xe0: normalized (1.0 = full, < 0.0 = dead)
  shieldVitality: number; // obj+0xe4: normalized (1.0 = full, 0.0 = depleted)
  shieldRechargeDelay: number; // obj+0x104: ticks remaining before shield recharge
  cannotDie?: boolean; // obj+0x107 & 8: prevents death when bodyVitality reaches 0
  teleporterBlockedCooldown: number; // DAT_005f555c: 120-tick cooldown for "Teleporter exit blocked"
  ticksSinceShieldDamage: number; // obj+0xfc
  ticksSinceBodyDamage: number; // obj+0x100
  damageFlags: number; // obj+0x106: 0x04 = dead, 0x08 = shield depleted
  dead: boolean; // synced with (damageFlags & 0x04) !== 0
  respawnTimer: number; // ticks remaining until respawn
  respawnPenaltyGrowth: number; // FUN_0045bba0 accumulating penalty (max 5 * growth)
  kills: number;
  deaths: number;
  suicides: number;
  betrayals: number;
  multikillCount: number; // player+0x98
  lastKillTick: number; // player+0x9a
  killingSpree: number; // player+0x96
  recentAttackers: RecentAttackerRecord[]; // up to 4 entries, 180-tick window
  lastBetrayalTick: number; // player+0xe4 for sv_tk_grace
  raceLap: number;
  raceNextCheckpoint: number;
  raceLapStartTick: number;
  raceBestLapTicks: number;
  raceCheckpointsPassed: number;
  vitalityDirty: boolean;
  lastSyncedShieldVitality: number;
  lastSyncedBodyVitality: number;
  yaw: number;
  pitch: number;
  digitalThrottle: DigitalThrottle;
  controlFlags: number;
  weaponIndex: number;
  weaponIndexUpdatedByInput?: boolean;
  grenadeIndex: number;
  weapons: WeaponRuntimeState[];
  grenadeCounts: { frag: number; plasma: number };
  meleeCooldown: number;
  grenadeThrowCooldownTicks: number;
  prevControlFlags: number;
  vehicleId: number | null; // obj+0x11c
  seatIndex: number; // obj+0x2f0 (-1 when unseated)
  vehicleExitAnimTicks: number; // >0 while playing 0x1b exit animation (still attached until 0)
  vehicleActionCooldownTicks: number; // >0 during post-enter / post-exit E-key cooldown
  lastVehicleId: number | null; // unit+0x32c (written on exit for 90-tick anti-splatter grace)
  lastVehicleExitTick: number; // unit+0x330 (gameTick written on exit)
  lastVehicleContactId: number | null; // obj+0x4d4
  lastVehicleContactTimer: number; // obj+0x4d3 (60 ticks)
  splatterCooldownVehicleId: number | null; // biped+0x32c (FUN_004f24b0)
  splatterCooldownTicks: number; // 90-tick same-vehicle anti-splatter cooldown
  vehicleExitGraceVehicleId: number | null; // brief grace against push-impulse from just-exited vehicle
  vehicleExitGraceTicks: number;
  speedMultiplier: number; // player+0x6c (1.0f default; scaled by Slayer/Oddball/catchup)
  camoTimer: number; // active camo remaining ticks (1350 = 45s)
  camoLevel: number; // obj+0x37c (0.0 = visible, 1.0 = fully cloaked)
  camoVisibility: number; // 1.0 = visible, 0.05 = cloaked
  camoBrokenTimer: number; // legacy break timer
  overshieldChargeTicks: number; // 60-tick charge-up immunity ticks
  holdingSkull: boolean; // Oddball carrier flag
  oddballHoldTicks: number; // Oddball `DAT_0064c0bc` hold ticks
  score: number; // per-player gametype score
  updateTickCount: number;
  localSeq: number; // 5-bit (incremented only when 0x23 is emitted)
  updateId: number; // 6-bit (most recent 0x0d updateId = N)
  prevUpdateId: number; // 6-bit (previous tick's updateId = N - 1)
  prevPosition: Vec3; // authoritative position from tick N - 1
  inputTickCounter: number; // processed 0x0d tick counter
  remoteSeq: number; // 3-bit (remote_player_update_sequence_number, advances +1 mod 8 per emitted 0x29/0x2a)
  remoteUpdateId: number; // 6-bit (advances +1 mod 64 per emitted 0x26/0x29/0x2a remote tick)
  baselineId: number; // 1-bit (remote_player_action_update_baseline_id)
}

export interface RemotePlayerSyncPacket {
  msgId: 0x26 | 0x29 | 0x2a;
  targetPlayerIndex: number;
  objectIndex: number;
  recipientSlots: number[];
  payload: Buffer;
}

export interface WorldStateOptions {
  spawnPoints?: readonly MapSpawnPoint[];
  physicsConfig?: Partial<BipedPhysicsConfig>;
  combatConfig?: MapCombatConfig;
  defaultLoadout?: readonly string[];
  teleporters?: readonly TeleporterFlag[];
  vehicles?: MapVehicleData;
  equipment?: MapEquipmentData;
  gametype?: GametypeMode;
  slayerHandicapEnabled?: boolean;
  catchupSpeedEnabled?: boolean;
  oddballSpeedMode?: OddballSpeedMode;
  respawnDelayTicks?: number;
  teamPlay?: boolean;
  debugSpawn?: boolean;
  gameVariant?: Partial<GameVariantConfig>;
  svTkBan?: number;
  svTkGraceTicks?: number;
  raceCheckpoints?: readonly Vec3[];
  onPlayerDamaged?: (
    player: PlayerWorldState,
    rawDamage: number,
    shieldVitality: number,
    bodyVitality: number,
    cause: DamageCause,
  ) => void;
  onPlayerDied?: (player: PlayerWorldState, cause: DamageCause) => void;
  onPlayerRespawned?: (
    player: PlayerWorldState,
    newUnitHandle: number,
    spawnPoint: MapSpawnPoint,
  ) => void;
}

export class WorldState {
  private readonly players = new Map<number, PlayerWorldState>();
  private readonly usedObjectIndices = new Set<number>();
  private nextObjectIndex = 1;
  private readonly slayerScoresA = new Array<number>(16).fill(0);
  private readonly slayerScoresB = new Array<number>(16).fill(0);
  private readonly floorSampler: SbspFloorSampler | null;
  private readonly spawnPoints: readonly MapSpawnPoint[];
  private readonly hasMapSpawns: boolean;
  private readonly debugSpawn: boolean;
  private readonly teleporters: readonly TeleporterFlag[];
  readonly physics: BipedPhysicsConfig;
  readonly combatConfig: MapCombatConfig;
  readonly defaultLoadout: readonly string[];
  readonly activeProjectiles: ActiveProjectile[] = [];
  private nextProjectileId = 1;
  readonly vehicles = new Map<number, VehicleWorldState>();
  private readonly resolvedVehiclePairs = new Set<number>();
  readonly respawnDelayTicks: number;
  readonly teamPlay: boolean;
  readonly equipmentSpawners: EquipmentSpawnerState[] = [];
  readonly maxFragGrenades: number;
  readonly maxPlasmaGrenades: number;
  gametype: GametypeMode;
  slayerHandicapEnabled: boolean;
  catchupSpeedEnabled: boolean;
  oddballSpeedMode: OddballSpeedMode;
  readonly teamScores = [0, 0];
  readonly ctfFlags = new Map<number, CtfFlagState>();
  oddball: OddballState;
  koth: KothState;
  race: RaceState;
  gameVariant: GameVariantConfig;
  readonly svTkBan: number;
  readonly svTkGraceTicks: number;
  gameTick = 0;
  matchState: 0 | 1 | 2 | 3 = MATCH_STATE_ACTIVE;
  matchStateTimer = 0;
  readonly droppedWeapons: DroppedWeaponEntity[] = [];
  readonly corpses: DeadCorpseEntity[] = [];
  private spawnRngSeed = 0x13579bdf;
  private rngState = 0x12345678;
  private readonly groundAccelPerTick: number;
  private readonly sneakAccelPerTick: number;
  private readonly airAccelPerTick: number;
  private readonly softLandingVelocity: number;
  private readonly hardLandingVelocity: number;
  private readonly maxFallVelocity: number;
  private readonly softLandingMaxDurationTicks: number;
  private readonly hardLandingMaxDurationTicks: number;
  private readonly pendingEvents: WorldLifecycleEvent[] = [];
  private readonly onPlayerDamagedCb?: WorldStateOptions["onPlayerDamaged"];
  private readonly onPlayerDiedCb?: WorldStateOptions["onPlayerDied"];
  private readonly onPlayerRespawnedCb?: WorldStateOptions["onPlayerRespawned"];

  constructor(floorSampler: SbspFloorSampler | null = null, options: WorldStateOptions = {}) {
    this.floorSampler = floorSampler;
    this.debugSpawn = options.debugSpawn ?? false;
    this.teleporters = options.teleporters ?? floorSampler?.teleporters ?? [];
    this.onPlayerDamagedCb = options.onPlayerDamaged;
    this.onPlayerDiedCb = options.onPlayerDied;
    this.onPlayerRespawnedCb = options.onPlayerRespawned;
    const explicitSpawns = options.spawnPoints;
    const samplerSpawns = floorSampler?.spawnPoints;
    if (explicitSpawns && explicitSpawns.length > 0) {
      this.spawnPoints = explicitSpawns;
      this.hasMapSpawns = true;
    } else if (samplerSpawns && samplerSpawns.length > 0) {
      this.spawnPoints = samplerSpawns;
      this.hasMapSpawns = true;
    } else {
      this.spawnPoints = BLOODGULCH_SPAWN_POINTS.map((pt) => ({
        x: pt.x,
        y: pt.y,
        z: pt.z,
        facing: 0,
        teamIndex: 0,
        bspIndex: 0,
        type0: 0,
        type1: 0,
        type2: 0,
        type3: 0,
      }));
      this.hasMapSpawns = false;
    }

    const baseCfg = floorSampler?.physicsConfig ?? DEFAULT_BIPED_PHYSICS_CONFIG;
    this.physics = options.physicsConfig ? { ...baseCfg, ...options.physicsConfig } : { ...baseCfg };
    this.combatConfig = options.combatConfig ?? floorSampler?.combatConfig ?? DEFAULT_COMBAT_CONFIG;
    this.defaultLoadout = options.defaultLoadout ?? [
      "weapons\\pistol\\pistol",
      "weapons\\assault rifle\\assault rifle",
    ];
    this.respawnDelayTicks = options.respawnDelayTicks ?? 90;
    this.teamPlay = options.teamPlay ?? false;
    this.groundAccelPerTick = Math.fround(this.physics.runAccelPerSec * TICK_DT);
    this.sneakAccelPerTick = Math.fround(this.physics.sneakAccelPerSec * TICK_DT);
    this.airAccelPerTick = Math.fround(this.physics.airborneAccelPerSec * TICK_DT);
    this.softLandingVelocity = Math.fround(this.physics.softLandingVelocityPerSec * TICK_DT);
    this.hardLandingVelocity = Math.fround(this.physics.hardLandingVelocityPerSec * TICK_DT);
    this.maxFallVelocity = Math.fround(this.physics.maxFallVelocityPerSec * TICK_DT);
    this.softLandingMaxDurationTicks = Math.fround(
      Math.fround(this.physics.softLandingMaxDurationSec) * 30.0,
    );
    this.hardLandingMaxDurationTicks = Math.fround(
      Math.fround(this.physics.hardLandingMaxDurationSec) * 30.0,
    );

    const vehicleData = options.vehicles ?? floorSampler?.vehicles;
    if (vehicleData && vehicleData.spawns.length > 0) {
      for (const sp of vehicleData.spawns) {
        if (!sp.def) continue;
        this.spawnVehicle(sp);
      }
    }

    const equipData = options.equipment ?? floorSampler?.equipment;
    this.maxFragGrenades = equipData?.maxFragGrenades ?? GRENADE_MAX_COUNT;
    this.maxPlasmaGrenades = equipData?.maxPlasmaGrenades ?? GRENADE_MAX_COUNT;
    this.gametype = options.gametype ?? "slayer";
    const defaultVariant = createDefaultGameVariant(this.gametype, this.teamPlay);
    this.gameVariant = options.gameVariant
      ? {
          ...defaultVariant,
          ...options.gameVariant,
          ctf: { ...defaultVariant.ctf, ...options.gameVariant.ctf },
          slayer: { ...defaultVariant.slayer, ...options.gameVariant.slayer },
          oddball: { ...defaultVariant.oddball, ...options.gameVariant.oddball },
          koth: { ...defaultVariant.koth, ...options.gameVariant.koth },
          race: { ...defaultVariant.race, ...options.gameVariant.race },
        }
      : defaultVariant;
    this.svTkBan = options.svTkBan ?? DEFAULT_SV_TK_BAN;
    this.svTkGraceTicks = options.svTkGraceTicks ?? DEFAULT_SV_TK_GRACE_TICKS;
    this.slayerHandicapEnabled = options.slayerHandicapEnabled ?? false;
    this.catchupSpeedEnabled = options.catchupSpeedEnabled ?? false;
    this.oddballSpeedMode = options.oddballSpeedMode ?? "normal";

    if (equipData && equipData.spawns.length > 0) {
      for (const sp of equipData.spawns) {
        const perm = this.selectWeightedPermutation(sp.collection?.permutations ?? []);
        const wDef = perm?.itemClass === "weap"
          ? this.combatConfig.weaponsByDatum.get(perm.itemDatum) ?? null
          : null;
        this.equipmentSpawners.push({
          index: sp.index,
          objectIndex: this.allocateObjectIndex(),
          spawn: sp,
          active: true,
          respawnTicks: 0,
          activePermutation: perm,
          activeWeaponDef: wDef,
          activeWeaponAmmoLoaded: wDef ? wDef.magSize : 0,
          activeWeaponAmmoReserve: wDef ? wDef.magInitial : 0,
        });
      }
    }

    const gtFlags: readonly GametypeFlag[] = equipData?.gametypeFlags ?? [];
    for (const f of gtFlags) {
      if (f.type === NETGAME_FLAG_CTF_FLAG && !this.ctfFlags.has(f.channel)) {
        this.ctfFlags.set(f.channel, {
          team: f.channel,
          homePosition: { x: f.x, y: f.y, z: f.z },
          position: { x: f.x, y: f.y, z: f.z },
          carrierPlayerIndex: null,
          atHome: true,
          dropResetTicks: 0,
        });
      }
    }
    const oddballFlag = gtFlags.find((f) => f.type === NETGAME_FLAG_ODDBALL);
    const obPos = oddballFlag
      ? { x: oddballFlag.x, y: oddballFlag.y, z: oddballFlag.z }
      : { x: this.spawnPoints[0].x, y: this.spawnPoints[0].y, z: this.spawnPoints[0].z };
    this.oddball = {
      homePosition: { ...obPos },
      position: { ...obPos },
      carrierPlayerIndex: null,
      dropResetTicks: 0,
    };
    const hillFlags = gtFlags.filter((f) => f.type === NETGAME_FLAG_KING_HILL);
    const hills =
      hillFlags.length > 0
        ? hillFlags.map((f) => ({ x: f.x, y: f.y, z: f.z }))
        : [{ x: this.spawnPoints[0].x, y: this.spawnPoints[0].y, z: this.spawnPoints[0].z }];
    this.koth = {
      hills,
      activeHillIndex: 0,
      hillRadius: KOTH_HILL_RADIUS,
      hillMoveTimer: 0,
      hillMoveIntervalTicks: this.gameVariant.koth?.movingHill ? KOTH_MOVING_HILL_INTERVAL_TICKS : 0,
      contested: false,
      hillState: 0,
      controlTicks: new Map<number, number>(),
      teamControlTicks: [0, 0],
    };
    const raceFlags = gtFlags
      .filter((f) => f.type === NETGAME_FLAG_RACE_TRACK)
      .slice(0, RACE_MAX_CHECKPOINTS)
      .map((f) => ({ x: f.x, y: f.y, z: f.z }));
    const raceCheckpoints = options.raceCheckpoints
      ? options.raceCheckpoints.slice(0, RACE_MAX_CHECKPOINTS).map((c) => ({ ...c }))
      : raceFlags;
    this.race = {
      checkpoints: raceCheckpoints,
      order: this.gameVariant.race?.order ?? 0,
      bestLapTicks: new Array<number>(16).fill(0),
      laps: new Array<number>(16).fill(0),
      checkpointIndices: new Array<number>(16).fill(0),
    };
  }

  private nextRandom(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) & 0xffffff) / 0x1000000;
  }

  selectWeightedPermutation(perms: readonly ItemPermutationDef[]): ItemPermutationDef | null {
    if (perms.length === 0) return null;
    if (perms.length === 1) return perms[0];
    let total = 0;
    for (const perm of perms) {
      total += perm.weight > 0 ? perm.weight : 0;
    }
    if (total <= 0) return perms[0];
    let r = this.nextRandom() * total;
    for (const perm of perms) {
      const w = perm.weight > 0 ? perm.weight : 0;
      if (r < w) return perm;
      r -= w;
    }
    return perms[perms.length - 1];
  }

  spawnVehicle(spawn: VehicleSpawn): VehicleWorldState {
    const def = spawn.def!;
    const objectIndex = this.allocateObjectIndex();
    const id = objectIndex;
    const yaw = spawn.rotation.yaw;
    const pitch = spawn.rotation.pitch;
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const seatCount = Math.max(1, def.seats.length);
    let spawnZ = spawn.position.z;
    const isUnoccupiedHover =
      def.type === VEHICLE_TYPE_GHOST && !!(def.physics?.massPoints && def.physics.massPoints.length >= 3);
    const spawnClearance = isUnoccupiedHover
      ? computePhysicsMassPointClearance(def.physics)
      : computeVehicleGroundClearance(def);
    let spawnedGrounded = false;
    if (this.floorSampler) {
      const floorSample = this.floorSampler.sampleFloor(
        spawn.position.x,
        spawn.position.y,
        spawn.position.z + 1.0,
        2.0,
      );
      if (floorSample) {
        const restZ = Math.fround(floorSample.z + spawnClearance);
        if (spawnZ <= restZ + 0.05) {
          spawnedGrounded = true;
        }
        if (spawnZ < restZ) {
          spawnZ = restZ;
        }
      }
    } else if (def.physics?.massPoints && def.physics.massPoints.length >= 3) {
      // Flat z = 0 ground plane in synthetic tests without a BSP floorSampler
      const restZ = Math.fround(spawnClearance);
      if (spawnZ <= restZ + 0.05) {
        spawnedGrounded = true;
      }
      if (spawnZ < restZ) {
        spawnZ = restZ;
      }
    }
    const weapons: WeaponRuntimeState[] = [];
    const weaponObjectIndices: [number, number, number, number] = [0, 0, 0, 0];
    const builtInDatums = def.weaponDatums ?? [];
    for (let i = 0; i < Math.min(4, builtInDatums.length); i++) {
      const wDatum = builtInDatums[i];
      if (!wDatum || wDatum === 0xffffffff) continue;
      const wObjIdx = this.allocateObjectIndex();
      const wDef: WeaponDef =
        this.combatConfig.weaponsByDatum.get(wDatum) ??
        DEFAULT_COMBAT_CONFIG.weaponsByDatum.get(wDatum) ?? {
          datum: wDatum,
          tagIndex: wDatum & 0xffff,
          name: `vehicle_weapon_${i}`,
          magInitial: 0,
          magMax: 0,
          magSize: 0,
          chamberTimeSec: 0,
          rpsMin: 5.0,
          rpsMax: 5.0,
          projectilesPerShot: 1,
          minErr: 0,
          err: 0,
          projectileDatum: 0xffffffff,
          meleeDamageDatum: 0xffffffff,
          isBattery: true,
        };
      weapons.push({
        objectIndex: wObjIdx,
        definitionIndex: wDatum,
        def: wDef,
        roundsLoaded: wDef.magSize,
        roundsReserve: wDef.magInitial,
        heat: 0,
        age: 1.0,
        reloadTimer: 0,
        fireCooldown: 0,
      });
      weaponObjectIndices[weapons.length - 1] = wObjIdx;
    }

    const v: VehicleWorldState = {
      id,
      objectIndex,
      def,
      spawnPosition: { x: spawn.position.x, y: spawn.position.y, z: spawnZ },
      spawnForward: { x: Math.fround(cosP * cosY), y: Math.fround(cosP * sinY), z: Math.fround(sinP) },
      spawnUp: { x: 0, y: 0, z: 1 },
      lastOccupiedTick: this.gameTick,
      position: { x: spawn.position.x, y: spawn.position.y, z: spawnZ },
      velocity: { x: 0, y: 0, z: 0 },
      forward: { x: Math.fround(cosP * cosY), y: Math.fround(cosP * sinY), z: Math.fround(sinP) },
      up: { x: 0, y: 0, z: 1 },
      angularVelocity: { x: 0, y: 0, z: 0 },
      prevPosition: { x: spawn.position.x, y: spawn.position.y, z: spawnZ },
      prevVelocity: { x: 0, y: 0, z: 0 },
      prevForward: { x: Math.fround(cosP * cosY), y: Math.fround(cosP * sinY), z: Math.fround(sinP) },
      prevUp: { x: 0, y: 0, z: 1 },
      prevAngularVelocity: { x: 0, y: 0, z: 0 },
      throttle: 0,
      slide: 0,
      steer: 0,
      hoverPower: 0,
      hoverFrac: 0,
      atRest: spawnedGrounded,
      sleepTimer: 0,
      groundContacts: spawnedGrounded ? 3 : 0,
      overturnedGroundTicks: 0,
      forceImmediateSync05: false,
      pendingSleepSync05: false,
      lastSync05Tick: -1,
      lastSync05AtRest: spawnedGrounded,
      sync05Seq: 0,
      extForce: { x: 0, y: 0, z: 0 },
      extTorque: { x: 0, y: 0, z: 0 },
      flags: 0,
      flipDir: 0,
      flipTimer: 0,
      occupants: new Array<number | null>(seatCount).fill(null),
      weapons,
      weaponObjectIndices,
    };
    this.vehicles.set(id, v);
    return v;
  }

  getVehicle(id: number): VehicleWorldState | undefined {
    return this.vehicles.get(id);
  }

  getAllVehicles(): VehicleWorldState[] {
    return Array.from(this.vehicles.values());
  }

  get spawnPointCount(): number {
    return this.spawnPoints.length;
  }

  getSpawnPoint(slotIndex: number): MapSpawnPoint {
    const idx = ((slotIndex % this.spawnPoints.length) + this.spawnPoints.length) % this.spawnPoints.length;
    return { ...this.spawnPoints[idx] };
  }

  allocateObjectIndex(): number {
    for (let attempt = 0; attempt < MAX_OBJECT_INDEX; attempt++) {
      const idx = this.nextObjectIndex;
      this.nextObjectIndex = (this.nextObjectIndex + 1) % MAX_OBJECT_INDEX;
      if (idx === 0) {
        continue;
      }
      if (!this.usedObjectIndices.has(idx)) {
        this.usedObjectIndices.add(idx);
        return idx;
      }
    }
    throw new Error("WorldState: exhausted 9-bit object_index pool");
  }

  freeObjectIndex(objectIndex: number): void {
    this.usedObjectIndices.delete(objectIndex);
  }

  getSpawnPosition(slotIndex: number): Vec3 {
    const pt = this.getSpawnPoint(slotIndex);
    return { x: pt.x, y: pt.y, z: pt.z };
  }

  spawnPlayer(playerIndex: number, name: string, team: number, colorIndex = 0): PlayerWorldState {
    const existing = this.players.get(playerIndex);
    if (existing) {
      return existing;
    }
    const normalizedColor =
      Number.isFinite(colorIndex) && colorIndex >= 0 && colorIndex !== 0xffff
        ? Math.min(17, Math.trunc(colorIndex))
        : 0;
    const spawnPt = this.debugSpawn
      ? this.getSpawnPoint(playerIndex)
      : this.selectWeightedSpawnPoint(playerIndex, team);
    const spawnPos: Vec3 = { x: spawnPt.x, y: spawnPt.y, z: spawnPt.z };
    const spawnSample = this.floorSampler
      ? this.floorSampler.sampleFloor(
          spawnPos.x,
          spawnPos.y,
          spawnPos.z,
          undefined,
          this.physics.maxWalkableNormalZ,
        )
      : null;
    const state: PlayerWorldState = {
      playerIndex,
      name,
      team,
      colorIndex: normalizedColor,
      objectIndex: this.allocateObjectIndex(),
      position: spawnPos,
      floorZ: spawnPos.z,
      groundNx: spawnSample && spawnSample.walkable ? spawnSample.nx : 0,
      groundNy: spawnSample && spawnSample.walkable ? spawnSample.ny : 0,
      groundNz: spawnSample && spawnSample.walkable ? spawnSample.nz : 1,
      vx: 0,
      vy: 0,
      vz: 0,
      crouchScale: 0,
      crouchBlocked: false,
      airborne: false,
      landingType: -1,
      landingTimer: 0,
      landingDuration: 0,
      jumpTimer: JUMP_COOLDOWN_TICKS + 1,
      wasJumpPressed: false,
      lastTeleportFlag: -1,
      bodyVitality: 1.0,
      shieldVitality: (this.gameVariant.flags & UNIVERSAL_FLAG_NO_SHIELDS) !== 0 ? 0.0 : 1.0,
      shieldRechargeDelay: 0,
      teleporterBlockedCooldown: 0,
      ticksSinceShieldDamage: 0,
      ticksSinceBodyDamage: 0,
      damageFlags: 0,
      dead: false,
      respawnTimer: 0,
      respawnPenaltyGrowth: 0,
      kills: 0,
      deaths: 0,
      suicides: 0,
      betrayals: 0,
      multikillCount: 0,
      lastKillTick: -9999,
      killingSpree: 0,
      recentAttackers: [],
      lastBetrayalTick: -9999,
      raceLap: 0,
      raceNextCheckpoint: 0,
      raceLapStartTick: this.gameTick,
      raceBestLapTicks: 0,
      raceCheckpointsPassed: 0,
      vitalityDirty: false,
      lastSyncedShieldVitality: (this.gameVariant.flags & UNIVERSAL_FLAG_NO_SHIELDS) !== 0 ? 0.0 : 1.0,
      lastSyncedBodyVitality: 1.0,
      yaw: this.hasMapSpawns ? spawnPt.facing : 0,
      pitch: 0,
      digitalThrottle: { forward: false, back: false, left: false, right: false },
      controlFlags: 0,
      weaponIndex: 0,
      grenadeIndex: 0,
      weapons: this.createDefaultLoadout(),
      grenadeCounts:
        (this.gameVariant.flags & UNIVERSAL_FLAG_INFINITE_GRENADES) !== 0
          ? { frag: this.maxFragGrenades, plasma: this.maxPlasmaGrenades }
          : { frag: 2, plasma: 2 },
      meleeCooldown: 0,
      grenadeThrowCooldownTicks: 0,
      prevControlFlags: 0,
      vehicleId: null,
      seatIndex: -1,
      vehicleExitAnimTicks: 0,
      vehicleActionCooldownTicks: 0,
      lastVehicleId: null,
      lastVehicleExitTick: -1,
      lastVehicleContactId: null,
      lastVehicleContactTimer: 0,
      splatterCooldownVehicleId: null,
      splatterCooldownTicks: 0,
      vehicleExitGraceVehicleId: null,
      vehicleExitGraceTicks: 0,
      speedMultiplier: 1.0,
      camoTimer: (this.gameVariant.flags & UNIVERSAL_FLAG_INVISIBLE_PLAYERS) !== 0 ? 9999999 : 0,
      camoLevel: (this.gameVariant.flags & UNIVERSAL_FLAG_INVISIBLE_PLAYERS) !== 0 ? 1.0 : 0.0,
      camoVisibility: (this.gameVariant.flags & UNIVERSAL_FLAG_INVISIBLE_PLAYERS) !== 0 ? 0.05 : 1.0,
      camoBrokenTimer: 0,
      overshieldChargeTicks: 0,
      holdingSkull: false,
      oddballHoldTicks: 0,
      score: 0,
      updateTickCount: 0,
      localSeq: 0,
      updateId: 0,
      prevUpdateId: 0,
      prevPosition: { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z },
      inputTickCounter: 0,
      remoteSeq: 0,
      remoteUpdateId: 0,
      baselineId: 0,
    };
    this.players.set(playerIndex, state);
    return state;
  }

  removePlayer(playerIndex: number): PlayerWorldState | null {
    const state = this.players.get(playerIndex);
    if (!state) {
      return null;
    }
    // Clear vehicle occupancy if the disconnecting player was seated
    if (state.vehicleId !== null) {
      const veh = this.vehicles.get(state.vehicleId);
      if (veh && state.seatIndex >= 0 && state.seatIndex < veh.occupants.length) {
        veh.occupants[state.seatIndex] = null;
      }
      state.vehicleId = null;
      state.seatIndex = -1;
      state.vehicleExitAnimTicks = 0;
    }
    // Drop any carried objectives (CTF flag / Oddball)
    for (const flag of this.ctfFlags.values()) {
      if (flag.carrierPlayerIndex === playerIndex) {
        flag.carrierPlayerIndex = null;
        flag.position = { x: state.position.x, y: state.position.y, z: state.position.z };
        flag.atHome = false;
        flag.dropResetTicks = CTF_FLAG_AUTO_RESET_TICKS;
      }
    }
    if (this.oddball && this.oddball.carrierPlayerIndex === playerIndex) {
      this.oddball.carrierPlayerIndex = null;
      this.oddball.position = { x: state.position.x, y: state.position.y, z: state.position.z };
      this.oddball.dropResetTicks = ODDBALL_DROP_RESET_TICKS;
    }
    // Clear stuck projectiles referencing this player
    for (const proj of this.activeProjectiles) {
      if (proj.stuckToPlayerIndex === playerIndex) {
        proj.stuckToPlayerIndex = null;
      }
    }
    // Clear any pending dead / respawn state
    state.dead = false;
    state.respawnTimer = 0;
    state.holdingSkull = false;

    this.freeObjectIndex(state.objectIndex);
    for (const w of state.weapons) {
      this.freeObjectIndex(w.objectIndex);
    }
    this.players.delete(playerIndex);
    return state;
  }

  getPlayer(playerIndex: number): PlayerWorldState | undefined {
    return this.players.get(playerIndex);
  }

  getAllPlayers(): PlayerWorldState[] {
    return Array.from(this.players.values());
  }

  /**
   * Returns `0x10` Slayer scoreboard arrays in verified wire order:
   * field 0 (`+0x40`) = team scores (`16 × u32`), field 1 (`+0x00`) = player scores (`16 × u32`).
   */
  getSlayerScores(): { teamScores: number[]; playerScores: number[] } {
    const teamScores = new Array<number>(16).fill(0);
    for (let i = 0; i < Math.min(16, this.teamScores.length); i++) {
      teamScores[i] = this.teamScores[i] ?? 0;
    }
    return {
      teamScores,
      playerScores: this.getPlayerScoresSnapshot(),
    };
  }

  applyInput(playerIndex: number, input: DecodedClientInput0d): void {
    const p = this.players.get(playerIndex);
    if (!p) {
      return;
    }
    p.prevUpdateId = p.updateId;
    p.updateId = input.updateId & 0x3f;
    if (input.updateTickCount !== undefined) p.updateTickCount = input.updateTickCount;
    if (input.controlFlags !== undefined) p.controlFlags = input.controlFlags;
    if (input.yaw !== undefined && Number.isFinite(input.yaw)) p.yaw = input.yaw;
    if (input.pitch !== undefined && Number.isFinite(input.pitch)) p.pitch = input.pitch;
    if (input.digitalThrottle !== undefined) {
      p.digitalThrottle = {
        forward: Boolean(input.digitalThrottle.forward),
        back: Boolean(input.digitalThrottle.back),
        left: Boolean(input.digitalThrottle.left),
        right: Boolean(input.digitalThrottle.right),
      };
    }
    p.weaponIndexUpdatedByInput = false;
    if (
      input.weaponIndex !== undefined &&
      input.weaponIndex >= 0 &&
      input.weaponIndex < p.weapons.length
    ) {
      if (input.weaponIndex !== p.weaponIndex) {
        this.interruptWeaponReload(p, p.weapons[p.weaponIndex]);
        p.weaponIndex = input.weaponIndex;
        p.weaponIndexUpdatedByInput = true;
      }
    }
    if (input.grenadeIndex !== undefined) p.grenadeIndex = input.grenadeIndex;
  }

  /**
   * Advances a single player by one 30 Hz tick matching `haloceded.exe`
   * `FUN_0050eff0` -> `FUN_00510ff0` -> `FUN_004f08f0`/`FUN_004f00f0` ->
   * `FUN_00510cb0`/`FUN_00510d10`:
   *
   * 1. Snapshot start-of-tick `crouchScale` and compute sweep `pillHeight`.
   * 2. Compute desired velocity & clamp acceleration from start-of-tick
   *    `crouchScale`; apply gravity if airborne BEFORE sweep; ramp
   *    `crouchScale` and compute airborne crouch-shift offset `local614`.
   * 3. Sweep `sweepDisp = (vx, vy, vz + local614)` using start-of-tick
   *    `pillHeight` against unified 3D wall + underside/ceiling contacts
   *    (1-plane slide, 2-plane crease, 3-plane stop), then subtract `local614`
   *    back out of `p.vz`.
   * 4. Check standing headroom when uncrouching (if blocked, stay crouched and
   *    skip jump step), then run jump timer & ground-normal takeoff impulse.
   */
  stepPlayer(playerIndex: number): PlayerWorldState | undefined {
    const p = this.players.get(playerIndex);
    if (!p) {
      return undefined;
    }

    if (p.dead) {
      p.respawnTimer -= 1;
      if (p.respawnTimer <= 0) {
        this.respawnPlayer(p);
      }
      p.inputTickCounter += 1;
      return p;
    }

    if (p.lastVehicleContactTimer > 0) {
      p.lastVehicleContactTimer -= 1;
      if (p.lastVehicleContactTimer === 0) {
        p.lastVehicleContactId = null;
      }
    }
    if (p.vehicleExitGraceTicks > 0) {
      p.vehicleExitGraceTicks -= 1;
      if (p.vehicleExitGraceTicks === 0) {
        p.vehicleExitGraceVehicleId = null;
      }
    }
    if (p.vehicleActionCooldownTicks > 0) {
      p.vehicleActionCooldownTicks -= 1;
    }

    const wasInVehicle = p.vehicleId !== null;
    let handledVehAction = false;
    let handledGroundSwap = false;
    const actionPressed =
      (p.controlFlags & CONTROL_FLAG_ACTION) !== 0 &&
      (p.prevControlFlags & CONTROL_FLAG_ACTION) === 0;
    if (actionPressed) {
      handledVehAction = this.handleVehicleAction(p);
      if (!handledVehAction) {
        handledGroundSwap = this.trySwapGroundWeapon(p);
      }
    }

    if (handledVehAction && wasInVehicle && p.vehicleId === null) {
      // Preserve exact 1x inherited vehicle velocity (wu/tick) on the exit tick
      // without double-stepping biped movement or colliding with the exited vehicle.
      p.prevControlFlags = p.controlFlags;
      p.inputTickCounter += 1;
      return p;
    }

    if (p.vehicleId !== null) {
      const veh = this.vehicles.get(p.vehicleId);
      if (veh) {
        if (this.isPlayerDrivingVehicle(p)) {
          if (veh.driverInputDriven) {
            this.clearResolvedVehiclePairsFor(veh.id);
          }
          this.resolveVehicleCollisionsFor(veh);
          this.stepVehicle(veh);
          veh.driverInputDriven = true;
        }
        // Overturned auto-eject with 4-tick grace hysteresis (`haloceded.exe:0x0050b0c0`):
        // if `stepVehicle` already ejected `p`, or if `veh.up.z < 0 && groundContacts > 0`
        // persisted for `VEHICLE_OVERTURNED_EJECT_TICKS` consecutive ticks,
        // detach immediately and emit `0x09 immediate_exit = 1`.
        if (p.vehicleId === null) {
          p.prevControlFlags = p.controlFlags;
          p.inputTickCounter += 1;
          return p;
        }
        if (
          veh.up.z < 0.0 &&
          veh.groundContacts > 0 &&
          veh.overturnedGroundTicks >= VEHICLE_OVERTURNED_EJECT_TICKS
        ) {
          this.forceEjectFromVehicle(p);
          p.prevControlFlags = p.controlFlags;
          p.inputTickCounter += 1;
          return p;
        }
        if (p.vehicleExitAnimTicks > 0) {
          p.vehicleExitAnimTicks -= 1;
          if (p.vehicleExitAnimTicks === 0) {
            // `case 0x1b` completion (`haloceded.exe:0x005173b0` -> `FUN_0051e5d0(unit, 1, 1, 1)`):
            // detach, run safe-exit wall check, inherit 1x vehicle velocity, NO second 0x09.
            this.completeVehicleExitDetach(p);
            p.prevControlFlags = p.controlFlags;
            p.inputTickCounter += 1;
            return p;
          }
          // Still playing 0x1b exit animation: remain attached to vehicle without firing/steering.
          p.position = { x: veh.position.x, y: veh.position.y, z: veh.position.z };
          p.prevPosition = { x: veh.position.x, y: veh.position.y, z: veh.position.z };
          p.vx = veh.velocity.x;
          p.vy = veh.velocity.y;
          p.vz = veh.velocity.z;
          p.airborne = false;
          p.prevControlFlags = p.controlFlags;
          p.inputTickCounter += 1;
          return p;
        }
        p.position = { x: veh.position.x, y: veh.position.y, z: veh.position.z };
        p.prevPosition = { x: veh.position.x, y: veh.position.y, z: veh.position.z };
        p.vx = veh.velocity.x;
        p.vy = veh.velocity.y;
        p.vz = veh.velocity.z;
        p.airborne = false;
        this.stepSeatedVehicleCombat(p, veh);
        p.prevControlFlags = p.controlFlags;
        p.inputTickCounter += 1;
        return p;
      }
      p.vehicleId = null;
      p.seatIndex = -1;
      p.vehicleExitAnimTicks = 0;
    }

    // Step 1: Start-of-tick snapshot (position, ground state, crouchScale, pillHeight).
    const prevPos: Vec3 = { x: p.position.x, y: p.position.y, z: p.position.z };
    p.prevPosition = prevPos;

    const onGroundBefore = !p.airborne;
    const crouching = (p.controlFlags & CONTROL_FLAG_CROUCH) !== 0;
    const cfg = this.physics;
    const startCrouchScale = Math.fround(p.crouchScale);
    const invC = Math.fround(1.0 - startCrouchScale);
    const pillHeight = Math.fround(
      cfg.standingHeight +
        Math.fround(Math.fround(cfg.crouchHeight - cfg.standingHeight) * startCrouchScale),
    );

    // Step 2: Desired velocity, acceleration clamp, airborne gravity BEFORE sweep,
    // and crouch ramp + local614 displacement.
    // Normalize 4-bit digital_throttle onto the unit circle with haloce.exe 0x0055c560 deadzone (tx² + ty² < 0.010000001).
    let fwd = (p.digitalThrottle.forward ? 1 : 0) - (p.digitalThrottle.back ? 1 : 0);
    let strafe = (p.digitalThrottle.left ? 1 : 0) - (p.digitalThrottle.right ? 1 : 0);
    const thrLenSq = fwd * fwd + strafe * strafe;
    if (thrLenSq >= THROTTLE_DEADZONE_SQ) {
      const thrLen = Math.sqrt(thrLenSq);
      fwd = Math.fround(fwd / thrLen);
      strafe = Math.fround(strafe / thrLen);
    } else {
      fwd = 0;
      strafe = 0;
    }

    // Interpolate run/sneak speeds independently along forward and strafe axes (FUN_0050eff0).
    const fwdMaxPerSec =
      fwd > 0
        ? Math.fround(
            Math.fround(cfg.sneakForwardSpeed * startCrouchScale) +
              Math.fround(cfg.runForwardSpeed * invC),
          )
        : Math.fround(
            Math.fround(cfg.sneakBackwardSpeed * startCrouchScale) +
              Math.fround(cfg.runBackwardSpeed * invC),
          );
    const strafeMaxPerSec = Math.fround(
      Math.fround(cfg.sneakSidewaysSpeed * startCrouchScale) +
        Math.fround(cfg.runSidewaysSpeed * invC),
    );

    const speedMult = Math.fround(p.speedMultiplier);
    const localFwd = Math.fround(Math.fround(Math.fround(fwd * fwdMaxPerSec) * speedMult) * TICK_DT);
    const localStrafe = Math.fround(Math.fround(Math.fround(strafe * strafeMaxPerSec) * speedMult) * TICK_DT);

    // Forward along (cosY, sinY), left strafe along (-sinY, cosY) — matches FUN_00510ff0.
    const cosY = Math.fround(Math.cos(p.yaw));
    const sinY = Math.fround(Math.sin(p.yaw));
    const horizVx = Math.fround(Math.fround(cosY * localFwd) - Math.fround(sinY * localStrafe));
    const horizVy = Math.fround(Math.fround(sinY * localFwd) + Math.fround(cosY * localStrafe));

    // Hard-landing movement lock (FUN_0050eff0 lines 152-158):
    // Zero desired horizontal velocity so grounded accel decelerates the biped
    // toward 0 while still stepping the crouch ramp normally.
    const desiredVx = p.landingType === 1 ? 0 : horizVx;
    const desiredVy = p.landingType === 1 ? 0 : horizVy;
    const desiredLocalFwd = p.landingType === 1 ? 0 : localFwd;
    const desiredLocalStrafe = p.landingType === 1 ? 0 : localStrafe;

    // Ramp velocity toward desired velocity clamped by ground (lerped run/sneak) or air accel.
    const maxAccel = onGroundBefore
      ? Math.fround(
          Math.fround(this.sneakAccelPerTick * startCrouchScale) +
            Math.fround(this.groundAccelPerTick * invC),
        )
      : this.airAccelPerTick;

    if (onGroundBefore && p.groundNz > 0.0001) {
      // Grounded tangent-plane projection & asymmetric slope scaling (FUN_00510ff0).
      const desiredSpeed = Math.fround(Math.hypot(desiredLocalFwd, desiredLocalStrafe));
      let dirX = desiredVx;
      let dirY = desiredVy;
      let dirZ = -(dirX * p.groundNx + dirY * p.groundNy) / p.groundNz || 0;
      const dirLen = Math.hypot(dirX, dirY, dirZ);
      if (dirLen >= 0.0001) {
        dirX = Math.fround(dirX / dirLen);
        dirY = Math.fround(dirY / dirLen);
        dirZ = Math.fround(dirZ / dirLen);
      } else {
        dirX = 0;
        dirY = 0;
        dirZ = 0;
      }

      const scaledSpeed = Math.fround(desiredSpeed * Math.fround(computeSlopeSpeedScale(dirZ, cfg)));
      const targetVx = Math.fround(dirX * scaledSpeed);
      const targetVy = Math.fround(dirY * scaledSpeed);
      const targetVz = Math.fround(dirZ * scaledSpeed);

      const dvx = Math.fround(targetVx - p.vx);
      const dvy = Math.fround(targetVy - p.vy);
      const dvz = Math.fround(targetVz - p.vz);
      const dvLen = Math.hypot(dvx, dvy, dvz);
      if (dvLen <= maxAccel) {
        p.vx = targetVx;
        p.vy = targetVy;
        p.vz = targetVz;
      } else if (dvLen > 0) {
        const scale = Math.fround(maxAccel / dvLen);
        p.vx = Math.fround(p.vx + Math.fround(dvx * scale));
        p.vy = Math.fround(p.vy + Math.fround(dvy * scale));
        p.vz = Math.fround(p.vz + Math.fround(dvz * scale));
      }
    } else if (onGroundBefore && p.groundNz <= 0.0001) {
      // Vertical-plane climbing movement branch (FUN_00510ff0 0x00511050..0x00511150).
      // Project the 3D aim vector onto the ladder tangent plane to form (fwdVec, leftVec).
      const nx = p.groundNx;
      const ny = p.groundNy;
      const nz = p.groundNz;
      const cosP = Math.fround(Math.cos(p.pitch));
      const sinP = Math.fround(Math.sin(p.pitch));
      const aimX = Math.fround(cosP * cosY);
      const aimY = Math.fround(cosP * sinY);
      const aimZ = sinP;

      const aimDotN = aimX * nx + aimY * ny + aimZ * nz;
      let fwdX = aimX - aimDotN * nx;
      let fwdY = aimY - aimDotN * ny;
      let fwdZ = aimZ - aimDotN * nz;
      let fwdLen = Math.hypot(fwdX, fwdY, fwdZ);
      if (fwdLen < 1e-4) {
        // Fallback: project world-up (0, 0, 1) onto the ladder plane.
        fwdX = -nz * nx;
        fwdY = -nz * ny;
        fwdZ = 1 - nz * nz;
        fwdLen = Math.hypot(fwdX, fwdY, fwdZ);
      }
      if (fwdLen >= 1e-4) {
        fwdX /= fwdLen;
        fwdY /= fwdLen;
        fwdZ /= fwdLen;
      } else {
        fwdX = 0;
        fwdY = 0;
        fwdZ = 1;
      }

      // leftVec = normalize(cross(n, fwdVec))
      let leftX = ny * fwdZ - nz * fwdY;
      let leftY = nz * fwdX - nx * fwdZ;
      let leftZ = nx * fwdY - ny * fwdX;
      const leftLen = Math.hypot(leftX, leftY, leftZ);
      if (leftLen >= 1e-4) {
        leftX /= leftLen;
        leftY /= leftLen;
        leftZ /= leftLen;
      } else {
        leftX = 0;
        leftY = 0;
        leftZ = 0;
      }

      const rawX = fwdX * desiredLocalFwd + leftX * desiredLocalStrafe;
      const rawY = fwdY * desiredLocalFwd + leftY * desiredLocalStrafe;
      const rawZ = fwdZ * desiredLocalFwd + leftZ * desiredLocalStrafe;
      const rawLen = Math.hypot(rawX, rawY, rawZ);
      const desiredSpeed = Math.fround(Math.hypot(desiredLocalFwd, desiredLocalStrafe));

      let dirX = 0;
      let dirY = 0;
      let dirZ = 0;
      if (rawLen >= 0.0001) {
        dirX = Math.fround(rawX / rawLen);
        dirY = Math.fround(rawY / rawLen);
        dirZ = Math.fround(rawZ / rawLen);
      }

      const scaledSpeed = Math.fround(desiredSpeed * Math.fround(computeSlopeSpeedScale(dirZ, cfg)));
      const targetVx = Math.fround(dirX * scaledSpeed);
      const targetVy = Math.fround(dirY * scaledSpeed);
      const targetVz = Math.fround(dirZ * scaledSpeed);

      const dvx = Math.fround(targetVx - p.vx);
      const dvy = Math.fround(targetVy - p.vy);
      const dvz = Math.fround(targetVz - p.vz);
      const dvLen = Math.hypot(dvx, dvy, dvz);
      if (dvLen <= maxAccel) {
        p.vx = targetVx;
        p.vy = targetVy;
        p.vz = targetVz;
      } else if (dvLen > 0) {
        const scale = Math.fround(maxAccel / dvLen);
        p.vx = Math.fround(p.vx + Math.fround(dvx * scale));
        p.vy = Math.fround(p.vy + Math.fround(dvy * scale));
        p.vz = Math.fround(p.vz + Math.fround(dvz * scale));
      }
    } else {
      // Airborne branch of FUN_00510ff0: 2D horizontal velocity ramp, then
      // subtract gravity (-_DAT_005ad5bc) BEFORE collision sweep.
      const dvx = Math.fround(desiredVx - p.vx);
      const dvy = Math.fround(desiredVy - p.vy);
      const dvLen = Math.hypot(dvx, dvy);
      if (dvLen <= maxAccel) {
        p.vx = desiredVx;
        p.vy = desiredVy;
      } else if (dvLen > 0) {
        const scale = Math.fround(maxAccel / dvLen);
        p.vx = Math.fround(p.vx + Math.fround(dvx * scale));
        p.vy = Math.fround(p.vy + Math.fround(dvy * scale));
      }
      if (p.airborne) {
        p.vz = Math.fround(p.vz - GRAVITY_PER_TICK_SQ);
      }
    }

    const preSweepVx = p.vx;
    const preSweepVy = p.vy;
    const preSweepVz = p.vz;

    // Ramp crouch transition factor puVar4[0x143] by bipd+0x4cc (1/6) per tick (FUN_0050eff0).
    let nextCrouchScale = startCrouchScale;
    let deltaCrouchScale = 0;
    if (crouching) {
      const rem = Math.fround(1.0 - startCrouchScale);
      if (rem <= cfg.crouchTransitionPerTick) {
        nextCrouchScale = 1.0;
        deltaCrouchScale = rem;
      } else {
        nextCrouchScale = Math.fround(startCrouchScale + cfg.crouchTransitionPerTick);
        deltaCrouchScale = cfg.crouchTransitionPerTick;
      }
    } else {
      const rem = Math.fround(-startCrouchScale);
      if (rem >= -cfg.crouchTransitionPerTick) {
        nextCrouchScale = 0.0;
        deltaCrouchScale = rem;
      } else {
        nextCrouchScale = Math.fround(startCrouchScale - cfg.crouchTransitionPerTick);
        deltaCrouchScale = Math.fround(-cfg.crouchTransitionPerTick);
      }
    }
    p.crouchScale = nextCrouchScale;

    // Airborne crouch-jump height offset (local_614 in FUN_0050eff0).
    const local614 =
      p.airborne && Math.abs(deltaCrouchScale) > 0.01
        ? Math.fround(Math.fround(cfg.standingHeight - cfg.crouchHeight) * deltaCrouchScale)
        : 0;

    // Step 3: Unified 3D sweep with local614 folded into sweepDisp.z using the
    // start-of-tick pillHeight, then subtract local614 back out of p.vz.
    // When grounded (onGroundBefore), subtract DAT_0056b088 (0.0078125f = 1/128)
    // along n_ground BEFORE calling resolvePillCollision (haloceded.exe FUN_00510ff0
    // 0x00511681). This presses the capsule into walkable slopes on downhill ticks so
    // it stays grounded cleanly, while naturally carrying -0.0078125 * n_ground into
    // outVel/outPos when walking off a ledge and hitting nothing.
    const stickBiasX = onGroundBefore ? Math.fround(p.groundNx * GROUND_STICK_BIAS) : 0;
    const stickBiasY = onGroundBefore ? Math.fround(p.groundNy * GROUND_STICK_BIAS) : 0;
    const stickBiasZ = onGroundBefore ? Math.fround(p.groundNz * GROUND_STICK_BIAS) : 0;
    const sweepDisp = {
      x: Math.fround(p.vx - stickBiasX),
      y: Math.fround(p.vy - stickBiasY),
      z: Math.fround(Math.fround(p.vz + local614) - stickBiasZ),
    };

    let lastHits: PillHit[] = [];
    let lastFloorSample: FloorSample | null = null;

    if (this.floorSampler) {
      const dynamicCapsules: DynamicCapsuleObstacle[] = [];
      for (const other of this.players.values()) {
        if (other.playerIndex === p.playerIndex || other.dead || other.vehicleId !== null) continue;
        const otherHeight = Math.fround(
          cfg.standingHeight +
            Math.fround(Math.fround(cfg.crouchHeight - cfg.standingHeight) * Math.fround(other.crouchScale)),
        );
        dynamicCapsules.push({
          x: other.position.x,
          y: other.position.y,
          z: other.position.z,
          radius: cfg.bipedRadius,
          height: otherHeight,
          objectId: other.objectIndex,
        });
      }

      const dynamicVehicles: DynamicVehicleCollObstacle[] = [];
      for (const veh of this.vehicles.values()) {
        if (p.vehicleExitGraceVehicleId === veh.id && p.vehicleExitGraceTicks > 0) {
          continue;
        }
        dynamicVehicles.push(this.buildVehicleCollObstacle(veh));
      }

      const pillRes = this.floorSampler.resolvePillCollisionSwept(
        prevPos,
        sweepDisp,
        cfg.bipedRadius,
        pillHeight,
        true,
        dynamicCapsules.length > 0 ? dynamicCapsules : undefined,
        undefined,
        dynamicVehicles.length > 0 ? dynamicVehicles : undefined,
      );
      lastHits = pillRes.hits;

      const nextX = Math.fround(pillRes.x);
      const nextY = Math.fround(pillRes.y);
      const nextZ = Math.fround(pillRes.z);
      p.position.x = nextX;
      p.position.y = nextY;
      p.position.z = nextZ;

      const cvx = Math.fround(pillRes.outVx);
      const cvy = Math.fround(pillRes.outVy);
      const cvz = Math.fround(Math.fround(pillRes.outVz) - local614);
      p.vx = Math.abs(cvx) < 1e-7 ? 0 : cvx;
      p.vy = Math.abs(cvy) < 1e-7 ? 0 : cvy;
      p.vz = Math.abs(cvz) < 1e-7 ? 0 : cvz;

      // Grounded contact selection matching haloceded.exe FUN_00510ff0 (0x00511e00..0x005120a8):
      // Prefer walkable contacts (hit.nz >= MAX_WALKABLE_NORMAL_Z) or climbable surfaces
      // ((hit.surfaceFlags & 0x04) !== 0) with pushDot <= 0.5.
      const moveLen2D = Math.hypot(desiredVx, desiredVy);
      const hasMoveDir2D = moveLen2D >= 0.0001;
      const desiredDirX = hasMoveDir2D ? desiredVx / moveLen2D : 0;
      const desiredDirY = hasMoveDir2D ? desiredVy / moveLen2D : 0;

      let bestWalkable: PillHit | null = null;
      let bestScore = -Infinity;
      let bestIsClimbable = false;
      let syntheticFallback: PillHit | null = null;
      for (const hit of lastHits) {
        if (hit.source === "synthetic_up") {
          syntheticFallback = hit;
          continue;
        }
        const isClimbable = ((hit.surfaceFlags ?? 0) & SURFACE_FLAG_CLIMBABLE) !== 0;
        if (isClimbable) {
          const pushDot = desiredDirX * hit.nx + desiredDirY * hit.ny;
          if (pushDot > 0.5) {
            continue;
          }
        } else if (hit.nz < cfg.maxWalkableNormalZ) {
          continue;
        }
        if (hasMoveDir2D) {
          const score = -(p.vx * hit.nx + p.vy * hit.ny + p.vz * hit.nz);
          if (
            !bestWalkable ||
            (isClimbable && !bestIsClimbable) ||
            (isClimbable === bestIsClimbable && score > bestScore)
          ) {
            bestWalkable = hit;
            bestScore = score;
            bestIsClimbable = isClimbable;
          }
        } else if (
          !bestWalkable ||
          (isClimbable && !bestIsClimbable) ||
          (isClimbable === bestIsClimbable && hit.nz > bestWalkable.nz)
        ) {
          bestWalkable = hit;
          bestIsClimbable = isClimbable;
        }
      }
      if (!bestWalkable && syntheticFallback) {
        bestWalkable = syntheticFallback;
      }

      if (bestWalkable) {
        p.airborne = false;
        p.groundNx = Math.fround(bestWalkable.nx);
        p.groundNy = Math.fround(bestWalkable.ny);
        p.groundNz = Math.fround(bestWalkable.nz);
        p.floorZ = nextZ;
      } else {
        p.airborne = true;
        p.groundNx = 0;
        p.groundNy = 0;
        p.groundNz = 1;
        const below = this.floorSampler.sampleFloorZ(nextX, nextY, nextZ);
        p.floorZ = below !== null ? below : -Infinity;
      }

      if (process.env.DEBUG_COLLISION === "1") {
        lastFloorSample = this.floorSampler.sampleFloor(
          nextX,
          nextY,
          prevPos.z,
          undefined,
          cfg.maxWalkableNormalZ,
        );
      }
    } else {
      // No floorSampler (infinite flat plane test mode): do not carry the
      // DAT_0056b088 pre-sweep ground-stick bias into persistent velocity.
      p.position.x = Math.fround(prevPos.x + p.vx);
      p.position.y = Math.fround(prevPos.y + p.vy);
      if (p.airborne) {
        p.position.z = Math.fround(prevPos.z + Math.fround(p.vz + local614));
      }
      p.vz = Math.fround(p.vz);

      if (p.airborne && p.position.z <= p.floorZ) {
        p.position.z = Math.fround(p.floorZ);
        p.vz = 0;
        p.airborne = false;
      } else if (!p.airborne) {
        p.position.z = Math.fround(p.floorZ);
      }
    }

    // Landing recovery trigger (FUN_00510ac0) and tick-down (FUN_00510bb0).
    if (!onGroundBefore && !p.airborne) {
      const impactSpeed = Math.max(
        0,
        -(preSweepVx * p.groundNx + preSweepVy * p.groundNy + preSweepVz * p.groundNz),
      );
      if (impactSpeed >= this.softLandingVelocity) {
        if (impactSpeed < this.hardLandingVelocity) {
          const den = this.hardLandingVelocity - this.softLandingVelocity;
          if (den > 0) {
            const t = Math.min(1, Math.max(0, (impactSpeed - this.softLandingVelocity) / den));
            p.landingType = 0;
            p.landingTimer = 0;
            p.landingDuration = Math.trunc(this.softLandingMaxDurationTicks * t);
          }
        } else {
          const den = this.maxFallVelocity - this.hardLandingVelocity;
          if (den > 0) {
            const t = Math.min(1, Math.max(0, (impactSpeed - this.hardLandingVelocity) / den));
            p.landingType = 1;
            p.landingTimer = 0;
            p.landingDuration = Math.trunc(this.hardLandingMaxDurationTicks * t);
          }
        }
      }

      // Fall damage (FUN_00510510)
      if (impactSpeed > cfg.fallDamageMinVelPerTick) {
        const den = cfg.fallDamageHarmfulVelPerTick - cfg.fallDamageMinVelPerTick;
        const scale = den > 0
          ? Math.min(1, Math.max(0, (impactSpeed - cfg.fallDamageMinVelPerTick) / den))
          : 1;
        const damage = (1 - scale) * cfg.fallingDamageLower + cfg.fallingDamageUpperMin * scale;
        this.applyDamage(p, damage, { cause: "fall" });
      } else if (preSweepVz < -cfg.fallDamageMaxVelPerTick) {
        this.applyDamage(p, cfg.distanceDamageLower, { cause: "distance" });
      }
    } else if (!p.airborne && p.landingType !== -1) {
      p.landingTimer += 1;
      if (p.landingTimer >= p.landingDuration) {
        p.landingType = -1;
      }
    }
    if (!p.airborne && p.landingType !== -1 && p.landingDuration <= 0) {
      p.landingType = -1;
    }

    if (p.dead) {
      p.inputTickCounter += 1;
      return p;
    }

    // Per-tick shield stun countdown & recharge (coll+0x10c * 30 stun ticks, 1 / (30 * coll+0x110) rate)
    p.ticksSinceShieldDamage += 1;
    p.ticksSinceBodyDamage += 1;
    if ((this.gameVariant.flags & UNIVERSAL_FLAG_NO_SHIELDS) === 0 && p.shieldVitality < 1.0) {
      if (p.shieldRechargeDelay > 0) {
        p.shieldRechargeDelay -= 1;
        if (p.shieldRechargeDelay === 0) {
          // Stun expired: emit 0x04 with shield_stunned = 0 (haloce.exe:0x0055e900 / 0x004f0e20)
          p.lastSyncedShieldVitality = p.shieldVitality;
          p.lastSyncedBodyVitality = Math.max(0, p.bodyVitality);
          p.vitalityDirty = false;
          this.pendingEvents.push({
            type: "vitality",
            playerIndex: p.playerIndex,
            objectIndex: p.objectIndex,
            bodyVitality: Math.max(0, p.bodyVitality),
            shieldVitality: p.shieldVitality,
            damageFlags: p.damageFlags,
            shieldStunned: false,
            applyShield: false,
          });
        }
      } else if ((p.damageFlags & 0x14) === 0 && cfg.shieldRechargeTimeTicks > 0) {
        p.shieldVitality = Math.min(
          1.0,
          Math.fround(p.shieldVitality + 1.0 / cfg.shieldRechargeTimeTicks),
        );
        if (p.shieldVitality > 0) {
          p.damageFlags &= ~0x08;
        }
        if (p.shieldVitality >= 1.0) {
          p.damageFlags &= ~0x1000;
        } else {
          p.damageFlags |= 0x1000;
        }
        const hitFull = p.shieldVitality >= 1.0 && p.lastSyncedShieldVitality < 1.0;
        const periodicDue =
          p.ticksSinceShieldDamage % SHIELD_SYNC_INTERVAL_TICKS === 0 &&
          p.shieldVitality !== p.lastSyncedShieldVitality;
        if (hitFull || periodicDue) {
          p.lastSyncedShieldVitality = p.shieldVitality;
          p.lastSyncedBodyVitality = Math.max(0, p.bodyVitality);
          p.vitalityDirty = false;
          this.pendingEvents.push({
            type: "vitality",
            playerIndex: p.playerIndex,
            objectIndex: p.objectIndex,
            bodyVitality: Math.max(0, p.bodyVitality),
            shieldVitality: p.shieldVitality,
            damageFlags: p.damageFlags,
            shieldStunned: false,
            applyShield: false,
          });
        }
      }
    } else if (p.vitalityDirty) {
      p.lastSyncedShieldVitality = p.shieldVitality;
      p.lastSyncedBodyVitality = Math.max(0, p.bodyVitality);
      p.vitalityDirty = false;
      this.pendingEvents.push({
        type: "vitality",
        playerIndex: p.playerIndex,
        objectIndex: p.objectIndex,
        bodyVitality: Math.max(0, p.bodyVitality),
        shieldVitality: p.shieldVitality,
        damageFlags: p.damageFlags,
        shieldStunned: p.shieldRechargeDelay > 0,
        applyShield: p.overshieldChargeTicks > 0,
      });
    }

    // Step 4: Uncrouch headroom check (outputFlags & 4 in FUN_00510ff0).
    // When startCrouchScale > 0 and crouch is released (including the final 1/6 -> 0 tick),
    // verify standing-height clearance against ceiling geometry. If blocked, stay crouched and skip jump step.
    let crouchBlocked = false;
    if (startCrouchScale > 0 && !crouching && this.floorSampler) {
      if (
        !this.floorSampler.hasStandingHeadroom(
          p.position,
          cfg.bipedRadius,
          cfg.standingHeight,
        )
      ) {
        crouchBlocked = true;
        p.crouchScale = startCrouchScale;
      }
    }
    p.crouchBlocked = crouchBlocked;

    // Jump initiation runs AFTER integration & headroom check
    // (FUN_0050eff0 -> FUN_00510cb0 -> FUN_00510d10).
    // Skipped when crouchBlocked (outputFlags & 4).
    const jumpPressed = (p.controlFlags & CONTROL_FLAG_JUMP) !== 0;
    if (!crouchBlocked && !p.airborne) {
      if (p.jumpTimer < 127) {
        p.jumpTimer += 1;
      }
      if (jumpPressed && p.jumpTimer > JUMP_COOLDOWN_TICKS) {
        // FUN_00510d10: apply (jumpVel - dot(v, up)) * up along the object's up vector
        // obj+0x80..88 = (0, 0, 1) for a biped — NOT the ground surface normal.
        if (p.vz < cfg.jumpVelocityPerTick) {
          p.vz = cfg.jumpVelocityPerTick;
        }
        p.airborne = true;
        p.jumpTimer = 0;
      }
    }
    p.wasJumpPressed = jumpPressed;

    // Teleporter update (`FUN_0045cf60`, docs/physics/08_teleporters.md §4.5)
    this.updatePlayerTeleporters(p);

    // Powerup timers & auto-pickups
    this.updatePlayerPowerupsAndPickups(p);

    // Combat input update (firing, reload, weapon swap, melee, grenade throw).
    // Pressing E (0x0040, or 0x4040 = ACTION | EXCHANGE_WEAPON) must NEVER swap carried
    // weapon slots; when out of range of vehicles/ground weapons on foot, it falls back to
    // reload (0x0400) per HALO_CE_NETWORK_SPEC.md §4.2.
    const suppressExchangeWeapon =
      handledVehAction || handledGroundSwap || (p.controlFlags & CONTROL_FLAG_ACTION) !== 0;
    const actionReloadFallback = actionPressed && !handledVehAction && !handledGroundSwap;
    this.stepPlayerCombat(p, suppressExchangeWeapon, actionReloadFallback);
    if ((p.controlFlags & CONTROL_FLAG_PRIMARY_TRIGGER) !== 0 && p.camoTimer > 0) {
      const active = p.weapons[p.weaponIndex];
      const dmg = active?.def.projectile?.damageEffect?.activeCamoDamage ?? 0.25;
      p.camoLevel = Math.fround(Math.max(0.0, p.camoLevel - (dmg > 0 ? dmg : 1.0)));
      p.camoVisibility = Math.fround(Math.max(0.05, 1.0 - p.camoLevel));
    }
    this.stepGametypeRulesForPlayer(p);
    p.prevControlFlags = p.controlFlags;

    p.inputTickCounter += 1;

    if (process.env.DEBUG_COLLISION === "1") {
      const floorSrc = lastFloorSample?.source ?? "none";
      if (
        lastHits.length > 0 ||
        floorSrc.startsWith("scen:") ||
        crouchBlocked ||
        p.airborne ||
        p.airborne === onGroundBefore
      ) {
        const floorNz = lastFloorSample ? lastFloorSample.nz.toFixed(3) : "n/a";
        const floorZ = lastFloorSample ? lastFloorSample.z.toFixed(3) : p.floorZ.toFixed(3);
        const hitStr = lastHits
          .map(
            (h) =>
              `${h.source ?? "?"} n=(${h.nx.toFixed(2)},${h.ny.toFixed(2)},${h.nz.toFixed(2)}) int=${h.isInterior ? 1 : 0}`,
          )
          .join(", ");
        console.log(
          `[COLL] tick=${p.inputTickCounter} pos=(${p.position.x.toFixed(3)},${p.position.y.toFixed(3)},${p.position.z.toFixed(3)}) vel=(${p.vx.toFixed(4)},${p.vy.toFixed(4)},${p.vz.toFixed(4)}) crouch=${p.crouchScale.toFixed(2)} air=${p.airborne ? 1 : 0} floor=${floorSrc}(nz=${floorNz},z=${floorZ}) hits=[${hitStr}]`,
        );
      }
    }

    return p;
  }

  /**
   * Per-tick teleporter update matching retail `haloceded.exe` `FUN_0045cf60`
   * (`docs/physics/08_teleporters.md` §4.5).
   */
  private updatePlayerTeleporters(p: PlayerWorldState): void {
    if (p.teleporterBlockedCooldown > 0) {
      p.teleporterBlockedCooldown -= 1;
    }
    const flags = this.teleporters;
    if (flags.length === 0) {
      return;
    }

    // 1. Spatial clearance (1.0 wu sphere): clear lastTeleportFlag once player leaves.
    if (p.lastTeleportFlag !== -1) {
      const prev = flags.find((f) => f.index === p.lastTeleportFlag);
      if (!prev) {
        p.lastTeleportFlag = -1;
      } else {
        const dx = p.position.x - prev.x;
        const dy = p.position.y - prev.y;
        const dz = p.position.z - prev.z;
        if (dx * dx + dy * dy + dz * dz > 1.0) {
          p.lastTeleportFlag = -1;
        }
      }
    }

    // 2. Entrance trigger (0.5 wu 3D sphere, distSq <= 0.25): first type === 6 match.
    let src: TeleporterFlag | null = null;
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i];
      if (f.type !== NETGAME_FLAG_TELEPORT_FROM) {
        continue;
      }
      const dx = p.position.x - f.x;
      const dy = p.position.y - f.y;
      const dz = p.position.z - f.z;
      if (dx * dx + dy * dy + dz * dz <= 0.25) {
        src = f;
        break;
      }
    }
    if (!src || src.index === p.lastTeleportFlag) {
      return;
    }

    // 3. Exit lookup: first type === 7 flag with matching channel.
    let dst: TeleporterFlag | null = null;
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i];
      if (f.type === NETGAME_FLAG_TELEPORT_TO && f.channel === src.channel) {
        dst = f;
        break;
      }
    }
    if (!dst) {
      return;
    }

    // 4. Exit occupancy check (no telefrag): cylinder/capsule overlap against other players.
    const r = this.physics.bipedRadius;
    const minDistHorizSq = (2 * r) * (2 * r);
    const pHeight = Math.fround(
      this.physics.standingHeight +
        Math.fround(this.physics.crouchHeight - this.physics.standingHeight) * p.crouchScale,
    );
    for (const other of this.players.values()) {
      if (other.playerIndex === p.playerIndex || other.dead) {
        continue;
      }
      const dx = other.position.x - dst.x;
      const dy = other.position.y - dst.y;
      if (dx * dx + dy * dy > minDistHorizSq) {
        continue;
      }
      const oHeight = Math.fround(
        this.physics.standingHeight +
          Math.fround(this.physics.crouchHeight - this.physics.standingHeight) * other.crouchScale,
      );
      if (other.position.z + oHeight >= dst.z && dst.z + pHeight >= other.position.z) {
        if (p.teleporterBlockedCooldown === 0) {
          p.teleporterBlockedCooldown = 120;
        }
        return; // Blocked exit: do not telefrag
      }
    }

    // 4b. Exit occupancy check against live vehicles (FUN_004efd80(0x200380, ...)).
    for (const veh of this.vehicles.values()) {
      const vehRadius = veh.def.name.includes("scorpion") ? 1.8 : 1.1;
      const minVehDistSq = (vehRadius + r) * (vehRadius + r);
      const dx = veh.position.x - dst.x;
      const dy = veh.position.y - dst.y;
      if (dx * dx + dy * dy <= minVehDistSq) {
        const dz = Math.abs(veh.position.z - dst.z);
        if (dz <= pHeight + 1.0) {
          if (p.teleporterBlockedCooldown === 0) {
            p.teleporterBlockedCooldown = 120;
          }
          return; // Blocked exit by vehicle
        }
      }
    }

    // 5. Teleport & facing delta; preserve velocity, airborne, ground normal, landingType.
    p.position.x = Math.fround(dst.x);
    p.position.y = Math.fround(dst.y);
    p.position.z = Math.fround(dst.z);
    p.yaw = Math.fround(p.yaw + (dst.facing - src.facing));

    // 6. Anti-loop record (1.0 wu sphere): first type === 6 flag within distSq <= 1.0 of dst.
    let nearestReturn = -1;
    for (let i = 0; i < flags.length; i++) {
      const f = flags[i];
      if (f.type !== NETGAME_FLAG_TELEPORT_FROM) {
        continue;
      }
      const dx = dst.x - f.x;
      const dy = dst.y - f.y;
      const dz = dst.z - f.z;
      if (dx * dx + dy * dy + dz * dz <= 1.0) {
        nearestReturn = f.index;
        break;
      }
    }
    p.lastTeleportFlag = nearestReturn;
  }

  /**
   * Drains and returns all queued lifecycle events in emission order.
   */
  drainEvents(): WorldLifecycleEvent[] {
    if (this.pendingEvents.length === 0) {
      return [];
    }
    return this.pendingEvents.splice(0, this.pendingEvents.length);
  }

  private createDefaultLoadout(): WeaponRuntimeState[] {
    const out: WeaponRuntimeState[] = [];
    for (const name of this.defaultLoadout) {
      const def = this.combatConfig.weapons[name] ?? DEFAULT_COMBAT_CONFIG.weapons[name];
      if (!def) continue;
      out.push({
        objectIndex: this.allocateObjectIndex(),
        definitionIndex: def.datum,
        def,
        roundsLoaded: def.isBattery ? 0 : def.magSize,
        roundsReserve: def.isBattery ? 0 : Math.max(0, def.magInitial - def.magSize),
        heat: 0,
        age: def.isBattery ? 1 : 0,
        reloadTimer: 0,
        fireCooldown: 0,
      });
    }
    return out;
  }

  private getPillHeight(p: PlayerWorldState): number {
    const cfg = this.physics;
    return Math.fround(
      cfg.standingHeight +
        Math.fround(Math.fround(cfg.crouchHeight - cfg.standingHeight) * Math.fround(p.crouchScale)),
    );
  }

  /**
   * Interrupts an in-progress weapon reload (melee / grenade / swap / drop).
   * Matches `haloceded.exe` `FUN_004b1940` (§4.2):
   * - If `> 50%` elapsed (`reloadTimer * 2 < reloadTicksTotal`), completes the reload (`0x2d` + `0x03`).
   * - Otherwise cancels the reload without transferring ammo (`0x2e`).
   */
  interruptWeaponReload(p: PlayerWorldState, w: WeaponRuntimeState | undefined): void {
    if (!w || w.reloadTimer <= 0 || w.def.isBattery) return;
    const total = Math.max(1, w.reloadTicksTotal ?? w.reloadTimer);
    const pastHalfway = w.reloadTimer * 2 < total;
    w.reloadTimer = 0;
    w.reloadTicksTotal = 0;
    if (pastHalfway) {
      const needed = w.def.magSize - w.roundsLoaded;
      const transfer = Math.min(needed, w.roundsReserve);
      w.roundsLoaded += transfer;
      w.roundsReserve -= transfer;
      if (w.roundsLoaded > 0) {
        this.pendingEvents.push({
          type: "weapon_reloaded",
          playerIndex: p.playerIndex,
          objectIndex: p.objectIndex,
          weaponObjectId: w.objectIndex,
          magazineIndex: 0,
          roundsLoaded: w.roundsLoaded,
          roundsReserve: w.roundsReserve,
          age: w.def.isBattery ? w.age : 0,
        });
      } else {
        this.pendingEvents.push({
          type: "weapon_reload_interrupted",
          playerIndex: p.playerIndex,
          objectIndex: p.objectIndex,
          weaponObjectId: w.objectIndex,
          magazineIndex: 0,
          roundsReserve: w.roundsReserve,
          roundsLoaded: w.roundsLoaded,
        });
      }
    } else {
      this.pendingEvents.push({
        type: "weapon_reload_interrupted",
        playerIndex: p.playerIndex,
        objectIndex: p.objectIndex,
        weaponObjectId: w.objectIndex,
        magazineIndex: 0,
        roundsReserve: w.roundsReserve,
        roundsLoaded: w.roundsLoaded,
      });
    }
  }

  stepPlayerCombat(
    p: PlayerWorldState,
    suppressExchangeWeapon = false,
    actionReloadFallback = false,
  ): void {
    if (p.dead) return;
    const prev = p.prevControlFlags;
    const cur = p.controlFlags;
    const rising = (mask: number) => (cur & mask) !== 0 && (prev & mask) === 0;

    if (p.meleeCooldown > 0) p.meleeCooldown -= 1;
    if (p.grenadeThrowCooldownTicks > 0) p.grenadeThrowCooldownTicks -= 1;

    // Tick active weapon cooldowns/reload and cool down all carried weapons using tag-driven rates
    for (let i = 0; i < p.weapons.length; i++) {
      const w = p.weapons[i];
      if (w.fireCooldown > 0) w.fireCooldown -= 1;

      const overheatThreshold =
        (w.def.overheatThreshold ?? 0) > 0 ? w.def.overheatThreshold! : 1.0;
      const heatRecoveryThreshold =
        (w.def.heatRecoveryThreshold ?? 0) > 0 ? w.def.heatRecoveryThreshold! : 0.25;
      const activeCoolingPerTick =
        ((w.def.heatLossPerSecond ?? 0) > 0 ? w.def.heatLossPerSecond! : 1.0) / 30;
      const passiveCoolingPerTick =
        ((w.def.passiveHeatLossPerSecond ?? 0) > 0 ? w.def.passiveHeatLossPerSecond! : 0.45) / 30;

      if (!w.overheated && w.def.isBattery && w.heat >= overheatThreshold) {
        w.overheated = true;
      }
      if (w.heat > 0) {
        const coolingRate = w.overheated ? activeCoolingPerTick : passiveCoolingPerTick;
        w.heat = Math.max(0, w.heat - coolingRate);
      }
      if (w.overheated && w.heat <= heatRecoveryThreshold) {
        w.overheated = false;
      }

      if (i !== p.weaponIndex) {
        const accelSec = w.def.accelerationTimeSec ?? w.def.triggers?.[0]?.accelerationTimeSec ?? 0;
        if (accelSec > 0 && (w.triggerRamp ?? 0) > 0) {
          const nextRamp = (w.triggerRamp ?? 0) - 1 / (accelSec * 30);
          w.triggerRamp = nextRamp <= 1e-6 ? 0 : nextRamp;
        } else {
          w.triggerRamp = 0;
        }
        if ((w.spreadError ?? 0) > 0) {
          const nextErr = (w.spreadError ?? 0) - 1 / WEAPON_SPREAD_BLOOM_DECAY_TICKS;
          w.spreadError = nextErr <= 1e-6 ? 0 : nextErr;
        }
        if ((w.chargeTicks ?? 0) > 0) {
          w.chargeTicks = 0;
        }
      }
      if (w.reloadTimer > 0) {
        // Per haloce.exe:0x004c48f0 / 0x004c6c30 (§5.3), 0x2d sets mag.state = 2 and
        // only advances 2 -> 3 -> 0 when trigger states (weap+0x261 / +0x289) are 0.
        // Do not complete reload prematurely while the active weapon's trigger or fire
        // cooldown is still non-idle, or mag.state stays stuck at 2 and suppresses firing sounds.
        const activeTriggerBusy =
          i === p.weaponIndex &&
          (w.fireCooldown > 0 ||
            (cur & (CONTROL_FLAG_PRIMARY_TRIGGER | CONTROL_FLAG_SECONDARY_TRIGGER)) !== 0);
        if (w.reloadTimer === 1 && activeTriggerBusy) {
          // Hold at 1 tick until trigger/cooldown is idle
        } else {
          w.reloadTimer -= 1;
          if (w.reloadTimer === 0 && !w.def.isBattery) {
            w.reloadTicksTotal = 0;
            const needed = w.def.magSize - w.roundsLoaded;
            const transfer = Math.min(needed, w.roundsReserve);
            w.roundsLoaded += transfer;
            w.roundsReserve -= transfer;
            if (transfer > 0 && w.roundsLoaded > 0) {
              this.pendingEvents.push({
                type: "weapon_reloaded",
                playerIndex: p.playerIndex,
                objectIndex: p.objectIndex,
                weaponObjectId: w.objectIndex,
                magazineIndex: 0,
                roundsLoaded: w.roundsLoaded,
                roundsReserve: w.roundsReserve,
                age: 0,
              });
            }
          }
        }
      }
    }

    // Exchange weapon (rising edge on X / 0x4000) — interrupts any in-progress reload
    // (>50% completes 0x2d, else 0x2e). Suppressed whenever 0x0040 (action / E) is active
    // so pressing E never swaps carried weapon slots.
    const alreadySwitchedByInput = p.weaponIndexUpdatedByInput === true;
    p.weaponIndexUpdatedByInput = false;
    if (
      !suppressExchangeWeapon &&
      (cur & CONTROL_FLAG_ACTION) === 0 &&
      rising(CONTROL_FLAG_EXCHANGE_WEAPON) &&
      p.weapons.length > 1
    ) {
      const prevSlot = alreadySwitchedByInput
        ? (p.weaponIndex + p.weapons.length - 1) % p.weapons.length
        : p.weaponIndex;
      const curWeapon = p.weapons[prevSlot];
      if (!alreadySwitchedByInput) {
        this.interruptWeaponReload(p, curWeapon);
        p.weaponIndex = (p.weaponIndex + 1) % p.weapons.length;
      }
      const nextWeapon = p.weapons[p.weaponIndex];
      if (nextWeapon) {
        this.pendingEvents.push({
          type: "weapon_swapped",
          playerIndex: p.playerIndex,
          objectIndex: p.objectIndex,
          activeSlot: p.weaponIndex,
          weaponObjectId: nextWeapon.objectIndex,
          replacedWeaponObjectId: curWeapon ? curWeapon.objectIndex : 0,
          isGroundSwap: false,
        });
      }
    }

    const active = p.weapons[p.weaponIndex];
    if (active) {
      // Manual reload (R / 0x0400, or E / 0x0040 action-to-reload fallback per §4.2) or auto-reload on empty magazine
      const wantsManualReload =
        ((cur & CONTROL_FLAG_RELOAD) !== 0 || actionReloadFallback) &&
        active.roundsLoaded < active.def.magSize;
      const needsAutoReload = active.roundsLoaded <= 0 && active.fireCooldown <= 0;
      if (
        (wantsManualReload || needsAutoReload) &&
        !active.def.isBattery &&
        active.reloadTimer <= 0 &&
        active.roundsReserve > 0
      ) {
        const reloadSec = active.def.chamberTimeSec > 0 ? active.def.chamberTimeSec : 2.2;
        const totalTicks = Math.max(1, Math.round(reloadSec * 30));
        active.reloadTicksTotal = totalTicks;
        active.reloadTimer = totalTicks;
        this.pendingEvents.push({
          type: "weapon_reload_started",
          playerIndex: p.playerIndex,
          objectIndex: p.objectIndex,
          weaponObjectId: active.objectIndex,
          magazineIndex: 0,
          roundsReserve: active.roundsReserve,
          roundsLoaded: active.roundsLoaded,
        });
      }

      // Primary trigger (fire / Plasma Pistol charge-shot)
      const hasChargedTrigger =
        active.def.isBattery && (active.def.triggers?.length ?? 0) > 1;
      const holdingPrimary = (cur & CONTROL_FLAG_PRIMARY_TRIGGER) !== 0;
      const releasedPrimary =
        (cur & CONTROL_FLAG_PRIMARY_TRIGGER) === 0 &&
        (prev & CONTROL_FLAG_PRIMARY_TRIGGER) !== 0;
      const activeOverheatThreshold =
        (active.def.overheatThreshold ?? 0) > 0 ? active.def.overheatThreshold! : 1.0;
      const activeAccelSec =
        active.def.accelerationTimeSec ?? active.def.triggers?.[0]?.accelerationTimeSec ?? 0;
      const activeBlockedByHeat =
        active.def.isBattery &&
        (active.overheated === true || active.heat >= activeOverheatThreshold);

      if (hasChargedTrigger) {
        if (holdingPrimary && active.fireCooldown <= 0 && active.reloadTimer <= 0) {
          const canCharge = !activeBlockedByHeat && active.age > 0;
          if (canCharge) {
            active.chargeTicks = (active.chargeTicks ?? 0) + 1;
            if (active.chargeTicks > PLASMA_PISTOL_FULL_CHARGE_TICKS) {
              const prevAge = active.age;
              active.age = Math.max(
                0,
                active.age - PLASMA_PISTOL_HOLD_CHARGE_AGE_PER_SEC / 30,
              );
              if (active.age !== prevAge) {
                this.pendingEvents.push({
                  type: "weapon_age_updated",
                  playerIndex: p.playerIndex,
                  objectIndex: p.objectIndex,
                  weaponObjectId: active.objectIndex,
                  age: active.age,
                });
              }
              if (active.age <= 0) {
                active.chargeTicks = 0;
              }
            }
          } else {
            active.chargeTicks = 0;
          }
        } else if (releasedPrimary && (active.chargeTicks ?? 0) > 0) {
          const charged = (active.chargeTicks ?? 0) >= PLASMA_PISTOL_FULL_CHARGE_TICKS;
          active.chargeTicks = 0;
          if (
            active.fireCooldown <= 0 &&
            active.reloadTimer <= 0 &&
            !activeBlockedByHeat &&
            active.age > 0
          ) {
            this.fireWeapon(p, active, charged ? 1 : 0);
          }
        } else if (!holdingPrimary) {
          active.chargeTicks = 0;
        }
      } else {
        const canSustainFire =
          holdingPrimary &&
          active.reloadTimer <= 0 &&
          (active.def.isBattery ? !activeBlockedByHeat && active.age > 0 : active.roundsLoaded > 0);
        if (canSustainFire && active.fireCooldown <= 0) {
          this.fireWeapon(p, active, 0);
        }
        // Ramp RPS over acceleration_time while holding primary trigger; decay on release or lockout
        if (canSustainFire && !active.overheated) {
          if (activeAccelSec > 0) {
            active.triggerRamp = Math.min(1, (active.triggerRamp ?? 0) + 1 / (activeAccelSec * 30));
          } else {
            active.triggerRamp = 1;
          }
        } else {
          if (activeAccelSec > 0) {
            const nextRamp = (active.triggerRamp ?? 0) - 1 / (activeAccelSec * 30);
            active.triggerRamp = nextRamp <= 1e-6 ? 0 : nextRamp;
          } else {
            active.triggerRamp = 0;
          }
          if ((active.spreadError ?? 0) > 0) {
            const nextErr = (active.spreadError ?? 0) - 1 / WEAPON_SPREAD_BLOOM_DECAY_TICKS;
            active.spreadError = nextErr <= 1e-6 ? 0 : nextErr;
          }
        }
      }
    }

    // Melee (rising edge) — interrupts any in-progress reload
    if (rising(CONTROL_FLAG_MELEE) && p.meleeCooldown <= 0) {
      this.interruptWeaponReload(p, active);
      this.performMelee(p, active);
    }

    // Grenade throw (rising edge on bit 13 / 0x2000 throw_grenade only;
    // bit 12 / 0x1000 secondary_trigger is weapon secondary trigger, NOT grenade throw).
    if (rising(CONTROL_FLAG_GRENADE) && p.grenadeThrowCooldownTicks <= 0) {
      this.throwGrenade(p);
    }
  }

  private seatControlsVehicleWeapon(veh: VehicleWorldState, seatIndex: number): boolean {
    const seat = veh.def.seats[seatIndex];
    if (!seat) return false;
    if ((seat.flags & VEHICLE_SEAT_FLAG_GUNNER) !== 0) return true;
    if (seat.flags === 0 && seat.label.toLowerCase().includes("gunner")) return true;
    return false;
  }

  private startVehicleWeaponReload(
    veh: VehicleWorldState,
    w: WeaponRuntimeState,
    playerIndex: number,
  ): void {
    if (
      w.def.isBattery ||
      w.def.magSize <= 0 ||
      w.reloadTimer > 0 ||
      (w.magState ?? 0) !== 0 ||
      w.roundsReserve <= 0
    ) {
      return;
    }
    // haloceded.exe:0x004b03a0: weapon_get_fp_anim_ticks(7, 0, -1) == 0 when fp_anim == -1 or reload_time == 0
    const reloadSec =
      w.def.reloadTimeSec !== undefined
        ? w.def.reloadTimeSec
        : (w.def.magChamberTimeSec ?? 0) > 0
          ? 0
          : w.def.chamberTimeSec;
    const noFpAnims = w.def.fpAnimDatum === 0xffffffff;
    const totalTicks = noFpAnims || reloadSec <= 0 ? 0 : Math.max(1, Math.round(reloadSec * 30));
    w.magState = 1;
    w.autoReloadDelayTicks = 0;
    w.reloadTicksTotal = totalTicks;
    w.reloadTimer = totalTicks;
    this.pendingEvents.push({
      type: "weapon_reload_started",
      playerIndex,
      objectIndex: veh.objectIndex,
      weaponObjectId: w.objectIndex,
      magazineIndex: 0,
      roundsLoaded: w.roundsLoaded,
      roundsReserve: w.roundsReserve,
    });
  }

  private stepVehicleWeaponTimers(veh: VehicleWorldState, playerIndex: number): void {
    for (const vw of veh.weapons) {
      if (vw.fireCooldown > 0) vw.fireCooldown -= 1;
      if ((vw.secondaryFireCooldown ?? 0) > 0) {
        vw.secondaryFireCooldown = (vw.secondaryFireCooldown ?? 0) - 1;
      }
      if (vw.heat > 0) vw.heat = Math.max(0, vw.heat - 0.02);

      if (vw.def.isBattery || vw.def.magSize <= 0) {
        continue;
      }

      const magState = vw.magState ?? (vw.reloadTimer > 0 ? 1 : 0);
      if (magState === 1) {
        // Reloading (haloceded.exe:0x004b06f0 weapon_finish_reload when timer reaches 0)
        if (vw.reloadTimer > 0) {
          vw.reloadTimer -= 1;
        }
        if (vw.reloadTimer <= 0) {
          vw.reloadTimer = 0;
          vw.reloadTicksTotal = 0;
          const maxReload =
            vw.def.roundsReloaded && vw.def.roundsReloaded > 0
              ? vw.def.roundsReloaded
              : vw.def.magSize;
          const needed = Math.max(0, vw.def.magSize - vw.roundsLoaded);
          const take = Math.min(needed, maxReload, vw.roundsReserve);
          vw.roundsLoaded += take;
          vw.roundsReserve -= take;
          const chamberSec = vw.def.magChamberTimeSec ?? 0;
          vw.magState = chamberSec > 0 ? 2 : 0;
          this.pendingEvents.push({
            type: "weapon_reloaded",
            playerIndex,
            objectIndex: veh.objectIndex,
            weaponObjectId: vw.objectIndex,
            magazineIndex: 0,
            roundsLoaded: vw.roundsLoaded,
            roundsReserve: vw.roundsReserve,
            age: vw.age,
          });
        }
      } else if (magState === 2) {
        // Following tick after reload complete: enter chamber state (haloceded.exe:0x004b08f0)
        const chamberSec = vw.def.magChamberTimeSec ?? 0;
        const chamberTicks = Math.max(1, Math.round(chamberSec * 30));
        vw.magState = 3;
        vw.chamberTimer = chamberTicks;
      } else if (magState === 3) {
        // Chambering: blocks firing until chamberTimer reaches 0
        vw.chamberTimer = Math.max(0, (vw.chamberTimer ?? 0) - 1);
        if (vw.chamberTimer <= 0) {
          vw.chamberTimer = 0;
          vw.magState = 0;
        }
      } else if (vw.roundsLoaded <= 0 && vw.roundsReserve > 0) {
        // Idle & empty: wait 11 ticks (trig_state+0x24 > 10) before starting reload (haloceded.exe:0x004ae320)
        vw.autoReloadDelayTicks = (vw.autoReloadDelayTicks ?? 0) + 1;
        if (vw.autoReloadDelayTicks >= VEHICLE_AUTO_RELOAD_DELAY_TICKS) {
          this.startVehicleWeaponReload(veh, vw, playerIndex);
        }
      }
    }
  }

  private stepSeatedVehicleCombat(p: PlayerWorldState, veh: VehicleWorldState): void {
    if (veh.weapons.length === 0) return;
    if (!this.seatControlsVehicleWeapon(veh, p.seatIndex)) return;

    this.stepVehicleWeaponTimers(veh, p.playerIndex);

    const primaryHeld = (p.controlFlags & CONTROL_FLAG_PRIMARY_TRIGGER) !== 0;
    const secondaryHeld = (p.controlFlags & CONTROL_FLAG_SECONDARY_TRIGGER) !== 0;
    if (!primaryHeld && !secondaryHeld) return;

    const primaryWeapon = veh.weapons[0];
    let fired = false;

    if (primaryHeld && primaryWeapon.fireCooldown <= 0) {
      if (this.fireVehicleWeapon(p, veh, primaryWeapon, 0)) {
        fired = true;
      }
    }
    if (secondaryHeld) {
      if (
        (primaryWeapon.def.triggers?.length ?? 0) > 1 &&
        (primaryWeapon.secondaryFireCooldown ?? 0) <= 0
      ) {
        if (this.fireVehicleWeapon(p, veh, primaryWeapon, 1)) {
          fired = true;
        }
      } else if (veh.weapons.length > 1 && veh.weapons[1].fireCooldown <= 0) {
        if (this.fireVehicleWeapon(p, veh, veh.weapons[1], 0)) {
          fired = true;
        }
      } else if ((primaryWeapon.def.triggers?.length ?? 0) <= 1 && primaryWeapon.fireCooldown <= 0) {
        if (this.fireVehicleWeapon(p, veh, primaryWeapon, 0)) {
          fired = true;
        }
      }
    }

    if (fired && p.camoTimer > 0) {
      const dmg = primaryWeapon.def.projectile?.damageEffect?.activeCamoDamage ?? 0.25;
      p.camoLevel = Math.fround(Math.max(0.0, p.camoLevel - (dmg > 0 ? dmg : 1.0)));
      p.camoVisibility = Math.fround(Math.max(0.05, 1.0 - p.camoLevel));
    }
  }

  private fireVehicleWeapon(
    p: PlayerWorldState,
    veh: VehicleWorldState,
    w: WeaponRuntimeState,
    triggerIndex = 0,
  ): boolean {
    const def = w.def;
    const trg =
      def.triggers && def.triggers[triggerIndex]
        ? def.triggers[triggerIndex]
        : null;
    const projDatum = trg ? trg.projectileDatum : def.projectileDatum;
    const projDef =
      (trg ? trg.projectile : def.projectile) ??
      this.combatConfig.projectilesByDatum.get(projDatum) ??
      DEFAULT_COMBAT_CONFIG.projectilesByDatum.get(projDatum);
    if (!projDef) return false;

    const magIdx = trg?.magazineIndex ?? 0;
    const usesMagazine = !def.isBattery && def.magSize > 0 && magIdx >= 0;
    const roundsPerShot = Math.max(1, trg?.roundsPerShot ?? 1);
    if (usesMagazine) {
      if (
        w.reloadTimer > 0 ||
        (w.magState ?? 0) !== 0 ||
        (w.chamberTimer ?? 0) > 0 ||
        w.roundsLoaded < roundsPerShot
      ) {
        return false;
      }
    }

    const rpsMin = trg ? trg.rpsMin : def.rpsMin;
    const rpsMax = trg ? trg.rpsMax : def.rpsMax;
    const rps = rpsMax > 0 ? rpsMax : rpsMin > 0 ? rpsMin : 0;
    const cooldownTicks = rps > 0 ? Math.max(1, Math.round(30 / rps)) : 1;
    if (triggerIndex > 0) {
      w.secondaryFireCooldown = cooldownTicks;
    } else {
      w.fireCooldown = cooldownTicks;
    }

    if (usesMagazine) {
      w.roundsLoaded = Math.max(0, w.roundsLoaded - roundsPerShot);
      w.autoReloadDelayTicks = 0;
    }

    const count = Math.max(1, trg ? trg.projectilesPerShot : def.projectilesPerShot);
    const err = Math.max(
      0,
      trg ? (trg.err > 0 ? trg.err : trg.minErr) : def.err > 0 ? def.err : def.minErr,
    );
    const speed = projDef.initialVelocity > 0 ? projDef.initialVelocity : Math.fround(10.0);

    const baseCosP = Math.cos(p.pitch);
    const aimX = Math.cos(p.yaw) * baseCosP;
    const aimY = Math.sin(p.yaw) * baseCosP;
    const aimZ = Math.sin(p.pitch);
    const muzzle: Vec3 = {
      x: Math.fround(veh.position.x + veh.up.x * 0.7 + aimX * 1.2),
      y: Math.fround(veh.position.y + veh.up.y * 0.7 + aimY * 1.2),
      z: Math.fround(veh.position.z + veh.up.z * 0.7 + aimZ * 1.2),
    };

    const isClientPredicted = isWeaponTriggerClientPredicted(def, triggerIndex);
    for (let i = 0; i < count; i++) {
      const yawJitter = count > 1 ? ((i / (count - 1)) * 2 - 1) * err * 0.5 : 0;
      const pitchJitter = count > 1 ? ((i % 3) - 1) * err * 0.3 : 0;
      const yaw = p.yaw + yawJitter;
      const pitch = p.pitch + pitchJitter;
      const cosP = Math.cos(pitch);
      const dirX = Math.cos(yaw) * cosP;
      const dirY = Math.sin(yaw) * cosP;
      const dirZ = Math.sin(pitch);

      const usesObjectIndex = !isClientPredicted;
      const projId = usesObjectIndex ? this.allocateObjectIndex() : this.nextProjectileId++;
      const projVel: Vec3 = {
        x: Math.fround(dirX * speed),
        y: Math.fround(dirY * speed),
        z: Math.fround(dirZ * speed),
      };
      this.activeProjectiles.push({
        id: projId,
        ownerIndex: p.playerIndex,
        sourceVehicleId: veh.id,
        def: projDef,
        position: { x: muzzle.x, y: muzzle.y, z: muzzle.z },
        velocity: projVel,
        ageTicks: 0,
        fuseTicks: -1,
        bounced: false,
        stuckToPlayerIndex: null,
        stuckOffset: { x: 0, y: 0, z: 0 },
        usesObjectIndex,
      });
      if (usesObjectIndex) {
        this.pendingEvents.push({
          type: "projectile_created",
          playerIndex: p.playerIndex,
          parentObjectIndex: veh.objectIndex,
          projectileId: projId,
          definitionIndex: projDef.datum,
          position: { x: muzzle.x, y: muzzle.y, z: muzzle.z },
          velocity: { ...projVel },
          usesObjectIndex: true,
        });
      }
    }
    return true;
  }

  private fireWeapon(p: PlayerWorldState, w: WeaponRuntimeState, triggerIndex = 0): void {
    const def = w.def;
    const trg =
      triggerIndex > 0 && def.triggers && def.triggers[triggerIndex]
        ? def.triggers[triggerIndex]
        : null;
    const projDatum = trg ? trg.projectileDatum : def.projectileDatum;
    const projDef =
      (trg ? trg.projectile : def.projectile) ??
      this.combatConfig.projectilesByDatum.get(projDatum) ??
      DEFAULT_COMBAT_CONFIG.projectilesByDatum.get(projDatum);
    if (!projDef) return;

    const rpsMin = trg ? trg.rpsMin : def.rpsMin;
    const rpsMax = trg ? trg.rpsMax : def.rpsMax;
    const ramp = Math.max(0, Math.min(1, w.triggerRamp ?? 0));
    const rps =
      rpsMin > 0 && rpsMax > rpsMin
        ? rpsMin + (rpsMax - rpsMin) * ramp
        : rpsMax > 0
          ? rpsMax
          : rpsMin > 0
            ? rpsMin
            : 1.0;
    const cooldownTicks = Math.max(1, Math.round(30 / rps));
    w.fireCooldown = cooldownTicks;
    if (def.isBattery) {
      const overheatThreshold =
        (def.overheatThreshold ?? 0) > 0 ? def.overheatThreshold! : 1.0;
      const heatCost = triggerIndex > 0 ? 0.5 : 0.08;
      const ageCost = triggerIndex > 0 ? 0.1 : 0.005;
      const prevAge = w.age;
      w.heat = Math.min(Math.max(1.0, overheatThreshold), w.heat + heatCost);
      if (w.heat >= overheatThreshold) {
        w.overheated = true;
      }
      w.age = Math.max(0, w.age - ageCost);
      if (w.age !== prevAge) {
        this.pendingEvents.push({
          type: "weapon_age_updated",
          playerIndex: p.playerIndex,
          objectIndex: p.objectIndex,
          weaponObjectId: w.objectIndex,
          age: w.age,
        });
      }
    } else {
      w.roundsLoaded = Math.max(0, w.roundsLoaded - 1);
    }

    const eye = this.getPlayerEyePosition(p);
    const count = Math.max(1, trg ? trg.projectilesPerShot : def.projectilesPerShot);
    const minErr = Math.max(0, trg ? trg.minErr : def.minErr);
    const maxErr = Math.max(minErr, trg ? trg.err : def.err);
    const bloom = Math.max(0, Math.min(1, w.spreadError ?? 0));
    const spreadAngle = minErr + (maxErr - minErr) * bloom;
    const multiErr = maxErr > 0 ? maxErr : minErr;
    const speed = projDef.initialVelocity;

    const baseCosP = Math.cos(p.pitch);
    const fwdX = Math.cos(p.yaw) * baseCosP;
    const fwdY = Math.sin(p.yaw) * baseCosP;
    const fwdZ = Math.sin(p.pitch);
    const rightX = -Math.sin(p.yaw);
    const rightY = Math.cos(p.yaw);
    const upX = -Math.cos(p.yaw) * Math.sin(p.pitch);
    const upY = -Math.sin(p.yaw) * Math.sin(p.pitch);
    const upZ = baseCosP;

    const isClientPredicted = isWeaponTriggerClientPredicted(def, triggerIndex);
    for (let i = 0; i < count; i++) {
      let dirX: number;
      let dirY: number;
      let dirZ: number;
      if (count > 1) {
        const yawJitter = ((i / (count - 1)) * 2 - 1) * multiErr * 0.5;
        const pitchJitter = ((i % 3) - 1) * multiErr * 0.3;
        const yaw = p.yaw + yawJitter;
        const pitch = p.pitch + pitchJitter;
        const cosP = Math.cos(pitch);
        dirX = Math.cos(yaw) * cosP;
        dirY = Math.sin(yaw) * cosP;
        dirZ = Math.sin(pitch);
      } else if (spreadAngle > 0) {
        const r = Math.sqrt(this.nextRandom()) * spreadAngle;
        const theta = this.nextRandom() * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const sinR = Math.sin(r);
        const cosR = Math.cos(r);
        dirX = fwdX * cosR + (rightX * cosT + upX * sinT) * sinR;
        dirY = fwdY * cosR + (rightY * cosT + upY * sinT) * sinR;
        dirZ = fwdZ * cosR + upZ * sinT * sinR;
      } else {
        dirX = fwdX;
        dirY = fwdY;
        dirZ = fwdZ;
      }

      const usesObjectIndex = !isClientPredicted;
      const projId = usesObjectIndex ? this.allocateObjectIndex() : this.nextProjectileId++;
      const projVel: Vec3 = {
        x: Math.fround(dirX * speed),
        y: Math.fround(dirY * speed),
        z: Math.fround(dirZ * speed),
      };
      this.activeProjectiles.push({
        id: projId,
        ownerIndex: p.playerIndex,
        def: projDef,
        position: { x: eye.x, y: eye.y, z: eye.z },
        velocity: projVel,
        ageTicks: 0,
        fuseTicks: -1,
        bounced: false,
        stuckToPlayerIndex: null,
        stuckOffset: { x: 0, y: 0, z: 0 },
        usesObjectIndex,
      });
      if (usesObjectIndex) {
        this.pendingEvents.push({
          type: "projectile_created",
          playerIndex: p.playerIndex,
          parentObjectIndex: p.objectIndex,
          projectileId: projId,
          definitionIndex: projDef.datum,
          position: { x: eye.x, y: eye.y, z: eye.z },
          velocity: { ...projVel },
          usesObjectIndex: true,
        });
      }
    }

    if (count === 1 && maxErr > minErr) {
      w.spreadError = Math.min(1, bloom + Math.max(1 / 30, cooldownTicks / 30));
    }
  }

  performMelee(p: PlayerWorldState, w?: WeaponRuntimeState): PlayerWorldState | null {
    p.meleeCooldown = MELEE_COOLDOWN_TICKS;
    const eye = this.getPlayerEyePosition(p);
    const fwd = this.aimNormal(p);
    const meleeRadius =
      w?.def.meleeDamageEffect && w.def.meleeDamageEffect.radiusMax > 0
        ? w.def.meleeDamageEffect.radiusMax
        : 0.5;
    const end = {
      x: eye.x + fwd.x * MELEE_REACH,
      y: eye.y + fwd.y * MELEE_REACH,
      z: eye.z + fwd.z * MELEE_REACH,
    };

    let bestVictim: PlayerWorldState | null = null;
    let bestT = Infinity;
    for (const victim of this.players.values()) {
      if (victim.playerIndex === p.playerIndex || victim.dead) continue;
      const hit = this.rayCapsuleHit(eye, end, victim, meleeRadius);
      if (hit && hit.t < bestT) {
        bestT = hit.t;
        bestVictim = victim;
      }
    }
    if (!bestVictim) {
      this.pendingEvents.push({
        type: "melee_attack",
        playerIndex: p.playerIndex,
        objectIndex: p.objectIndex,
        victimId: null,
        isBackSmack: false,
      });
      return null;
    }

    // Retail FUN_0051dc10: dot((victim.pos - attacker.pos), victim.aim) > 0.0f (90° rear hemisphere)
    const toVictimX = bestVictim.position.x - p.position.x;
    const toVictimY = bestVictim.position.y - p.position.y;
    const victimFwdX = Math.cos(bestVictim.yaw);
    const victimFwdY = Math.sin(bestVictim.yaw);
    const dot = toVictimX * victimFwdX + toVictimY * victimFwdY;
    const isBackSmack = dot > BACK_SMACK_COS_THRESHOLD;

    this.pendingEvents.push({
      type: "melee_attack",
      playerIndex: p.playerIndex,
      objectIndex: p.objectIndex,
      victimId: bestVictim.playerIndex,
      isBackSmack,
    });

    if (isBackSmack) {
      this.applyDamage(bestVictim, 9999, {
        cause: "back_smack",
        attackerIndex: p.playerIndex,
        instantKill: true,
      });
    } else {
      const dmgDef = w?.def.meleeDamageEffect;
      const raw = dmgDef
        ? (dmgDef.upperMin + dmgDef.upperMax) * 0.5
        : 50.0;
      this.applyDamage(bestVictim, raw, {
        cause: "melee",
        attackerIndex: p.playerIndex,
      });
    }
    return bestVictim;
  }

  throwGrenade(p: PlayerWorldState): ActiveProjectile | null {
    const infiniteGrenades = (this.gameVariant.flags & UNIVERSAL_FLAG_INFINITE_GRENADES) !== 0;
    const isPlasma = p.grenadeIndex === 1;
    if (isPlasma) {
      if (!infiniteGrenades && p.grenadeCounts.plasma <= 0) return null;
    } else {
      if (!infiniteGrenades && p.grenadeCounts.frag <= 0) return null;
    }

    const projName = isPlasma
      ? "weapons\\plasma grenade\\plasma grenade"
      : "weapons\\frag grenade\\frag grenade";
    const def =
      this.combatConfig.projectiles[projName] ??
      DEFAULT_COMBAT_CONFIG.projectiles[projName];
    if (!def) return null;

    if (!infiniteGrenades) {
      if (isPlasma) {
        p.grenadeCounts.plasma = Math.max(0, p.grenadeCounts.plasma - 1);
      } else {
        p.grenadeCounts.frag = Math.max(0, p.grenadeCounts.frag - 1);
      }
    }

    // Start grenade throw recovery cooldown (~0.93s matching Halo CE 0x21 animation).
    p.grenadeThrowCooldownTicks = GRENADE_THROW_COOLDOWN_TICKS;

    // Throwing a grenade interrupts any in-progress reload (§4.2).
    this.interruptWeaponReload(p, p.weapons[p.weaponIndex]);

    const eye = this.getPlayerEyePosition(p);
    const dir = this.aimNormal(p);
    const safeEye: Vec3 = {
      x: Number.isFinite(eye.x) ? eye.x : 0,
      y: Number.isFinite(eye.y) ? eye.y : 0,
      z: Number.isFinite(eye.z) ? eye.z : 0,
    };
    const rawDirX = Number.isFinite(dir.x) ? dir.x : 1;
    const rawDirY = Number.isFinite(dir.y) ? dir.y : 0;
    const rawDirZ = Number.isFinite(dir.z) ? dir.z : 0;
    const dirLen = Math.hypot(rawDirX, rawDirY, rawDirZ);
    const normDir: Vec3 =
      dirLen > 1e-6
        ? {
            x: Math.fround(rawDirX / dirLen),
            y: Math.fround(rawDirY / dirLen),
            z: Math.fround(rawDirZ / dirLen),
          }
        : { x: 1, y: 0, z: 0 };

    // Spawn forward of eye position outside the thrower's collision pill so the grenade
    // never spawns inside the thrower's hitbox or clips into a wall/floor.
    const desiredOffset = Math.fround(this.physics.bipedRadius + GRENADE_SPAWN_FORWARD_CLEARANCE);
    let spawnOffset = desiredOffset;
    const candidatePos: Vec3 = {
      x: Math.fround(safeEye.x + normDir.x * desiredOffset),
      y: Math.fround(safeEye.y + normDir.y * desiredOffset),
      z: Math.fround(safeEye.z + normDir.z * desiredOffset),
    };
    if (this.floorSampler) {
      const wallHit = this.floorSampler.raycastWorld(safeEye, candidatePos);
      if (wallHit && wallHit.t < 1) {
        spawnOffset = Math.fround(Math.max(0.05, wallHit.t * desiredOffset - 0.05));
      }
    }
    const minSpawnZ = Number.isFinite(p.floorZ) ? Math.fround(p.floorZ + 0.05) : -Infinity;
    const spawnPos: Vec3 = {
      x: Math.fround(safeEye.x + normDir.x * spawnOffset),
      y: Math.fround(safeEye.y + normDir.y * spawnOffset),
      z: Math.fround(Math.max(minSpawnZ, safeEye.z + normDir.z * spawnOffset)),
    };

    const pvx = Number.isFinite(p.vx) ? p.vx : 0;
    const pvy = Number.isFinite(p.vy) ? p.vy : 0;
    const pvz = Number.isFinite(p.vz) ? p.vz : 0;
    const proj: ActiveProjectile = {
      id: this.allocateObjectIndex(),
      ownerIndex: p.playerIndex,
      def,
      position: { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z },
      velocity: {
        x: Math.fround(normDir.x * GRENADE_THROW_SPEED + pvx),
        y: Math.fround(normDir.y * GRENADE_THROW_SPEED + pvy),
        z: Math.fround(normDir.z * GRENADE_THROW_SPEED + pvz),
      },
      ageTicks: 0,
      fuseTicks: -1,
      bounced: false,
      stuckToPlayerIndex: null,
      stuckOffset: { x: 0, y: 0, z: 0 },
      usesObjectIndex: true,
    };
    this.activeProjectiles.push(proj);
    this.pendingEvents.push({
      type: "grenade_thrown",
      playerIndex: p.playerIndex,
      objectIndex: p.objectIndex,
      projectileId: proj.id,
      grenadeType: isPlasma ? "plasma" : "frag",
      definitionIndex: def.datum,
      position: { x: proj.position.x, y: proj.position.y, z: proj.position.z },
      velocity: { x: proj.velocity.x, y: proj.velocity.y, z: proj.velocity.z },
    });
    return proj;
  }

  private rayCapsuleHit(
    origin: Vec3,
    end: Vec3,
    victim: PlayerWorldState,
    extraRadius = 0,
  ): { t: number; point: Vec3; isHead: boolean; hitRegion: "head" | "body" | "legs" } | null {
    const r = this.physics.bipedRadius + extraRadius;
    const h = this.getPillHeight(victim);
    const z0 = victim.position.z + r; // lower hemisphere center
    const z1 = victim.position.z + Math.max(r, h - r); // upper hemisphere ("head") center
    const dx = end.x - origin.x;
    const dy = end.y - origin.y;
    const dz = end.z - origin.z;
    const rSq = r * r;

    let bestT = Infinity;

    // 1. Cylinder shaft [z0, z1]
    const ox = origin.x - victim.position.x;
    const oy = origin.y - victim.position.y;
    const a2d = dx * dx + dy * dy;
    if (a2d < 1e-10) {
      if (ox * ox + oy * oy <= rSq && origin.z >= z0 && origin.z <= z1) {
        bestT = 0;
      }
    } else {
      const b2d = 2 * (ox * dx + oy * dy);
      const c2d = ox * ox + oy * oy - rSq;
      const disc = b2d * b2d - 4 * a2d * c2d;
      if (disc >= 0) {
        const sqrtDisc = Math.sqrt(disc);
        const t0 = (-b2d - sqrtDisc) / (2 * a2d);
        const t1 = (-b2d + sqrtDisc) / (2 * a2d);
        if (t0 <= 1 && t1 >= 0) {
          const cand = t0 >= 0 ? t0 : 0;
          const hz = origin.z + dz * cand;
          if (hz >= z0 && hz <= z1 && cand < bestT) {
            bestT = cand;
          } else if (t1 >= 0 && t1 <= 1) {
            const hz1 = origin.z + dz * t1;
            if (hz1 >= z0 && hz1 <= z1 && t1 < bestT) {
              bestT = t1;
            }
          }
        }
      }
    }

    // 2. Lower & upper hemisphere caps (true 3D capsule test, S-10)
    const a3d = dx * dx + dy * dy + dz * dz;
    const testSphereCap = (cz: number) => {
      const oz = origin.z - cz;
      if (a3d < 1e-10) {
        if (ox * ox + oy * oy + oz * oz <= rSq && 0 < bestT) {
          bestT = 0;
        }
        return;
      }
      const b = 2 * (ox * dx + oy * dy + oz * dz);
      const c = ox * ox + oy * oy + oz * oz - rSq;
      const disc = b * b - 4 * a3d * c;
      if (disc < 0) return;
      const sqrtDisc = Math.sqrt(disc);
      const t0 = (-b - sqrtDisc) / (2 * a3d);
      const t1 = (-b + sqrtDisc) / (2 * a3d);
      if (t0 >= 0 && t0 <= 1 && t0 < bestT) {
        bestT = t0;
      } else if (t0 < 0 && t1 >= 0 && 0 < bestT) {
        bestT = 0;
      }
    };
    testSphereCap(z0);
    if (z1 > z0 + 1e-6) {
      testSphereCap(z1);
    }

    if (!Number.isFinite(bestT)) return null;
    const hitPoint: Vec3 = {
      x: origin.x + dx * bestT,
      y: origin.y + dy * bestT,
      z: origin.z + dz * bestT,
    };
    // Headshot classified against upper-sphere "head" material volume (coll+0x234);
    // lower third of biped capsule maps to `legs` material (0.8x body_mult).
    const isHead = hitPoint.z >= z1 - 0.05;
    const isLegs = !isHead && hitPoint.z < victim.position.z + h / 3;
    const hitRegion: "head" | "body" | "legs" = isHead ? "head" : isLegs ? "legs" : "body";
    return { t: bestT, point: hitPoint, isHead, hitRegion };
  }

  private applySplashDamage(
    center: Vec3,
    proj: ActiveProjectile,
    visitedIds?: Set<number>,
  ): void {
    const dmgDef = proj.def.damageEffect;
    if (!dmgDef || dmgDef.radiusMax <= 0) return;

    const seen = visitedIds ?? new Set<number>([proj.id]);
    const rMin = Math.max(0, dmgDef.radiusMin);
    const rMax = Math.max(rMin, dmgDef.radiusMax);
    const maxDmg = Math.max(dmgDef.upperMin, dmgDef.upperMax, dmgDef.lowerBound);
    const minDmg = dmgDef.lowerBound;
    const isGrenade = (proj.def.flags & 0x02) !== 0;

    for (const victim of this.players.values()) {
      if (victim.dead || victim.vehicleId !== null) continue;
      const vx = victim.position.x - center.x;
      const vy = victim.position.y - center.y;
      const vz = (victim.position.z + this.getPillHeight(victim) * 0.5) - center.z;
      const dist = Math.hypot(vx, vy, vz);
      if (dist > rMax) continue;

      let dmg = maxDmg;
      if (dist > rMin && rMax > rMin) {
        const frac = (dist - rMin) / (rMax - rMin);
        dmg = maxDmg + (minDmg - maxDmg) * frac;
      }
      const damageDir: Vec3 = dist > 1e-6
        ? { x: vx / dist, y: vy / dist, z: vz / dist }
        : { x: 0, y: 0, z: 1 };
      this.applyDamage(victim, dmg, {
        bypassesShields: dmgDef.bypassesShields,
        cause: isGrenade ? "grenade" : "rocket",
        attackerIndex: proj.ownerIndex,
        damageEffect: dmgDef,
        damageDir,
      });
    }

    // Vehicle splash damage, impulse, and occupant passthrough
    for (const veh of this.vehicles.values()) {
      const vx = veh.position.x - center.x;
      const vy = veh.position.y - center.y;
      const vz = (veh.position.z + 0.5) - center.z;
      const dist = Math.hypot(vx, vy, vz);
      if (dist > rMax) continue;

      let dmg = maxDmg;
      if (dist > rMin && rMax > rMin) {
        const frac = (dist - rMin) / (rMax - rMin);
        dmg = maxDmg + (minDmg - maxDmg) * frac;
      }
      const damageDir: Vec3 = dist > 1e-6
        ? { x: vx / dist, y: vy / dist, z: vz / dist }
        : { x: 0, y: 0, z: 1 };
      this.applyVehicleDamage(veh, dmg, dmgDef, {
        cause: isGrenade ? "grenade" : "rocket",
        attackerIndex: proj.ownerIndex,
        damageDir,
      });
    }

    // Grenade chain-detonation: mark any un-detonated grenade within splash radius as dead
    // (never splice this.activeProjectiles in-place while stepProjectiles is iterating).
    const chainQueue: ActiveProjectile[] = [];
    for (let k = 0; k < this.activeProjectiles.length; k++) {
      const other = this.activeProjectiles[k];
      if (!other || !other.def || other.dead || seen.has(other.id)) continue;
      if ((other.def.flags & 0x02) === 0) continue; // only grenades
      const dx = other.position.x - center.x;
      const dy = other.position.y - center.y;
      const dz = other.position.z - center.z;
      if (Math.hypot(dx, dy, dz) <= rMax) {
        seen.add(other.id);
        other.dead = true;
        chainQueue.push(other);
      }
    }
    for (const other of chainQueue) {
      const otherIsPlasma = (other.def.flags & 0x06) === 0x06;
      this.pendingEvents.push({
        type: "projectile_detonated",
        projectileId: other.id,
        position: { x: other.position.x, y: other.position.y, z: other.position.z },
        grenadeType: otherIsPlasma ? "plasma" : "frag",
        usesObjectIndex: Boolean(other.usesObjectIndex),
      });
      if (other.usesObjectIndex) {
        this.freeObjectIndex(other.id);
      }
      this.applySplashDamage(other.position, other, seen);
    }
  }

  /**
   * Computes `FUN_004dc790` damage knockback impulse:
   * `dir = normalize(damageDir.x, damageDir.y, damageDir.z + 0.45f)`
   * `mag = defaultAccelScale * instAccel * TICK_DT`
   */
  private computeDamageImpulse(
    damageDir: Vec3,
    defaultAccelScale: number,
    instAccel: number,
  ): Vec3 | null {
    if (instAccel <= DAMAGE_IMPULSE_MIN_ACCEL || defaultAccelScale <= DAMAGE_IMPULSE_MIN_ACCEL) {
      return null;
    }
    const dx = damageDir.x;
    const dy = damageDir.y;
    const dz = Math.fround(damageDir.z + DAMAGE_IMPULSE_LIFT_Z);
    const len = Math.hypot(dx, dy, dz);
    if (len <= 1e-6) {
      return null;
    }
    const mag = Math.fround(defaultAccelScale * instAccel * TICK_DT);
    return {
      x: Math.fround((dx / len) * mag),
      y: Math.fround((dy / len) * mag),
      z: Math.fround((dz / len) * mag),
    };
  }

  applyDamageImpulseToBiped(
    p: PlayerWorldState,
    damageDir: Vec3,
    instAccel: number,
  ): Vec3 | null {
    const base = this.computeDamageImpulse(
      damageDir,
      this.physics.defaultAccelerationScale,
      instAccel,
    );
    if (!base) return null;
    // Alive bipeds halve impulse (FUN_0050bfc0)
    const scale = p.dead ? 1.0 : 0.5;
    const imp: Vec3 = {
      x: Math.fround(base.x * scale),
      y: Math.fround(base.y * scale),
      z: Math.fround(base.z * scale),
    };
    p.vx = Math.fround(p.vx + imp.x);
    p.vy = Math.fround(p.vy + imp.y);
    p.vz = Math.fround(p.vz + imp.z);
    p.airborne = true;
    return imp;
  }

  applyDamageImpulseToVehicle(
    v: VehicleWorldState,
    damageDir: Vec3,
    instAccel: number,
    flagsHi = 0,
  ): Vec3 | null {
    const defaultScale = v.def.defaultAccelerationScale ?? 1.0;
    const base = this.computeDamageImpulse(damageDir, defaultScale, instAccel);
    if (!base) return null;
    // Vehicles double impulse when jpt!+0x1c8 & 0x20 is set (FUN_00523c10)
    const scale = (flagsHi & 0x20) !== 0 ? 2.0 : 1.0;
    const imp: Vec3 = {
      x: Math.fround(base.x * scale),
      y: Math.fround(base.y * scale),
      z: Math.fround(base.z * scale),
    };
    v.velocity.x = Math.fround(v.velocity.x + imp.x);
    v.velocity.y = Math.fround(v.velocity.y + imp.y);
    v.velocity.z = Math.fround(v.velocity.z + imp.z);

    // Angular spin: (worldUp x impulse) * pi using world +Z (0, 0, 1) (haloceded.exe:0x00523c10)
    // (0, 0, 1) x (imp.x, imp.y, imp.z) = (-imp.y, imp.x, 0)
    const cx = -imp.y;
    const cy = imp.x;
    const cLen = Math.hypot(cx, cy);
    if (cLen > 1e-6) {
      v.angularVelocity.x = Math.fround(v.angularVelocity.x + cx * Math.PI);
      v.angularVelocity.y = Math.fround(v.angularVelocity.y + cy * Math.PI);
    }

    // Clear at-rest sleep bit (obj+0x10 &= ~0x20) and force immediate 0x05 broadcast (obj+0x524 = 1)
    v.atRest = false;
    v.sleepTimer = 0;
    v.pendingSleepSync05 = false;
    v.forceImmediateSync05 = true;
    return imp;
  }

  /**
   * Applies damage to a vehicle: applies `FUN_00523c10` knockback impulse and forwards
   * `(1.0 - jpt.vehiclePassthrough) * veh.occupantDamagePassthroughScale` divided equally
   * among occupied seats (`FUN_004db080`).
   */
  applyVehicleDamage(
    veh: VehicleWorldState,
    rawDamage: number,
    dmgDef?: DamageEffectDef,
    options?: {
      cause?: DamageCause;
      attackerIndex?: number;
      damageDir?: Vec3;
    },
  ): void {
    if (dmgDef && options?.damageDir && dmgDef.instantaneousAcceleration > DAMAGE_IMPULSE_MIN_ACCEL) {
      this.applyDamageImpulseToVehicle(
        veh,
        options.damageDir,
        dmgDef.instantaneousAcceleration,
        dmgDef.flagsHi,
      );
    }
    if (rawDamage <= 0) return;

    const occupied: PlayerWorldState[] = [];
    for (const occId of veh.occupants) {
      if (occId === null) continue;
      const occ = this.players.get(occId);
      if (occ && !occ.dead) occupied.push(occ);
    }
    if (occupied.length === 0) return;

    const jptPassthrough = dmgDef?.vehiclePassthrough ?? 0.0;
    const vehScale = veh.def.occupantDamagePassthroughScale ?? 0.0;
    const forwarded = rawDamage * (1.0 - jptPassthrough) * vehScale;
    if (forwarded <= 0) return;

    const perSeat = forwarded / occupied.length;
    for (const occ of occupied) {
      this.applyDamage(occ, perSeat, {
        bypassesShields: dmgDef?.bypassesShields,
        cause: options?.cause ?? "generic",
        attackerIndex: options?.attackerIndex,
        damageEffect: dmgDef,
      });
    }
  }

  stepProjectiles(): void {
    const emitGrenadeSync = (proj: ActiveProjectile): void => {
      if (!proj.usesObjectIndex) return;
      proj.updateSeq = ((proj.updateSeq ?? 0) + 1) % 255;
      this.pendingEvents.push({
        type: "projectile_updated",
        projectileId: proj.id,
        baselineId: proj.baselineId ?? 0,
        sequenceNumber: proj.updateSeq,
        position: { x: proj.position.x, y: proj.position.y, z: proj.position.z },
        velocity: { x: proj.velocity.x, y: proj.velocity.y, z: proj.velocity.z },
        usesObjectIndex: true,
      });
    };

    const count = this.activeProjectiles.length;
    for (let i = 0; i < count; i++) {
      const proj = this.activeProjectiles[i];
      if (!proj || !proj.def || proj.dead) {
        continue;
      }
      const isFrag = (proj.def.flags & 0x06) === 0x02;
      const isPlasma = (proj.def.flags & 0x06) === 0x06;
      const isGrenade = isFrag || isPlasma;

      // Attached Plasma grenade follows its victim player or vehicle
      if (proj.stuckToVehicleId != null) {
        const veh = this.vehicles.get(proj.stuckToVehicleId);
        if (veh) {
          proj.position = {
            x: veh.position.x + proj.stuckOffset.x,
            y: veh.position.y + proj.stuckOffset.y,
            z: veh.position.z + proj.stuckOffset.z,
          };
        }
        proj.ageTicks += 1;
        proj.fuseTicks -= 1;
        if (proj.fuseTicks <= 0) {
          proj.dead = true;
          this.applySplashDamage(proj.position, proj);
          this.pendingEvents.push({
            type: "projectile_detonated",
            projectileId: proj.id,
            position: { x: proj.position.x, y: proj.position.y, z: proj.position.z },
            grenadeType: "plasma",
            usesObjectIndex: Boolean(proj.usesObjectIndex),
          });
          if (proj.usesObjectIndex) {
            this.freeObjectIndex(proj.id);
          }
        }
        continue;
      }

      if (proj.stuckToPlayerIndex !== null) {
        const victim = this.players.get(proj.stuckToPlayerIndex);
        if (victim && !victim.dead) {
          proj.position = {
            x: victim.position.x + proj.stuckOffset.x,
            y: victim.position.y + proj.stuckOffset.y,
            z: victim.position.z + proj.stuckOffset.z,
          };
        }
        proj.ageTicks += 1;
        proj.fuseTicks -= 1;
        if (proj.fuseTicks <= 0) {
          proj.dead = true;
          if (victim && !victim.dead) {
            const attachedDmg = proj.def.attachedDamageEffect?.upperMax ?? 120.0;
            this.applyDamage(victim, attachedDmg, {
              cause: "grenade",
              attackerIndex: proj.ownerIndex,
              instantKill: true,
            });
          }
          this.applySplashDamage(proj.position, proj);
          this.pendingEvents.push({
            type: "projectile_detonated",
            projectileId: proj.id,
            position: { x: proj.position.x, y: proj.position.y, z: proj.position.z },
            grenadeType: "plasma",
            usesObjectIndex: Boolean(proj.usesObjectIndex),
          });
          if (proj.usesObjectIndex) {
            this.freeObjectIndex(proj.id);
          }
        }
        continue;
      }

      if (proj.fuseTicks > 0) {
        proj.fuseTicks -= 1;
        if (proj.fuseTicks === 0) {
          proj.dead = true;
          this.applySplashDamage(proj.position, proj);
          this.pendingEvents.push({
            type: "projectile_detonated",
            projectileId: proj.id,
            position: { x: proj.position.x, y: proj.position.y, z: proj.position.z },
            grenadeType: isPlasma ? "plasma" : "frag",
            usesObjectIndex: Boolean(proj.usesObjectIndex),
          });
          if (proj.usesObjectIndex) {
            this.freeObjectIndex(proj.id);
          }
          continue;
        }
      } else if (isPlasma && proj.fuseTicks < 0 && proj.ageTicks >= PLASMA_GRENADE_MAX_UNARMED_TICKS) {
        // Guaranteed fallback fuse arming after max flight/settle time (3.0s / 90 ticks)
        // so a plasma grenade resting on a slope or bouncing repeatedly can never be a dud.
        const fuseSec = proj.def.fuseTimerMin > 0 ? proj.def.fuseTimerMin : 2.0;
        proj.fuseTicks = Math.max(1, Math.round(fuseSec * 30));
      }

      // Frag grenade resting on a surface (obj+0x10 & 0x20): skip integration while fuse counts down
      if (proj.atRest) {
        proj.ageTicks += 1;
        continue;
      }

      const prevPos: Vec3 = { x: proj.position.x, y: proj.position.y, z: proj.position.z };

      // Plasma Pistol / homing projectile steering (FUN_004aa9f0)
      if (!isGrenade && proj.def.homingTurningRate > 0) {
        const curSpeed = Math.hypot(proj.velocity.x, proj.velocity.y, proj.velocity.z);
        if (curSpeed > 1e-6) {
          const owner = this.players.get(proj.ownerIndex);
          let bestTarget: PlayerWorldState | null = null;
          let bestDistSq = Infinity;
          for (const cand of this.players.values()) {
            if (cand.dead || cand.playerIndex === proj.ownerIndex) continue;
            if (this.teamPlay && owner && cand.team === owner.team) continue;
            const tx = cand.position.x - prevPos.x;
            const ty = cand.position.y - prevPos.y;
            const tz = (cand.position.z + this.getPillHeight(cand) * 0.5) - prevPos.z;
            const dotFront = tx * proj.velocity.x + ty * proj.velocity.y + tz * proj.velocity.z;
            if (dotFront <= 0) continue; // front hemisphere only
            const dSq = tx * tx + ty * ty + tz * tz;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestTarget = cand;
            }
          }
          if (bestTarget) {
            const dist = Math.sqrt(bestDistSq);
            const lead = Math.max(0, Math.min(1, (dist - 2.0) * 0.125));
            const flightTicks = lead * (dist / curSpeed);
            const tx = bestTarget.position.x + bestTarget.vx * flightTicks - prevPos.x;
            const ty = bestTarget.position.y + bestTarget.vy * flightTicks - prevPos.y;
            const tz = (bestTarget.position.z + this.getPillHeight(bestTarget) * 0.5) + bestTarget.vz * flightTicks - prevPos.z;
            const tLen = Math.hypot(tx, ty, tz);
            if (tLen > 1e-6) {
              const cx = proj.velocity.x / curSpeed;
              const cy = proj.velocity.y / curSpeed;
              const cz = proj.velocity.z / curSpeed;
              const dx = tx / tLen;
              const dy = ty / tLen;
              const dz = tz / tLen;
              const cosAngle = Math.max(-1, Math.min(1, cx * dx + cy * dy + cz * dz));
              const angle = Math.acos(cosAngle);
              const maxTurn = Math.fround(proj.def.homingTurningRate * TICK_DT);
              if (angle > 1e-5) {
                const t = Math.min(1, maxTurn / angle);
                const nx = cx + (dx - cx) * t;
                const ny = cy + (dy - cy) * t;
                const nz = cz + (dz - cz) * t;
                const nLen = Math.hypot(nx, ny, nz);
                if (nLen > 1e-6) {
                  proj.velocity.x = Math.fround((nx / nLen) * curSpeed);
                  proj.velocity.y = Math.fround((ny / nLen) * curSpeed);
                  proj.velocity.z = Math.fround((nz / nLen) * curSpeed);
                }
              }
            }
          }
        }
      }

      proj.velocity.z = Math.fround(
        proj.velocity.z - GRAVITY_PER_TICK_SQ * proj.def.airGravityScale,
      );
      const nextPos: Vec3 = {
        x: Math.fround(prevPos.x + proj.velocity.x),
        y: Math.fround(prevPos.y + proj.velocity.y),
        z: Math.fround(prevPos.z + proj.velocity.z),
      };

      const worldHit = this.floorSampler ? this.floorSampler.raycastWorld(prevPos, nextPos) : null;

      let bestUnitHit: {
        victim: PlayerWorldState;
        t: number;
        point: Vec3;
        isHead: boolean;
        hitRegion: "head" | "body" | "legs";
      } | null = null;
      const selfGraceTicks = isGrenade ? GRENADE_SELF_COLLISION_GRACE_TICKS : 1;
      for (const victim of this.players.values()) {
        if (victim.dead) continue;
        if (victim.playerIndex === proj.ownerIndex && proj.ageTicks < selfGraceTicks) continue;
        if (proj.sourceVehicleId != null && victim.vehicleId === proj.sourceVehicleId) continue;
        const hit = this.rayCapsuleHit(prevPos, nextPos, victim);
        if (hit && (!bestUnitHit || hit.t < bestUnitHit.t)) {
          bestUnitHit = { victim, t: hit.t, point: hit.point, isHead: hit.isHead, hitRegion: hit.hitRegion };
        }
      }

      let bestVehicleHit: {
        vehicle: VehicleWorldState;
        t: number;
        point: Vec3;
      } | null = null;
      for (const veh of this.vehicles.values()) {
        if (proj.sourceVehicleId != null && veh.id === proj.sourceVehicleId) continue;
        const r = veh.def.type === VEHICLE_TYPE_TANK ? 1.8 : 1.1;
        const dx = nextPos.x - prevPos.x;
        const dy = nextPos.y - prevPos.y;
        const dz = nextPos.z - prevPos.z;
        const ox = prevPos.x - veh.position.x;
        const oy = prevPos.y - veh.position.y;
        const oz = prevPos.z - (veh.position.z + 0.7);
        const a = dx * dx + dy * dy + dz * dz;
        if (a < 1e-10) continue;
        const b = 2 * (ox * dx + oy * dy + oz * dz);
        const c = ox * ox + oy * oy + oz * oz - r * r;
        const disc = b * b - 4 * a * c;
        if (disc < 0) continue;
        const t = (-b - Math.sqrt(disc)) / (2 * a);
        if (t < 0 || t > 1) continue;
        if (!bestVehicleHit || t < bestVehicleHit.t) {
          bestVehicleHit = {
            vehicle: veh,
            t,
            point: { x: prevPos.x + dx * t, y: prevPos.y + dy * t, z: prevPos.z + dz * t },
          };
        }
      }

      const hitWorldFirst =
        worldHit !== null &&
        (!bestUnitHit || worldHit.t <= bestUnitHit.t) &&
        (!bestVehicleHit || worldHit.t <= bestVehicleHit.t);
      const hitVehicleFirst =
        bestVehicleHit !== null &&
        !hitWorldFirst &&
        (!bestUnitHit || bestVehicleHit.t < bestUnitHit.t);

      if (hitVehicleFirst && bestVehicleHit) {
        const { vehicle, point } = bestVehicleHit;
        if (isPlasma) {
          proj.stuckToVehicleId = vehicle.id;
          proj.stuckOffset = {
            x: point.x - vehicle.position.x,
            y: point.y - vehicle.position.y,
            z: point.z - vehicle.position.z,
          };
          const fuseSec = proj.def.fuseTimerMin > 0 ? proj.def.fuseTimerMin : 2.0;
          proj.fuseTicks = Math.max(1, Math.round(fuseSec * 30));
          proj.position = point;
          proj.velocity = { x: 0, y: 0, z: 0 };
          proj.ageTicks += 1;
          continue;
        }
        if (isFrag) {
          proj.position = point;
          proj.velocity = {
            x: Math.fround(-proj.velocity.x * GRENADE_BOUNCE_RESTITUTION),
            y: Math.fround(-proj.velocity.y * GRENADE_BOUNCE_RESTITUTION),
            z: Math.fround(proj.velocity.z * GRENADE_BOUNCE_RESTITUTION),
          };
          proj.bounced = true;
          const vPostSq =
            proj.velocity.x * proj.velocity.x +
            proj.velocity.y * proj.velocity.y +
            proj.velocity.z * proj.velocity.z;
          if (vPostSq < FRAG_GRENADE_REST_SPEED_SQ && proj.fuseTicks < 0) {
            const fuseSec = proj.def.fuseTimerMin > 0 ? proj.def.fuseTimerMin : 0.5;
            proj.fuseTicks = Math.max(1, Math.round(fuseSec * 30));
          }
          proj.bounceCount = (proj.bounceCount ?? 0) + 1;
          proj.ageTicks += 1;
          emitGrenadeSync(proj);
          continue;
        }
        // Non-grenade vehicle hit: detonate splash if explosive (e.g. rocket) or apply direct damage
        const dmgDef = proj.def.damageEffect;
        if (dmgDef && dmgDef.radiusMax > 0) {
          this.applySplashDamage(point, proj);
          this.pendingEvents.push({
            type: "projectile_detonated",
            projectileId: proj.id,
            position: { x: point.x, y: point.y, z: point.z },
            grenadeType: "rocket",
            usesObjectIndex: Boolean(proj.usesObjectIndex),
          });
        } else if (dmgDef) {
          const speed = Math.hypot(proj.velocity.x, proj.velocity.y, proj.velocity.z) || 1;
          this.applyVehicleDamage(vehicle, dmgDef.lowerBound, dmgDef, {
            cause: "bullet",
            attackerIndex: proj.ownerIndex,
            damageDir: { x: proj.velocity.x / speed, y: proj.velocity.y / speed, z: proj.velocity.z / speed },
          });
        }
        if (proj.usesObjectIndex) {
          this.freeObjectIndex(proj.id);
        }
        proj.dead = true;
        continue;
      }

      if (hitWorldFirst && worldHit) {
        if (isGrenade) {
          proj.position = {
            x: worldHit.point.x + worldHit.nx * 0.02,
            y: worldHit.point.y + worldHit.ny * 0.02,
            z: worldHit.point.z + worldHit.nz * 0.02,
          };
          const dot =
            proj.velocity.x * worldHit.nx +
            proj.velocity.y * worldHit.ny +
            proj.velocity.z * worldHit.nz;
          proj.velocity = {
            x: Math.fround((proj.velocity.x - 2 * dot * worldHit.nx) * GRENADE_BOUNCE_RESTITUTION),
            y: Math.fround((proj.velocity.y - 2 * dot * worldHit.ny) * GRENADE_BOUNCE_RESTITUTION),
            z: Math.fround((proj.velocity.z - 2 * dot * worldHit.nz) * GRENADE_BOUNCE_RESTITUTION),
          };
          proj.bounceCount = (proj.bounceCount ?? 0) + 1;
          proj.bounced = true;
          if (isFrag) {
            // haloceded.exe:0x004aa9f0 / 0x004ac180: only arm 15-tick fuse once post-bounce
            // |v_post|^2 < 0.0001 (|v_post| < 0.01 wu/tick); also mark atRest when normal.z > 0.3.
            const vPostSq =
              proj.velocity.x * proj.velocity.x +
              proj.velocity.y * proj.velocity.y +
              proj.velocity.z * proj.velocity.z;
            if (vPostSq < FRAG_GRENADE_REST_SPEED_SQ) {
              if (worldHit.nz > FRAG_GRENADE_REST_NORMAL_Z) {
                proj.atRest = true;
                proj.velocity = { x: 0, y: 0, z: 0 };
              }
              if (proj.fuseTicks < 0) {
                const fuseSec = proj.def.fuseTimerMin > 0 ? proj.def.fuseTimerMin : 0.5;
                proj.fuseTicks = Math.max(1, Math.round(fuseSec * 30));
              }
            }
          }
          if (isPlasma && proj.fuseTicks < 0) {
            const speed = Math.hypot(proj.velocity.x, proj.velocity.y, proj.velocity.z);
            if (
              speed < PLASMA_GRENADE_ARM_SPEED ||
              proj.bounceCount >= 2 ||
              proj.ageTicks >= PLASMA_GRENADE_MAX_UNARMED_TICKS
            ) {
              const fuseSec = proj.def.fuseTimerMin > 0 ? proj.def.fuseTimerMin : 2.0;
              proj.fuseTicks = Math.max(1, Math.round(fuseSec * 30));
            }
          }
          proj.ageTicks += 1;
          emitGrenadeSync(proj);
          continue;
        }
        // Non-grenade world hit: detonate (with splash if rocket)
        if (proj.def.damageEffect && proj.def.damageEffect.radiusMax > 0) {
          proj.dead = true;
          this.applySplashDamage(worldHit.point, proj);
          this.pendingEvents.push({
            type: "projectile_detonated",
            projectileId: proj.id,
            position: { x: worldHit.point.x, y: worldHit.point.y, z: worldHit.point.z },
            grenadeType: "rocket",
            usesObjectIndex: Boolean(proj.usesObjectIndex),
          });
        }
        if (proj.usesObjectIndex) {
          this.freeObjectIndex(proj.id);
        }
        proj.dead = true;
        continue;
      }

      if (bestUnitHit) {
        const { victim, point, isHead, hitRegion } = bestUnitHit;
        if (isPlasma) {
          proj.stuckToPlayerIndex = victim.playerIndex;
          proj.stuckOffset = {
            x: point.x - victim.position.x,
            y: point.y - victim.position.y,
            z: point.z - victim.position.z,
          };
          const fuseSec = proj.def.fuseTimerMin > 0 ? proj.def.fuseTimerMin : 2.0;
          proj.fuseTicks = Math.max(1, Math.round(fuseSec * 30));
          proj.position = point;
          proj.velocity = { x: 0, y: 0, z: 0 };
          proj.ageTicks += 1;
          continue;
        }
        if (isFrag) {
          proj.position = point;
          proj.velocity = {
            x: Math.fround(-proj.velocity.x * GRENADE_BOUNCE_RESTITUTION),
            y: Math.fround(-proj.velocity.y * GRENADE_BOUNCE_RESTITUTION),
            z: Math.fround(proj.velocity.z * GRENADE_BOUNCE_RESTITUTION),
          };
          proj.bounced = true;
          const vPostSq =
            proj.velocity.x * proj.velocity.x +
            proj.velocity.y * proj.velocity.y +
            proj.velocity.z * proj.velocity.z;
          if (vPostSq < FRAG_GRENADE_REST_SPEED_SQ && proj.fuseTicks < 0) {
            const fuseSec = proj.def.fuseTimerMin > 0 ? proj.def.fuseTimerMin : 0.5;
            proj.fuseTicks = Math.max(1, Math.round(fuseSec * 30));
          }
          proj.bounceCount = (proj.bounceCount ?? 0) + 1;
          proj.ageTicks += 1;
          emitGrenadeSync(proj);
          continue;
        }

        const dmgDef = proj.def.damageEffect;
        // FUN_004db080 direct-hit damage (scale = 1.0): lerp(upperMin, upperMax, rand01)
        const baseDmg = dmgDef
          ? dmgDef.upperMax > dmgDef.upperMin
            ? dmgDef.upperMin + (dmgDef.upperMax - dmgDef.upperMin) * Math.random()
            : dmgDef.upperMin > 0
              ? dmgDef.upperMin
              : dmgDef.lowerBound
          : 25.0;
        const pSpeed = Math.hypot(proj.velocity.x, proj.velocity.y, proj.velocity.z) || 1;
        const damageDir: Vec3 = {
          x: proj.velocity.x / pSpeed,
          y: proj.velocity.y / pSpeed,
          z: proj.velocity.z / pSpeed,
        };
        const isHeadshotEffect =
          isHead &&
          dmgDef !== undefined &&
          (((dmgDef.flagsHi & 0x0002) !== 0 || dmgDef.isHeadshotInstantKill) ||
            ((dmgDef.flagsHi & 0x0800) !== 0 || dmgDef.isMpDoubleHeadshot));
        const bodyDamageMultiplier =
          hitRegion === "legs" ? this.physics.legsBodyDamageMultiplier : 1.0;

        this.applyDamage(victim, baseDmg, {
          bypassesShields: dmgDef?.bypassesShields,
          cause: isHeadshotEffect ? "headshot" : "bullet",
          attackerIndex: proj.ownerIndex,
          damageEffect: dmgDef,
          damageDir,
          hitHead: isHead,
          bodyDamageMultiplier,
        });

        if (dmgDef && dmgDef.radiusMax > 0) {
          proj.dead = true;
          this.applySplashDamage(point, proj);
        }
        proj.dead = true;
        continue;
      }

      // No hit: advance position and linearly interpolate speed from initialVelocity to finalVelocity
      proj.position = nextPos;
      if (!isGrenade && proj.def.finalVelocity > 0) {
        const curSpeed = Math.hypot(proj.velocity.x, proj.velocity.y, proj.velocity.z);
        const initSpeed = proj.def.initialVelocity > 0 ? proj.def.initialVelocity : curSpeed;
        if (initSpeed > proj.def.finalVelocity && curSpeed > 1e-6) {
          const t = Math.min(1, (proj.ageTicks + 1) / MAX_PROJECTILE_AGE_TICKS);
          const targetSpeed = Math.max(
            proj.def.finalVelocity,
            initSpeed + (proj.def.finalVelocity - initSpeed) * t,
          );
          const scale = targetSpeed / curSpeed;
          proj.velocity.x = Math.fround(proj.velocity.x * scale);
          proj.velocity.y = Math.fround(proj.velocity.y * scale);
          proj.velocity.z = Math.fround(proj.velocity.z * scale);
        }
      }

      proj.ageTicks += 1;
      if (isGrenade && proj.fuseTicks < 0 && proj.def.detonationTimerMax > 0) {
        const maxAirTicks = Math.max(1, Math.round(proj.def.detonationTimerMax * 30));
        if (proj.ageTicks >= maxAirTicks) {
          proj.dead = true;
          this.applySplashDamage(proj.position, proj);
          this.pendingEvents.push({
            type: "projectile_detonated",
            projectileId: proj.id,
            position: { x: proj.position.x, y: proj.position.y, z: proj.position.z },
            grenadeType: isPlasma ? "plasma" : "frag",
            usesObjectIndex: Boolean(proj.usesObjectIndex),
          });
          if (proj.usesObjectIndex) {
            this.freeObjectIndex(proj.id);
          }
          continue;
        }
      }
      if (isGrenade && proj.ageTicks % GRENADE_FLIGHT_SYNC_INTERVAL_TICKS === 0) {
        emitGrenadeSync(proj);
      }
      if (!isGrenade && proj.ageTicks >= MAX_PROJECTILE_AGE_TICKS) {
        proj.dead = true;
      }
    }
    let writeIdx = 0;
    for (let i = 0; i < this.activeProjectiles.length; i++) {
      const p = this.activeProjectiles[i];
      if (p && p.def && !p.dead) {
        this.activeProjectiles[writeIdx++] = p;
      }
    }
    this.activeProjectiles.length = writeIdx;
  }

  /**
   * Applies damage matching retail `haloceded.exe` `FUN_004db080` -> `FUN_004dc2c0` (shield)
   * and `FUN_004dbd40` (body). Triggers death (`FUN_004da4c0`) when `bodyVitality < 0`.
   */
  applyDamage(
    p: PlayerWorldState,
    rawDamage: number,
    options?: {
      bypassesShields?: boolean;
      cause?: DamageCause;
      attackerIndex?: number;
      instantKill?: boolean;
      damageDefinition?: number;
      damageEffect?: DamageEffectDef;
      damageDir?: Vec3;
      upperMin?: number;
      upperMax?: number;
      rng?: () => number;
      hitHead?: boolean;
      bodyDamageMultiplier?: number;
    },
  ): void {
    const effectiveDamage =
      options?.upperMin !== undefined && options?.upperMax !== undefined && options.upperMax > options.upperMin
        ? options.upperMin + (options.upperMax - options.upperMin) * (options.rng ?? Math.random)()
        : rawDamage;
    if (p.dead || effectiveDamage <= 0) {
      return;
    }
    const cause: DamageCause = options?.cause ?? "generic";
    const cfg = this.physics;
    const dmgDef = options?.damageEffect;
    const attackerId = options?.attackerIndex !== undefined ? options.attackerIndex : null;
    const attackerObj = attackerId !== null ? this.players.get(attackerId) : undefined;
    const isTeamGame = this.teamPlay || this.gameVariant.teams;
    const isSameTeamBetrayal =
      isTeamGame && attackerObj !== undefined && attackerObj.playerIndex !== p.playerIndex && attackerObj.team === p.team;

    // Friendly fire enforcement (`DAT_005f54e4` in `FUN_004db080`)
    let ffShieldsOnly = false;
    if (isSameTeamBetrayal) {
      const ffMode = this.gameVariant.friendlyFire;
      if (ffMode === 0) {
        return; // off
      }
      if (ffMode === 2) {
        ffShieldsOnly = true; // shields only
      } else if (ffMode === 3) {
        const isExplosive =
          ((dmgDef?.flagsHi ?? 0) & 0x20) !== 0 ||
          dmgDef?.isExplosive === true ||
          cause === "grenade" ||
          cause === "rocket" ||
          cause === "splash";
        if (!isExplosive) {
          return; // explosives only
        }
      }
    }

    // Active Camo damage break (jpt!+0x1e0)
    if (p.camoTimer > 0 && effectiveDamage > 0) {
      const camoDmg = dmgDef !== undefined ? dmgDef.activeCamoDamage : 1.0;
      if (camoDmg > 0) {
        p.camoLevel = Math.fround(Math.max(0.0, p.camoLevel - camoDmg));
        p.camoVisibility = Math.fround(Math.max(0.05, 1.0 - p.camoLevel));
      }
    }
    // Damage knockback impulse (FUN_004dc790 / FUN_0050bfc0)
    if (dmgDef && options?.damageDir && dmgDef.instantaneousAcceleration > DAMAGE_IMPULSE_MIN_ACCEL) {
      this.applyDamageImpulseToBiped(p, options.damageDir, dmgDef.instantaneousAcceleration);
    }
    let overflow = effectiveDamage;
    if (p.overshieldChargeTicks > 0) {
      // Full body/shield immunity while Overshield is charging (FUN_004dc2c0 / obj+0x106 & 0x10)
      return;
    }
    let shieldDamaged = false;
    let shieldDamageFraction = 0;
    let shieldDepleted = false;
    if (options?.instantKill && !ffShieldsOnly) {
      shieldDamaged = p.shieldVitality > 0;
      if (shieldDamaged) {
        shieldDamageFraction = Math.min(1, p.shieldVitality);
        shieldDepleted = true;
      }
      p.shieldVitality = 0;
      p.bodyVitality = p.cannotDie ? 0 : -1;
      p.damageFlags |= 0x08;
      overflow = 0;
    } else if (p.shieldVitality > 0 && !options?.bypassesShields) {
      shieldDamaged = true;
      const prevShield = p.shieldVitality;
      const shieldNormDmg = effectiveDamage / cfg.maxShieldVitality;
      const depleted = shieldNormDmg >= prevShield;
      shieldDamageFraction = Math.min(1, depleted ? prevShield : shieldNormDmg);
      shieldDepleted = depleted;
      if (depleted) {
        overflow = effectiveDamage - prevShield * cfg.maxShieldVitality;
        p.shieldVitality = 0;
        p.damageFlags |= 0x08;
      } else {
        p.shieldVitality -= shieldNormDmg;
        overflow = 0;
      }
      p.ticksSinceShieldDamage = 0;
      // coll+0x108: only reset shield recharge delay when damage meets threshold or depletes shields
      if (depleted || effectiveDamage >= cfg.shieldRechargeDamageThreshold) {
        p.shieldRechargeDelay = cfg.shieldRechargeDelayTicks;
      }
    }
    if (ffShieldsOnly) {
      overflow = 0;
    }
    if (overflow > 0) {
      const flagsHi = dmgDef?.flagsHi ?? 0;
      const isHeadshotInstantKill =
        Boolean(options?.hitHead) && ((flagsHi & 0x0002) !== 0 || dmgDef?.isHeadshotInstantKill === true);
      if (isHeadshotInstantKill) {
        // FUN_004dbd40: instant-kill headshot applies only to body damage after shields are depleted
        p.bodyVitality = p.cannotDie ? 0 : -1;
      } else {
        const isMpDoubleHeadshot =
          Boolean(options?.hitHead) && ((flagsHi & 0x0800) !== 0 || dmgDef?.isMpDoubleHeadshot === true);
        const bodyMult = (options?.bodyDamageMultiplier ?? 1.0) * (isMpDoubleHeadshot ? 2.0 : 1.0);
        p.bodyVitality -= (overflow * bodyMult) / cfg.maxBodyVitality;
      }
      p.ticksSinceBodyDamage = 0;
    }
    // obj+0x107 & 8: cannotDie prevents death when bodyVitality drops below 0
    if (p.cannotDie && p.bodyVitality < 0) {
      p.bodyVitality = 0;
    }

    // Record recent attacker for assist tracking (`biped+0x430..0x46f`, max 4, 180-tick window)
    if (attackerObj && attackerObj.playerIndex !== p.playerIndex && !isSameTeamBetrayal) {
      p.recentAttackers = p.recentAttackers.filter((r) => this.gameTick - r.lastTick <= ASSIST_WINDOW_TICKS);
      const existingRec = p.recentAttackers.find((r) => r.attackerIndex === attackerObj.playerIndex);
      if (existingRec) {
        existingRec.damage += effectiveDamage;
        existingRec.lastTick = this.gameTick;
      } else {
        if (p.recentAttackers.length >= 4) {
          p.recentAttackers.sort((a, b) => a.lastTick - b.lastTick);
          p.recentAttackers.shift();
        }
        p.recentAttackers.push({
          attackerIndex: attackerObj.playerIndex,
          damage: effectiveDamage,
          lastTick: this.gameTick,
        });
      }
    }

    const clampedBody = Math.max(0, p.bodyVitality);
    p.lastSyncedBodyVitality = clampedBody;
    p.lastSyncedShieldVitality = p.shieldVitality;
    p.vitalityDirty = false;
    this.pendingEvents.push({
      type: "damaged",
      playerIndex: p.playerIndex,
      objectIndex: p.objectIndex,
      attackerId,
      rawDamage,
      shieldVitality: p.shieldVitality,
      bodyVitality: clampedBody,
      damageFlags: p.damageFlags,
      cause,
      damageDefinition: options?.damageDefinition,
      shieldStunned: p.shieldRechargeDelay > 0,
      applyShield: shieldDamaged,
    });
    // Emit `0x32` (Unit Hit Confirmation & Shield Damage Flash) unicast to attacker
    // when dealing damage to an enemy unit (`haloceded.exe:0x004db080` -> `0x004dae60`).
    if (attackerObj && attackerObj.playerIndex !== p.playerIndex && !isSameTeamBetrayal) {
      this.pendingEvents.push({
        type: "hit_confirm",
        attackerIndex: attackerObj.playerIndex,
        victimIndex: p.playerIndex,
        victimObjectIndex: p.objectIndex,
        shieldDamageFraction,
        shieldDepleted,
      });
    }
    this.onPlayerDamagedCb?.(p, rawDamage, p.shieldVitality, clampedBody, cause);

    if (p.bodyVitality < 0) {
      p.damageFlags |= 0x04 | 0x08;
      p.dead = true;
      p.digitalThrottle = { forward: false, back: false, left: false, right: false };
      p.controlFlags = 0;
      const isSuicide = attackerId === null || attackerId === p.playerIndex;
      const baseRespawn = this.gameVariant.respawnTime > 0 ? this.gameVariant.respawnTime : this.respawnDelayTicks;
      const growth = this.gameVariant.respawnTimeGrowth;
      const rawRespawn =
        p.respawnPenaltyGrowth +
        baseRespawn +
        (isSuicide ? this.gameVariant.suicidePenalty : 0) +
        p.betrayals * this.gameVariant.friendlyFirePenalty;
      p.respawnTimer = Math.max(RESPAWN_MIN_TICKS, Math.min(RESPAWN_MAX_TICKS, Math.round(rawRespawn)));
      if (growth > 0) {
        p.respawnPenaltyGrowth = Math.min(5 * growth, p.respawnPenaltyGrowth + growth);
      }
      p.killingSpree = 0;
      if (p.vehicleId !== null) {
        const prevVehicleId = p.vehicleId;
        const prevSeatIndex = p.seatIndex;
        const veh = this.vehicles.get(prevVehicleId);
        if (veh && prevSeatIndex >= 0 && prevSeatIndex < veh.occupants.length) {
          veh.occupants[prevSeatIndex] = null;
        }
        p.vehicleId = null;
        p.seatIndex = -1;
        p.vehicleExitAnimTicks = 0;
        this.pendingEvents.push({
          type: "vehicle_exited",
          playerIndex: p.playerIndex,
          playerObjectIndex: p.objectIndex,
          vehicleId: prevVehicleId,
          vehicleObjectIndex: veh?.objectIndex ?? prevVehicleId,
          seatIndex: prevSeatIndex,
          exitPosition: { x: p.position.x, y: p.position.y, z: p.position.z },
          immediateExit: true,
        });
      }
      p.vx = 0;
      p.vy = 0;
      p.vz = 0;
      p.deaths += 1;
      p.camoTimer = 0;
      p.camoVisibility = 1.0;
      p.camoBrokenTimer = 0;
      p.overshieldChargeTicks = 0;
      // Track dead corpse for 900-tick GC (`FUN_0045ada0`)
      this.corpses.push({
        objectIndex: p.objectIndex,
        playerIndex: p.playerIndex,
        position: { ...p.position },
        deathTick: this.gameTick,
      });
      if (p.holdingSkull) {
        p.holdingSkull = false;
        this.oddball.carrierPlayerIndex = null;
        this.oddball.position = { ...p.position };
        this.oddball.dropResetTicks = ODDBALL_DROP_RESET_TICKS;
      }
      for (const flag of this.ctfFlags.values()) {
        if (flag.carrierPlayerIndex === p.playerIndex) {
          flag.carrierPlayerIndex = null;
          flag.position = { ...p.position };
          flag.dropResetTicks = CTF_FLAG_AUTO_RESET_TICKS;
        }
      }

      let isBetrayal = false;
      if (!isSuicide && attackerObj) {
        if (isSameTeamBetrayal) {
          isBetrayal = true;
          const withinGrace =
            this.svTkGraceTicks > 0 && this.gameTick - p.lastBetrayalTick < this.svTkGraceTicks && attackerObj.lastBetrayalTick >= 0 && this.gameTick - attackerObj.lastBetrayalTick < this.svTkGraceTicks;
          attackerObj.score -= 1;
          if (isTeamGame && this.gametype === "slayer") {
            this.teamScores[attackerObj.team] = (this.teamScores[attackerObj.team] ?? 0) - 1;
          }
          if (!withinGrace) {
            attackerObj.betrayals += 1;
            attackerObj.lastBetrayalTick = this.gameTick;
            p.lastBetrayalTick = this.gameTick;
            if (attackerObj.betrayals >= this.svTkBan) {
              this.pendingEvents.push({
                type: "player_betrayal_banned",
                playerIndex: attackerObj.playerIndex,
                betrayals: attackerObj.betrayals,
                reasonCode: 0x06,
              });
            }
          }
        } else {
          attackerObj.kills += 1;
          attackerObj.score += 1;
          if (isTeamGame && this.gametype === "slayer") {
            this.teamScores[attackerObj.team] = (this.teamScores[attackerObj.team] ?? 0) + 1;
          }
          if (growth > 0) {
            attackerObj.respawnPenaltyGrowth = Math.max(0, attackerObj.respawnPenaltyGrowth - growth);
          }
          // Multikills (`120`-tick window, `FUN_0046a4b0`)
          if (this.gameTick - attackerObj.lastKillTick <= MULTIKILL_WINDOW_TICKS) {
            attackerObj.multikillCount += 1;
          } else {
            attackerObj.multikillCount = 1;
          }
          attackerObj.lastKillTick = this.gameTick;
          if (attackerObj.multikillCount === 2) {
            this.pendingEvents.push({
              type: "hud_event",
              playerIndex: attackerObj.playerIndex,
              eventId: isTeamGame ? 0x10 : 0x07,
              targetHandle: attackerObj.playerIndex >>> 0,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: attackerObj.playerIndex,
              soundId: MP_SOUND_DOUBLE_KILL,
            });
          } else if (attackerObj.multikillCount === 3) {
            this.pendingEvents.push({
              type: "hud_event",
              playerIndex: attackerObj.playerIndex,
              eventId: isTeamGame ? 0x0f : 0x09,
              targetHandle: attackerObj.playerIndex >>> 0,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: attackerObj.playerIndex,
              soundId: MP_SOUND_TRIPLE_KILL,
            });
          } else if (attackerObj.multikillCount >= 4) {
            this.pendingEvents.push({
              type: "hud_event",
              playerIndex: attackerObj.playerIndex,
              eventId: isTeamGame ? 0x0e : 0x0a,
              targetHandle: attackerObj.playerIndex >>> 0,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: attackerObj.playerIndex,
              soundId: MP_SOUND_KILLTACULAR,
            });
          }
          // Killing sprees (`5`, `10`, multiples of `5`, `FUN_0045bba0`)
          attackerObj.killingSpree += 1;
          if (attackerObj.killingSpree === 5) {
            this.pendingEvents.push({
              type: "hud_event",
              playerIndex: attackerObj.playerIndex,
              eventId: isTeamGame ? 0x12 : 0x0b,
              targetHandle: attackerObj.playerIndex >>> 0,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: attackerObj.playerIndex,
              soundId: MP_SOUND_KILLING_SPREE,
            });
          } else if (attackerObj.killingSpree >= 10 && attackerObj.killingSpree % 5 === 0) {
            this.pendingEvents.push({
              type: "hud_event",
              playerIndex: attackerObj.playerIndex,
              eventId: isTeamGame ? 0x11 : 0x0c,
              targetHandle: attackerObj.playerIndex >>> 0,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: attackerObj.playerIndex,
              soundId: MP_SOUND_RUNNING_RIOT,
            });
          }
          // Assists (`180`-tick window, `> 40%` of top attacker's damage, `FUN_0046a4b0`)
          const recent = p.recentAttackers.filter((r) => this.gameTick - r.lastTick <= ASSIST_WINDOW_TICKS);
          if (recent.length > 1) {
            let topDamage = 0;
            for (const r of recent) {
              if (r.damage > topDamage) topDamage = r.damage;
            }
            const threshold = topDamage * ASSIST_DAMAGE_RATIO;
            for (const r of recent) {
              if (r.attackerIndex !== attackerObj.playerIndex && r.damage > threshold) {
                this.pendingEvents.push({
                  type: "hud_event",
                  playerIndex: r.attackerIndex,
                  eventId: 0x08,
                  targetHandle: p.playerIndex >>> 0,
                });
              }
            }
          }
          if (this.gametype === "slayer" && this.slayerHandicapEnabled) {
            this.applySlayerHandicap(attackerObj, p);
          }
        }
      } else {
        p.suicides += 1;
        p.score -= 1;
        if (isTeamGame && this.gametype === "slayer") {
          this.teamScores[p.team] = (this.teamScores[p.team] ?? 0) - 1;
        }
      }
      p.recentAttackers = [];

      this.pendingEvents.push({
        type: "died",
        playerIndex: p.playerIndex,
        objectIndex: p.objectIndex,
        attackerId,
        cause,
        kills: p.kills,
        deaths: p.deaths,
        suicides: p.suicides,
        betrayals: p.betrayals,
        isBetrayal,
        respawnTimer: p.respawnTimer,
      });
      this.onPlayerDiedCb?.(p, cause);
    }
  }

  /**
   * Computes `FUN_00471c70` spawn-point weighting for a player using:
   * - `0.1` wu vehicle block (`FUN_0045d740`)
   * - Proximity weighting (`FUN_0045d3b0`): `< 0.25` zero, FFA `0.25..1.0` `* 0.1`,
   *   enemy `< 2.0` zero / `2.0..5.0` linear `(d - 2.0) / 3.0`
   * - Teammate bonus (`FUN_0045d540`): `1.0..6.0` wu adds `rand[0,1)` clamped `<= 3.0`,
   *   then `weight *= bonus * 3.0 + 1.0` (`[1.0, 10.0]`)
   * - LCG selection: `seed = seed * 0x19660d + 0x3c6ef35f`
   */
  private nextSpawnRand(): number {
    this.spawnRngSeed = (Math.imul(this.spawnRngSeed, 0x19660d) + 0x3c6ef35f) >>> 0;
    return this.spawnRngSeed / 0x100000000;
  }

  scoreSpawnPoint(sp: MapSpawnPoint, playerIndex: number, team: number): number {
    // Vehicle block (radius 0.1 wu)
    for (const v of this.vehicles.values()) {
      const dx = sp.x - v.position.x;
      const dy = sp.y - v.position.y;
      const dz = sp.z - v.position.z;
      if (dx * dx + dy * dy + dz * dz < 0.01) {
        return 0.0;
      }
    }

    const isTeamGame = this.teamPlay || this.gameVariant.teams;
    let weight = 1.0;
    let teammateBonus = 0.0;

    for (const other of this.players.values()) {
      if (other.playerIndex === playerIndex || other.dead) continue;
      const d = Math.hypot(sp.x - other.position.x, sp.y - other.position.y, sp.z - other.position.z);
      if (d < 0.25) {
        return 0.0;
      }
      // In FFA (!isTeamGame), every other live player is an enemy: block spawns within 2.0 wu
      // and linearly ramp 2.0..5.0 wu so joining/respawning players never spawn right in front of
      // or on top of an existing player (e.g. adjacent Blood Gulch base spawns 1.79 wu apart).
      if (!isTeamGame || other.team !== team) {
        if (d < 2.0) {
          return 0.0;
        }
        if (d <= 5.0) {
          weight *= (d - 2.0) / 3.0;
        }
      } else {
        if (d < 1.0) {
          weight *= 0.1;
        } else if (d < 6.0) {
          teammateBonus += this.nextSpawnRand();
        }
      }
    }

    if (isTeamGame && weight > 0) {
      const clampedBonus = Math.min(3.0, teammateBonus);
      weight *= clampedBonus * 3.0 + 1.0;
    }

    return weight;
  }

  private spawnMatchesGametype(sp: MapSpawnPoint): boolean {
    const engineId: Record<GametypeMode, number> = {
      ctf: 1,
      slayer: 2,
      oddball: 3,
      koth: 4,
      race: 5,
    };
    const target = engineId[this.gametype];
    const types = [sp.type0, sp.type1, sp.type2, sp.type3];
    for (const t of types) {
      if (t === target) return true;
      if (t === 12) return true; // all_games
      if (t === 13 && this.gametype !== "ctf") return true; // all_except_ctf
      if (t === 14 && this.gametype !== "ctf" && this.gametype !== "race") return true; // all_except_race_and_ctf
    }
    return false;
  }

  selectWeightedSpawnPoint(playerIndex: number, team: number): MapSpawnPoint {
    const isTeamGame = this.teamPlay || this.gameVariant.teams;
    const byGametype = this.spawnPoints.filter((sp) => this.spawnMatchesGametype(sp));
    let candidates: readonly MapSpawnPoint[];
    if (isTeamGame) {
      const byBoth = byGametype.filter((sp) => sp.teamIndex === team);
      if (byBoth.length > 0) {
        candidates = byBoth;
      } else {
        const byTeam = this.spawnPoints.filter((sp) => sp.teamIndex === team);
        candidates = byTeam.length > 0 ? byTeam : byGametype.length > 0 ? byGametype : this.spawnPoints;
      }
    } else {
      candidates = byGametype.length > 0 ? byGametype : this.spawnPoints;
    }

    let best: MapSpawnPoint | null = null;
    let bestScore = 0;
    for (const sp of candidates) {
      const w = this.scoreSpawnPoint(sp, playerIndex, team);
      if (w <= 0) {
        continue;
      }
      const s = w * Math.max(1e-9, this.nextSpawnRand());
      if (s > bestScore) {
        bestScore = s;
        best = sp;
      }
    }
    if (best) {
      return best;
    }

    // Fallback when every candidate has weight 0 (e.g. crowded tiny map): pick the
    // candidate farthest from all live other players so players still spawn apart.
    if (candidates.length === 0) {
      return this.getSpawnPoint(playerIndex);
    }
    let farthest = candidates[0];
    let farthestMinDist = -1;
    for (const sp of candidates) {
      let minDist = Number.POSITIVE_INFINITY;
      for (const other of this.players.values()) {
        if (other.playerIndex === playerIndex || other.dead) continue;
        const d = Math.hypot(
          sp.x - other.position.x,
          sp.y - other.position.y,
          sp.z - other.position.z,
        );
        if (d < minDist) {
          minDist = d;
        }
      }
      if (minDist > farthestMinDist) {
        farthestMinDist = minDist;
        farthest = sp;
      }
    }
    return farthest;
  }

  /**
   * Respawns a dead player using retail `FUN_00471c70` weighted spawn selection.
   */
  respawnPlayer(p: PlayerWorldState): void {
    const chosen = this.selectWeightedSpawnPoint(p.playerIndex, p.team);

    const oldObjectIndex = p.objectIndex;
    const oldWeapons = p.weapons;
    const newObjectIndex = this.allocateObjectIndex();
    this.freeObjectIndex(oldObjectIndex);
    for (const w of oldWeapons) {
      this.freeObjectIndex(w.objectIndex);
    }
    p.objectIndex = newObjectIndex;
    p.position = { x: chosen.x, y: chosen.y, z: chosen.z };
    p.prevPosition = { x: chosen.x, y: chosen.y, z: chosen.z };
    p.prevUpdateId = p.updateId;
    p.floorZ = chosen.z;
    p.yaw = this.hasMapSpawns ? chosen.facing : 0;
    p.vx = 0;
    p.vy = 0;
    p.vz = 0;
    p.digitalThrottle = { forward: false, back: false, left: false, right: false };
    p.controlFlags = 0;
    p.airborne = false;
    p.groundNx = 0;
    p.groundNy = 0;
    p.groundNz = 1;
    p.crouchScale = 0;
    p.crouchBlocked = false;
    p.jumpTimer = 0;
    p.landingType = -1;
    p.landingTimer = 0;
    p.landingDuration = 0;
    p.lastTeleportFlag = -1;
    p.bodyVitality = 1.0;
    const noShields = (this.gameVariant.flags & UNIVERSAL_FLAG_NO_SHIELDS) !== 0;
    p.shieldVitality = noShields ? 0.0 : 1.0;
    p.shieldRechargeDelay = 0;
    p.overshieldChargeTicks = 0;
    p.ticksSinceShieldDamage = 0;
    p.ticksSinceBodyDamage = 0;
    p.damageFlags = 0;
    p.recentAttackers = [];
    p.dead = false;
    p.respawnTimer = 0;
    p.vitalityDirty = false;
    p.lastSyncedBodyVitality = 1.0;
    p.lastSyncedShieldVitality = noShields ? 0.0 : 1.0;
    p.weaponIndex = 0;
    p.grenadeIndex = 0;
    p.weapons = this.createDefaultLoadout();
    p.grenadeCounts =
      (this.gameVariant.flags & UNIVERSAL_FLAG_INFINITE_GRENADES) !== 0
        ? { frag: this.maxFragGrenades, plasma: this.maxPlasmaGrenades }
        : { frag: 2, plasma: 2 };
    if ((this.gameVariant.flags & UNIVERSAL_FLAG_INVISIBLE_PLAYERS) !== 0) {
      p.camoTimer = 9999999;
      p.camoLevel = 1.0;
      p.camoVisibility = 0.05;
    } else {
      p.camoTimer = 0;
      p.camoLevel = 0.0;
      p.camoVisibility = 1.0;
    }
    p.meleeCooldown = 0;
    p.grenadeThrowCooldownTicks = 0;
    p.prevControlFlags = 0;
    if (p.vehicleId !== null) {
      const veh = this.vehicles.get(p.vehicleId);
      if (veh && p.seatIndex >= 0 && p.seatIndex < veh.occupants.length) {
        veh.occupants[p.seatIndex] = null;
      }
    }
    p.vehicleId = null;
    p.seatIndex = -1;
    p.vehicleExitAnimTicks = 0;
    p.vehicleActionCooldownTicks = 0;
    p.lastVehicleContactId = null;
    p.lastVehicleContactTimer = 0;

    const spawnPoint: MapSpawnPoint = { ...chosen };
    this.pendingEvents.push({
      type: "respawned",
      playerIndex: p.playerIndex,
      oldObjectIndex,
      newObjectIndex,
      spawnPoint,
    });
    this.onPlayerRespawnedCb?.(p, newObjectIndex, spawnPoint);
  }

  /**
   * Returns true if `seatIndex` on `veh` is a driver seat (`seat.flags & 0x04`,
   * `haloceded.exe:0x004717b0`/`0x0051ec10`), falling back to `seatIndex === 0`
   * if seat metadata is absent.
   */
  isVehicleDriverSeat(veh: VehicleWorldState, seatIndex: number): boolean {
    if (seatIndex < 0) return false;
    const seat = veh.def.seats[seatIndex];
    if (seat) {
      return (seat.flags & VEHICLE_SEAT_FLAG_DRIVER) !== 0;
    }
    return seatIndex === 0;
  }

  /**
   * Returns the active alive driver of `veh` (occupant of a seat with `flags & 0x04`),
   * or `null` if no driver is seated.
   */
  getVehicleDriver(veh: VehicleWorldState): PlayerWorldState | null {
    for (let i = 0; i < veh.occupants.length; i++) {
      const occId = veh.occupants[i];
      if (occId === null || !this.isVehicleDriverSeat(veh, i)) continue;
      const occ = this.players.get(occId);
      if (occ && !occ.dead && occ.vehicleId === veh.id && occ.seatIndex === i) {
        return occ;
      }
    }
    return null;
  }

  /** Returns true when `veh` has an active driver (`haloceded.exe:0x0051ec10`). */
  vehicleHasDriver(veh: VehicleWorldState): boolean {
    return this.getVehicleDriver(veh) !== null;
  }

  /** Returns true when `p` is seated in a vehicle driver seat (`seat.flags & 0x04`). */
  isPlayerDrivingVehicle(p: PlayerWorldState): boolean {
    if (p.vehicleId === null) return false;
    const veh = this.vehicles.get(p.vehicleId);
    if (!veh) return false;
    return this.isVehicleDriverSeat(veh, p.seatIndex);
  }

  /**
   * Delta (`hf = 1`) / incremental `0x05` updates are suppressed globally whenever
   * a vehicle has an active driver (`haloceded.exe:0x00524430`, `0x0051ec10`);
   * remote clients sync driven vehicles via `0x28`/`0x2a` at 15 ticks.
   */
  shouldSuppressDeltaVehicleUpdate05(veh: VehicleWorldState): boolean {
    return this.vehicleHasDriver(veh);
  }

  /**
   * Emits a `0x23` local-player position update once every 15 processed `0x0d` ticks
   * (500 ms = 2 Hz), advancing the 5-bit `localSeq` only when a packet is sent and
   * carrying tick `N - 1` state (`prevUpdateId`, `prevPosition`).
   *
   * Suppressed ONLY for vehicle drivers (`seat.flags & 0x04`); passengers fall through
   * to `0x23` carrying the parent vehicle's `position` (`haloceded.exe:0x004d4290`).
   */
  consumeLocalPos23Update(
    playerIndex: number,
  ): { localSeq: number; updateId: number; position: Vec3 } | null {
    const p = this.players.get(playerIndex);
    if (!p || p.dead || p.vehicleExitAnimTicks > 0 || this.isPlayerDrivingVehicle(p)) {
      return null;
    }
    if (
      p.inputTickCounter === 0 ||
      p.inputTickCounter % LOCAL_POS_UPDATE_INTERVAL_TICKS !== 0
    ) {
      return null;
    }
    p.localSeq = (p.localSeq + 1) & 0x1f;
    const parentVeh = p.vehicleId !== null ? this.vehicles.get(p.vehicleId) : undefined;
    const pos = parentVeh ? parentVeh.position : p.prevPosition;
    return {
      localSeq: p.localSeq,
      updateId: p.prevUpdateId,
      position: { x: pos.x, y: pos.y, z: pos.z },
    };
  }

  /**
   * Builds a driver-only `0x24` local vehicle physics update sharing the 5-bit
   * mod-32 `localSeq` with `0x23` (`haloceded.exe:0x004d4290` -> `0x004d4da0`).
   * Never emits for passengers or unseated players.
   */
  consumeLocalVehicle24Update(playerIndex: number): {
    localSeq: number;
    updateId: number;
    objectIndex: number;
    position: Vec3;
    velocity: Vec3;
    angularVelocity: Vec3;
    forward: Vec3;
    up: Vec3;
  } | null {
    const p = this.players.get(playerIndex);
    if (
      !p ||
      p.dead ||
      p.vehicleId === null ||
      p.vehicleExitAnimTicks > 0 ||
      !this.isPlayerDrivingVehicle(p)
    ) {
      return null;
    }
    const veh = this.vehicles.get(p.vehicleId);
    if (!veh) {
      return null;
    }
    p.localSeq = (p.localSeq + 1) & 0x1f;
    // `haloceded.exe:0x00470d80` -> `0x004d4da0` and `haloce.exe:0x004ea900`:
    // 0x24 strictly emits `update_id = U` together with the POST-STEP `pos`, `vel`,
    // `ang_vel`, `forward`, and `up` from tick `U` (`node(U + 1)` holds `pre_step(U + 1) == post_step(U)`).
    const updateId = veh.lastSimulatedUpdateId ?? p.updateId;
    return {
      localSeq: p.localSeq,
      updateId,
      objectIndex: veh.objectIndex,
      position: { x: veh.position.x, y: veh.position.y, z: veh.position.z },
      velocity: { x: veh.velocity.x, y: veh.velocity.y, z: veh.velocity.z },
      angularVelocity: {
        x: veh.angularVelocity.x,
        y: veh.angularVelocity.y,
        z: veh.angularVelocity.z,
      },
      forward: { x: veh.forward.x, y: veh.forward.y, z: veh.forward.z },
      up: { x: veh.up.x, y: veh.up.y, z: veh.up.z },
    };
  }

  /**
   * Computes a vehicle seat's world-space entry point from parsed `mod2` marker offsets
   * (or standard Halo CE seat geometry fallback when synthetic `VehicleDef`s lack markers),
   * transformed by the vehicle's orthonormal local frame (`forward` = +X, `left` = +Y, `up` = +Z).
   */
  getVehicleSeatEntryPosition(veh: VehicleWorldState, seatIndex: number): Vec3 {
    const seat = veh.def.seats[seatIndex];
    let local: Vec3 = { x: 0, y: 0, z: 0 };
    if (seat?.entryOffset) {
      local = seat.entryOffset;
    } else if (seat) {
      const key = `${seat.label} ${seat.marker ?? ""}`.toLowerCase();
      if (key.includes("gunner")) {
        local = { x: -1.186, y: 0.0, z: -0.42 };
      } else if (key.includes("passenger lf") || key.includes("scorpionlf")) {
        local = { x: 0.4, y: 1.2, z: -0.35 };
      } else if (key.includes("passenger rf") || key.includes("scorpionrf")) {
        local = { x: 0.4, y: -1.2, z: -0.35 };
      } else if (key.includes("passenger lb") || key.includes("scorpionlb")) {
        local = { x: -0.8, y: 1.0, z: -0.35 };
      } else if (key.includes("passenger rb") || key.includes("scorpionrb")) {
        local = { x: -0.8, y: -1.0, z: -0.35 };
      } else if (key.includes("passenger")) {
        local = { x: -0.025, y: -0.6, z: -0.42 };
      } else if (key.includes("driver")) {
        local = { x: -0.025, y: 0.6, z: -0.42 };
      }
    }

    // Orthonormal vehicle basis: forward (+X), left = normalize(up x forward) (+Y), up (+Z).
    const fx = veh.forward.x;
    const fy = veh.forward.y;
    const fz = veh.forward.z;
    const ux = veh.up.x;
    const uy = veh.up.y;
    const uz = veh.up.z;
    let lx = uy * fz - uz * fy;
    let ly = uz * fx - ux * fz;
    let lz = ux * fy - uy * fx;
    const lLen = Math.hypot(lx, ly, lz);
    if (lLen > 1e-6) {
      lx /= lLen;
      ly /= lLen;
      lz /= lLen;
    } else {
      lx = -fy;
      ly = fx;
      lz = 0;
    }

    return {
      x: Math.fround(veh.position.x + fx * local.x + lx * local.y + ux * local.z),
      y: Math.fround(veh.position.y + fy * local.x + ly * local.y + uy * local.z),
      z: Math.fround(veh.position.z + fz * local.x + lz * local.y + uz * local.z),
    };
  }

  /**
   * Builds a `DynamicVehicleCollObstacle` from a vehicle's current orthonormal
   * `(forward, left, up)` basis and parsed `coll` BSP triangles (`vehi+0x7c`).
   */
  private buildVehicleCollObstacle(veh: VehicleWorldState): DynamicVehicleCollObstacle {
    const fLen = Math.hypot(veh.forward.x, veh.forward.y, veh.forward.z) || 1;
    const fx = veh.forward.x / fLen;
    const fy = veh.forward.y / fLen;
    const fz = veh.forward.z / fLen;
    const uLen = Math.hypot(veh.up.x, veh.up.y, veh.up.z) || 1;
    const ux = veh.up.x / uLen;
    const uy = veh.up.y / uLen;
    const uz = veh.up.z / uLen;
    let lx = uy * fz - uz * fy;
    let ly = uz * fx - ux * fz;
    let lz = ux * fy - uy * fx;
    const lLen = Math.hypot(lx, ly, lz);
    if (lLen > 1e-6) {
      lx /= lLen;
      ly /= lLen;
      lz /= lLen;
    } else {
      lx = -fy;
      ly = fx;
      lz = 0;
    }
    return {
      objectId: veh.objectIndex,
      position: veh.position,
      forward: { x: fx, y: fy, z: fz },
      left: { x: lx, y: ly, z: lz },
      up: { x: ux, y: uy, z: uz },
      boundingRadius: computeVehicleBoundingRadius(veh.def),
      triangles: getVehicleCollTriangles(veh.def),
    };
  }

  /**
   * Computes a wall-safe exit position for a biped detaching from `veh` seat `seatIndex`
   * using `haloceded.exe:0x0050cdf0` / `0x0050c520`'s 2-pass 27-point fallback.
   */
  private computeSafeVehicleExitPosition(
    p: PlayerWorldState,
    veh: VehicleWorldState,
    seatIndex: number,
  ): Vec3 {
    const fLen = Math.hypot(veh.forward.x, veh.forward.y, veh.forward.z) || 1;
    const fx = veh.forward.x / fLen;
    const fy = veh.forward.y / fLen;
    const fz = veh.forward.z / fLen;
    const uLen = Math.hypot(veh.up.x, veh.up.y, veh.up.z) || 1;
    const ux = veh.up.x / uLen;
    const uy = veh.up.y / uLen;
    const uz = veh.up.z / uLen;
    let lx = uy * fz - uz * fy;
    let ly = uz * fx - ux * fz;
    let lz = ux * fy - uy * fx;
    const lLen = Math.hypot(lx, ly, lz);
    if (lLen > 1e-6) {
      lx /= lLen;
      ly /= lLen;
      lz /= lLen;
    } else {
      lx = -fy;
      ly = fx;
      lz = 0;
    }

    const seat = veh.def.seats[seatIndex];
    let exitOrigin: Vec3;
    if (seat?.exitOffset) {
      const o = seat.exitOffset;
      exitOrigin = {
        x: Math.fround(veh.position.x + fx * o.x + lx * o.y + ux * o.z),
        y: Math.fround(veh.position.y + fy * o.x + ly * o.y + uy * o.z),
        z: Math.fround(veh.position.z + fz * o.x + lz * o.y + uz * o.z),
      };
    } else {
      // Standard driver/passenger side offset (+left for Warthog/Scorpion driver,
      // -left / right side for Ghost driver and right-side passengers).
      const label = `${seat?.label ?? ""} ${seat?.marker ?? ""}`.toLowerCase();
      const isRightExit =
        label.includes("g-driver") ||
        label.includes("ghost") ||
        (label.includes("passenger") && !label.includes("lf") && !label.includes("lb"));
      const sideSign = isRightExit ? -1 : 1;
      exitOrigin = {
        x: Math.fround(veh.position.x + lx * (1.2 * sideSign)),
        y: Math.fround(veh.position.y + ly * (1.2 * sideSign)),
        z: Math.fround(veh.position.z + 0.1),
      };
    }

    if (!this.floorSampler) {
      return exitOrigin;
    }

    const vehObs = this.buildVehicleCollObstacle(veh);
    const bounds = veh.def.localBounds ?? computeVehicleLocalBounds(veh.def);
    const centerLift = Math.max(0.25, (bounds.minZ + bounds.maxZ) * 0.5);
    const vehCenter: Vec3 = {
      x: Math.fround(veh.position.x + ux * centerLift),
      y: Math.fround(veh.position.y + uy * centerLift),
      z: Math.fround(veh.position.z + uz * centerLift),
    };
    return this.floorSampler.findSafeVehicleExitPosition(
      exitOrigin,
      vehCenter,
      { x: Math.cos(p.yaw), y: Math.sin(p.yaw), z: 0 },
      vehObs,
      this.physics.bipedRadius,
      this.physics.standingHeight,
    );
  }

  /**
   * Detaches `p` from its current vehicle seat, runs safe-exit placement, and
   * inherits 1x vehicle velocity. Does NOT emit `vehicle_exited` (used on `0x1b`
   * animation completion where `0x09 immediate_exit=0` was already sent).
   */
  private completeVehicleExitDetach(p: PlayerWorldState): Vec3 {
    const prevVehicleId = p.vehicleId;
    const prevSeatIndex = p.seatIndex;
    const veh = prevVehicleId !== null ? this.vehicles.get(prevVehicleId) : undefined;
    if (veh) {
      if (prevSeatIndex >= 0 && prevSeatIndex < veh.occupants.length) {
        veh.occupants[prevSeatIndex] = null;
      }
      if (!this.getVehicleDriver(veh)) {
        veh.driverInputDriven = false;
        // Emit an immediate authoritative 0x05 on the next tick once the driver
        // detaches if the vehicle is awake, still settling, or has unsynced state
        // since the last 0x05/spawn. If it remained atRest=true with zero movement,
        // skip the redundant 0x05 (haloceded.exe:0x00524430 delta-skip at rest).
        const alreadySyncedAtRest =
          veh.atRest &&
          veh.sleepTimer === 0 &&
          !veh.pendingSleepSync05 &&
          veh.lastSync05AtRest === true;
        if (!alreadySyncedAtRest) {
          veh.forceImmediateSync05 = true;
        }
      }
      p.position = this.computeSafeVehicleExitPosition(p, veh, prevSeatIndex);
      p.vx = Math.fround(veh.velocity.x);
      p.vy = Math.fround(veh.velocity.y);
      p.vz = Math.fround(veh.velocity.z);
      p.lastVehicleId = prevVehicleId;
      p.lastVehicleExitTick = this.gameTick;
      p.splatterCooldownVehicleId = prevVehicleId;
      p.splatterCooldownTicks = VEHICLE_SPLATTER_COOLDOWN_TICKS;
      p.vehicleExitGraceVehicleId = prevVehicleId;
      p.vehicleExitGraceTicks = VEHICLE_EXIT_GRACE_TICKS;
    }
    const exitPosition: Vec3 = { x: p.position.x, y: p.position.y, z: p.position.z };
    p.prevPosition = { x: exitPosition.x, y: exitPosition.y, z: exitPosition.z };
    p.prevUpdateId = p.updateId;
    p.vehicleId = null;
    p.seatIndex = -1;
    p.vehicleExitAnimTicks = 0;
    p.vehicleActionCooldownTicks = VEHICLE_ACTION_COOLDOWN_TICKS;
    p.digitalThrottle = { forward: false, back: false, left: false, right: false };
    p.airborne = true;
    return exitPosition;
  }

  /**
   * Immediately ejects a seated player (overturned vehicle, teleport, forced detach)
   * and emits `vehicle_exited` with `immediateExit: true` (`0x09 immediate_exit = 1`).
   */
  forceEjectFromVehicle(p: PlayerWorldState): boolean {
    if (p.vehicleId === null) {
      return false;
    }
    const prevVehicleId = p.vehicleId;
    const prevSeatIndex = p.seatIndex;
    const veh = this.vehicles.get(prevVehicleId);
    const exitPosition = this.completeVehicleExitDetach(p);
    this.pendingEvents.push({
      type: "vehicle_exited",
      playerIndex: p.playerIndex,
      playerObjectIndex: p.objectIndex,
      vehicleId: prevVehicleId,
      vehicleObjectIndex: veh?.objectIndex ?? prevVehicleId,
      seatIndex: prevSeatIndex,
      exitPosition,
      immediateExit: true,
    });
    return true;
  }

  /**
   * Handles action key (`0x0d` `control_flags & 0x0040`, rising edge) for
   * vehicle seat entry/exit and flipping.
   */
  handleVehicleAction(p: PlayerWorldState): boolean {
    if (p.vehicleId !== null) {
      // Ignore duplicate E presses while the 0x1b exit animation is playing
      // or during the post-enter cooldown window.
      if (p.vehicleExitAnimTicks > 0 || p.vehicleActionCooldownTicks > 0) {
        return true;
      }
      const prevVehicleId = p.vehicleId;
      const prevSeatIndex = p.seatIndex;
      const veh = this.vehicles.get(prevVehicleId);
      // Overturned vehicle -> forced immediate ejection (`0x09 immediate_exit = 1`).
      if (veh && veh.up.z < 0.0) {
        return this.forceEjectFromVehicle(p);
      }
      // Voluntary exit (`haloceded.exe:0x0050b0c0` -> `FUN_0051e400` -> `FUN_0051e300(unit, 0)`):
      // keep player attached (`vehicleId`, `seatIndex`) during the `0x1b` exit animation,
      // broadcast `0x09` with `immediateExit: false`, and detach on timer completion.
      p.vehicleExitAnimTicks = VEHICLE_EXIT_ANIM_TICKS;
      this.pendingEvents.push({
        type: "vehicle_exited",
        playerIndex: p.playerIndex,
        playerObjectIndex: p.objectIndex,
        vehicleId: prevVehicleId,
        vehicleObjectIndex: veh?.objectIndex ?? prevVehicleId,
        seatIndex: prevSeatIndex,
        exitPosition: { x: p.position.x, y: p.position.y, z: p.position.z },
        immediateExit: false,
      });
      return true;
    }

    // Check overturned unoccupied vehicle flip first.
    let nearestFlip: VehicleWorldState | null = null;
    let nearestFlipDist = VEHICLE_INTERACT_RADIUS;
    for (const veh of this.vehicles.values()) {
      const unoccupied = veh.occupants.every((occ) => occ === null);
      if (veh.up.z < 0.5 && unoccupied) {
        const dist = Math.hypot(
          veh.position.x - p.position.x,
          veh.position.y - p.position.y,
          veh.position.z - p.position.z,
        );
        if (dist <= nearestFlipDist) {
          nearestFlipDist = dist;
          nearestFlip = veh;
        }
      }
    }
    if (nearestFlip) {
      nearestFlip.flags |= VEHICLE_FLAG_FLIPPING;
      nearestFlip.flipTimer = 0;
      nearestFlip.flipDir = 1;
      nearestFlip.atRest = false;
      nearestFlip.sleepTimer = 0;
      nearestFlip.pendingSleepSync05 = false;
      nearestFlip.forceImmediateSync05 = true;
      this.pendingEvents.push({
        type: "vehicle_flipped",
        playerIndex: p.playerIndex,
        playerObjectIndex: p.objectIndex,
        vehicleId: nearestFlip.id,
        vehicleObjectIndex: nearestFlip.objectIndex,
        flipDir: nearestFlip.flipDir,
      });
      return true;
    }

    // Block immediate re-entry during post-exit cooldown.
    if (p.vehicleActionCooldownTicks > 0) {
      return false;
    }

    // Select the nearest unoccupied enterable seat across all vehicles within interaction range.
    let bestVeh: VehicleWorldState | null = null;
    let bestSeat = -1;
    let bestSeatDist = Infinity;
    for (const veh of this.vehicles.values()) {
      const vehDist = Math.hypot(
        veh.position.x - p.position.x,
        veh.position.y - p.position.y,
        veh.position.z - p.position.z,
      );
      for (let s = 0; s < veh.occupants.length; s++) {
        if (veh.occupants[s] !== null) continue;
        const entryPos = this.getVehicleSeatEntryPosition(veh, s);
        const seatDist = Math.hypot(
          entryPos.x - p.position.x,
          entryPos.y - p.position.y,
          entryPos.z - p.position.z,
        );
        if (seatDist <= VEHICLE_INTERACT_RADIUS || vehDist <= VEHICLE_INTERACT_RADIUS) {
          if (seatDist < bestSeatDist) {
            bestSeatDist = seatDist;
            bestVeh = veh;
            bestSeat = s;
          }
        }
      }
    }
    if (!bestVeh || bestSeat < 0) return false;

    bestVeh.occupants[bestSeat] = p.playerIndex;
    // Do NOT unconditionally clear atRest on driver seat entry (haloceded.exe:0x00522e40):
    // sleep/wake is gated solely by non-zero controls matching vehi.flags & 0x2f
    // (Warthog/Scorpion 0x0cd1/0x08d1 stay asleep at thr=0; Ghost/Banshee 0x29c5/0x1984
    // wake via hoverPower > 0).
    bestVeh.prevPosition = { x: bestVeh.position.x, y: bestVeh.position.y, z: bestVeh.position.z };
    bestVeh.prevVelocity = { x: bestVeh.velocity.x, y: bestVeh.velocity.y, z: bestVeh.velocity.z };
    bestVeh.prevAngularVelocity = {
      x: bestVeh.angularVelocity.x,
      y: bestVeh.angularVelocity.y,
      z: bestVeh.angularVelocity.z,
    };
    bestVeh.prevForward = { x: bestVeh.forward.x, y: bestVeh.forward.y, z: bestVeh.forward.z };
    bestVeh.prevUp = { x: bestVeh.up.x, y: bestVeh.up.y, z: bestVeh.up.z };
    bestVeh.lastSimulatedUpdateId = p.updateId;
    bestVeh.prevSimulatedUpdateId = p.prevUpdateId;
    p.vehicleId = bestVeh.id;
    p.seatIndex = bestSeat;
    p.vehicleActionCooldownTicks = VEHICLE_ACTION_COOLDOWN_TICKS;
    p.position = { x: bestVeh.position.x, y: bestVeh.position.y, z: bestVeh.position.z };
    p.vx = bestVeh.velocity.x;
    p.vy = bestVeh.velocity.y;
    p.vz = bestVeh.velocity.z;
    p.airborne = false;
    this.pendingEvents.push({
      type: "vehicle_entered",
      playerIndex: p.playerIndex,
      playerObjectIndex: p.objectIndex,
      vehicleId: bestVeh.id,
      vehicleObjectIndex: bestVeh.objectIndex,
      seatIndex: bestSeat,
    });
    return true;
  }

  /**
   * Advances all vehicles by one 30 Hz tick (driver input, flipping,
   * mass-point rigid-body solver, vehicle-vs-vehicle collision, occupant sync,
   * falling terminal velocity, and splatters).
   * Vehicles driven in lockstep by `stepPlayer()` (`0x0d` input ticks) are
   * skipped here to prevent server-timer vs. client-input double-stepping.
   */
  stepVehicles(): void {
    for (const p of this.players.values()) {
      if (p.splatterCooldownTicks > 0) {
        p.splatterCooldownTicks -= 1;
        if (p.splatterCooldownTicks === 0) {
          p.splatterCooldownVehicleId = null;
        }
      }
    }
    const all = Array.from(this.vehicles.values());
    // Vehicle-vs-vehicle mass-point sphere separation (`haloceded.exe:0x004f2350` -> `0x004f2a00`)
    this.resolveVehicleToVehicleCollisions(all);

    for (const v of all) {
      const driver = this.getVehicleDriver(v);
      if (driver && v.driverInputDriven) {
        continue;
      }
      if (!driver) {
        v.driverInputDriven = false;
      }
      this.stepVehicle(v);
    }
    this.resolvedVehiclePairs.clear();
  }

  private vehiclePairKey(id1: number, id2: number): number {
    const lo = id1 < id2 ? id1 : id2;
    const hi = id1 < id2 ? id2 : id1;
    return lo * 65536 + hi;
  }

  private clearResolvedVehiclePairsFor(vehicleId: number): void {
    for (const key of this.resolvedVehiclePairs) {
      const lo = Math.floor(key / 65536);
      const hi = key - lo * 65536;
      if (lo === vehicleId || hi === vehicleId) {
        this.resolvedVehiclePairs.delete(key);
      }
    }
  }

  private resolveVehicleCollisionsFor(v1: VehicleWorldState): void {
    for (const v2 of this.vehicles.values()) {
      if (v2 === v1) continue;
      const key = this.vehiclePairKey(v1.id, v2.id);
      if (this.resolvedVehiclePairs.has(key)) continue;
      this.resolvedVehiclePairs.add(key);
      this.resolveVehiclePairCollision(v1, v2);
    }
  }

  private resolveVehicleToVehicleCollisions(vehicles: VehicleWorldState[]): void {
    const n = vehicles.length;
    if (n < 2) return;
    for (let i = 0; i < n; i++) {
      const v1 = vehicles[i];
      if (v1.driverInputDriven && this.getVehicleDriver(v1)) continue;
      for (let j = i + 1; j < n; j++) {
        const v2 = vehicles[j];
        if (v2.driverInputDriven && this.getVehicleDriver(v2)) continue;
        const key = this.vehiclePairKey(v1.id, v2.id);
        if (this.resolvedVehiclePairs.has(key)) continue;
        this.resolvedVehiclePairs.add(key);
        this.resolveVehiclePairCollision(v1, v2);
      }
    }
  }

  private computeVehicleCollisionBroadphaseRadius(def: VehicleDef): number {
    const boundingRadius = computeVehicleBoundingRadius(def);
    const phys = def.physics;
    let maxMassPointExtent = 0;
    if (phys && phys.massPoints.length > 0) {
      const com = phys.centerOfMass ?? { x: 0, y: 0, z: 0 };
      for (const mp of phys.massPoints) {
        const r = mp.radius > 0 ? mp.radius : 0.3;
        const extent =
          Math.hypot(
            mp.position.x - com.x,
            mp.position.y - com.y,
            mp.position.z - com.z,
          ) + r;
        if (extent > maxMassPointExtent) {
          maxMassPointExtent = extent;
        }
      }
    }
    return Math.max(boundingRadius, maxMassPointExtent);
  }

  private resolveVehiclePairCollision(v1: VehicleWorldState, v2: VehicleWorldState): void {
    if (v1.atRest && v2.atRest) return;
    const r1Bound = this.computeVehicleCollisionBroadphaseRadius(v1.def) + 0.5;
    const r2Bound = this.computeVehicleCollisionBroadphaseRadius(v2.def) + 0.5;
    const dxB = v1.position.x - v2.position.x;
    const dyB = v1.position.y - v2.position.y;
    const dzB = v1.position.z - v2.position.z;
    const maxDist = r1Bound + r2Bound;
    if (dxB * dxB + dyB * dyB + dzB * dzB > maxDist * maxDist) return;

    const p1 = v1.def.physics;
    const p2 = v2.def.physics;
    const m1Total = p1 && p1.mass > 0 ? p1.mass : 5000;
    const m2Total = p2 && p2.mass > 0 ? p2.mass : 5000;
    const com1 = p1?.centerOfMass ?? { x: 0, y: 0, z: 0 };
    const com2 = p2?.centerOfMass ?? { x: 0, y: 0, z: 0 };
    const b1 = buildVehicleBasis(v1.forward, v1.up);
    const b2 = buildVehicleBasis(v2.forward, v2.up);

    const mps1 =
      p1 && p1.massPoints.length > 0
        ? p1.massPoints
        : [{ position: com1, radius: Math.max(0.5, r1Bound * 0.5), mass: m1Total }];
    const mps2 =
      p2 && p2.massPoints.length > 0
        ? p2.massPoints
        : [{ position: com2, radius: Math.max(0.5, r2Bound * 0.5), mass: m2Total }];

    // Precompute sqrt(M1 * M2) once from total vehicle masses (`haloceded.exe:0x004f2a29..0x004f2a54`)
    const geomMass = Math.sqrt(m1Total * m2Total);

    let anyHit = false;
    for (const mp1 of mps1) {
      const r1 = mp1.radius > 0 ? mp1.radius : 0.3;
      const l1x = mp1.position.x - com1.x;
      const l1y = mp1.position.y - com1.y;
      const l1z = mp1.position.z - com1.z;
      const r1x = b1.fx * l1x + b1.lx * l1y + b1.ux * l1z;
      const r1y = b1.fy * l1x + b1.ly * l1y + b1.uy * l1z;
      const r1z = b1.fz * l1x + b1.lz * l1y + b1.uz * l1z;
      const w1x = v1.position.x + r1x;
      const w1y = v1.position.y + r1y;
      const w1z = v1.position.z + r1z;

      for (const mp2 of mps2) {
        const r2 = mp2.radius > 0 ? mp2.radius : 0.3;
        const l2x = mp2.position.x - com2.x;
        const l2y = mp2.position.y - com2.y;
        const l2z = mp2.position.z - com2.z;
        const r2x = b2.fx * l2x + b2.lx * l2y + b2.ux * l2z;
        const r2y = b2.fy * l2x + b2.ly * l2y + b2.uy * l2z;
        const r2z = b2.fz * l2x + b2.lz * l2y + b2.uz * l2z;
        const w2x = v2.position.x + r2x;
        const w2y = v2.position.y + r2y;
        const w2z = v2.position.z + r2z;

        const dx = w1x - w2x;
        const dy = w1y - w2y;
        const dz = w1z - w2z;
        const dSq = dx * dx + dy * dy + dz * dz;
        const rSum = r1 + r2;
        if (dSq >= rSum * rSum || dSq < 1e-8) continue;

        const d = Math.sqrt(dSq);
        const penHalf = (rSum - d) * 0.5;
        const nx = dx / d; // dir = normalize(p1 - p2), pushes v1 away from v2
        const ny = dy / d;
        const nz = dz / d;
        // F_mag = 2 * (g / 0.2) * ((r1 + r2 - dist) * 0.5) * sqrt(M1 * M2) (0x004f2a00)
        const fMag = 2.0 * (GRAVITY_PER_TICK_SQ / 0.2) * penHalf * geomMass;
        const fx = nx * fMag;
        const fy = ny * fMag;
        const fz = nz * fMag;

        // Contact point p_contact = p1 + dir * (r1 - penHalf), where dir = (p2 - p1)/d = -n
        const cOff1 = r1 - penHalf;
        const pcx = w1x - nx * cOff1;
        const pcy = w1y - ny * cOff1;
        const pcz = w1z - nz * cOff1;
        const c1x = pcx - v1.position.x;
        const c1y = pcy - v1.position.y;
        const c1z = pcz - v1.position.z;
        const c2x = pcx - v2.position.x;
        const c2y = pcy - v2.position.y;
        const c2z = pcz - v2.position.z;

        v1.extForce.x = Math.fround(v1.extForce.x + fx);
        v1.extForce.y = Math.fround(v1.extForce.y + fy);
        v1.extForce.z = Math.fround(v1.extForce.z + fz);
        v1.extTorque.x = Math.fround(v1.extTorque.x + (c1y * fz - c1z * fy));
        v1.extTorque.y = Math.fround(v1.extTorque.y + (c1z * fx - c1x * fz));
        v1.extTorque.z = Math.fround(v1.extTorque.z + (c1x * fy - c1y * fx));

        v2.extForce.x = Math.fround(v2.extForce.x - fx);
        v2.extForce.y = Math.fround(v2.extForce.y - fy);
        v2.extForce.z = Math.fround(v2.extForce.z - fz);
        v2.extTorque.x = Math.fround(v2.extTorque.x + (c2y * -fz - c2z * -fy));
        v2.extTorque.y = Math.fround(v2.extTorque.y + (c2z * -fx - c2x * -fz));
        v2.extTorque.z = Math.fround(v2.extTorque.z + (c2x * -fy - c2y * -fx));
        anyHit = true;
      }
    }

    if (anyHit) {
      v1.atRest = false;
      v1.sleepTimer = 0;
      v1.pendingSleepSync05 = false;
      v1.forceImmediateSync05 = true;
      v2.atRest = false;
      v2.sleepTimer = 0;
      v2.pendingSleepSync05 = false;
      v2.forceImmediateSync05 = true;
    }
  }

  private stepVehicle(v: VehicleWorldState): void {
      const def = v.def;
      const phys = def.physics;
      const gravityScale = phys?.gravityScale ?? 1.0;
      const airFriction = phys?.airFriction ?? 0.005;
      const groundFriction = phys?.groundFriction ?? 0.2;
      const groundDepth = phys && phys.groundDepth > 0 ? phys.groundDepth : 0.15;
      const groundDampFrac = phys?.groundDampFrac ?? 0.05;
      const groundNormalK0 = phys?.groundNormalK0 ?? 0.5;
      const groundNormalK1 = phys?.groundNormalK1 ?? 0.70710677;

      const driver = this.getVehicleDriver(v) ?? undefined;
      const driverId = driver ? driver.playerIndex : null;
      const hasActiveDriver = !!(driver && !driver.dead && driver.vehicleExitAnimTicks === 0);
      const flipping = (v.flags & VEHICLE_FLAG_FLIPPING) !== 0;

      // Track the latest simulated driver update_id for 0x24 post_step(U) emission (`0x00470d80`)
      if (driver) {
        v.prevSimulatedUpdateId = v.lastSimulatedUpdateId;
        v.lastSimulatedUpdateId = driver.updateId;
      }

      // Ramp hoverPower (`veh+0x338`) using `unit+0x2cc` `powered_seats[0]` (`0x005152f8..0x005153a5`):
      // +1 / (powerup_s * 30) when occupied/alive, -1 / (powerdown_s * 30) when unoccupied.
      // Blood Gulch defaults: Ghost/Banshee 2.0s up (+1/60), 1.0s down (-1/30);
      // Warthog/Scorpion 1.0s up (+1/30), 0.1s down (-1/3).
      const isHoverVehicle =
        def.type === VEHICLE_TYPE_GHOST || def.type === VEHICLE_TYPE_BANSHEE;
      const powerupTime =
        def.driverPowerupTime !== undefined && def.driverPowerupTime > 0
          ? def.driverPowerupTime
          : isHoverVehicle
            ? 2.0
            : 1.0;
      const powerdownTime =
        def.driverPowerdownTime !== undefined && def.driverPowerdownTime > 0
          ? def.driverPowerdownTime
          : isHoverVehicle
            ? 1.0
            : 0.1;
      const powerupStep = Math.fround(1.0 / (powerupTime * 30.0));
      const powerdownStep = Math.fround(1.0 / (powerdownTime * 30.0));
      const seat0Powered = !!(driver && !driver.dead);
      if (seat0Powered) {
        v.hoverPower = Math.fround(Math.min(1.0, v.hoverPower + powerupStep));
      } else {
        v.hoverPower = Math.fround(Math.max(0.0, v.hoverPower - powerdownStep));
      }

      // Driver input routing & control smoothing (haloceded.exe:0x00522e40 / 0x004f4da0 / 0x004f4c30)
      let desiredThrottle = 0;
      let desiredSlide = 0;
      let desiredSteer = 0;
      let handbrake = false;
      let yawErr = 0;
      if (hasActiveDriver && driver) {
        const fwdAxis = (driver.digitalThrottle.forward ? 1 : 0) - (driver.digitalThrottle.back ? 1 : 0);
        const leftAxis = (driver.digitalThrottle.left ? 1 : 0) - (driver.digitalThrottle.right ? 1 : 0);
        // Unit-circle raw throttle: ±1.0 cardinal, ±0.70710677 diagonal (`obj+0x278/+0x27c`)
        if (fwdAxis !== 0 && leftAxis !== 0) {
          const invSqrt2 = Math.fround(Math.SQRT1_2);
          desiredThrottle = Math.fround(fwdAxis * invSqrt2);
          desiredSlide = Math.fround(leftAxis * invSqrt2);
        } else {
          desiredThrottle = fwdAxis;
          desiredSlide = leftAxis;
        }
        desiredSteer = leftAxis;
        handbrake =
          (driver.controlFlags & CONTROL_FLAG_JUMP) !== 0 ||
          ((def.flags & 0x10) !== 0 &&
            ((desiredThrottle > 0 && v.throttle < 0) || (desiredThrottle < 0 && v.throttle > 0)));
        const cosP = Math.cos(driver.pitch);
        const aimX = Math.cos(driver.yaw) * cosP;
        const aimY = Math.sin(driver.yaw) * cosP;
        const aimZ = Math.sin(driver.pitch);
        const leftX = v.up.y * v.forward.z - v.up.z * v.forward.y;
        const leftY = v.up.z * v.forward.x - v.up.x * v.forward.z;
        const leftZ = v.up.x * v.forward.y - v.up.y * v.forward.x;
        yawErr = Math.atan2(
          leftX * aimX + leftY * aimY + leftZ * aimZ,
          v.forward.x * aimX + v.forward.y * aimY + v.forward.z * aimZ,
        );
      }

      const accel = def.speedAcceleration > 0 ? def.speedAcceleration : 0.005;
      const decel = def.speedDeceleration > 0 ? def.speedDeceleration : accel;
      const maxFwd = def.maxForwardSpeed > 0 ? def.maxForwardSpeed : 0.2;
      const maxRev = def.maxReverseSpeed >= 0 ? def.maxReverseSpeed : 0.1;

      // Throttle (`obj+0x4d4`) & Slide (`obj+0x4d8`) via `0x004f4da0` -> `0x004f4cb0`:
      // Pass raw unscaled unit-circle `desiredThrottle` (NOT `desiredThrottle * maxFwd`) so
      // diagonal W+A/W+D (±0.70710677) saturates at 100% maxFwd / -maxRev, with split-tick zero-crossing.
      if (handbrake) {
        v.throttle = smoothVehicleControl004f4da0(v.throttle, maxFwd, maxRev, accel, decel, 0.0, 1.0);
      } else {
        v.throttle = smoothVehicleControl004f4da0(
          v.throttle,
          maxFwd,
          maxRev,
          accel,
          decel,
          desiredThrottle,
          1.0,
        );
        const maxLeftSlide = def.maxLeftSlide ?? 0;
        const maxRightSlide = def.maxRightSlide ?? 0;
        const slideAcc = def.slideAcceleration ?? 0;
        const slideDec = def.slideDeceleration ?? 0;
        if (maxLeftSlide > 0 || maxRightSlide > 0) {
          v.slide = smoothVehicleControl004f4da0(
            v.slide,
            maxLeftSlide,
            maxRightSlide,
            slideAcc,
            slideDec,
            desiredSlide,
            1.0,
          );
        } else {
          v.slide = 0;
        }
      }

      // Steering ramp (`vehi+0x308/+0x30c/+0x314`)
      if (def.type === VEHICLE_TYPE_TANK) {
        // Scorpion (`type == 0`): force target_steer = 0.0, scale = 1.0 when smoothed_throttle == 0.0;
        // otherwise clamp(yaw_err * 2/pi, -1, 1) * max_fwd with scale = 2.0 via `0x004f4da0`.
        const tankSteerTarget =
          v.throttle === 0
            ? 0.0
            : Math.fround(Math.max(-1.0, Math.min(1.0, yawErr * (2.0 / Math.PI))) * maxFwd);
        const tankSteerScale = v.throttle === 0 ? 1.0 : 2.0;
        v.steer = smoothVehicleControl004f4da0(
          v.steer,
          maxFwd,
          maxRev,
          accel,
          decel,
          tankSteerTarget,
          tankSteerScale,
        );
      } else {
        const maxLeftRad = def.maxLeftTurn * (Math.PI / 180);
        const maxRightRad = def.maxRightTurn * (Math.PI / 180);
        const steerMin = Math.min(maxLeftRad, maxRightRad);
        const steerMax = Math.max(maxLeftRad, maxRightRad);
        const rawSteerTarget =
          Math.abs(yawErr) > 1e-4
            ? v.throttle < 0
              ? -yawErr
              : yawErr
            : desiredSteer * steerMax;
        const clampedSteerTarget = Math.max(steerMin, Math.min(steerMax, rawSteerTarget));
        const turnRateDegPerSec = def.turnRate > 0 ? def.turnRate : 0;
        const turnStepRad = Math.fround(turnRateDegPerSec * (Math.PI / 180) * TICK_DT);
        if (turnStepRad > 0) {
          if (v.steer < clampedSteerTarget) {
            v.steer = Math.fround(Math.min(clampedSteerTarget, v.steer + turnStepRad));
          } else if (v.steer > clampedSteerTarget) {
            v.steer = Math.fround(Math.max(clampedSteerTarget, v.steer - turnStepRad));
          }
        }
      }

      // Sleep-wake gate (`haloceded.exe:0x00522e40` / `haloce.exe:0x005745f0`):
      // Only clear atRest (wake) on active flip, external collision force, or non-zero
      // controls matching `vehi.flags & 0x2f` (&0x01 throttle, &0x02 steer, &0x04 hoverPower,
      // &0x08 gunnerPower, &0x20 slide).
      const hasExtForce =
        Math.abs(v.extForce.x) > 1e-6 ||
        Math.abs(v.extForce.y) > 1e-6 ||
        Math.abs(v.extForce.z) > 1e-6 ||
        Math.abs(v.extTorque.x) > 1e-6 ||
        Math.abs(v.extTorque.y) > 1e-6 ||
        Math.abs(v.extTorque.z) > 1e-6;
      const wakeMask = def.flags & 0x2f;
      const hasDriverControlWake =
        ((wakeMask & 0x01) !== 0 && Math.abs(v.throttle) > 1e-6) ||
        ((wakeMask & 0x02) !== 0 && Math.abs(v.steer) > 1e-6) ||
        ((wakeMask & 0x04) !== 0 && Math.abs(v.hoverPower) > 1e-6) ||
        ((wakeMask & 0x08) !== 0 && Math.abs(v.gunnerPower ?? 0) > 1e-6) ||
        ((wakeMask & 0x20) !== 0 && Math.abs(v.slide) > 1e-6);

      if (flipping || hasDriverControlWake || hasExtForce) {
        v.atRest = false;
        v.sleepTimer = 0;
        v.pendingSleepSync05 = false;
      }

      // Advance unoccupied vehicle weapon reload/cooldown timers (e.g. Banshee Fuel Rod
      // reloading after the driver exits); occupied gunner seats step in stepSeatedVehicleCombat.
      if (!hasActiveDriver && v.weapons.length > 0) {
        const hasPendingWeaponTimer = v.weapons.some(
          (vw) =>
            vw.reloadTimer > 0 ||
            (vw.magState ?? 0) > 0 ||
            (vw.chamberTimer ?? 0) > 0 ||
            (!vw.def.isBattery && vw.def.magSize > 0 && vw.roundsLoaded <= 0 && vw.roundsReserve > 0) ||
            vw.fireCooldown > 0 ||
            (vw.secondaryFireCooldown ?? 0) > 0 ||
            vw.heat > 0,
        );
        if (hasPendingWeaponTimer) {
          this.stepVehicleWeaponTimers(v, -1);
        }
      }

      const prevVehPos: Vec3 = { x: v.position.x, y: v.position.y, z: v.position.z };
      const prevVx = v.velocity.x;
      const prevVy = v.velocity.y;
      const prevVz = v.velocity.z;
      let hadGroundContact = false;

      // Sleeping vehicle path (`haloceded.exe:0x005266d0`): skip rigid-body solver and run 15-tick 0.835x settle decay
      if (v.atRest) {
        if (v.sleepTimer > 0) {
          v.sleepTimer -= 1;
          v.velocity.x = Math.fround(v.velocity.x * VEHICLE_SLEEP_DECAY);
          v.velocity.y = Math.fround(v.velocity.y * VEHICLE_SLEEP_DECAY);
          v.velocity.z = Math.fround(v.velocity.z * VEHICLE_SLEEP_DECAY);
          v.angularVelocity.x = Math.fround(v.angularVelocity.x * VEHICLE_SLEEP_DECAY);
          v.angularVelocity.y = Math.fround(v.angularVelocity.y * VEHICLE_SLEEP_DECAY);
          v.angularVelocity.z = Math.fround(v.angularVelocity.z * VEHICLE_SLEEP_DECAY);
          v.position.x = Math.fround(v.position.x + v.velocity.x);
          v.position.y = Math.fround(v.position.y + v.velocity.y);
          v.position.z = Math.fround(v.position.z + v.velocity.z);
          const rot = rodriguesRotateOrientation(v.forward, v.up, v.angularVelocity);
          v.forward = rot.forward;
          v.up = rot.up;
          if (v.sleepTimer === 0) {
            v.velocity = { x: 0, y: 0, z: 0 };
            v.angularVelocity = { x: 0, y: 0, z: 0 };
            // Emit one final atRest=true 0x05 with the exact post-decay settled
            // (pos, forward, up) and zeroed vel/angVel so client & server agree
            // on parked vehicle positions before any collision occurs.
            v.pendingSleepSync05 = true;
          }
        }
      } else {

      const useMassPointSolver = !!(phys && phys.massPoints && phys.massPoints.length >= 3);

      // Flipping sequence (`FUN_00522e40`)
      if ((v.flags & VEHICLE_FLAG_FLIPPING) !== 0) {
        const dirSign = v.flipDir === 2 || v.flipDir === 4 ? 0.3 : -0.3;
        const rawRate = v.up.z * -2.0;
        const clampedRate = Math.max(def.flipMin, Math.min(def.flipMax, rawRate));
        const rate = Math.fround(clampedRate * dirSign);
        const ax = v.forward.x;
        const ay = v.forward.y;
        const az = v.forward.z;
        v.angularVelocity = {
          x: Math.fround(ax * rate),
          y: Math.fround(ay * rate),
          z: Math.fround(az * rate),
        };
        // In the fallback kinematic solver (no Rodrigues mass-point rotation), integrate `up` directly.
        // When `useMassPointSolver` is active, `0x004f3120` Rodrigues-rotates `(forward, up)` by `angularVelocity`.
        if (!useMassPointSolver) {
          const dux = v.angularVelocity.y * v.up.z - v.angularVelocity.z * v.up.y;
          const duy = v.angularVelocity.z * v.up.x - v.angularVelocity.x * v.up.z;
          const duz = v.angularVelocity.x * v.up.y - v.angularVelocity.y * v.up.x;
          let nextUpX = Math.fround(v.up.x + dux);
          let nextUpY = Math.fround(v.up.y + duy);
          let nextUpZ = Math.fround(v.up.z + duz);
          if (nextUpZ <= v.up.z + 0.01) {
            nextUpZ = Math.min(1.0, Math.fround(v.up.z + Math.max(0.08, Math.abs(rate))));
            const rem = Math.sqrt(Math.max(0, 1 - nextUpZ * nextUpZ));
            const hLen = Math.hypot(nextUpX, nextUpY);
            nextUpX = hLen > 1e-4 ? Math.fround((nextUpX / hLen) * rem) : 0;
            nextUpY = hLen > 1e-4 ? Math.fround((nextUpY / hLen) * rem) : 0;
          }
          const upLen = Math.hypot(nextUpX, nextUpY, nextUpZ) || 1;
          v.up = {
            x: Math.fround(nextUpX / upLen),
            y: Math.fround(nextUpY / upLen),
            z: Math.fround(nextUpZ / upLen),
          };
        }
        if (def.type === VEHICLE_TYPE_TANK) {
          const dot = v.velocity.x * v.forward.x + v.velocity.y * v.forward.y + v.velocity.z * v.forward.z;
          v.velocity = {
            x: Math.fround(v.forward.x * dot),
            y: Math.fround(v.forward.y * dot),
            z: Math.fround(v.forward.z * dot),
          };
        } else if (def.type === VEHICLE_TYPE_BANSHEE) {
          v.velocity.z = Math.max(v.velocity.z, -0.01);
        }
        v.flipTimer += 1;
        if (v.up.z >= VEHICLE_FLIP_UPRIGHT_Z || v.flipTimer >= VEHICLE_FLIP_MAX_TICKS) {
          v.flags &= ~VEHICLE_FLAG_FLIPPING;
          v.flipDir = 0;
          v.flipTimer = 0;
          v.angularVelocity = { x: 0, y: 0, z: 0 };
        }
      }

      if (useMassPointSolver && phys) {
        // =====================================================================
        // Full 30 Hz Mass-Point Rigid-Body Solver
        // (`haloceded.exe:0x004f0df0` -> `0x004f1180` -> `0x004f1600` -> `0x004f3120`)
        // =====================================================================
        const physMass = phys.mass > 0 ? phys.mass : 1000;
        const com = phys.centerOfMass ?? { x: 0, y: 0, z: 0 };
        const basis = buildVehicleBasis(v.forward, v.up);
        const { fx, fy, fz, lx, ly, lz, ux, uy, uz } = basis;

        // Per-PMP drive speed, Z-rotation steering angle, and antigrav power
        const pmpCount = phys.poweredMassPoints.length;
        const pmpDriveSpeed = new Float64Array(pmpCount);
        const pmpSteerYaw = new Float64Array(pmpCount);
        const pmpAgPower = new Float64Array(pmpCount);

        if (def.type === VEHICLE_TYPE_TANK) {
          if (pmpCount >= 1) pmpDriveSpeed[0] = v.throttle - v.steer;
          if (pmpCount >= 2) pmpDriveSpeed[1] = v.throttle + v.steer;
        } else if (def.type === VEHICLE_TYPE_JEEP) {
          // `0x00524c20`: q = (0, 0, ±sin(steer/2), cos(steer/2)) -> full ±steer 4-wheel counter-steering
          if (pmpCount >= 1) {
            pmpDriveSpeed[0] = v.throttle;
            pmpSteerYaw[0] = v.steer;
          }
          if (pmpCount >= 2) {
            pmpDriveSpeed[1] = v.throttle;
            pmpSteerYaw[1] = -v.steer;
          }
        } else if (def.type === VEHICLE_TYPE_GHOST || def.type === VEHICLE_TYPE_BANSHEE) {
          for (let i = 0; i < pmpCount; i++) {
            pmpAgPower[i] = v.hoverPower;
          }
        }

        // Inertia diagonal (for external torque scaling) and inverse inertia tensor
        const ixx = phys.inertia && phys.inertia.x > 1e-3 ? phys.inertia.x : physMass * 0.25;
        const iyy = phys.inertia && phys.inertia.y > 1e-3 ? phys.inertia.y : physMass * 0.35;
        const izz = phys.inertia && phys.inertia.z > 1e-3 ? phys.inertia.z : physMass * 0.4;

        // Total force & torque accumulators (initialized with gravity)
        let totalFx = 0;
        let totalFy = 0;
        let totalFz = -GRAVITY_PER_TICK_SQ * gravityScale * physMass;
        let totalTx = 0;
        let totalTy = 0;
        let totalTz = 0;

        // Vehicle-type external thrust & torque (`alien_scout` 0x00525420 / `alien_fighter` 0x00525e30)
        if (def.type === VEHICLE_TYPE_GHOST && hasActiveDriver && driver && v.up.z > -0.2 && v.hoverPower > 0.01) {
          const vMax = maxFwd * (handbrake ? 0.8 : 1.0);
          const desVx = fx * (vMax * desiredThrottle) + lx * (vMax * desiredSlide);
          const desVy = fy * (vMax * desiredThrottle) + ly * (vMax * desiredSlide);
          let dvx = desVx - v.velocity.x;
          let dvy = desVy - v.velocity.y;
          const dvLen = Math.hypot(dvx, dvy);
          if (dvLen > accel && dvLen > 1e-6) {
            const s = accel / dvLen;
            dvx *= s;
            dvy *= s;
          }
          totalFx += dvx * physMass * v.hoverPower;
          totalFy += dvy * physMass * v.hoverPower;

          // Yaw tracking torque
          const absYawErr = Math.abs(yawErr);
          let wDes = absYawErr > 1e-6 ? Math.sign(yawErr) * Math.sqrt(absYawErr * 0.0069813174) : 0;
          if (Math.abs(wDes) > 1e-6 && Math.abs(yawErr / wDes) < 2) {
            wDes = 0.5 * yawErr;
          }
          const dw = Math.max(-0.0034906587, Math.min(0.0034906587, wDes - v.angularVelocity.z));
          totalTz += dw * izz * v.hoverPower;

          // Upright pitch/roll leveling torque when hovering
          const levelX = uy; // cross(up, (0,0,1)).x
          const levelY = -ux; // cross(up, (0,0,1)).y
          totalTx += (levelX * 0.04 - v.angularVelocity.x * 0.25) * ixx * v.hoverPower;
          totalTy += (levelY * 0.04 - v.angularVelocity.y * 0.25) * iyy * v.hoverPower;
        } else if (def.type === VEHICLE_TYPE_BANSHEE && hasActiveDriver && driver && v.hoverPower > 0.01) {
          const avgI = ((ixx + iyy + izz) / 3) * v.hoverPower;
          const cosP = Math.cos(driver.pitch);
          const sinP = Math.sin(driver.pitch);
          const cy = Math.cos(driver.yaw);
          const sy = Math.sin(driver.yaw);
          const aimFx = cosP * cy;
          const aimFy = cosP * sy;
          const aimFz = sinP;
          // Torque to align forward -> aimForward
          const alignTx = fy * aimFz - fz * aimFy;
          const alignTy = fz * aimFx - fx * aimFz;
          const alignTz = fx * aimFy - fy * aimFx;
          const alignGain = def.turnRate > 0 ? Math.min(0.5, def.turnRate) : 0.13;
          totalTx += (alignTx * alignGain - v.angularVelocity.x * 0.35) * avgI;
          totalTy += (alignTy * alignGain - v.angularVelocity.y * 0.35) * avgI;
          totalTz += (alignTz * alignGain - v.angularVelocity.z * 0.35) * avgI;

          // Forward thrust & aerodynamic lift (`0x00525e30` -> `0x005249e0`)
          if (Math.abs(v.throttle) > 1e-4) {
            const vFwd = v.velocity.x * fx + v.velocity.y * fy + v.velocity.z * fz;
            const thrustDelta = v.throttle - vFwd;
            totalFx += fx * thrustDelta * physMass;
            totalFy += fy * thrustDelta * physMass;
            totalFz += fz * thrustDelta * physMass;
            const liftForce = GRAVITY_PER_TICK_SQ * gravityScale * physMass;
            totalFx += ux * liftForce;
            totalFy += uy * liftForce;
            totalFz += uz * liftForce;
          }
        }

        // Per-mass-point force & torque accumulation (`0x004f1600`)
        let allMpSlow = true;
        let groundContactCount = 0;
        let dynamicOrBreakableCount = 0;
        let agHitCount = 0;
        const mpCount = phys.massPoints.length;

        for (let i = 0; i < mpCount; i++) {
          const mp = phys.massPoints[i];
          const mpMass = mp.mass && mp.mass > 0 ? mp.mass : physMass / mpCount;
          const mpRadius = mp.radius > 0 ? mp.radius : 0.25;
          const pmpIdx = mp.poweredMassPointIndex;
          const pmp =
            pmpIdx >= 0 && pmpIdx < pmpCount ? phys.poweredMassPoints[pmpIdx] : undefined;

          // COM-shifted lever arm r = R * (mp.position - phys.centerOfMass)
          const lmx = mp.position.x - com.x;
          const lmy = mp.position.y - com.y;
          const lmz = mp.position.z - com.z;
          const rx = fx * lmx + lx * lmy + ux * lmz;
          const ry = fy * lmx + ly * lmy + uy * lmz;
          const rz = fz * lmx + lz * lmy + uz * lmz;
          const px = v.position.x + rx;
          const py = v.position.y + ry;
          const pz = v.position.z + rz;

          // Mass-point velocity v_mp = vel + cross(angVel, r)
          const vmx = v.velocity.x + (v.angularVelocity.y * rz - v.angularVelocity.z * ry);
          const vmy = v.velocity.y + (v.angularVelocity.z * rx - v.angularVelocity.x * rz);
          const vmz = v.velocity.z + (v.angularVelocity.x * ry - v.angularVelocity.y * rx);
          if (vmx * vmx + vmy * vmy + vmz * vmz >= VEHICLE_SLEEP_VEL_SQ) {
            allMpSlow = false;
          }

          // Mass-point world axes: R_eff = R * R_pmp_quat, then transform mp.forward & mp.up
          let effFx = fx;
          let effFy = fy;
          let effFz = fz;
          let effLx = lx;
          let effLy = ly;
          let effLz = lz;
          if (pmp && Math.abs(pmpSteerYaw[pmpIdx]) > 1e-6) {
            const cs = Math.cos(pmpSteerYaw[pmpIdx]);
            const sn = Math.sin(pmpSteerYaw[pmpIdx]);
            effFx = fx * cs + lx * sn;
            effFy = fy * cs + ly * sn;
            effFz = fz * cs + lz * sn;
            effLx = -fx * sn + lx * cs;
            effLy = -fy * sn + ly * cs;
            effLz = -fz * sn + lz * cs;
          }
          const lFwdX = mp.forward?.x ?? 1.0;
          const lFwdY = mp.forward?.y ?? 0.0;
          const lFwdZ = mp.forward?.z ?? 0.0;
          const lUpX = mp.up?.x ?? 0.0;
          const lUpY = mp.up?.y ?? 0.0;
          const lUpZ = mp.up?.z ?? 1.0;
          let mpFx = effFx * lFwdX + effLx * lFwdY + ux * lFwdZ;
          let mpFy = effFy * lFwdX + effLy * lFwdY + uy * lFwdZ;
          let mpFz = effFz * lFwdX + effLz * lFwdY + uz * lFwdZ;
          const mpFLen = Math.hypot(mpFx, mpFy, mpFz);
          if (mpFLen > 1e-6) {
            mpFx /= mpFLen;
            mpFy /= mpFLen;
            mpFz /= mpFLen;
          } else {
            mpFx = effFx;
            mpFy = effFy;
            mpFz = effFz;
          }
          let mpUx = effFx * lUpX + effLx * lUpY + ux * lUpZ;
          let mpUy = effFy * lUpX + effLy * lUpY + uy * lUpZ;
          let mpUz = effFz * lUpX + effLz * lUpY + uz * lUpZ;
          const mpULen = Math.hypot(mpUx, mpUy, mpUz);
          if (mpULen > 1e-6) {
            mpUx /= mpULen;
            mpUy /= mpULen;
            mpUz /= mpULen;
          } else {
            mpUx = ux;
            mpUy = uy;
            mpUz = uz;
          }
          // mp_fwd x mp_up (type 2 lateral axis in 0x004f1540)
          let mpLx = mpFy * mpUz - mpFz * mpUy;
          let mpLy = mpFz * mpUx - mpFx * mpUz;
          let mpLz = mpFx * mpUy - mpFy * mpUx;
          const mpLLen = Math.hypot(mpLx, mpLy, mpLz);
          if (mpLLen > 1e-6) {
            mpLx /= mpLLen;
            mpLy /= mpLLen;
            mpLz /= mpLLen;
          } else {
            mpLx = effLx;
            mpLy = effLy;
            mpLz = effLz;
          }

          const fType = mp.frictionType ?? 0;
          const fPar = mp.frictionParallelScale ?? 1.0;
          const fPerp = mp.frictionPerpendicularScale ?? 1.0;

          let mFx = 0;
          let mFy = 0;
          let mFz = 0;

          // 1) Static 3D sphere contact (`haloceded.exe:0x004f1400` -> `0x004edba0`)
          let contactPen = 0;
          let contactNx = 0;
          let contactNy = 0;
          let contactNz = 1;
          let contactFlags = 0;
          if (this.floorSampler) {
            if (typeof this.floorSampler.queryMassPointSphereContact === "function") {
              // Fallback safety plane at z = -256 (`0x004f140a..0x004f1473`)
              contactPen = mpRadius - (pz + 256.0);
              const hit = this.floorSampler.queryMassPointSphereContact(
                { x: px, y: py, z: pz },
                mpRadius,
              );
              if (hit && hit.penetration > contactPen) {
                contactPen = hit.penetration;
                contactNx = hit.nx;
                contactNy = hit.ny;
                contactNz = hit.nz;
                contactFlags = hit.surfaceFlags;
              }
            } else {
              // Fallback for synthetic mock floorSampler objects in tests
              const fs = this.floorSampler.sampleFloor(px, py, pz + mpRadius + 0.5, 1.0);
              if (fs) {
                const distToPlane = (pz - fs.z) * fs.nz;
                const rawPen = mpRadius - distToPlane;
                if (rawPen > 0 && pz - mpRadius <= fs.z + 0.5) {
                  contactPen = rawPen;
                  contactNx = fs.nx;
                  contactNy = fs.ny;
                  contactNz = fs.nz;
                  contactFlags = fs.surfaceFlags ?? 0;
                }
              }
            }
          } else {
            // Flat z = 0 ground plane in synthetic unit tests without a BSP
            contactPen = mpRadius - pz;
          }

          if (contactPen > 0) {
            hadGroundContact = true;
            groundContactCount += 1;
            if ((contactFlags & SURFACE_FLAG_BREAKABLE) !== 0) {
              dynamicOrBreakableCount += 1;
            }
            const vn = vmx * contactNx + vmy * contactNy + vmz * contactNz;
            // Bidirectional normal spring-damper (`0x004f1600`, uses total `phys.mass`, unclamped)
            const fnMag =
              ((contactPen / groundDepth) * GRAVITY_PER_TICK_SQ - vn * groundDampFrac) * physMass;
            mFx += contactNx * fnMag;
            mFy += contactNy * fnMag;
            mFz += contactNz * fnMag;

            // Tangential ground slip friction & powered drive (`0x004f1adc..0x004f1c55`, uses `mp.mass`)
            const cFric = -(groundFriction * mpMass);
            const vtX = vmx - contactNx * vn;
            const vtY = vmy - contactNy * vn;
            const vtZ = vmz - contactNz * vn;
            let fTanX = cFric * vtX;
            let fTanY = cFric * vtY;
            let fTanZ = cFric * vtZ;

            if (pmp && (pmp.flags & 1) !== 0 && pmpDriveSpeed[pmpIdx] !== 0) {
              const nCurve = evalNormalCurve(contactNz, groundNormalK0, groundNormalK1);
              const upDot = Math.max(
                0,
                Math.min(1, contactNx * mpUx + contactNy * mpUy + contactNz * mpUz),
              );
              const gate = nCurve * nCurve * upDot * upDot;
              const fwdDotN = mpFx * contactNx + mpFy * contactNy + mpFz * contactNz;
              const fDriveScale = groundFriction * mpMass * gate * pmpDriveSpeed[pmpIdx];
              fTanX += fDriveScale * (mpFx - contactNx * fwdDotN);
              fTanY += fDriveScale * (mpFy - contactNy * fwdDotN);
              fTanZ += fDriveScale * (mpFz - contactNz * fwdDotN);
            }

            const fric = applyAnisotropicFriction(
              fTanX,
              fTanY,
              fTanZ,
              mpFx, mpFy, mpFz,
              mpLx, mpLy, mpLz,
              mpUx, mpUy, mpUz,
              fType,
              fPar,
              fPerp,
            );
            mFx += fric.x;
            mFy += fric.y;
            mFz += fric.z;
          }

          // 2) Air friction (`0x004f1540`)
          const afScale = -(mpMass * airFriction);
          const airFric = applyAnisotropicFriction(
            vmx * afScale,
            vmy * afScale,
            vmz * afScale,
            mpFx, mpFy, mpFz,
            mpLx, mpLy, mpLz,
            mpUx, mpUy, mpUz,
            fType,
            fPar,
            fPerp,
          );
          mFx += airFric.x;
          mFy += airFric.y;
          mFz += airFric.z;

          // 3) Quadratic antigravity raycast (`pmp.flags & 0x40`, Ghost/Banshee)
          if (pmp && (pmp.flags & 0x40) !== 0 && pmpAgPower[pmpIdx] > 0 && pmp.antigravHeight > 0) {
            const rayLen = pmp.antigravHeight + mpRadius;
            let hitT = -1;
            let hitNx = 0;
            let hitNy = 0;
            let hitNz = 1;
            if (this.floorSampler) {
              if (typeof this.floorSampler.raycastWorld === "function") {
                const hit = this.floorSampler.raycastWorld(
                  { x: px, y: py, z: pz },
                  { x: px, y: py, z: pz - rayLen },
                );
                if (hit && hit.t >= 0 && hit.t <= 1) {
                  hitT = hit.t;
                  hitNx = hit.nx;
                  hitNy = hit.ny;
                  hitNz = hit.nz;
                }
              }
              if (hitT < 0) {
                const fs = this.floorSampler.sampleFloor(px, py, pz + 0.5, rayLen + 0.5);
                if (fs) {
                  const dzHit = pz - fs.z;
                  if (dzHit >= 0 && dzHit <= rayLen) {
                    hitT = dzHit / rayLen;
                    hitNx = fs.nx;
                    hitNy = fs.ny;
                    hitNz = fs.nz;
                  }
                }
              }
            } else {
              // Flat z = 0 ground plane
              if (pz >= 0 && pz <= rayLen) {
                hitT = pz / rayLen;
                hitNx = 0;
                hitNy = 0;
                hitNz = 1;
              }
            }

            if (hitT >= 0 && hitT <= 1) {
              agHitCount += 1;
              const h = rayLen * hitT - mpRadius;
              const c = h <= 0 ? 1.0 : Math.max(0, Math.min(1, 1.0 - h / pmp.antigravHeight));
              const agCurve = evalNormalCurve(mpUz, pmp.antigravNormalK0, pmp.antigravNormalK1);
              const vnAg = vmx * hitNx + vmy * hitNy + vmz * hitNz;
              const fAg =
                (c * c * GRAVITY_PER_TICK_SQ - vnAg * pmp.antigravDampFrac) *
                pmpAgPower[pmpIdx] *
                pmp.antigravStrength *
                physMass *
                agCurve;
              mFx += hitNx * fAg;
              mFy += hitNy * fAg;
              mFz += hitNz * fAg;
            }
          }

          totalFx += mFx;
          totalFy += mFy;
          totalFz += mFz;
          totalTx += ry * mFz - rz * mFy;
          totalTy += rz * mFx - rx * mFz;
          totalTz += rx * mFy - ry * mFx;
        }

        // Update Ghost hover_frac (obj+0x4ec)
        if (def.type === VEHICLE_TYPE_GHOST) {
          const targetFrac = (agHitCount > 0 ? 1.0 : 0.0) * Math.max(v.up.z, 0.4);
          if (v.hoverFrac < targetFrac) {
            v.hoverFrac = Math.fround(Math.min(targetFrac, v.hoverFrac + 0.1));
          } else if (v.hoverFrac > targetFrac) {
            v.hoverFrac = Math.fround(Math.max(targetFrac, v.hoverFrac - 0.1));
          }
        }

        // Add and clear vehicle-vs-vehicle external force/torque accumulators (obj+0x508..0x51c)
        totalFx += v.extForce.x;
        totalFy += v.extForce.y;
        totalFz += v.extForce.z;
        totalTx += v.extTorque.x;
        totalTy += v.extTorque.y;
        totalTz += v.extTorque.z;
        v.extForce = { x: 0, y: 0, z: 0 };
        v.extTorque = { x: 0, y: 0, z: 0 };

        // Linear & angular integration (`0x004f3120`)
        const linAx = totalFx / physMass;
        const linAy = totalFy / physMass;
        const linAz = totalFz / physMass;
        v.velocity.x = Math.fround(v.velocity.x + linAx);
        v.velocity.y = Math.fround(v.velocity.y + linAy);
        v.velocity.z = Math.fround(v.velocity.z + linAz);

        // World inverse inertia: alpha = R * I_local^-1 * R^T * torque
        const tLocX = fx * totalTx + fy * totalTy + fz * totalTz;
        const tLocY = lx * totalTx + ly * totalTy + lz * totalTz;
        const tLocZ = ux * totalTx + uy * totalTy + uz * totalTz;
        let aLocX: number;
        let aLocY: number;
        let aLocZ: number;
        const im = phys.inertialMatrixAndInverse;
        if (im && im.length >= 18) {
          aLocX = im[9] * tLocX + im[10] * tLocY + im[11] * tLocZ;
          aLocY = im[12] * tLocX + im[13] * tLocY + im[14] * tLocZ;
          aLocZ = im[15] * tLocX + im[16] * tLocY + im[17] * tLocZ;
        } else {
          aLocX = tLocX / ixx;
          aLocY = tLocY / iyy;
          aLocZ = tLocZ / izz;
        }
        const angAx = fx * aLocX + lx * aLocY + ux * aLocZ;
        const angAy = fy * aLocX + ly * aLocY + uy * aLocZ;
        const angAz = fz * aLocX + lz * aLocY + uz * aLocZ;

        if (!flipping) {
          v.angularVelocity.x = Math.fround(v.angularVelocity.x + angAx);
          v.angularVelocity.y = Math.fround(v.angularVelocity.y + angAy);
          v.angularVelocity.z = Math.fround(v.angularVelocity.z + angAz);
        }

        // Banshee altitude soft-clamp (`haloceded.exe:0x00522e40`, type == 5)
        if (def.type === VEHICLE_TYPE_BANSHEE && hasActiveDriver) {
          const vehFloor = this.floorSampler?.vehicleFloor ?? null;
          const vehCeiling = this.floorSampler?.vehicleCeiling ?? null;
          if (vehFloor !== null && v.position.z < vehFloor && Math.abs(v.throttle) > 1e-4) {
            v.velocity.z = Math.fround(
              v.velocity.z + (vehFloor - v.position.z) * 0.015625 - v.velocity.z * 0.0625,
            );
          } else if (vehCeiling !== null && v.position.z > vehCeiling) {
            v.velocity.z = Math.fround(
              v.velocity.z - ((v.position.z - vehCeiling) * 0.015625 + v.velocity.z * 0.0625),
            );
          }
        }

        // Up to 4 swept BSP anti-tunneling passes (`0x004f3120`)
        const oldPos: Vec3 = { x: v.position.x, y: v.position.y, z: v.position.z };
        let nextFwd = v.forward;
        let nextUp = v.up;
        let nextPos: Vec3 = {
          x: Math.fround(oldPos.x + v.velocity.x),
          y: Math.fround(oldPos.y + v.velocity.y),
          z: Math.fround(oldPos.z + v.velocity.z),
        };

        const hasRaycast =
          this.floorSampler && typeof this.floorSampler.raycastWorld === "function";
        const maxPasses = hasRaycast ? 4 : 1;
        let cleanPass = false;
        for (let pass = 0; pass < maxPasses; pass++) {
          const rot = rodriguesRotateOrientation(v.forward, v.up, v.angularVelocity);
          nextFwd = rot.forward;
          nextUp = rot.up;
          nextPos = {
            x: Math.fround(oldPos.x + v.velocity.x),
            y: Math.fround(oldPos.y + v.velocity.y),
            z: Math.fround(oldPos.z + v.velocity.z),
          };
          if (!hasRaycast || !this.floorSampler) {
            cleanPass = true;
            break;
          }

          const newBasis = buildVehicleBasis(nextFwd, nextUp);
          let bestT = Infinity;
          let bestNx = 0;
          let bestNy = 0;
          let bestNz = 0;
          let bestDispX = 0;
          let bestDispY = 0;
          let bestDispZ = 0;

          for (let i = 0; i < mpCount; i++) {
            const mp = phys.massPoints[i];
            const lmx = mp.position.x - com.x;
            const lmy = mp.position.y - com.y;
            const lmz = mp.position.z - com.z;
            const pOldX = oldPos.x + fx * lmx + lx * lmy + ux * lmz;
            const pOldY = oldPos.y + fy * lmx + ly * lmy + uy * lmz;
            const pOldZ = oldPos.z + fz * lmx + lz * lmy + uz * lmz;
            const pNewX = nextPos.x + newBasis.fx * lmx + newBasis.lx * lmy + newBasis.ux * lmz;
            const pNewY = nextPos.y + newBasis.fy * lmx + newBasis.ly * lmy + newBasis.uy * lmz;
            const pNewZ = nextPos.z + newBasis.fz * lmx + newBasis.lz * lmy + newBasis.uz * lmz;
            const dispX = pNewX - pOldX;
            const dispY = pNewY - pOldY;
            const dispZ = pNewZ - pOldZ;
            if (dispX * dispX + dispY * dispY + dispZ * dispZ < 1e-10) continue;

            // Zero-radius point raycast against sbsp + scen front faces (`0x0000c0a1`)
            const hit = this.floorSampler.raycastWorld(
              { x: pOldX, y: pOldY, z: pOldZ },
              { x: pNewX, y: pNewY, z: pNewZ },
              true,
            );
            if (hit && hit.t >= 0 && hit.t < 1.0 && hit.t < bestT) {
              bestT = hit.t;
              bestNx = hit.nx;
              bestNy = hit.ny;
              bestNz = hit.nz;
              bestDispX = dispX;
              bestDispY = dispY;
              bestDispZ = dispZ;
            }
          }

          if (!Number.isFinite(bestT)) {
            cleanPass = true;
            break;
          }
          hadGroundContact = true;
          const denom = Math.abs(bestNx * bestDispX + bestNy * bestDispY + bestNz * bestDispZ);
          const pullback =
            denom === 0 ? VEHICLE_BSP_PULLBACK_FALLBACK : VEHICLE_BSP_PULLBACK / denom;
          const tPrime = Math.max(0, bestT - pullback);
          const vn = bestNx * v.velocity.x + bestNy * v.velocity.y + bestNz * v.velocity.z;
          if (vn < 0) {
            const clip = (tPrime - 1.0) * vn;
            v.velocity.x = Math.fround(v.velocity.x + clip * bestNx);
            v.velocity.y = Math.fround(v.velocity.y + clip * bestNy);
            v.velocity.z = Math.fround(v.velocity.z + clip * bestNz);
          }
          v.angularVelocity.x = Math.fround(v.angularVelocity.x * tPrime);
          v.angularVelocity.y = Math.fround(v.angularVelocity.y * tPrime);
          v.angularVelocity.z = Math.fround(v.angularVelocity.z * tPrime);
        }

        if (cleanPass) {
          v.position = nextPos;
          v.forward = nextFwd;
          v.up = nextUp;
        }
        v.groundContacts = groundContactCount > 0 ? groundContactCount : hadGroundContact ? 1 : 0;
        if (flipping && v.up.z >= VEHICLE_FLIP_UPRIGHT_Z) {
          v.flags &= ~VEHICLE_FLAG_FLIPPING;
          v.flipDir = 0;
          v.flipTimer = 0;
          v.angularVelocity = { x: 0, y: 0, z: 0 };
        }

        // Evaluate the 7 at-rest sleep conditions (`haloceded.exe:0x004f3120`)
        const velSq =
          v.velocity.x * v.velocity.x +
          v.velocity.y * v.velocity.y +
          v.velocity.z * v.velocity.z;
        const angVelSq =
          v.angularVelocity.x * v.angularVelocity.x +
          v.angularVelocity.y * v.angularVelocity.y +
          v.angularVelocity.z * v.angularVelocity.z;
        const accelSq = linAx * linAx + linAy * linAy + linAz * linAz;
        const angAccelSq = angAx * angAx + angAy * angAy + angAz * angAz;

        if (
          !flipping &&
          !hasDriverControlWake &&
          !hasExtForce &&
          allMpSlow &&
          groundContactCount >= 3 &&
          dynamicOrBreakableCount === 0 &&
          velSq < VEHICLE_SLEEP_VEL_SQ &&
          angVelSq < VEHICLE_SLEEP_ANG_VEL_SQ &&
          accelSq < VEHICLE_SLEEP_ACCEL_SQ &&
          angAccelSq < VEHICLE_SLEEP_ANG_ACCEL_SQ
        ) {
          v.atRest = true;
          v.sleepTimer = VEHICLE_SLEEP_TICKS;
          v.pendingSleepSync05 = true;
        }
      } else {
        // =====================================================================
        // Fallback kinematic solver for synthetic unit-test VehicleDefs with <3 mass points
        // =====================================================================
        v.extForce = { x: 0, y: 0, z: 0 };
        v.extTorque = { x: 0, y: 0, z: 0 };

        // Floor sample
        const floorSample = this.floorSampler
          ? this.floorSampler.sampleFloor(v.position.x, v.position.y, v.position.z + 1.0, 2.0)
          : null;
        const floorZ = floorSample ? floorSample.z : 0;
        const groundClearance = computeVehicleGroundClearance(def);
        const mpClearance = computePhysicsMassPointClearance(phys);
        const restZ = Math.fround(floorZ + groundClearance);

        if (def.type === VEHICLE_TYPE_GHOST) {
          const comZ = Number.isFinite(phys?.centerOfMass?.z) ? phys!.centerOfMass!.z : 0;
          const hoverPoints: Array<{ baseZ: number; agH: number; agStr: number; agDamp: number }> = [];
          if (phys && phys.poweredMassPoints.length > 0) {
            for (const pmp of phys.poweredMassPoints) {
              if ((pmp.flags & 0x40) === 0 || !Number.isFinite(pmp.antigravHeight) || pmp.antigravHeight <= 0) {
                continue;
              }
              const agStr = Number.isFinite(pmp.antigravStrength) && pmp.antigravStrength > 0 ? pmp.antigravStrength : 0;
              const agDamp = Number.isFinite(pmp.antigravDampFrac) ? pmp.antigravDampFrac : 0.02;
              hoverPoints.push({ baseZ: comZ, agH: pmp.antigravHeight, agStr, agDamp });
            }
          }
          if (hoverPoints.length === 0) {
            for (let i = 0; i < 3; i++) {
              hoverPoints.push({ baseZ: comZ, agH: 0.75, agStr: 1.5, agDamp: 0.02 });
            }
          }

          if (driver && !driver.dead) {
            const absYawErr = Math.abs(yawErr);
            let wDes = absYawErr > 1e-6 ? Math.sign(yawErr) * Math.sqrt(absYawErr * 0.0069813174) : 0;
            if (Math.abs(wDes) > 1e-6 && Math.abs(yawErr / wDes) < 2) {
              wDes = 0.5 * yawErr;
            }
            const dw = Math.max(-0.0034906587, Math.min(0.0034906587, wDes - v.angularVelocity.z));
            v.angularVelocity.z = Math.fround(v.angularVelocity.z + dw);
            const nextYaw = Math.atan2(v.forward.y, v.forward.x) + v.angularVelocity.z;
            v.forward = { x: Math.fround(Math.cos(nextYaw)), y: Math.fround(Math.sin(nextYaw)), z: 0 };
          } else {
            v.angularVelocity.z = Math.fround(v.angularVelocity.z * (1 - airFriction));
          }
          const lx = -v.forward.y;
          const ly = v.forward.x;
          const vMax = maxFwd * (handbrake ? 0.8 : 1.0);
          const desVx = v.forward.x * (vMax * desiredThrottle) + lx * (vMax * desiredSlide);
          const desVy = v.forward.y * (vMax * desiredThrottle) + ly * (vMax * desiredSlide);
          const dvx = desVx - v.velocity.x;
          const dvy = desVy - v.velocity.y;
          const dvLen = Math.hypot(dvx, dvy);
          if (dvLen <= accel) {
            v.velocity.x = Math.fround(desVx);
            v.velocity.y = Math.fround(desVy);
          } else if (dvLen > 0) {
            const s = accel / dvLen;
            v.velocity.x = Math.fround(v.velocity.x + dvx * s);
            v.velocity.y = Math.fround(v.velocity.y + dvy * s);
          }

          const heightAboveFloor = v.position.z - floorZ;
          let totalAntigravAccel = 0;
          for (const hp of hoverPoints) {
            if (hp.agH <= 0 || hp.agStr <= 0) continue;
            const h = heightAboveFloor - hp.baseZ;
            if (h < hp.agH) {
              const clampedH = Math.max(0, h);
              const springFrac = 1 - clampedH / hp.agH;
              totalAntigravAccel +=
                (springFrac * springFrac * GRAVITY_PER_TICK_SQ -
                  v.velocity.z * Math.max(hp.agDamp, 0.02)) *
                hp.agStr *
                v.hoverPower;
            }
          }
          const netZAccel = totalAntigravAccel - GRAVITY_PER_TICK_SQ * gravityScale;
          if (Math.abs(netZAccel) < 1e-6 && Math.abs(v.velocity.z) < 1e-5) {
            v.velocity.z = 0;
          } else {
            v.velocity.z = Math.fround(v.velocity.z + netZAccel);
          }
        } else if (def.type === VEHICLE_TYPE_BANSHEE) {
          const isAirborne = v.position.z > restZ + 0.05;
          if (driver && !driver.dead) {
            const cosP = Math.cos(driver.pitch);
            const sinP = Math.sin(driver.pitch);
            const cy = Math.cos(driver.yaw);
            const sy = Math.sin(driver.yaw);
            v.forward = {
              x: Math.fround(cosP * cy),
              y: Math.fround(cosP * sy),
              z: Math.fround(sinP),
            };
            v.up = {
              x: Math.fround(-sinP * cy),
              y: Math.fround(-sinP * sy),
              z: Math.fround(cosP),
            };
            const hasAeroRadius = phys && typeof phys.radius === "number" && phys.radius > 0;
            if (isAirborne && hasAeroRadius) {
              const vFwd =
                v.velocity.x * v.forward.x +
                v.velocity.y * v.forward.y +
                v.velocity.z * v.forward.z;
              const thrust = (v.throttle - vFwd) * 0.05;
              const speedFrac = Math.max(0, Math.min(1, Math.abs(vFwd) / (maxFwd || 0.22)));
              const lift = speedFrac * GRAVITY_PER_TICK_SQ * gravityScale * 1.05;
              const damp = 1 - airFriction;
              v.velocity.x = Math.fround((v.velocity.x + v.forward.x * thrust + v.up.x * lift) * damp);
              v.velocity.y = Math.fround((v.velocity.y + v.forward.y * thrust + v.up.y * lift) * damp);
              v.velocity.z = Math.fround(
                (v.velocity.z + v.forward.z * thrust + v.up.z * lift - GRAVITY_PER_TICK_SQ * gravityScale) * damp,
              );
            } else if (Math.abs(v.throttle) > 1e-4) {
              v.velocity.x = Math.fround(v.forward.x * v.throttle);
              v.velocity.y = Math.fround(v.forward.y * v.throttle);
              v.velocity.z = Math.fround(v.forward.z * v.throttle);
            } else if (isAirborne) {
              const glideDrag = 1 - Math.max(airFriction, 0.015);
              v.velocity.x = Math.fround(v.velocity.x * glideDrag);
              v.velocity.y = Math.fround(v.velocity.y * glideDrag);
              const horizSpeed = Math.hypot(v.velocity.x, v.velocity.y);
              const speedFrac = Math.max(0, Math.min(1, horizSpeed / (maxFwd || 0.22)));
              const lift = Math.max(0.85, speedFrac * 1.05) * GRAVITY_PER_TICK_SQ * gravityScale;
              const netZAccel = lift - GRAVITY_PER_TICK_SQ * gravityScale;
              v.velocity.z = Math.fround(Math.max(-0.02, v.velocity.z * 0.96 + netZAccel));
            } else {
              v.velocity.x = Math.fround(v.velocity.x * (1 - groundFriction));
              v.velocity.y = Math.fround(v.velocity.y * (1 - groundFriction));
              if (Math.abs(v.velocity.x) < 1e-5) v.velocity.x = 0;
              if (Math.abs(v.velocity.y) < 1e-5) v.velocity.y = 0;
              v.position.z = restZ;
              v.velocity.z = 0;
            }
          } else {
            if (v.position.z > restZ + 0.01) {
              v.velocity.z = Math.fround(v.velocity.z - GRAVITY_PER_TICK_SQ * gravityScale);
            } else {
              v.position.z = restZ;
              v.velocity.z = 0;
            }
            v.velocity.x = Math.fround(v.velocity.x * (1 - airFriction));
            v.velocity.y = Math.fround(v.velocity.y * (1 - airFriction));
          }

          if (driver && !driver.dead && (Math.abs(v.throttle) > 1e-4 || isAirborne)) {
            const vehFloor = this.floorSampler?.vehicleFloor ?? null;
            const vehCeiling = this.floorSampler?.vehicleCeiling ?? null;
            if (vehFloor !== null && v.position.z < vehFloor && Math.abs(v.throttle) > 1e-4) {
              v.velocity.z = Math.fround(
                v.velocity.z + (vehFloor - v.position.z) * 0.015625 - v.velocity.z * 0.0625,
              );
            } else if (vehCeiling !== null && v.position.z > vehCeiling) {
              v.velocity.z = Math.fround(
                v.velocity.z - ((v.position.z - vehCeiling) * 0.015625 + v.velocity.z * 0.0625),
              );
            }
          }
        } else {
          if (def.type === VEHICLE_TYPE_JEEP) {
            const forwardSpeed = v.throttle;
            if (driver && !driver.dead && Math.abs(forwardSpeed) >= 1e-4 && Math.abs(v.steer) > 1e-4) {
              const wheelbase = 1.3;
              const turnRateDegPerSec = def.turnRate > 0 ? def.turnRate : 180;
              const maxAngVelZ = Math.min(0.035, turnRateDegPerSec * (Math.PI / 180) * TICK_DT * 0.35);
              const speedRatio = forwardSpeed / (maxFwd || 0.275);
              const rawTurnStep = v.steer * (0.072 / Math.max(0.8, wheelbase)) * speedRatio;
              const turnStep = Math.fround(Math.max(-maxAngVelZ, Math.min(maxAngVelZ, rawTurnStep)));
              const curYaw = Math.atan2(v.forward.y, v.forward.x) + turnStep;
              v.forward = { x: Math.fround(Math.cos(curYaw)), y: Math.fround(Math.sin(curYaw)), z: 0 };
              if (!flipping) v.angularVelocity.z = turnStep;
            } else if (!flipping && driver) {
              v.angularVelocity.z = 0;
            }

            if (driver || Math.abs(v.throttle) > 1e-6) {
              const lx = -v.forward.y;
              const ly = v.forward.x;
              const curLat = v.velocity.x * lx + v.velocity.y * ly;
              const latGrip = Math.max(0.05, Math.min(0.95, groundFriction * (handbrake ? 0.35 : 1.0)));
              const nextLat = Math.abs(curLat) > 1e-6 ? curLat * (1 - latGrip) : 0;
              v.velocity.x = Math.fround(v.forward.x * v.throttle + lx * nextLat);
              v.velocity.y = Math.fround(v.forward.y * v.throttle + ly * nextLat);
            }
          } else {
            if (driver && !driver.dead && Math.abs(v.steer) > 1e-4) {
              const turnStep = def.type === VEHICLE_TYPE_TANK ? (v.steer / (maxFwd || 1)) * 0.04 : v.steer * 0.1;
              const curYaw = Math.atan2(v.forward.y, v.forward.x) + turnStep;
              v.forward = { x: Math.fround(Math.cos(curYaw)), y: Math.fround(Math.sin(curYaw)), z: 0 };
            }
            if (driver || Math.abs(v.throttle) > 1e-6) {
              v.velocity.x = Math.fround(v.forward.x * v.throttle);
              v.velocity.y = Math.fround(v.forward.y * v.throttle);
            }
          }

          if (v.position.z > restZ + 0.01) {
            v.velocity.z = Math.fround(v.velocity.z - GRAVITY_PER_TICK_SQ * gravityScale);
          } else {
            v.position.z = restZ;
            if (v.velocity.z < 0) v.velocity.z = 0;
            if (!driver) {
              v.velocity.x = Math.fround(v.velocity.x * (1 - groundFriction));
              v.velocity.y = Math.fround(v.velocity.y * (1 - groundFriction));
              v.angularVelocity.x = Math.fround(v.angularVelocity.x * (1 - groundFriction));
              v.angularVelocity.y = Math.fround(v.angularVelocity.y * (1 - groundFriction));
              v.angularVelocity.z = Math.fround(v.angularVelocity.z * (1 - groundFriction));
            }
          }
        }

        // Horizontal BSP wall collision & step-up rejection before integrating position
        const oldPos: Vec3 = { x: v.position.x, y: v.position.y, z: v.position.z };
        let newX = Math.fround(oldPos.x + v.velocity.x);
        let newY = Math.fround(oldPos.y + v.velocity.y);
        const newZ = Math.fround(oldPos.z + v.velocity.z);
        if (this.floorSampler) {
          const moveX = newX - oldPos.x;
          const moveY = newY - oldPos.y;
          const moveDist = Math.hypot(moveX, moveY);
          if (moveDist > 1e-6) {
            const bounds = computeVehicleLocalBounds(def);
            const vehRadius = Math.max(
              0.5,
              Math.min(
                2.0,
                Math.max(
                  Math.abs(bounds.minX),
                  Math.abs(bounds.maxX),
                  Math.abs(bounds.minY),
                  Math.abs(bounds.maxY),
                ),
              ),
            );
            const dirX = moveX / moveDist;
            const dirY = moveY / moveDist;
            const rayLen = moveDist + vehRadius;
            const wallHit =
              typeof this.floorSampler.raycastWorld === "function"
                ? this.floorSampler.raycastWorld(
                    { x: oldPos.x, y: oldPos.y, z: oldPos.z },
                    { x: oldPos.x + dirX * rayLen, y: oldPos.y + dirY * rayLen, z: oldPos.z },
                  )
                : null;
            if (wallHit && Math.abs(wallHit.nz) < 0.7) {
              let wnx = wallHit.nx;
              let wny = wallHit.ny;
              const wnLen = Math.hypot(wnx, wny);
              if (wnLen > 1e-6) {
                wnx /= wnLen;
                wny /= wnLen;
              } else {
                wnx = -dirX;
                wny = -dirY;
              }
              if (wnx * dirX + wny * dirY > 0) {
                wnx = -wnx;
                wny = -wny;
              }
              const vn = v.velocity.x * wnx + v.velocity.y * wny;
              if (vn < 0) {
                v.velocity.x = Math.fround(v.velocity.x - vn * wnx);
                v.velocity.y = Math.fround(v.velocity.y - vn * wny);
              }
              const hitDist = wallHit.t * rayLen;
              const safeDist = Math.max(0, hitDist - vehRadius - 0.01);
              const remFrac = Math.max(0, 1 - safeDist / moveDist);
              newX = Math.fround(oldPos.x + dirX * safeDist + v.velocity.x * remFrac);
              newY = Math.fround(oldPos.y + dirY * safeDist + v.velocity.y * remFrac);
            }

            const candFloor = this.floorSampler.sampleFloor(
              newX,
              newY,
              Math.max(oldPos.z, newZ) + 1.0,
              2.0,
            );
            if (
              floorSample &&
              candFloor &&
              candFloor.z - floorZ > MAX_VEHICLE_STEP_UP &&
              oldPos.z < candFloor.z + groundClearance - MAX_VEHICLE_STEP_UP
            ) {
              const slideXFloor = this.floorSampler.sampleFloor(
                newX,
                oldPos.y,
                Math.max(oldPos.z, newZ) + 1.0,
                2.0,
              );
              const slideYFloor = this.floorSampler.sampleFloor(
                oldPos.x,
                newY,
                Math.max(oldPos.z, newZ) + 1.0,
                2.0,
              );
              const canSlideX = !slideXFloor || slideXFloor.z - floorZ <= MAX_VEHICLE_STEP_UP;
              const canSlideY = !slideYFloor || slideYFloor.z - floorZ <= MAX_VEHICLE_STEP_UP;
              if (canSlideX && Math.abs(newX - oldPos.x) > 1e-6) {
                newY = oldPos.y;
                v.velocity.y = 0;
              } else if (canSlideY && Math.abs(newY - oldPos.y) > 1e-6) {
                newX = oldPos.x;
                v.velocity.x = 0;
              } else {
                newX = oldPos.x;
                newY = oldPos.y;
                v.velocity.x = 0;
                v.velocity.y = 0;
              }
            }
          }
        }

        v.position.x = newX;
        v.position.y = newY;
        v.position.z = newZ;
        if (!driver && !flipping) {
          const rot = rodriguesRotateOrientation(v.forward, v.up, v.angularVelocity);
          v.forward = rot.forward;
          v.up = rot.up;
        }
        const postFloorRefZ = Math.max(floorZ, v.position.z - groundClearance);
        const postFloorSample = this.floorSampler
          ? this.floorSampler.sampleFloor(v.position.x, v.position.y, postFloorRefZ, MAX_VEHICLE_STEP_UP)
          : floorSample;
        const activeFloorSample = postFloorSample ?? floorSample;
        const postFloorZ = activeFloorSample ? activeFloorSample.z : floorZ;
        const postRestZ = Math.fround(postFloorZ + groundClearance);
        const postMinZ =
          def.type === VEHICLE_TYPE_GHOST ? Math.fround(postFloorZ + mpClearance) : postRestZ;
        if (v.position.z <= postMinZ) {
          v.position.z = postMinZ;
          if (v.velocity.z < 0) v.velocity.z = 0;
          hadGroundContact = true;
        } else if (activeFloorSample && v.position.z <= postRestZ + 0.01) {
          hadGroundContact = true;
        }
        v.groundContacts = hadGroundContact ? 1 : 0;

        const velSq =
          v.velocity.x * v.velocity.x +
          v.velocity.y * v.velocity.y +
          v.velocity.z * v.velocity.z;
        const angVelSq =
          v.angularVelocity.x * v.angularVelocity.x +
          v.angularVelocity.y * v.angularVelocity.y +
          v.angularVelocity.z * v.angularVelocity.z;
        if (
          !flipping &&
          !hasDriverControlWake &&
          !hasExtForce &&
          hadGroundContact &&
          velSq < VEHICLE_SLEEP_VEL_SQ &&
          angVelSq < VEHICLE_SLEEP_ANG_VEL_SQ
        ) {
          v.atRest = true;
          v.sleepTimer = VEHICLE_SLEEP_TICKS;
          v.pendingSleepSync05 = true;
        }
      }
      } // end !v.atRest

      // Vehicle-environment collision damage (`FUN_00526e80`: dv > 0.02f)
      if (hadGroundContact) {
        const dv = Math.hypot(
          v.velocity.x - prevVx,
          v.velocity.y - prevVy,
          v.velocity.z - prevVz,
        );
        if (dv > VEHICLE_HIT_ENV_DV_THRESHOLD) {
          const scale = Math.max(
            0,
            Math.min(1, (dv - VEHICLE_HIT_ENV_DV_THRESHOLD) * VEHICLE_HIT_ENV_DV_SCALE),
          );
          if (scale > 0) {
            for (const occId of v.occupants) {
              if (occId === null) continue;
              const occ = this.players.get(occId);
              if (occ && !occ.dead) {
                this.applyDamage(occ, Math.fround(0), {
                  cause: "fall",
                  damageDefinition: VEHICLE_HIT_ENV_DATUM,
                });
              }
            }
          }
        }
      }

      // Falling-vehicle terminal velocity (`FUN_00522e40`)
      if ((def.flags & 0x40) !== 0 && v.velocity.z < -VEHICLE_FALL_TERM_VEL) {
        for (const occId of v.occupants) {
          if (occId === null) continue;
          const occ = this.players.get(occId);
          if (occ && !occ.dead) {
            this.applyDamage(occ, VEHICLE_DISTANCE_DAMAGE, { cause: "distance" });
          }
        }
      }

      // Overturned auto-eject with 4-tick grace hysteresis (`haloceded.exe:0x0050b0c0`):
      // require `VEHICLE_OVERTURNED_EJECT_TICKS` consecutive ticks of `up.z < 0 && groundContacts > 0`
      // (resetting on any tick where `up.z >= 0` or `groundContacts === 0`) before ejecting all
      // seated bipeds with `0x09 immediate_exit = 1`.
      if (v.up.z < 0.0 && v.groundContacts > 0) {
        v.overturnedGroundTicks += 1;
        if (v.overturnedGroundTicks >= VEHICLE_OVERTURNED_EJECT_TICKS) {
          for (const occId of [...v.occupants]) {
            if (occId === null) continue;
            const occ = this.players.get(occId);
            if (occ && !occ.dead && occ.vehicleId === v.id) {
              this.forceEjectFromVehicle(occ);
            }
          }
        }
      } else {
        v.overturnedGroundTicks = 0;
      }

      // Occupant position sync
      for (const occId of v.occupants) {
        if (occId === null) continue;
        const occ = this.players.get(occId);
        if (occ && !occ.dead) {
          occ.position = { x: v.position.x, y: v.position.y, z: v.position.z };
        }
      }

      // Vehicle-vs-biped hull overlap, parked push-out, and splatters (`FUN_004f24b0`)
      const vehSpeed = Math.hypot(v.velocity.x, v.velocity.y, v.velocity.z);
      const vehHorizSpeed = Math.hypot(v.velocity.x, v.velocity.y);
      const hasOccupant = v.occupants.some((o) => o !== null);
      const isParkedUnoccupied = !hasOccupant && !flipping && vehHorizSpeed < 0.005;
      for (const victim of this.players.values()) {
        if (victim.dead || victim.vehicleId !== null) continue;
        if (victim.vehicleExitGraceVehicleId === v.id && victim.vehicleExitGraceTicks > 0) {
          continue;
        }
        let overlap = this.computePlayerVehicleOverlap(victim, v);
        if (!overlap && !isParkedUnoccupied && vehSpeed >= VEHICLE_SPLATTER_MIN_VEH_SPEED) {
          overlap = this.computeMovingVehicleSplatterOverlap(victim, v, prevVehPos);
        }
        if (!overlap) continue;

        // Stationary / parked vehicle: when floorSampler is active, walking bipeds
        // collide directly against the vehicle's `coll` BSP triangles inside
        // `resolvePillCollisionSwept` (`FUN_004efb00`), so skip coarse push-out here.
        if (isParkedUnoccupied) {
          if (!this.floorSampler) {
            victim.position.x = Math.fround(victim.position.x + overlap.sepNx * overlap.penetration);
            victim.position.y = Math.fround(victim.position.y + overlap.sepNy * overlap.penetration);
            const vn = victim.vx * overlap.sepNx + victim.vy * overlap.sepNy;
            if (vn < 0) {
              victim.vx = Math.fround(victim.vx - vn * overlap.sepNx);
              victim.vy = Math.fround(victim.vy - vn * overlap.sepNy);
            }
          }
          continue;
        }

        const dx = victim.position.x - v.position.x;
        const dy = victim.position.y - v.position.y;
        const dz = victim.position.z - v.position.z;

        victim.lastVehicleContactId = driverId ?? v.id;
        victim.lastVehicleContactTimer = VEHICLE_CONTACT_TIMER_TICKS;

        const rvx = victim.vx - v.velocity.x;
        const rvy = victim.vy - v.velocity.y;
        const rvz = victim.vz - v.velocity.z;
        const relSpeedSq = rvx * rvx + rvy * rvy + rvz * rvz;

        const diffLen = Math.hypot(dx, dy, dz);
        const ndx = diffLen > 1e-6 ? dx / diffLen : overlap.sepNx;
        const ndy = diffLen > 1e-6 ? dy / diffLen : overlap.sepNy;
        const ndz = diffLen > 1e-6 ? dz / diffLen : 0;
        const closingSpeed =
          diffLen > 1e-6
            ? v.velocity.x * ndx + v.velocity.y * ndy + v.velocity.z * ndz
            : vehSpeed;

        // Pre-damage push impulse (`FUN_004f24b0` -> `FUN_0050bfc0`, halved for alive bipeds)
        // + `FUN_004f0ab0` horizontal nudge-out so flipping vehicles do not stack impulses across ticks.
        const px = ndx;
        const py = ndy;
        const pz = Math.fround(ndz + 0.8);
        const pLen = Math.hypot(px, py, pz) || 1;
        const spd = Math.max(vehSpeed, 0.1);
        const aliveScale = victim.dead ? 1.0 : 0.5;
        const pushX = ((px / pLen) * spd + v.velocity.x) * 0.5 * aliveScale;
        const pushY = ((py / pLen) * spd + v.velocity.y) * 0.5 * aliveScale;
        const pushZ = ((pz / pLen) * spd + v.velocity.z) * 0.5 * aliveScale;
        const pushMag = Math.hypot(pushX, pushY, pushZ);
        if (flipping && pushMag > 1e-6) {
          // During a flip, cap velocity along the push direction to `pushMag` instead of stacking per tick.
          const pdx = pushX / pushMag;
          const pdy = pushY / pushMag;
          const pdz = pushZ / pushMag;
          const curAlong = victim.vx * pdx + victim.vy * pdy + victim.vz * pdz;
          if (curAlong < pushMag) {
            const add = pushMag - curAlong;
            victim.vx = Math.fround(victim.vx + pdx * add);
            victim.vy = Math.fround(victim.vy + pdy * add);
            victim.vz = Math.fround(victim.vz + pdz * add);
          }
        } else {
          victim.vx = Math.fround(victim.vx + pushX);
          victim.vy = Math.fround(victim.vy + pushY);
          victim.vz = Math.fround(victim.vz + pushZ);
        }
        // `FUN_004f0ab0` nudge-out separates the biped from the hull immediately
        victim.position.x = Math.fround(
          victim.position.x + overlap.sepNx * (overlap.penetration + 0.01),
        );
        victim.position.y = Math.fround(
          victim.position.y + overlap.sepNy * (overlap.penetration + 0.01),
        );
        victim.airborne = true;

        // 90-tick (3.0s) same-vehicle anti-splatter cooldown (`unit+0x32c`/`unit+0x330`)
        if (
          (victim.splatterCooldownVehicleId === v.id && victim.splatterCooldownTicks > 0) ||
          (victim.lastVehicleId === v.id &&
            victim.lastVehicleExitTick >= 0 &&
            this.gameTick - victim.lastVehicleExitTick <= VEHICLE_SPLATTER_COOLDOWN_TICKS)
        ) {
          continue;
        }

        // Require the vehicle to be moving at >= VEHICLE_SPLATTER_MIN_VEH_SPEED (~2.4 wu/s)
        // toward the player with non-trivial relative speed so walking into a parked or
        // slow-moving Ghost/Warthog never splatters the player.
        if (
          vehSpeed < VEHICLE_SPLATTER_MIN_VEH_SPEED ||
          closingSpeed <= 0 ||
          relSpeedSq <= VEHICLE_SPLATTER_NO_DMG_REL_SPEED_SQ
        ) {
          continue;
        }

        victim.splatterCooldownVehicleId = v.id;
        victim.splatterCooldownTicks = VEHICLE_SPLATTER_COOLDOWN_TICKS;
        this.applyDamage(victim, VEHICLE_COLLISION_DAMAGE, {
          cause: "splatter",
          attackerIndex: driverId ?? undefined,
          instantKill: true,
        });
      }
  }

  /**
   * Tests whether a biped's collision pill genuinely intersects a vehicle's oriented hull.
   * Uses the vehicle's `phys` mass-point spheres (relative to `centerOfMass`) when present
   * so narrow/contoured vehicles like the Ghost do not shove players walking beside them;
   * falls back to the compact oriented bounding box from `computeVehicleLocalBounds`.
   */
  private computePlayerVehicleOverlap(
    p: PlayerWorldState,
    v: VehicleWorldState,
  ): { penetration: number; sepNx: number; sepNy: number } | null {
    const bipedR = this.physics.bipedRadius;
    const pillHeight = this.getPillHeight(p);
    const bounds = computeVehicleLocalBounds(v.def);

    // Orthonormal vehicle basis: forward (f), up (u), left (l = u × f)
    const fLen = Math.hypot(v.forward.x, v.forward.y, v.forward.z) || 1;
    const fx = v.forward.x / fLen;
    const fy = v.forward.y / fLen;
    const fz = v.forward.z / fLen;
    const uLen = Math.hypot(v.up.x, v.up.y, v.up.z) || 1;
    const ux = v.up.x / uLen;
    const uy = v.up.y / uLen;
    const uz = v.up.z / uLen;
    let lx = uy * fz - uz * fy;
    let ly = uz * fx - ux * fz;
    let lz = ux * fy - uy * fx;
    const lLen = Math.hypot(lx, ly, lz);
    if (lLen > 1e-6) {
      lx /= lLen;
      ly /= lLen;
      lz /= lLen;
    } else {
      lx = -fy;
      ly = fx;
      lz = 0;
    }

    const dx = p.position.x - v.position.x;
    const dy = p.position.y - v.position.y;
    const dz = p.position.z - v.position.z;

    const localX = dx * fx + dy * fy + dz * fz;
    const localY = dx * lx + dy * ly + dz * lz;
    const localZ = dx * ux + dy * uy + dz * uz;

    // Fast OBB + vertical span rejection
    if (localZ + pillHeight < bounds.minZ || localZ > bounds.maxZ) {
      return null;
    }
    if (
      localX < bounds.minX - bipedR ||
      localX > bounds.maxX + bipedR ||
      localY < bounds.minY - bipedR ||
      localY > bounds.maxY + bipedR
    ) {
      return null;
    }

    const mps = v.def.physics?.massPoints;
    if (mps && mps.length > 0) {
      const comX = Number.isFinite(v.def.physics?.centerOfMass?.x) ? v.def.physics!.centerOfMass!.x : 0;
      const comY = Number.isFinite(v.def.physics?.centerOfMass?.y) ? v.def.physics!.centerOfMass!.y : 0;
      const comZ = Number.isFinite(v.def.physics?.centerOfMass?.z) ? v.def.physics!.centerOfMass!.z : 0;
      let bestPen = 0;
      let bestLocalNx = 1;
      let bestLocalNy = 0;
      for (const mp of mps) {
        const r = Number.isFinite(mp.radius) && mp.radius > 0 ? mp.radius : 0;
        if (r <= 0) continue;
        const mx = mp.position.x - comX;
        const my = mp.position.y - comY;
        const mz = mp.position.z - comZ;
        // Closest Z on the player's vertical capsule segment [localZ, localZ + pillHeight]
        const clampedZ = Math.max(localZ, Math.min(localZ + pillHeight, mz));
        const dmx = localX - mx;
        const dmy = localY - my;
        const dmz = clampedZ - mz;
        const sumR = r + bipedR;
        const distSq = dmx * dmx + dmy * dmy + dmz * dmz;
        if (distSq >= sumR * sumR) continue;
        const dist2D = Math.hypot(dmx, dmy);
        const horizSumR = Math.sqrt(Math.max(0, sumR * sumR - dmz * dmz));
        const pen = horizSumR - dist2D;
        if (pen > bestPen) {
          bestPen = pen;
          if (dist2D > 1e-6) {
            bestLocalNx = dmx / dist2D;
            bestLocalNy = dmy / dist2D;
          } else {
            bestLocalNx = localX >= 0 ? 1 : -1;
            bestLocalNy = 0;
          }
        }
      }
      if (bestPen <= 1e-6) return null;
      const wnx = bestLocalNx * fx + bestLocalNy * lx;
      const wny = bestLocalNx * fy + bestLocalNy * ly;
      const wLen = Math.hypot(wnx, wny) || 1;
      return { penetration: bestPen, sepNx: wnx / wLen, sepNy: wny / wLen };
    }

    // Fallback: oriented 2D box vs biped horizontal circle
    const clampedX = Math.max(bounds.minX, Math.min(bounds.maxX, localX));
    const clampedY = Math.max(bounds.minY, Math.min(bounds.maxY, localY));
    const ox = localX - clampedX;
    const oy = localY - clampedY;
    const dist2D = Math.hypot(ox, oy);
    if (dist2D >= bipedR) return null;

    let localNx: number;
    let localNy: number;
    let pen: number;
    if (dist2D > 1e-6) {
      pen = bipedR - dist2D;
      localNx = ox / dist2D;
      localNy = oy / dist2D;
    } else {
      // Center is inside the box; push out through nearest face
      const dLeft = localY - bounds.minY;
      const dRight = bounds.maxY - localY;
      const dBack = localX - bounds.minX;
      const dFront = bounds.maxX - localX;
      const minD = Math.min(dLeft, dRight, dBack, dFront);
      pen = minD + bipedR;
      if (minD === dLeft) {
        localNx = 0;
        localNy = -1;
      } else if (minD === dRight) {
        localNx = 0;
        localNy = 1;
      } else if (minD === dBack) {
        localNx = -1;
        localNy = 0;
      } else {
        localNx = 1;
        localNy = 0;
      }
    }
    const wnx = localNx * fx + localNy * lx;
    const wny = localNx * fy + localNy * ly;
    const wLen = Math.hypot(wnx, wny) || 1;
    return { penetration: pen, sepNx: wnx / wLen, sepNy: wny / wLen };
  }

  /**
   * Swept hull-envelope overlap check used strictly for moving vehicles
   * (`vehSpeed >= VEHICLE_SPLATTER_MIN_VEH_SPEED`) when discrete mass-point
   * spheres miss because `resolvePillCollisionSwept()` pushed the biped flush
   * against `coll` BSP triangles, `coll` extends past mass points (e.g. Scorpion
   * glacis / Banshee nose), hover bob shifted `localZ`, or high speed stepped
   * across the biped between `prevVehPos` and `v.position`.
   */
  private computeMovingVehicleSplatterOverlap(
    p: PlayerWorldState,
    v: VehicleWorldState,
    prevVehPos: Vec3,
  ): { penetration: number; sepNx: number; sepNy: number } | null {
    const bipedR = this.physics.bipedRadius;
    const pillHeight = this.getPillHeight(p);
    const mpBounds = computeVehicleLocalBounds(v.def);
    let minX = mpBounds.minX;
    let maxX = mpBounds.maxX;
    let minY = mpBounds.minY;
    let maxY = mpBounds.maxY;
    let minZ = mpBounds.minZ;
    let maxZ = mpBounds.maxZ;
    const collTris = v.def.collTriangles;
    if (collTris && collTris.length > 0) {
      for (const tri of collTris) {
        if (tri.ax < minX) minX = tri.ax;
        if (tri.ax > maxX) maxX = tri.ax;
        if (tri.ay < minY) minY = tri.ay;
        if (tri.ay > maxY) maxY = tri.ay;
        if (tri.az < minZ) minZ = tri.az;
        if (tri.az > maxZ) maxZ = tri.az;
        if (tri.bx < minX) minX = tri.bx;
        if (tri.bx > maxX) maxX = tri.bx;
        if (tri.by < minY) minY = tri.by;
        if (tri.by > maxY) maxY = tri.by;
        if (tri.bz < minZ) minZ = tri.bz;
        if (tri.bz > maxZ) maxZ = tri.bz;
        if (tri.cx < minX) minX = tri.cx;
        if (tri.cx > maxX) maxX = tri.cx;
        if (tri.cy < minY) minY = tri.cy;
        if (tri.cy > maxY) maxY = tri.cy;
        if (tri.cz < minZ) minZ = tri.cz;
        if (tri.cz > maxZ) maxZ = tri.cz;
      }
    }

    const fLen = Math.hypot(v.forward.x, v.forward.y, v.forward.z) || 1;
    const fx = v.forward.x / fLen;
    const fy = v.forward.y / fLen;
    const fz = v.forward.z / fLen;
    const uLen = Math.hypot(v.up.x, v.up.y, v.up.z) || 1;
    const ux = v.up.x / uLen;
    const uy = v.up.y / uLen;
    const uz = v.up.z / uLen;
    let lx = uy * fz - uz * fy;
    let ly = uz * fx - ux * fz;
    let lz = ux * fy - uy * fx;
    const lLen = Math.hypot(lx, ly, lz);
    if (lLen > 1e-6) {
      lx /= lLen;
      ly /= lLen;
      lz /= lLen;
    } else {
      lx = -fy;
      ly = fx;
      lz = 0;
    }

    const contactMarginXY = 0.06;
    const contactMarginZ = 0.15;
    const effR = bipedR + contactMarginXY;

    const samplePositions: Vec3[] = [
      v.position,
      {
        x: (prevVehPos.x + v.position.x) * 0.5,
        y: (prevVehPos.y + v.position.y) * 0.5,
        z: (prevVehPos.z + v.position.z) * 0.5,
      },
    ];

    for (const vehPos of samplePositions) {
      const dx = p.position.x - vehPos.x;
      const dy = p.position.y - vehPos.y;
      const dz = p.position.z - vehPos.z;
      const localX = dx * fx + dy * fy + dz * fz;
      const localY = dx * lx + dy * ly + dz * lz;
      const localZ = dx * ux + dy * uy + dz * uz;

      if (localZ + pillHeight < minZ - contactMarginZ || localZ > maxZ + contactMarginZ) {
        continue;
      }
      const clampedX = Math.max(minX, Math.min(maxX, localX));
      const clampedY = Math.max(minY, Math.min(maxY, localY));
      const ox = localX - clampedX;
      const oy = localY - clampedY;
      const dist2D = Math.hypot(ox, oy);
      if (dist2D >= effR) continue;

      let localNx: number;
      let localNy: number;
      let pen: number;
      if (dist2D > 1e-6) {
        pen = effR - dist2D;
        localNx = ox / dist2D;
        localNy = oy / dist2D;
      } else {
        const dLeft = localY - minY;
        const dRight = maxY - localY;
        const dBack = localX - minX;
        const dFront = maxX - localX;
        const minD = Math.min(dLeft, dRight, dBack, dFront);
        pen = minD + effR;
        if (minD === dLeft) {
          localNx = 0;
          localNy = -1;
        } else if (minD === dRight) {
          localNx = 0;
          localNy = 1;
        } else if (minD === dBack) {
          localNx = -1;
          localNy = 0;
        } else {
          localNx = 1;
          localNy = 0;
        }
      }
      const wnx = localNx * fx + localNy * lx;
      const wny = localNx * fy + localNy * ly;
      const wLen = Math.hypot(wnx, wny) || 1;
      return { penetration: pen, sepNx: wnx / wLen, sepNy: wny / wLen };
    }
    return null;
  }

  /**
   * Decrements `respawnTimer` for all dead players and respawns those whose timer expires.
   * Called from the 30 Hz server loop so clients that stop sending `0x0d` while dead still respawn.
   */
  stepRespawns(): void {
    for (const p of this.players.values()) {
      if (!p.dead) {
        continue;
      }
      p.respawnTimer -= 1;
      if (p.respawnTimer <= 0) {
        this.respawnPlayer(p);
      }
      p.inputTickCounter += 1;
    }
  }

  /**
   * Builds per-tick remote player sync packets (`0x26`, `0x29`, `0x2a`) for all live players
   * observed by at least one OTHER synced peer (`recipientSlot !== target.playerIndex`).
   *
   * Matches `haloce.exe` `FUN_004e9030` (`0x26`), `FUN_004e9180` (`0x29`), `FUN_004e9340` (`0x2a`),
   * `FUN_004e99d0` (action queue), `FUN_004ea330` (strict `+1..+3 mod 8` `remoteSeq`), and
   * `FUN_004798e0` (`updateTickCount = 1` per 30 Hz server tick):
   * - Never emits `0x26`/`0x29`/`0x2a` to the owning player (`recipientSlot !== target.playerIndex`).
   * - Never emits both `0x26` and `0x29`/`0x2a` for the same player on the same tick.
   * - Advances `remoteUpdateId` (+1 mod 64) once per emitted tick and `remoteSeq` (+1 mod 8)
   *   strictly once per emitted `0x29`/`0x2a` packet.
   */
  collectRemotePlayerSyncPackets(
    syncedObserverSlots: readonly number[],
    sendRemoteVehicle: boolean,
  ): RemotePlayerSyncPacket[] {
    if (syncedObserverSlots.length < 2) {
      return [];
    }
    const out: RemotePlayerSyncPacket[] = [];
    for (const other of this.players.values()) {
      if (other.dead) {
        continue;
      }
      const recipientSlots = syncedObserverSlots.filter((s) => s !== other.playerIndex);
      if (recipientSlots.length === 0) {
        continue;
      }
      const netPlayerIndex = other.playerIndex + 1;
      const aimNormal = this.aimNormal(other);

      if (this.isPlayerDrivingVehicle(other) && other.vehicleId !== null) {
        const veh = this.vehicles.get(other.vehicleId);
        if (veh && sendRemoteVehicle) {
          other.remoteUpdateId = (other.remoteUpdateId + 1) & 0x3f;
          other.remoteSeq = (other.remoteSeq + 1) & 0x07;
          out.push({
            msgId: 0x2a,
            targetPlayerIndex: other.playerIndex,
            objectIndex: veh.objectIndex,
            recipientSlots,
            payload: encodeRemotePlayerVehicleState2a({
              playerIndex: netPlayerIndex,
              updateId: other.remoteUpdateId,
              baselineId: other.baselineId,
              remoteSeq: other.remoteSeq,
              updateTickCount: 1,
              controlFlags: other.controlFlags,
              aimNormal,
              digitalThrottle: other.digitalThrottle,
              weaponIndex: other.weaponIndex,
              grenadeIndex: other.grenadeIndex,
              objectIndex: veh.objectIndex,
              position: veh.position,
              velocity: veh.velocity,
              angularVelocity: veh.angularVelocity,
              forward: veh.forward,
              up: veh.up,
            }),
          });
          continue;
        }
        // Intermediate ticks between 2 Hz 0x2a vehicle updates: send 0x26 action-only update.
        other.remoteUpdateId = (other.remoteUpdateId + 1) & 0x3f;
        out.push({
          msgId: 0x26,
          targetPlayerIndex: other.playerIndex,
          objectIndex: other.objectIndex,
          recipientSlots,
          payload: encodeRemotePlayerActionUpdate26(other.remoteUpdateId, other.baselineId, 0, {
            playerIndex: netPlayerIndex,
            updateTickCount: 1,
            controlFlags: other.controlFlags,
            aimNormal,
            digitalThrottle: other.digitalThrottle,
            weaponIndex: other.weaponIndex,
            grenadeIndex: other.grenadeIndex,
          }),
        });
        continue;
      }

      // On-foot (or vehicle passenger) remote player: emit 30 Hz 0x29 (action + position).
      other.remoteUpdateId = (other.remoteUpdateId + 1) & 0x3f;
      other.remoteSeq = (other.remoteSeq + 1) & 0x07;
      out.push({
        msgId: 0x29,
        targetPlayerIndex: other.playerIndex,
        objectIndex: other.objectIndex,
        recipientSlots,
        payload: encodeRemotePlayerState29({
          playerIndex: netPlayerIndex,
          updateId: other.remoteUpdateId,
          baselineId: other.baselineId,
          remoteSeq: other.remoteSeq,
          updateTickCount: 1,
          controlFlags: other.controlFlags,
          aimNormal,
          digitalThrottle: other.digitalThrottle,
          weaponIndex: other.weaponIndex,
          grenadeIndex: other.grenadeIndex,
          position: other.position,
        }),
      });
    }
    return out;
  }

  /**
   * Advances the monotonic 30 Hz simulation tick counter (`gameTick`) when the
   * live server drives subsystems individually (`stepRespawns`, `stepVehicles`, etc.)
   * instead of calling `tick()`.
   */
  advanceGameTick(): void {
    this.gameTick += 1;
  }

  /**
   * Advances simulation by one 30 Hz tick for all players without altering `updateId`.
   */
  tick(): void {
    this.gameTick += 1;
    if (this.matchState !== MATCH_STATE_ACTIVE) {
      this.stepMatchLifecycle();
      return;
    }
    for (const playerIndex of this.players.keys()) {
      this.stepPlayer(playerIndex);
    }
    this.stepVehicles();
    this.stepAbandonedVehicleReset();
    this.stepProjectiles();
    this.stepEquipmentSpawners();
    this.stepDespawnAndGc();
    this.stepGametypeWorld();
    this.stepMatchLifecycle();
  }

  /**
   * Records a dropped weapon entity for 900-tick GC (`FUN_0045ada0`).
   */
  trackDroppedWeapon(weapon: Omit<DroppedWeaponEntity, "droppedTick">): void {
    this.droppedWeapons.push({ ...weapon, droppedTick: this.gameTick });
  }

  /**
   * Despawns non-held, non-netgame-managed, non-objective dropped weapons and
   * dead corpses after `900` ticks (`30.0 s`, `FUN_0045ada0`).
   */
  stepDespawnAndGc(): void {
    for (let i = this.droppedWeapons.length - 1; i >= 0; i--) {
      const w = this.droppedWeapons[i];
      if (!w.held && !w.isNetgameManaged && !w.isObjective && this.gameTick - w.droppedTick >= DESPAWN_GC_TICKS) {
        this.droppedWeapons.splice(i, 1);
        this.freeObjectIndex(w.objectIndex);
        this.pendingEvents.push({
          type: "entity_despawned",
          objectIndex: w.objectIndex,
          kind: "weapon",
        });
      }
    }
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      const c = this.corpses[i];
      if (this.gameTick - c.deathTick >= DESPAWN_GC_TICKS) {
        this.corpses.splice(i, 1);
        this.pendingEvents.push({
          type: "entity_despawned",
          objectIndex: c.objectIndex,
          kind: "corpse",
        });
      }
    }
  }

  /**
   * Resets resting unoccupied vehicles `> 1.5` wu from their `scnr+0x240` spawn
   * origin after `vehicleRespawnTime` ticks (default `1800` / `60.0 s`, `FUN_00522e40`).
   */
  stepAbandonedVehicleReset(): void {
    const respawnTime =
      this.gameVariant.vehicleRespawnTime > 0
        ? this.gameVariant.vehicleRespawnTime
        : DEFAULT_VEHICLE_RESPAWN_TICKS;
    for (const v of this.vehicles.values()) {
      const occupied = v.occupants.some((o) => o !== null);
      if (occupied) {
        v.lastOccupiedTick = this.gameTick;
        continue;
      }
      const speedSq = v.velocity.x * v.velocity.x + v.velocity.y * v.velocity.y + v.velocity.z * v.velocity.z;
      if (speedSq > 0.0004) {
        continue;
      }
      const dist = Math.hypot(
        v.position.x - v.spawnPosition.x,
        v.position.y - v.spawnPosition.y,
        v.position.z - v.spawnPosition.z,
      );
      if (dist <= VEHICLE_RESET_DISTANCE) {
        continue;
      }
      if (this.gameTick - v.lastOccupiedTick >= respawnTime) {
        v.position = { ...v.spawnPosition };
        v.forward = { ...v.spawnForward };
        v.up = { ...v.spawnUp };
        v.velocity = { x: 0, y: 0, z: 0 };
        v.angularVelocity = { x: 0, y: 0, z: 0 };
        v.overturnedGroundTicks = 0;
        v.lastOccupiedTick = this.gameTick;
        this.pendingEvents.push({
          type: "vehicle_reset",
          vehicleId: v.id,
          objectIndex: v.objectIndex,
          position: { ...v.position },
        });
      }
    }
  }

  /**
   * Validates and executes team switch (`FUN_0046ae90` / `FUN_0046ae10`).
   * Enforces `forceEvenTeams` with `> 20%` trailing-score exception, suicides
   * the player's current biped, updates team, and emits `team_changed`.
   */
  switchPlayerTeam(playerIndex: number, targetTeam: number): boolean {
    const isTeamGame = this.teamPlay || this.gameVariant.teams;
    if (!isTeamGame || this.matchState !== MATCH_STATE_ACTIVE) {
      return false;
    }
    const p = this.players.get(playerIndex);
    if (!p || p.team === targetTeam || (targetTeam !== 0 && targetTeam !== 1)) {
      return false;
    }

    if (this.gameVariant.forceEvenTeams) {
      let currentCount = 0;
      let targetCount = 0;
      for (const other of this.players.values()) {
        if (other.playerIndex === p.playerIndex) continue;
        if (other.team === p.team) currentCount += 1;
        else if (other.team === targetTeam) targetCount += 1;
      }
      const wouldUnbalance = targetCount > currentCount;
      if (wouldUnbalance) {
        const targetScore = this.teamScores[targetTeam] ?? 0;
        const otherScore = this.teamScores[p.team] ?? 0;
        const deficit = otherScore - targetScore;
        const trailingException = otherScore > 0 && deficit > otherScore * 0.2;
        if (!trailingException) {
          return false;
        }
      }
    }

    const oldTeam = p.team;
    if (!p.dead) {
      this.applyDamage(p, 99999, { cause: "generic", instantKill: true });
    }
    p.team = targetTeam;
    this.pendingEvents.push({
      type: "team_changed",
      playerIndex: p.playerIndex,
      oldTeam,
      newTeam: targetTeam,
    });
    return true;
  }

  /**
   * Transitions match lifecycle (`0x16`):
   * State `0` (active) -> `1` (`210`t / 7.0s) -> `2` (`150`t / 5.0s) -> `3` (ready to cycle).
   */
  stepMatchLifecycle(): void {
    if (this.matchState === MATCH_STATE_ACTIVE) {
      const scoreToWin = this.gameVariant.scoreToWin;
      let reachedWin = false;
      if (scoreToWin > 0) {
        if (this.gametype === "koth") {
          // FUN_00465100: KOTH win target is scoreToWin * 1800 ticks (1 point = 60s at 30 Hz)
          const targetTicks = scoreToWin * KOTH_WIN_TICKS_PER_POINT;
          if (this.teamPlay || this.gameVariant.teams) {
            if (
              (this.koth.teamControlTicks[0] ?? 0) >= targetTicks ||
              (this.koth.teamControlTicks[1] ?? 0) >= targetTicks
            ) {
              reachedWin = true;
            }
          } else {
            for (const ticks of this.koth.controlTicks.values()) {
              if (ticks >= targetTicks) {
                reachedWin = true;
                break;
              }
            }
          }
        } else if (this.gametype === "ctf" || this.teamPlay || this.gameVariant.teams) {
          if ((this.teamScores[0] ?? 0) >= scoreToWin || (this.teamScores[1] ?? 0) >= scoreToWin) {
            reachedWin = true;
          }
        } else if (this.gametype === "race") {
          for (const p of this.players.values()) {
            if (p.raceLap >= scoreToWin) {
              reachedWin = true;
              break;
            }
          }
        } else {
          for (const p of this.players.values()) {
            if (p.score >= scoreToWin) {
              reachedWin = true;
              break;
            }
          }
        }
      }
      const timeExpired = this.gameVariant.timeLimit > 0 && this.gameTick >= this.gameVariant.timeLimit;
      if (reachedWin || timeExpired) {
        this.matchState = MATCH_STATE_GAME_OVER;
        this.matchStateTimer = MATCH_GAME_OVER_TICKS;
        this.pendingEvents.push({ type: "match_state_changed", state: MATCH_STATE_GAME_OVER });
      }
      return;
    }

    if (this.matchState === MATCH_STATE_GAME_OVER) {
      this.matchStateTimer -= 1;
      if (this.matchStateTimer <= 0) {
        this.matchState = MATCH_STATE_PGCR;
        this.matchStateTimer = MATCH_PGCR_TICKS;
        this.pendingEvents.push({ type: "match_state_changed", state: MATCH_STATE_PGCR });
      }
      return;
    }

    if (this.matchState === MATCH_STATE_PGCR) {
      this.matchStateTimer -= 1;
      if (this.matchStateTimer <= 0) {
        this.matchState = MATCH_STATE_POST_PGCR;
        this.matchStateTimer = 0;
        this.pendingEvents.push({ type: "match_state_changed", state: MATCH_STATE_POST_PGCR });
      }
    }
  }

  /**
   * Executes `sv_map_reset` (`0x17`): valid only in State `0`.
   */
  resetMatch(): boolean {
    if (this.matchState !== MATCH_STATE_ACTIVE) {
      return false;
    }
    this.gameTick = 0;
    this.teamScores[0] = 0;
    this.teamScores[1] = 0;
    this.slayerScoresA.fill(0);
    this.slayerScoresB.fill(0);
    this.droppedWeapons.length = 0;
    this.corpses.length = 0;
    this.race.bestLapTicks.fill(0);
    this.race.laps.fill(0);
    this.race.checkpointIndices.fill(0);
    this.koth.controlTicks.clear();
    this.koth.teamControlTicks = [0, 0];
    this.koth.activeHillIndex = 0;
    this.koth.hillMoveTimer = 0;
    this.koth.contested = false;
    this.koth.hillState = 0;
    for (const flag of this.ctfFlags.values()) {
      flag.position = { ...flag.homePosition };
      flag.carrierPlayerIndex = null;
      flag.atHome = true;
      flag.dropResetTicks = 0;
    }
    this.oddball.position = { ...this.oddball.homePosition };
    this.oddball.carrierPlayerIndex = null;
    this.oddball.dropResetTicks = 0;
    for (const p of this.players.values()) {
      p.score = 0;
      p.kills = 0;
      p.deaths = 0;
      p.suicides = 0;
      p.betrayals = 0;
      p.killingSpree = 0;
      p.multikillCount = 0;
      p.respawnPenaltyGrowth = 0;
      p.oddballHoldTicks = 0;
      p.holdingSkull = false;
      p.raceLap = 0;
      p.raceNextCheckpoint = 0;
      p.raceLapStartTick = 0;
      p.raceBestLapTicks = 0;
      p.raceCheckpointsPassed = 0;
      this.respawnPlayer(p);
    }
    this.pendingEvents.push({ type: "map_reset" });
    return true;
  }

  private updatePlayerPowerupsAndPickups(p: PlayerWorldState): void {
    // Overshield charge-up (60 ticks at +1/30 per tick, immune) & MP decay (-1/1350 per tick = 2700 ticks)
    if (p.overshieldChargeTicks > 0) {
      p.overshieldChargeTicks -= 1;
      p.shieldVitality = Math.fround(
        Math.min(OVERSHIELD_MAX_VITALITY, p.shieldVitality + OVERSHIELD_CHARGE_PER_TICK),
      );
      p.damageFlags |= 0x1000;
      if (p.overshieldChargeTicks === 0 || p.shieldVitality >= OVERSHIELD_MAX_VITALITY) {
        p.damageFlags &= ~0x10;
      }
      p.vitalityDirty = true;
    } else if (p.shieldVitality > 1.0) {
      // Silent per-tick overshield decay (haloce.exe:0x004f0e20 §5.4): haloce.exe predicts
      // -1/1350 per tick locally, so do NOT emit "damaged", do NOT set vitalityDirty, and
      // do NOT spam 0x04 with apply_shield=1 every tick/second.
      p.shieldVitality = Math.fround(Math.max(1.0, p.shieldVitality - OVERSHIELD_DECAY_PER_TICK));
      if (p.shieldVitality <= 1.0) {
        p.damageFlags &= ~0x1000;
        p.lastSyncedShieldVitality = p.shieldVitality;
        this.pendingEvents.push({
          type: "vitality",
          playerIndex: p.playerIndex,
          objectIndex: p.objectIndex,
          bodyVitality: p.bodyVitality,
          shieldVitality: p.shieldVitality,
          damageFlags: p.damageFlags,
          shieldStunned: p.shieldRechargeDelay > 0,
          applyShield: false,
        });
      }
    }

    // Active Camo timer & 1/120 recovery/decay (FUN_00457a70, FUN_00514540, FUN_00519430)
    if (p.camoTimer > 0) {
      p.camoTimer -= 1;
      p.camoLevel = Math.fround(Math.min(1.0, p.camoLevel + ACTIVE_CAMO_RECOVERY_PER_TICK));
      p.camoVisibility = Math.fround(Math.max(0.05, 1.0 - p.camoLevel));
    } else if (p.camoLevel > 0.0) {
      p.camoLevel = Math.fround(Math.max(0.0, p.camoLevel - ACTIVE_CAMO_RECOVERY_PER_TICK));
      p.camoVisibility = Math.fround(Math.max(0.05, 1.0 - p.camoLevel));
    } else {
      p.camoVisibility = 1.0;
    }

    // Auto-pickup `eqip` spawners within pickup radius
    const r2 = EQUIPMENT_PICKUP_RADIUS * EQUIPMENT_PICKUP_RADIUS;
    for (const sp of this.equipmentSpawners) {
      if (!sp.active || !sp.activePermutation) continue;
      if (sp.activePermutation.itemClass !== "eqip") continue;
      const dx = p.position.x - sp.spawn.position.x;
      const dy = p.position.y - sp.spawn.position.y;
      const dz = p.position.z - sp.spawn.position.z;
      if (dx * dx + dy * dy + dz * dz > r2) continue;

      let picked = false;
      let vitalityModified = false;
      switch (sp.activePermutation.kind as EquipmentKind) {
        case "health_pack":
          if (p.bodyVitality < 1.0) {
            p.bodyVitality = 1.0;
            p.damageFlags &= ~0x04;
            p.vitalityDirty = true;
            vitalityModified = true;
            picked = true;
          }
          break;
        case "overshield":
          if ((this.gameVariant.flags & UNIVERSAL_FLAG_NO_SHIELDS) !== 0) {
            break;
          }
          p.shieldVitality = Math.max(1.0, p.shieldVitality);
          p.overshieldChargeTicks = OVERSHIELD_CHARGE_TICKS;
          p.damageFlags = (p.damageFlags & ~0x08) | 0x10 | 0x1000;
          p.vitalityDirty = true;
          vitalityModified = true;
          picked = true;
          break;
        case "active_camo":
          if ((this.gameVariant.flags & UNIVERSAL_FLAG_INVISIBLE_PLAYERS) !== 0) {
            break;
          }
          p.camoTimer = ACTIVE_CAMO_DURATION_TICKS;
          p.camoLevel = 1.0;
          p.camoBrokenTimer = 0;
          p.camoVisibility = 0.05;
          picked = true;
          break;
        case "frag_grenade":
          if ((this.gameVariant.flags & UNIVERSAL_FLAG_INFINITE_GRENADES) !== 0) {
            break;
          }
          if (p.grenadeCounts.frag < this.maxFragGrenades) {
            p.grenadeCounts.frag += 1;
            picked = true;
          }
          break;
        case "plasma_grenade":
          if ((this.gameVariant.flags & UNIVERSAL_FLAG_INFINITE_GRENADES) !== 0) {
            break;
          }
          if (p.grenadeCounts.plasma < this.maxPlasmaGrenades) {
            p.grenadeCounts.plasma += 1;
            picked = true;
          }
          break;
        default:
          break;
      }
      if (picked) {
        const respawnSec =
          sp.spawn.effectiveSpawnTimeSeconds > 0
            ? sp.spawn.effectiveSpawnTimeSeconds
            : DEFAULT_EQUIPMENT_RESPAWN_SECONDS;
        sp.active = false;
        sp.respawnTicks = respawnSec * 30;
        this.pendingEvents.push({
          type: "item_picked_up",
          playerIndex: p.playerIndex,
          playerObjectIndex: p.objectIndex,
          itemObjectId: sp.objectIndex,
          itemClass: "eqip",
          definitionIndex: sp.activePermutation.itemDatum,
          kind: sp.activePermutation.kind as EquipmentKind,
          count: 1,
          isSwap: false,
        });
        if (vitalityModified) {
          this.pendingEvents.push({
            type: "vitality",
            playerIndex: p.playerIndex,
            objectIndex: p.objectIndex,
            bodyVitality: p.bodyVitality,
            shieldVitality: p.shieldVitality,
            damageFlags: p.damageFlags,
          });
        }
      }
    }

    // Walk-over ammo scavenging from unattached ground weapons (both spawners and dropped weapons)
    // whose weaponTagDatum matches one of the player's carried ballistic weapons.
    for (const sp of this.equipmentSpawners) {
      if (!sp.active || !sp.activePermutation || sp.activePermutation.itemClass !== "weap") {
        continue;
      }
      const dx = p.position.x - sp.spawn.position.x;
      const dy = p.position.y - sp.spawn.position.y;
      const dz = p.position.z - sp.spawn.position.z;
      if (dx * dx + dy * dy + dz * dz > r2) continue;

      const carried = p.weapons.find(
        (w) =>
          w.definitionIndex === sp.activePermutation!.itemDatum &&
          !w.def.isBattery &&
          w.roundsReserve < w.def.magMax,
      );
      if (!carried) continue;

      const groundTotal = sp.activeWeaponAmmoReserve + sp.activeWeaponAmmoLoaded;
      if (groundTotal <= 0) continue;

      const space = carried.def.magMax - carried.roundsReserve;
      const roundsAdded = Math.min(groundTotal, space);
      if (roundsAdded <= 0) continue;

      carried.roundsReserve += roundsAdded;
      const fromUnloaded = Math.min(sp.activeWeaponAmmoReserve, roundsAdded);
      sp.activeWeaponAmmoReserve -= fromUnloaded;
      sp.activeWeaponAmmoLoaded -= roundsAdded - fromUnloaded;

      this.pendingEvents.push({
        type: "weapon_ammo_scavenged",
        playerIndex: p.playerIndex,
        objectIndex: p.objectIndex,
        weaponObjectId: carried.objectIndex,
        definitionIndex: carried.definitionIndex,
        magazineIndex: 0,
        roundsAdded,
        roundsReserve: carried.roundsReserve,
        isReloading: carried.reloadTimer > 0,
      });

      if (sp.activeWeaponAmmoReserve + sp.activeWeaponAmmoLoaded <= 0) {
        const respawnSec =
          sp.spawn.effectiveSpawnTimeSeconds > 0
            ? sp.spawn.effectiveSpawnTimeSeconds
            : DEFAULT_EQUIPMENT_RESPAWN_SECONDS;
        sp.active = false;
        sp.respawnTicks = respawnSec * 30;
        this.pendingEvents.push({
          type: "entity_despawned",
          kind: "weapon",
          objectIndex: sp.objectIndex,
        });
      }
    }

    for (let i = this.droppedWeapons.length - 1; i >= 0; i--) {
      const dw = this.droppedWeapons[i];
      if (dw.held) continue;
      const dx = p.position.x - dw.position.x;
      const dy = p.position.y - dw.position.y;
      const dz = p.position.z - dw.position.z;
      if (dx * dx + dy * dy + dz * dz > r2) continue;

      const carried = p.weapons.find(
        (w) =>
          w.definitionIndex === dw.definitionIndex &&
          !w.def.isBattery &&
          w.roundsReserve < w.def.magMax,
      );
      if (!carried) continue;

      let groundUnloaded = dw.roundsReserve ?? 0;
      let groundLoaded = dw.roundsLoaded ?? 0;
      const groundTotal = groundUnloaded + groundLoaded;
      if (groundTotal <= 0) continue;

      const space = carried.def.magMax - carried.roundsReserve;
      const roundsAdded = Math.min(groundTotal, space);
      if (roundsAdded <= 0) continue;

      carried.roundsReserve += roundsAdded;
      const fromUnloaded = Math.min(groundUnloaded, roundsAdded);
      groundUnloaded -= fromUnloaded;
      groundLoaded -= roundsAdded - fromUnloaded;
      dw.roundsReserve = groundUnloaded;
      dw.roundsLoaded = groundLoaded;

      this.pendingEvents.push({
        type: "weapon_ammo_scavenged",
        playerIndex: p.playerIndex,
        objectIndex: p.objectIndex,
        weaponObjectId: carried.objectIndex,
        definitionIndex: carried.definitionIndex,
        magazineIndex: 0,
        roundsAdded,
        roundsReserve: carried.roundsReserve,
        isReloading: carried.reloadTimer > 0,
      });

      if (groundUnloaded + groundLoaded <= 0) {
        this.droppedWeapons.splice(i, 1);
        this.freeObjectIndex(dw.objectIndex);
        this.pendingEvents.push({
          type: "entity_despawned",
          kind: "weapon",
          objectIndex: dw.objectIndex,
        });
      }
    }
  }

  trySwapGroundWeapon(p: PlayerWorldState): boolean {
    const r2 = EQUIPMENT_PICKUP_RADIUS * EQUIPMENT_PICKUP_RADIUS;

    type GroundCandidate =
      | { kind: "spawner"; sp: EquipmentSpawnerState; dist2: number }
      | { kind: "dropped"; index: number; dw: DroppedWeaponEntity; def: WeaponDef; dist2: number };

    let best: GroundCandidate | null = null;

    // 1. Check active scenario weapon spawners
    for (const sp of this.equipmentSpawners) {
      if (!sp.active || !sp.activePermutation || sp.activePermutation.itemClass !== "weap") {
        continue;
      }
      if (!sp.activeWeaponDef) continue;
      const dx = p.position.x - sp.spawn.position.x;
      const dy = p.position.y - sp.spawn.position.y;
      const dz = p.position.z - sp.spawn.position.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) continue;

      // Never pick up or swap a weapon the player is already holding (same objectIndex or definitionIndex).
      const alreadyHeld = p.weapons.some(
        (w) =>
          w.objectIndex === sp.objectIndex ||
          w.definitionIndex === sp.activeWeaponDef!.datum,
      );
      if (alreadyHeld) continue;

      if (!best || d2 < best.dist2) {
        best = { kind: "spawner", sp, dist2: d2 };
      }
    }

    // 2. Check unheld dropped weapons on the ground
    for (let i = 0; i < this.droppedWeapons.length; i++) {
      const dw = this.droppedWeapons[i];
      if (dw.held) continue;
      const dx = p.position.x - dw.position.x;
      const dy = p.position.y - dw.position.y;
      const dz = p.position.z - dw.position.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) continue;

      const wDef =
        this.combatConfig.weaponsByDatum.get(dw.definitionIndex) ??
        DEFAULT_COMBAT_CONFIG.weaponsByDatum.get(dw.definitionIndex);
      if (!wDef) continue;

      const alreadyHeld = p.weapons.some(
        (w) => w.objectIndex === dw.objectIndex || w.definitionIndex === dw.definitionIndex,
      );
      if (alreadyHeld) continue;

      if (!best || d2 < best.dist2) {
        best = { kind: "dropped", index: i, dw, def: wDef, dist2: d2 };
      }
    }

    if (!best) return false;

    // Remove the picked-up weapon from the ground list and bind its EXISTING
    // objectIndex into the player's inventory (no duplicate 0x20 weapon object).
    let groundObjIdx: number;
    let definitionIndex: number;
    let newWeaponState: WeaponRuntimeState;

    if (best.kind === "spawner") {
      const sp = best.sp;
      const wDef = sp.activeWeaponDef!;
      groundObjIdx = sp.objectIndex;
      definitionIndex = sp.activePermutation!.itemDatum;
      newWeaponState = {
        objectIndex: groundObjIdx,
        definitionIndex: wDef.datum,
        def: wDef,
        roundsLoaded: sp.activeWeaponAmmoLoaded,
        roundsReserve: sp.activeWeaponAmmoReserve,
        heat: 0,
        age: wDef.isBattery ? 1 : 0,
        reloadTimer: 0,
        fireCooldown: 0,
      };
      // Allocate a fresh objectIndex for the spawner when it respawns so it
      // never collides with the weapon now held by the player.
      const respawnSec =
        sp.spawn.effectiveSpawnTimeSeconds > 0
          ? sp.spawn.effectiveSpawnTimeSeconds
          : DEFAULT_EQUIPMENT_RESPAWN_SECONDS;
      sp.objectIndex = this.allocateObjectIndex();
      sp.active = false;
      sp.respawnTicks = respawnSec * 30;
    } else {
      const { index, dw, def } = best;
      groundObjIdx = dw.objectIndex;
      definitionIndex = dw.definitionIndex;
      this.droppedWeapons.splice(index, 1);
      newWeaponState = {
        objectIndex: groundObjIdx,
        definitionIndex: dw.definitionIndex,
        def,
        roundsLoaded: dw.roundsLoaded ?? (def.isBattery ? 0 : def.magSize),
        roundsReserve: dw.roundsReserve ?? (def.isBattery ? 0 : Math.max(0, def.magInitial - def.magSize)),
        heat: 0,
        age: dw.age ?? (def.isBattery ? 1 : 0),
        reloadTimer: 0,
        fireCooldown: 0,
      };
    }

    if (p.weapons.length < 2) {
      this.interruptWeaponReload(p, p.weapons[p.weaponIndex]);
      p.weapons.push(newWeaponState);
      p.weaponIndex = p.weapons.length - 1;
      this.pendingEvents.push({
        type: "item_picked_up",
        playerIndex: p.playerIndex,
        playerObjectIndex: p.objectIndex,
        itemObjectId: groundObjIdx,
        itemClass: "weap",
        definitionIndex,
        isSwap: false,
      });
    } else {
      const slot = Math.min(Math.max(p.weaponIndex, 0), p.weapons.length - 1);
      const prevWeapon = p.weapons[slot];
      this.interruptWeaponReload(p, prevWeapon);
      p.weapons[slot] = newWeaponState;
      if (prevWeapon) {
        this.trackDroppedWeapon({
          objectIndex: prevWeapon.objectIndex,
          definitionIndex: prevWeapon.definitionIndex,
          position: { x: p.position.x, y: p.position.y, z: p.position.z },
          held: false,
          isNetgameManaged: false,
          isObjective: false,
          roundsLoaded: prevWeapon.roundsLoaded,
          roundsReserve: prevWeapon.roundsReserve,
          age: prevWeapon.age,
        });
        this.pendingEvents.push({
          type: "weapon_swapped",
          playerIndex: p.playerIndex,
          objectIndex: p.objectIndex,
          activeSlot: slot,
          weaponObjectId: groundObjIdx,
          replacedWeaponObjectId: prevWeapon.objectIndex,
          isGroundSwap: true,
        });
      }
      this.pendingEvents.push({
        type: "item_picked_up",
        playerIndex: p.playerIndex,
        playerObjectIndex: p.objectIndex,
        itemObjectId: groundObjIdx,
        itemClass: "weap",
        definitionIndex,
        isSwap: !!prevWeapon,
        replacedWeaponObjectId: prevWeapon?.objectIndex,
      });
    }
    return true;
  }

  stepEquipmentSpawners(): void {
    for (const sp of this.equipmentSpawners) {
      if (sp.active) continue;
      sp.respawnTicks -= 1;
      if (sp.respawnTicks <= 0) {
        const perm = this.selectWeightedPermutation(sp.spawn.collection?.permutations ?? []);
        sp.activePermutation = perm;
        if (perm?.itemClass === "weap") {
          const wDef = this.combatConfig.weaponsByDatum.get(perm.itemDatum) ?? null;
          sp.activeWeaponDef = wDef;
          sp.activeWeaponAmmoLoaded = wDef ? wDef.magSize : 0;
          sp.activeWeaponAmmoReserve = wDef ? wDef.magInitial : 0;
        } else {
          sp.activeWeaponDef = null;
          sp.activeWeaponAmmoLoaded = 0;
          sp.activeWeaponAmmoReserve = 0;
        }
        sp.active = true;
        sp.respawnTicks = 0;
        if (perm && (perm.itemClass === "eqip" || perm.itemClass === "weap")) {
          this.pendingEvents.push({
            type: "item_spawned",
            itemObjectId: sp.objectIndex,
            itemClass: perm.itemClass,
            definitionIndex: perm.itemDatum,
            position: { ...sp.spawn.position },
            facing: sp.spawn.facing,
            roundsLoaded: perm.itemClass === "weap" ? sp.activeWeaponAmmoLoaded : undefined,
            roundsReserve: perm.itemClass === "weap" ? sp.activeWeaponAmmoReserve : undefined,
          });
        }
      }
    }
  }

  getPlayerScoresSnapshot(): number[] {
    const scores = new Array<number>(16).fill(0);
    for (const p of this.players.values()) {
      if (p.playerIndex >= 0 && p.playerIndex < 16) {
        scores[p.playerIndex] = p.score;
      }
    }
    return scores;
  }

  /**
   * `haloce.exe` `FUN_00472000` Slayer kill handicap speed multiplier (`player+0x6c`).
   */
  applySlayerHandicap(killer: PlayerWorldState, victim: PlayerWorldState): void {
    const prevK = killer.speedMultiplier;
    let kMult = killer.speedMultiplier;
    if (kMult >= 1.0) {
      kMult = Math.max(1.0, kMult - 0.15);
    } else {
      kMult -= 0.02;
    }
    killer.speedMultiplier = Math.fround(Math.max(0.9, kMult));
    if (killer.speedMultiplier !== prevK) {
      this.pendingEvents.push({
        type: "speed_multiplier_changed",
        playerIndex: killer.playerIndex,
        speedMultiplier: killer.speedMultiplier,
      });
    }

    const prevV = victim.speedMultiplier;
    let vMult = victim.speedMultiplier;
    if (vMult < 1.0) {
      vMult = Math.min(1.0, vMult + 0.1);
    } else {
      vMult += 0.1;
    }
    victim.speedMultiplier = Math.fround(Math.min(1.5, vMult));
    if (victim.speedMultiplier !== prevV) {
      this.pendingEvents.push({
        type: "speed_multiplier_changed",
        playerIndex: victim.playerIndex,
        speedMultiplier: victim.speedMultiplier,
      });
    }
  }

  /**
   * `haloce.exe` `FUN_00470ec0` trailing-player catchup speed multiplier (`player+0x6c`).
   */
  applyCatchupSpeed(p: PlayerWorldState, maxScore: number): void {
    const prev = p.speedMultiplier;
    const diff = maxScore - p.score;
    if (diff <= 0) {
      p.speedMultiplier = 1.0;
    } else if (diff === 1) {
      p.speedMultiplier = Math.fround(1.1);
    } else {
      p.speedMultiplier = Math.fround(1.2);
    }
    if (p.speedMultiplier !== prev) {
      this.pendingEvents.push({
        type: "speed_multiplier_changed",
        playerIndex: p.playerIndex,
        speedMultiplier: p.speedMultiplier,
      });
    }
  }

  private stepGametypeRulesForPlayer(p: PlayerWorldState): void {
    if (this.gametype === "oddball") {
      if (this.oddball.carrierPlayerIndex === null) {
        const dx = p.position.x - this.oddball.position.x;
        const dy = p.position.y - this.oddball.position.y;
        const dz = p.position.z - this.oddball.position.z;
        if (dx * dx + dy * dy + dz * dz <= EQUIPMENT_PICKUP_RADIUS * EQUIPMENT_PICKUP_RADIUS) {
          this.oddball.carrierPlayerIndex = p.playerIndex;
          p.holdingSkull = true;
        }
      }
      const prevSpeed = p.speedMultiplier;
      if (p.holdingSkull) {
        this.oddball.position = { ...p.position };
        p.speedMultiplier =
          this.oddballSpeedMode === "fast"
            ? Math.fround(1.25)
            : this.oddballSpeedMode === "slow"
              ? Math.fround(0.75)
              : 1.0;
        p.oddballHoldTicks += 1;
        if (p.oddballHoldTicks % ODDBALL_SCORE_INTERVAL_TICKS === 0) {
          p.score += 1;
          if (this.teamPlay || this.gameVariant.teams) {
            this.teamScores[p.team] = (this.teamScores[p.team] ?? 0) + 1;
          }
          this.pendingEvents.push({
            type: "gametype_event",
            gametype: "oddball",
            eventCode: 0x26,
            playerId: p.playerIndex,
            teamIndex: p.team,
            score: p.score,
          });
          this.pendingEvents.push({
            type: "sound_event",
            playerIndex: p.playerIndex,
            soundId: MP_SOUND_SCORE_CHIME,
          });
          this.pendingEvents.push({
            type: "scoreboard_updated",
            gametype: "oddball",
            playerScores: this.getPlayerScoresSnapshot(),
            teamScores: [...this.teamScores],
          });
        }
      } else {
        p.speedMultiplier = 1.0;
      }
      if (p.speedMultiplier !== prevSpeed) {
        this.pendingEvents.push({
          type: "speed_multiplier_changed",
          playerIndex: p.playerIndex,
          speedMultiplier: p.speedMultiplier,
        });
      }
    } else if (this.gametype === "ctf") {
      const pickupR2 = CTF_FLAG_PICKUP_RADIUS * CTF_FLAG_PICKUP_RADIUS;
      const captureR2 = CTF_FLAG_CAPTURE_RADIUS * CTF_FLAG_CAPTURE_RADIUS;
      const mustBeAtHome = this.gameVariant.ctf?.flagAtHomeToScore ?? true;
      for (const flag of this.ctfFlags.values()) {
        if (flag.carrierPlayerIndex === p.playerIndex) {
          flag.position = { ...p.position };
          const ownFlag = this.ctfFlags.get(p.team);
          if (ownFlag && (!mustBeAtHome || ownFlag.atHome)) {
            const dx = p.position.x - ownFlag.homePosition.x;
            const dy = p.position.y - ownFlag.homePosition.y;
            const dz = p.position.z - ownFlag.homePosition.z;
            if (dx * dx + dy * dy + dz * dz <= captureR2) {
              this.teamScores[p.team] = (this.teamScores[p.team] ?? 0) + 1;
              flag.carrierPlayerIndex = null;
              flag.position = { ...flag.homePosition };
              flag.atHome = true;
              flag.dropResetTicks = 0;
              this.pendingEvents.push({
                type: "gametype_event",
                gametype: "ctf",
                eventCode: 0x2d,
                playerId: p.playerIndex,
                teamIndex: p.team,
                score: this.teamScores[p.team],
              });
              this.pendingEvents.push({
                type: "sound_event",
                playerIndex: null,
                soundId: MP_SOUND_CTF_FLAG_CAPTURED,
              });
              this.pendingEvents.push({
                type: "scoreboard_updated",
                gametype: "ctf",
                playerScores: this.getPlayerScoresSnapshot(),
                teamScores: [...this.teamScores],
              });
            }
          }
          continue;
        }
        if (flag.carrierPlayerIndex !== null) continue;
        const dx = p.position.x - flag.position.x;
        const dy = p.position.y - flag.position.y;
        const dz = p.position.z - flag.position.z;
        if (dx * dx + dy * dy + dz * dz > pickupR2) continue;

        if (flag.team === p.team) {
          if (!flag.atHome) {
            flag.position = { ...flag.homePosition };
            flag.atHome = true;
            flag.dropResetTicks = 0;
            this.pendingEvents.push({
              type: "gametype_event",
              gametype: "ctf",
              eventCode: 0x2d,
              playerId: p.playerIndex,
              teamIndex: p.team,
              score: this.teamScores[p.team] ?? 0,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: null,
              soundId: MP_SOUND_CTF_FLAG_RETURNED,
            });
          }
        } else {
          flag.carrierPlayerIndex = p.playerIndex;
          flag.atHome = false;
          flag.dropResetTicks = 0;
          this.pendingEvents.push({
            type: "gametype_event",
            gametype: "ctf",
            eventCode: 0x2d,
            playerId: p.playerIndex,
            teamIndex: p.team,
            score: this.teamScores[p.team] ?? 0,
          });
          this.pendingEvents.push({
            type: "sound_event",
            playerIndex: null,
            soundId: MP_SOUND_CTF_FLAG_TAKEN,
          });
        }
      }
    }
  }

  stepGametypeWorld(): void {
    if (this.gametype === "ctf") {
      for (const flag of this.ctfFlags.values()) {
        if (!flag.atHome && flag.carrierPlayerIndex === null && flag.dropResetTicks > 0) {
          flag.dropResetTicks -= 1;
          if (flag.dropResetTicks <= 0) {
            flag.position = { ...flag.homePosition };
            flag.atHome = true;
            this.pendingEvents.push({
              type: "gametype_event",
              gametype: "ctf",
              eventCode: 0x2d,
              playerId: -1,
              teamIndex: flag.team,
              score: this.teamScores[flag.team] ?? 0,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: null,
              soundId: MP_SOUND_CTF_FLAG_RESET,
            });
          }
        }
      }
    } else if (this.gametype === "oddball") {
      if (this.oddball.carrierPlayerIndex === null && this.oddball.dropResetTicks > 0) {
        this.oddball.dropResetTicks -= 1;
        if (this.oddball.dropResetTicks <= 0) {
          this.oddball.position = { ...this.oddball.homePosition };
          this.pendingEvents.push({
            type: "gametype_event",
            gametype: "oddball",
            eventCode: 0x26,
            playerId: -1,
            teamIndex: 0,
            score: 0,
          });
          this.pendingEvents.push({
            type: "sound_event",
            playerIndex: null,
            soundId: MP_SOUND_OBJECTIVE_RESET,
          });
        }
      }
    } else if (this.gametype === "koth" && this.koth.hills.length > 0) {
      const hill = this.koth.hills[this.koth.activeHillIndex % this.koth.hills.length];
      const r2 = this.koth.hillRadius * this.koth.hillRadius;
      const occupants: PlayerWorldState[] = [];
      for (const p of this.players.values()) {
        if (p.dead) continue;
        const dx = p.position.x - hill.x;
        const dy = p.position.y - hill.y;
        if (dx * dx + dy * dy <= r2) {
          occupants.push(p);
        }
      }
      const isTeamGame = this.teamPlay || this.gameVariant.teams;
      let contested = false;
      if (isTeamGame) {
        const teamsPresent = new Set<number>();
        for (const p of occupants) teamsPresent.add(p.team);
        contested = teamsPresent.size > 1;
      } else {
        contested = occupants.length > 1;
      }
      this.koth.contested = contested;
      if (contested) {
        this.koth.hillState = KOTH_CONTESTED_STATE;
      } else if (occupants.length > 0) {
        this.koth.hillState = isTeamGame ? occupants[0].team + 1 : 1;
        if (isTeamGame) {
          const controllingTeam = occupants[0].team;
          const teamTicks = (this.koth.teamControlTicks[controllingTeam] ?? 0) + 1;
          this.koth.teamControlTicks[controllingTeam] = teamTicks;
          if (teamTicks % KOTH_SCORE_INTERVAL_TICKS === 0) {
            this.teamScores[controllingTeam] = (this.teamScores[controllingTeam] ?? 0) + 1;
          }
        }
        for (const p of occupants) {
          const ticks = (this.koth.controlTicks.get(p.playerIndex) ?? 0) + 1;
          this.koth.controlTicks.set(p.playerIndex, ticks);
          if (ticks % KOTH_SCORE_INTERVAL_TICKS === 0) {
            p.score += 1;
            this.pendingEvents.push({
              type: "gametype_event",
              gametype: "koth",
              eventCode: 0x26,
              playerId: p.playerIndex,
              teamIndex: p.team,
              score: p.score,
            });
            this.pendingEvents.push({
              type: "sound_event",
              playerIndex: p.playerIndex,
              soundId: MP_SOUND_SCORE_CHIME,
            });
            this.pendingEvents.push({
              type: "scoreboard_updated",
              gametype: "koth",
              playerScores: this.getPlayerScoresSnapshot(),
              teamScores: [...this.teamScores],
              hillState: this.koth.hillState,
            });
          }
        }
      } else {
        this.koth.hillState = 0;
      }
      if (this.koth.hillMoveIntervalTicks > 0) {
        this.koth.hillMoveTimer += 1;
        if (this.koth.hillMoveTimer >= this.koth.hillMoveIntervalTicks) {
          this.koth.hillMoveTimer = 0;
          this.koth.activeHillIndex = (this.koth.activeHillIndex + 1) % this.koth.hills.length;
        }
      }
    } else if (this.gametype === "race" && this.race.checkpoints.length > 0) {
      const cpCount = this.race.checkpoints.length;
      for (const p of this.players.values()) {
        if (p.dead) continue;
        const cp = this.race.checkpoints[p.raceNextCheckpoint % cpCount];
        const dx = p.position.x - cp.x;
        const dy = p.position.y - cp.y;
        const dz = Math.abs(p.position.z - cp.z);
        const inVehicle = p.vehicleId !== null;
        const hit = inVehicle
          ? dx * dx + dy * dy + dz * dz <= RACE_VEHICLE_TRIGGER_RADIUS * RACE_VEHICLE_TRIGGER_RADIUS
          : dx * dx + dy * dy <= RACE_FOOT_TRIGGER_RADIUS_H * RACE_FOOT_TRIGGER_RADIUS_H &&
            dz <= RACE_FOOT_TRIGGER_RADIUS_Z;
        if (hit) {
          p.raceCheckpointsPassed += 1;
          p.raceNextCheckpoint = (p.raceNextCheckpoint + 1) % cpCount;
          if (p.playerIndex >= 0 && p.playerIndex < 16) {
            this.race.checkpointIndices[p.playerIndex] = p.raceNextCheckpoint;
          }
          if (p.raceNextCheckpoint === 0) {
            const lapTicks = this.gameTick - p.raceLapStartTick;
            p.raceLapStartTick = this.gameTick;
            p.raceLap += 1;
            p.score = p.raceLap;
            if (p.playerIndex >= 0 && p.playerIndex < 16) {
              this.race.laps[p.playerIndex] = p.raceLap;
            }
            if (p.raceBestLapTicks === 0 || lapTicks < p.raceBestLapTicks) {
              p.raceBestLapTicks = lapTicks;
              if (p.playerIndex >= 0 && p.playerIndex < 16) {
                this.race.bestLapTicks[p.playerIndex] = lapTicks;
              }
              this.pendingEvents.push({
                type: "gametype_event",
                gametype: "race",
                eventCode: 0x26,
                playerId: p.playerIndex,
                teamIndex: p.team,
                score: lapTicks,
              });
            }
            this.pendingEvents.push({
              type: "gametype_event",
              gametype: "race",
              eventCode: 0x16,
              playerId: p.playerIndex,
              teamIndex: p.team,
              score: p.raceLap,
            });
            this.pendingEvents.push({
              type: "scoreboard_updated",
              gametype: "race",
              playerScores: [...this.race.laps],
              teamScores: [...this.teamScores],
              raceBestLapTicks: [...this.race.bestLapTicks],
              raceCheckpoints: [...this.race.checkpointIndices],
            });
          }
        }
      }
    } else if (this.gametype === "slayer" && this.catchupSpeedEnabled) {
      let maxScore = -Infinity;
      for (const p of this.players.values()) {
        if (p.score > maxScore) maxScore = p.score;
      }
      if (Number.isFinite(maxScore)) {
        for (const p of this.players.values()) {
          this.applyCatchupSpeed(p, maxScore);
        }
      }
    }
  }

  getPlayerCameraZ(p: PlayerWorldState): number {
    return Math.fround(
      p.position.z +
        this.physics.standingCameraHeight * (1 - p.crouchScale) +
        this.physics.crouchingCameraHeight * p.crouchScale,
    );
  }

  getPlayerEyePosition(p: PlayerWorldState): Vec3 {
    return {
      x: p.position.x,
      y: p.position.y,
      z: this.getPlayerCameraZ(p),
    };
  }

  aimNormal(p: PlayerWorldState): Vec3 {
    const cosP = Math.cos(p.pitch);
    return {
      x: Math.cos(p.yaw) * cosP,
      y: Math.sin(p.yaw) * cosP,
      z: Math.sin(p.pitch),
    };
  }
}
