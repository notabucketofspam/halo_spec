import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parseMapVehicles, SbspFloorSampler } from "../src/game/bsp.js";
import {
  MSG_OBJECT_DELETE,
  MSG_PLAYER_UNIT_BIND,
  MSG_UNIT_CREATE,
  MSG_UNIT_UPDATE,
  MSG_WEAPON_CREATE,
  decodePlayerUnitBind08,
  decodeUnitCreate1d,
  decodeUnitUpdate04,
} from "../src/game/messages.js";
import { buildPlayerRespawnPackets } from "../src/game/snapshot.js";
import {
  VEHICLE_SPLATTER_COOLDOWN_TICKS,
  WorldState,
} from "../src/game/world.js";

function findBloodgulchMap(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "../maps/bloodgulch.map"),
    path.resolve(process.cwd(), "maps/bloodgulch.map"),
    "f:/Users/Onion/source/repos/halo_spec/maps/bloodgulch.map",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

describe("Respawn HUD/Vitality & Vehicle Splatter Fixes", () => {
  it("respawn sequence restores full vitality (1.0) cleanly with no stale post-spawn low-health 0x04", () => {
    const world = new WorldState(null, { respawnDelayTicks: 30 });
    const killer = world.spawnPlayer(0, "Killer", 0);
    const victim = world.spawnPlayer(1, "Victim", 1);
    const oldObj = victim.objectIndex;

    // Deal non-lethal shield-depleting damage first, then lethal damage so damageFlags & stun are dirty
    world.applyDamage(victim, 80, { attackerIndex: killer.playerIndex, cause: "bullet" });
    assert.equal(victim.dead, false);
    assert.ok((victim.damageFlags & 0x08) !== 0, "shield_depleted flag set before death");
    assert.ok(victim.shieldRechargeDelay > 0, "shield stun active before death");

    world.applyDamage(victim, 100, { attackerIndex: killer.playerIndex, cause: "bullet" });
    assert.equal(victim.dead, true);
    world.drainEvents();

    // Advance through respawn timer
    let respawnEvent: Extract<ReturnType<WorldState["drainEvents"]>[number], { type: "respawned" }> | undefined;
    for (let i = 0; i < 300; i++) {
      world.stepRespawns();
      const evs = world.drainEvents();
      const r = evs.find((e) => e.type === "respawned");
      if (r && r.type === "respawned") {
        respawnEvent = r;
        break;
      }
    }
    assert.ok(respawnEvent, "victim should respawn after respawnTimer expires");
    assert.notEqual(respawnEvent.newObjectIndex, oldObj);

    // Server-side player vitality & flags must be fully restored
    assert.equal(victim.dead, false);
    assert.equal(victim.bodyVitality, 1.0);
    assert.equal(victim.shieldVitality, 1.0);
    assert.equal(victim.damageFlags, 0);
    assert.equal(victim.shieldRechargeDelay, 0);
    assert.equal(victim.vitalityDirty, false);
    assert.equal(victim.overshieldChargeTicks, 0);

    // Emitted respawn packet sequence: 0x20 weapons -> 0x1d unit -> 0x08 bind -> 0x04 full vitality
    const packets = buildPlayerRespawnPackets(
      world,
      victim,
      respawnEvent.newObjectIndex,
      respawnEvent.spawnPoint,
    );
    assert.equal(
      packets.some((p) => p.msgId === MSG_OBJECT_DELETE),
      false,
      "respawn must never emit 0x00 Object Delete",
    );

    const idx1d = packets.findIndex((p) => p.msgId === MSG_UNIT_CREATE);
    const idx08 = packets.findIndex((p) => p.msgId === MSG_PLAYER_UNIT_BIND);
    const idx04 = packets.findIndex((p) => p.msgId === MSG_UNIT_UPDATE);
    const last20 = packets.map((p) => p.msgId).lastIndexOf(MSG_WEAPON_CREATE);
    assert.ok(last20 >= 0 && last20 < idx1d, "0x20 weapons must precede 0x1d");
    assert.ok(idx1d >= 0 && idx1d < idx08, "0x1d must precede 0x08");
    assert.ok(idx08 >= 0 && idx08 < idx04, "0x08 must precede full-vitality 0x04");

    const dec1d = decodeUnitCreate1d(packets[idx1d].payload);
    assert.ok(dec1d);
    assert.equal(dec1d.objectIndex, respawnEvent.newObjectIndex);
    assert.equal(dec1d.healthQuantized, 7);
    assert.equal(dec1d.shieldQuantized, 0x15);
    assert.equal(dec1d.flag16, false);

    const dec08 = decodePlayerUnitBind08(packets[idx08].payload);
    assert.ok(dec08);
    assert.equal(dec08.bipedObjectIndex, respawnEvent.newObjectIndex);
    assert.equal(dec08.field2, victim.team);

    const dec04 = decodeUnitUpdate04(packets[idx04].payload);
    assert.ok(dec04);
    assert.equal(dec04.objectIndex, respawnEvent.newObjectIndex);
    assert.equal(dec04.headerFlag1, true);
    assert.equal(dec04.headerFlag2, true);
    assert.equal(dec04.healthQuantized, 7);
    assert.equal(dec04.shieldQuantized, 0x15);
    assert.equal(dec04.shieldStunned, false);

    // Stepping the respawned player must NOT emit any stale low-health/vitality events
    for (let t = 0; t < 15; t++) {
      world.stepPlayer(victim.playerIndex);
      const postEvs = world.drainEvents();
      assert.equal(
        postEvs.some((e) => e.type === "vitality" || e.type === "damaged"),
        false,
        "no stale vitality/damaged events should fire after respawn",
      );
    }
  });

  it("Blood Gulch Warthog and Ghost splatter enemy bipeds at normal speed, while slow/stationary vehicles deal 0 damage", () => {
    const mapPath = findBloodgulchMap();
    if (!mapPath) {
      return;
    }
    const mapBuf = fs.readFileSync(mapPath);
    const bsp = SbspFloorSampler.fromMapFile(mapPath);
    const vehData = parseMapVehicles(mapBuf);

    for (const kind of ["warthog", "ghost"] as const) {
      const world = new WorldState(bsp);
      const vehs = vehData.spawns.map((s) => world.spawnVehicle(s));
      const veh = vehs.find((v) => v.def.name.includes(kind));
      assert.ok(veh, `expected ${kind} on Blood Gulch`);

      const startFloor = bsp.sampleFloor(65, -120, 5, 10);
      assert.ok(startFloor);
      veh.position = { x: 65, y: -120, z: startFloor.z + 0.5 };
      veh.forward = { x: 1, y: 0, z: 0 };
      veh.up = { x: 0, y: 0, z: 1 };
      veh.velocity = { x: 0, y: 0, z: 0 };
      veh.angularVelocity = { x: 0, y: 0, z: 0 };
      veh.atRest = false;

      const driver = world.spawnPlayer(0, "Driver", 0);
      const victim = world.spawnPlayer(1, "Victim", 1);
      veh.occupants[0] = driver.playerIndex;
      driver.vehicleId = veh.id;
      driver.seatIndex = 0;
      driver.yaw = 0;
      driver.pitch = 0;

      // Settle vehicle onto ground
      for (let i = 0; i < 15; i++) {
        world.tick();
      }
      world.drainEvents();

      // 1. Stationary / slow vehicle must deal 0 splatter damage
      const nearFloor = bsp.sampleFloor(veh.position.x + 1.1, veh.position.y, veh.position.z + 2, 10);
      assert.ok(nearFloor);
      victim.position = { x: veh.position.x + 1.1, y: veh.position.y, z: nearFloor.z };
      victim.floorZ = nearFloor.z;
      veh.velocity = { x: 0.03, y: 0, z: 0 };
      driver.digitalThrottle = { forward: false, back: false, left: false, right: false };
      for (let i = 0; i < 5; i++) {
        world.tick();
      }
      assert.equal(victim.dead, false, `slow ${kind} must not splatter`);
      assert.equal(victim.bodyVitality, 1.0);
      assert.equal(victim.shieldVitality, 1.0);
      world.drainEvents();

      // 2. Normal-speed Warthog/Ghost driving into standing enemy biped splatters and credits driver
      const targetFloor = bsp.sampleFloor(veh.position.x + 8, veh.position.y, veh.position.z + 2, 10);
      assert.ok(targetFloor);
      victim.position = { x: veh.position.x + 8, y: veh.position.y, z: targetFloor.z };
      victim.floorZ = targetFloor.z;
      victim.vx = 0;
      victim.vy = 0;
      victim.vz = 0;
      driver.digitalThrottle = { forward: true, back: false, left: false, right: false };

      let diedEvent: Extract<ReturnType<WorldState["drainEvents"]>[number], { type: "died" }> | undefined;
      for (let t = 0; t < 150; t++) {
        driver.yaw = Math.atan2(victim.position.y - veh.position.y, victim.position.x - veh.position.x);
        world.tick();
        const evs = world.drainEvents();
        const d = evs.find((e) => e.type === "died");
        if (d && d.type === "died") {
          diedEvent = d;
          break;
        }
      }
      assert.ok(diedEvent, `${kind} at normal speed must splatter enemy biped`);
      assert.equal(victim.dead, true);
      assert.equal(diedEvent.cause, "splatter");
      assert.equal(diedEvent.attackerId, driver.playerIndex);
      assert.equal(driver.kills, 1);
    }
  });

  it("advanceGameTick() expires 90-tick post-exit self-splatter grace so previously exited vehicles can splatter again", () => {
    const mapPath = findBloodgulchMap();
    if (!mapPath) {
      return;
    }
    const mapBuf = fs.readFileSync(mapPath);
    const bsp = SbspFloorSampler.fromMapFile(mapPath);
    const vehData = parseMapVehicles(mapBuf);

    const world = new WorldState(bsp);
    const vehs = vehData.spawns.map((s) => world.spawnVehicle(s));
    const hog = vehs.find((v) => v.def.name.includes("warthog"))!;
    const startFloor = bsp.sampleFloor(65, -120, 5, 10)!;
    hog.position = { x: 65, y: -120, z: startFloor.z + 0.5 };
    hog.forward = { x: 1, y: 0, z: 0 };
    hog.up = { x: 0, y: 0, z: 1 };
    hog.atRest = false;

    const driver = world.spawnPlayer(0, "Driver", 0);
    const victim = world.spawnPlayer(1, "Victim", 1);
    hog.occupants[0] = driver.playerIndex;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;

    // Victim exited this exact Warthog at tick 0
    victim.lastVehicleId = hog.id;
    victim.lastVehicleExitTick = 0;

    // Advance past 90-tick grace using live-server advanceGameTick()
    for (let i = 0; i <= VEHICLE_SPLATTER_COOLDOWN_TICKS; i++) {
      world.advanceGameTick();
    }

    const vicFloor = bsp.sampleFloor(hog.position.x + 8, hog.position.y, hog.position.z + 2, 10)!;
    victim.position = { x: hog.position.x + 8, y: hog.position.y, z: vicFloor.z };
    victim.floorZ = vicFloor.z;
    driver.digitalThrottle = { forward: true, back: false, left: false, right: false };

    for (let t = 0; t < 150 && !victim.dead; t++) {
      driver.yaw = Math.atan2(victim.position.y - hog.position.y, victim.position.x - hog.position.x);
      world.stepVehicles();
      world.stepPlayer(victim.playerIndex);
    }
    assert.equal(victim.dead, true, "Warthog must splatter victim after 90-tick post-exit grace expires");
    assert.equal(driver.kills, 1);
  });
});
