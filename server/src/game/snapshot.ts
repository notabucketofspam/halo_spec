/**
 * Two-pass initial world snapshot builder matching `haloceded.exe` `FUN_004cd230` -> `FUN_004ca570`
 * -> `FUN_004ca2f0` -> `FUN_004ca230` (HALO_CE_NETWORK_SPEC.md §3.3).
 *
 * Exact post-`CH0 0x1a` order:
 * 1. `0x36` MOTD (unicast)
 * 2. Pass 1 (`0x20`): ALL server-owned weapons first (map spawners + existing players' weapons)
 * 3. Pass 2 (`0x1d` / `0x1c` / `0x1f` / `0x1e`): existing live bipeds, vehicles, equipment, projectiles
 * 4. Existing players: `0x07` -> `0x15` -> `0x08`
 * 5. `0x10` Slayer scoreboard (field 0 = teamScores, field 1 = playerScores)
 * 6. New player registration (joining peer + broadcast): `0x07` + `0x15`
 * 7. New player spawn (joining peer + broadcast): `0x20` -> `0x1d` -> `0x08`
 * 8. Initial `0x26` action baseline (unicast)
 */

import {
  NETWORK_OBJECT_INDEX_NONE,
  encodeCtfScoreboard11,
  encodeItemCreate1f,
  encodeKothScoreboard13,
  encodeMotd36,
  encodeOddballScoreboard12,
  encodePlayerAdd07,
  encodePlayerStats15,
  encodePlayerUnitBind08,
  encodeRaceScoreboard14,
  encodeRemotePlayerActionUpdate26,
  encodeSlayerScoreboard10,
  encodeUnitCreate1d,
  encodeUnitUpdate04,
  encodeVehicleCreate1c,
  encodeVehicleCreate1e,
  encodeWeaponCreate20,
  resolvePlayerArmorChangeColors,
} from "./messages.js";
import type { PlayerWorldState, WorldState } from "./world.js";
import type { Vec3 } from "../net/codecs.js";

export interface SnapshotPacket {
  msgId: number;
  payload: Buffer;
}

export interface InitialSnapshotPlan {
  /** Unicast packets sent only to the joining peer (steps 1–5). */
  unicastPackets: SnapshotPacket[];
  /** New-player registration & spawn packets sent to joining peer AND all existing ready peers (steps 6–7). */
  broadcastPackets: SnapshotPacket[];
  /** Optional initial `0x26` action baseline sent unicast to the joining peer (step 8). */
  initialAction26?: SnapshotPacket;
  /** Newly spawned player state. */
  spawned: PlayerWorldState;
}

export function buildWeaponBindFields(p: PlayerWorldState): {
  weaponObjectIndices: [number, number, number, number];
  activeWeaponIndex: number;
} {
  const weaponObjectIndices: [number, number, number, number] = [
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
    NETWORK_OBJECT_INDEX_NONE,
  ];
  for (let i = 0; i < Math.min(4, p.weapons.length); i++) {
    weaponObjectIndices[i] = p.weapons[i]?.objectIndex ?? NETWORK_OBJECT_INDEX_NONE;
  }
  const activeWeaponIndex = p.weapons[p.weaponIndex] ? p.weaponIndex : 0xffff;
  return { weaponObjectIndices, activeWeaponIndex };
}

export function buildPlayerWeaponCreatePackets(p: PlayerWorldState): SnapshotPacket[] {
  const netPlayerIndex = p.playerIndex + 1;
  return p.weapons.map((w) => {
    const ageDepletion = w.def.isBattery ? Math.max(0, Math.min(1, 1 - w.age)) : 0;
    const ageQuantized = Math.max(0, Math.min(63, Math.round(ageDepletion * 63)));
    return {
      msgId: 0x20,
      payload: encodeWeaponCreate20({
        definitionIndex: w.definitionIndex,
        objectIndex: w.objectIndex,
        playerIndex: netPlayerIndex,
        parentObjectIndex: p.objectIndex,
        position: p.position,
        velocity: { x: 0, y: 0, z: 0 },
        roundsLoaded: w.roundsLoaded,
        roundsReserve: w.roundsReserve,
        field13: ageQuantized,
      }),
    };
  });
}

/**
 * Builds the complete two-pass initial world snapshot for a newly ready client (`CH0 0x1a`).
 */
export function buildInitialSnapshotPlan(
  world: WorldState,
  joiningSlotIndex: number,
  playerName: string,
  playerTeam: number,
  motdText: string,
  snapshotSteps = 7,
  playerColor = 0,
): InitialSnapshotPlan {
  const unicastPackets: SnapshotPacket[] = [];
  const broadcastPackets: SnapshotPacket[] = [];

  // Snapshot existing players BEFORE spawning the joining player.
  const existingPlayers = world.getAllPlayers();

  // 1. MOTD (0x36)
  if (snapshotSteps >= 1) {
    unicastPackets.push({ msgId: 0x36, payload: encodeMotd36(motdText) });
  }

  // 2. Pass 1 (`object_type_mask = 0x04`): ALL server-owned weapons (`0x20`) FIRST
  for (const sp of world.equipmentSpawners) {
    if (!sp.active || !sp.activePermutation || sp.activePermutation.itemClass !== "weap") {
      continue;
    }
    const facing = {
      x: Math.cos(sp.spawn.facing),
      y: Math.sin(sp.spawn.facing),
      z: 0,
    };
    unicastPackets.push({
      msgId: 0x20,
      payload: encodeWeaponCreate20({
        definitionIndex: sp.activePermutation.itemDatum,
        objectIndex: sp.objectIndex,
        playerIndex: 0,
        parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
        facing,
        position: sp.spawn.position,
        roundsLoaded: sp.activeWeaponAmmoLoaded,
        roundsReserve: sp.activeWeaponAmmoReserve,
      }),
    });
  }
  for (const dw of world.droppedWeapons) {
    if (dw.held) continue;
    unicastPackets.push({
      msgId: 0x20,
      payload: encodeWeaponCreate20({
        definitionIndex: dw.definitionIndex,
        objectIndex: dw.objectIndex,
        playerIndex: 0,
        parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
        position: dw.position,
        roundsLoaded: dw.roundsLoaded ?? 0,
        roundsReserve: dw.roundsReserve ?? 0,
      }),
    });
  }
  if (snapshotSteps >= 6) {
    for (const existing of existingPlayers) {
      if (existing.dead) continue;
      unicastPackets.push(...buildPlayerWeaponCreatePackets(existing));
    }
  }
  for (const veh of world.getAllVehicles()) {
    for (const w of veh.weapons) {
      unicastPackets.push({
        msgId: 0x20,
        payload: encodeWeaponCreate20({
          definitionIndex: w.definitionIndex,
          objectIndex: w.objectIndex,
          playerIndex: 0,
          parentObjectIndex: veh.objectIndex,
          position: veh.position,
          velocity: veh.velocity,
          roundsLoaded: w.roundsLoaded,
          roundsReserve: w.roundsReserve,
        }),
      });
    }
  }

  // 3. Pass 2 (`object_type_mask = 0x2b`): `0x1d` bipeds, `0x1c` vehicles, `0x1f` equipment, `0x1e` projectiles
  if (snapshotSteps >= 5) {
    for (const existing of existingPlayers) {
      if (existing.dead) continue;
      const healthQuantized = Math.max(0, Math.min(7, Math.round(existing.bodyVitality * 7)));
      const shieldQuantized = Math.max(0, Math.min(63, Math.round(existing.shieldVitality * 0x15)));
      unicastPackets.push({
        msgId: 0x1d,
        payload: encodeUnitCreate1d({
          objectIndex: existing.objectIndex,
          playerIndex: existing.playerIndex + 1,
          facing: { x: Math.cos(existing.yaw), y: Math.sin(existing.yaw), z: 0 },
          changeColors: resolvePlayerArmorChangeColors(
            existing.colorIndex,
            existing.team,
            world.teamPlay,
          ),
          position: existing.position,
          velocity: { x: existing.vx, y: existing.vy, z: existing.vz },
          grenades: existing.grenadeCounts,
          healthQuantized,
          shieldQuantized,
          flag16: existing.shieldRechargeDelay > 0,
        }),
      });
    }
  }

  for (const veh of world.getAllVehicles()) {
    unicastPackets.push({
      msgId: 0x1c,
      payload: encodeVehicleCreate1c({
        definitionIndex: veh.def.datum,
        objectIndex: veh.objectIndex,
        playerIndex: 0,
        parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
        weaponObjectIndices: veh.weaponObjectIndices,
        forward: veh.forward,
        up: veh.up,
        angularVelocity: veh.angularVelocity,
        position: veh.position,
        velocity: veh.velocity,
      }),
    });
  }

  for (const sp of world.equipmentSpawners) {
    if (!sp.active || !sp.activePermutation || sp.activePermutation.itemClass !== "eqip") {
      continue;
    }
    const facing = {
      x: Math.cos(sp.spawn.facing),
      y: Math.sin(sp.spawn.facing),
      z: 0,
    };
    unicastPackets.push({
      msgId: 0x1f,
      payload: encodeItemCreate1f({
        definitionIndex: sp.activePermutation.itemDatum,
        objectIndex: sp.objectIndex,
        playerIndex: 0,
        parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
        facing,
        position: sp.spawn.position,
      }),
    });
  }

  for (const proj of world.activeProjectiles) {
    if (proj.dead || !proj.usesObjectIndex) continue;
    const projObjIndex = proj.id & 0x1ff;
    if (projObjIndex < 1 || projObjIndex > 510) continue;
    unicastPackets.push({
      msgId: 0x1e,
      payload: encodeVehicleCreate1e({
        definitionIndex: proj.def.datum,
        objectIndex: projObjIndex,
        playerIndex: proj.ownerIndex + 1,
        parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
        position: proj.position,
        velocity: proj.velocity,
      }),
    });
  }

  // 4. Existing ready players: `0x07` -> `0x15` -> `0x08` (never send `0x1b` on spawn/snapshot — `0x1b` is Unit Drop Weapon)
  for (const existing of existingPlayers) {
    const netPlayerIndex = existing.playerIndex + 1;
    if (snapshotSteps >= 3) {
      unicastPackets.push({
        msgId: 0x07,
        payload: encodePlayerAdd07({
          machineSlot: existing.playerIndex,
          playerDatum: (0xe1000000 + existing.playerIndex) >>> 0,
          playerIndex: netPlayerIndex,
          playerInfo: existing.team,
        }),
      });
    }
    if (snapshotSteps >= 4) {
      const existingStats14 = new Array<number>(14).fill(0);
      existingStats14[0] = existing.kills;
      existingStats14[8] = existing.betrayals;
      existingStats14[9] = existing.deaths;
      existingStats14[10] = existing.suicides;
      unicastPackets.push({
        msgId: 0x15,
        payload: encodePlayerStats15({
          playerIndex: netPlayerIndex,
          stats14: existingStats14,
          realVal: existing.speedMultiplier,
        }),
      });
    }
    if (snapshotSteps >= 6 && !existing.dead) {
      const weaponBind = buildWeaponBindFields(existing);
      const seatedVeh =
        existing.vehicleId !== null ? world.getVehicle(existing.vehicleId) : undefined;
      const parentObjIdx = seatedVeh ? seatedVeh.objectIndex : NETWORK_OBJECT_INDEX_NONE;
      const seatIdx = seatedVeh && existing.seatIndex >= 0 ? existing.seatIndex : 0xffff;
      unicastPackets.push({
        msgId: 0x08,
        payload: encodePlayerUnitBind08({
          playerIndex: netPlayerIndex,
          bipedObjectIndex: existing.objectIndex,
          parentObjectIndex: parentObjIdx,
          field4: seatIdx,
          weaponObjectIndices: weaponBind.weaponObjectIndices,
          activeWeaponIndex: weaponBind.activeWeaponIndex,
        }),
      });
    }
  }

  // 5. Active gametype scoreboard (`0x10`–`0x14`)
  if (snapshotSteps >= 2) {
    if (world.gametype === "ctf") {
      unicastPackets.push({
        msgId: 0x11,
        payload: encodeCtfScoreboard11({
          teamScores: [world.teamScores[0] ?? 0, world.teamScores[1] ?? 0],
          flagState: 0,
        }),
      });
    } else if (world.gametype === "oddball") {
      const scores = world.getPlayerScoresSnapshot();
      unicastPackets.push({
        msgId: 0x12,
        payload: encodeOddballScoreboard12({
          scoresA: scores,
          scoresB: scores,
          scoresC: scores,
        }),
      });
    } else if (world.gametype === "koth") {
      unicastPackets.push({
        msgId: 0x13,
        payload: encodeKothScoreboard13({
          scores: world.getPlayerScoresSnapshot(),
          hillState: world.koth.hillState,
        }),
      });
    } else if (world.gametype === "race") {
      unicastPackets.push({
        msgId: 0x14,
        payload: encodeRaceScoreboard14({
          laps: Array.from(world.race.laps),
          bestLapTicks: Array.from(world.race.bestLapTicks),
          checkpoints: Array.from(world.race.checkpointIndices),
        }),
      });
    } else {
      const { teamScores, playerScores } = world.getSlayerScores();
      unicastPackets.push({
        msgId: 0x10,
        payload: encodeSlayerScoreboard10(teamScores, playerScores),
      });
    }
  }

  // 6. New player registration (`0x07` + `0x15`)
  const spawned = world.spawnPlayer(joiningSlotIndex, playerName, playerTeam, playerColor);
  const newNetPlayerIndex = spawned.playerIndex + 1;
  if (snapshotSteps >= 3) {
    broadcastPackets.push({
      msgId: 0x07,
      payload: encodePlayerAdd07({
        machineSlot: spawned.playerIndex,
        playerDatum: (0xe1000000 + spawned.playerIndex) >>> 0,
        playerIndex: newNetPlayerIndex,
        playerInfo: spawned.team,
      }),
    });
  }
  if (snapshotSteps >= 4) {
    broadcastPackets.push({
      msgId: 0x15,
      payload: encodePlayerStats15({
        playerIndex: newNetPlayerIndex,
        realVal: spawned.speedMultiplier,
      }),
    });
  }

  // 7. New player spawn: `0x20` (weapons) -> `0x1d` (biped) -> `0x08` (bind)
  if (snapshotSteps >= 6) {
    broadcastPackets.push(...buildPlayerWeaponCreatePackets(spawned));
  }
  if (snapshotSteps >= 5) {
    const healthQuantized = Math.max(0, Math.min(7, Math.round(spawned.bodyVitality * 7)));
    const shieldQuantized = Math.max(0, Math.min(63, Math.round(spawned.shieldVitality * 0x15)));
    broadcastPackets.push({
      msgId: 0x1d,
      payload: encodeUnitCreate1d({
        objectIndex: spawned.objectIndex,
        playerIndex: newNetPlayerIndex,
        facing: { x: Math.cos(spawned.yaw), y: Math.sin(spawned.yaw), z: 0 },
        changeColors: resolvePlayerArmorChangeColors(
          spawned.colorIndex,
          spawned.team,
          world.teamPlay,
        ),
        position: spawned.position,
        velocity: { x: 0, y: 0, z: 0 },
        grenades: spawned.grenadeCounts,
        healthQuantized,
        shieldQuantized,
      }),
    });
  }
  if (snapshotSteps >= 6) {
    const weaponBind = buildWeaponBindFields(spawned);
    broadcastPackets.push({
      msgId: 0x08,
      payload: encodePlayerUnitBind08({
        playerIndex: newNetPlayerIndex,
        bipedObjectIndex: spawned.objectIndex,
        field2: spawned.team,
        parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
        field4: 0xffff,
        weaponObjectIndices: weaponBind.weaponObjectIndices,
        activeWeaponIndex: weaponBind.activeWeaponIndex,
      }),
    });
  }

  // 8. Initial `0x26` action baseline (unicast)
  const initialAction26: SnapshotPacket | undefined =
    snapshotSteps >= 7
      ? {
          msgId: 0x26,
          payload: encodeRemotePlayerActionUpdate26(0, 0, 0, {
            playerIndex: newNetPlayerIndex,
            updateTickCount: 1,
            controlFlags: spawned.controlFlags,
            aimNormal: world.aimNormal(spawned),
            digitalThrottle: spawned.digitalThrottle,
            weaponIndex: spawned.weaponIndex,
            grenadeIndex: spawned.grenadeIndex,
          }),
        }
      : undefined;

  return {
    unicastPackets,
    broadcastPackets,
    initialAction26,
    spawned,
  };
}

/**
 * Builds the exact respawn packet sequence for a respawned player matching
 * initial spawn (`snapshot.ts` step 7) and `haloceded.exe:0x00472440`:
 * 1. `0x20` starting weapons (BEFORE biped and bind)
 * 2. `0x1d` unit create with explicit facing, full `healthQuantized`/`shieldQuantized`, `flag16 = false`
 * 3. `0x08` player unit bind with explicit `field2 = team`, `parentObjectIndex = 0`, `field4 = 0xffff`, weapons
 * 4. `0x04` full-vitality unit update (`headerFlag1 = true`, `headerFlag2 = true`, `shieldStunned = false`)
 *    so `haloce.exe` `FUN_0055eab0` populates `unit+0x540..0x54c` / `unit+0x53c` cleanly on the new biped.
 * Never emits `0x00` (Object Delete) for the dead corpse or `0x1b` (Unit Drop Weapon).
 */
export function buildPlayerRespawnPackets(
  world: WorldState,
  respawned: PlayerWorldState,
  newObjectIndex: number,
  spawnPoint: Vec3,
): SnapshotPacket[] {
  const out: SnapshotPacket[] = [];
  const netPlayerIndex = respawned.playerIndex + 1;
  const healthQuantized = Math.max(0, Math.min(7, Math.round(respawned.bodyVitality * 7)));
  const shieldQuantized = Math.max(0, Math.min(63, Math.round(respawned.shieldVitality * 0x15)));

  out.push(...buildPlayerWeaponCreatePackets(respawned));

  out.push({
    msgId: 0x1d,
    payload: encodeUnitCreate1d({
      objectIndex: newObjectIndex,
      playerIndex: netPlayerIndex,
      facing: { x: Math.cos(respawned.yaw), y: Math.sin(respawned.yaw), z: 0 },
      changeColors: resolvePlayerArmorChangeColors(
        respawned.colorIndex,
        respawned.team,
        world.teamPlay,
      ),
      position: {
        x: spawnPoint.x,
        y: spawnPoint.y,
        z: spawnPoint.z,
      },
      velocity: { x: 0, y: 0, z: 0 },
      grenades: respawned.grenadeCounts,
      healthQuantized,
      shieldQuantized,
      flag16: false,
    }),
  });

  const weaponBind = buildWeaponBindFields(respawned);
  out.push({
    msgId: 0x08,
    payload: encodePlayerUnitBind08({
      playerIndex: netPlayerIndex,
      bipedObjectIndex: newObjectIndex,
      field2: respawned.team,
      parentObjectIndex: NETWORK_OBJECT_INDEX_NONE,
      field4: 0xffff,
      weaponObjectIndices: weaponBind.weaponObjectIndices,
      activeWeaponIndex: weaponBind.activeWeaponIndex,
    }),
  });

  out.push({
    msgId: 0x04,
    payload: encodeUnitUpdate04({
      objectIndex: newObjectIndex,
      headerFlag1: true,
      headerFlag2: true,
      grenades: respawned.grenadeCounts,
      healthQuantized,
      shieldQuantized,
      shieldStunned: false,
    }),
  });

  return out;
}
