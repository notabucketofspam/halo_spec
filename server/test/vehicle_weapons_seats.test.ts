import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseMapVehicles, tryLoadMapFloorSampler } from "../src/game/bsp.js";
import {
  ACTION_EVENT_ENTER_VEHICLE_A,
  NETWORK_OBJECT_INDEX_NONE,
  decodePlayerActionEvent0a,
  decodeVehicleCreate1c,
  decodeWeaponCreate20,
  encodePlayerActionEvent0a,
} from "../src/game/messages.js";
import { buildInitialSnapshotPlan } from "../src/game/snapshot.js";
import {
  CONTROL_FLAG_ACTION,
  WorldState,
} from "../src/game/world.js";
import {
  CONTROL_FLAG_PRIMARY_TRIGGER,
  CONTROL_FLAG_SECONDARY_TRIGGER,
} from "../src/net/codecs.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BLOODGULCH_PATH = path.resolve(__dirname, "../../maps/bloodgulch.map");
const HAS_BLOODGULCH = fs.existsSync(BLOODGULCH_PATH);

describe("Fix #4 — Vehicle Built-In Weapons (0x20 -> 0x1c & Firing)", { skip: !HAS_BLOODGULCH }, () => {
  it("parses built-in weapon tags for Blood Gulch vehicles (Warthog, Ghost, Scorpion, Banshee)", () => {
    const buf = fs.readFileSync(BLOODGULCH_PATH);
    const parsed = parseMapVehicles(buf);

    const byName = (substr: string) =>
      parsed.palette.find((v) => v.name.toLowerCase().includes(substr));

    const warthog = byName("mp_warthog");
    const ghost = byName("ghost_mp");
    const scorpion = byName("scorpion_mp");
    const banshee = byName("banshee_mp");

    assert.ok(warthog, "expected mp_warthog in palette");
    assert.ok(ghost, "expected ghost_mp in palette");
    assert.ok(scorpion, "expected scorpion_mp in palette");
    assert.ok(banshee, "expected banshee_mp in palette");

    for (const [label, def] of [
      ["mp_warthog", warthog],
      ["ghost_mp", ghost],
      ["scorpion_mp", scorpion],
      ["banshee_mp", banshee],
    ] as const) {
      assert.ok(
        def.weaponDatums && def.weaponDatums.length >= 1,
        `${label} should have at least 1 built-in weapon datum`,
      );
      assert.notEqual(def.weaponDatums[0], 0xffffffff, `${label} weapon datum must be valid`);
    }

    // Verify Warthog seat labels and mod2 entry markers
    assert.equal(warthog.seats.length, 3);
    assert.equal(warthog.seats[0].label, "W-driver");
    assert.equal(warthog.seats[1].label, "W-passenger");
    assert.equal(warthog.seats[2].label, "W-gunner");
    assert.ok(warthog.seats[0].entryOffset && warthog.seats[0].entryOffset.y > 0.2, "driver entry should be on left (+Y)");
    assert.ok(warthog.seats[1].entryOffset && warthog.seats[1].entryOffset.y < -0.2, "passenger entry should be on right (-Y)");
    assert.ok(warthog.seats[2].entryOffset && warthog.seats[2].entryOffset.x < -0.5, "gunner entry should be at rear (-X)");
  });

  it("spawns 0x20 vehicle weapon objects in Pass 1 before 0x1c in Pass 2 and populates 0x1c weaponObjectIndices", () => {
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler, "expected bloodgulch floor sampler");
    const world = new WorldState(sampler);

    const vehicles = world.getAllVehicles();
    assert.ok(vehicles.length > 0, "expected Blood Gulch vehicles spawned");

    const plan = buildInitialSnapshotPlan(world, 0, "Chief", 0, "Welcome");

    const first1cIdx = plan.unicastPackets.findIndex((p) => p.msgId === 0x1c);
    assert.ok(first1cIdx >= 0, "expected 0x1c vehicle packets in initial snapshot");

    // Collect all Pass 1 0x20 weapon creates by objectIndex
    const createdWeapons = new Map<number, { idx: number; def: number; parent: number }>();
    for (let i = 0; i < plan.unicastPackets.length; i++) {
      const pkt = plan.unicastPackets[i];
      if (pkt.msgId !== 0x20) continue;
      const dec = decodeWeaponCreate20(pkt.payload);
      assert.ok(dec, "0x20 packet must decode");
      createdWeapons.set(dec.objectIndex, {
        idx: i,
        def: dec.definitionIndex,
        parent: dec.parentObjectIndex ?? 0,
      });
    }

    // Verify every 0x1c vehicle populates weaponObjectIndices[0] and its 0x20 preceded 0x1c
    let checkedVehicles = 0;
    for (let i = 0; i < plan.unicastPackets.length; i++) {
      const pkt = plan.unicastPackets[i];
      if (pkt.msgId !== 0x1c) continue;
      const dec = decodeVehicleCreate1c(pkt.payload);
      assert.ok(dec, "0x1c packet must decode");
      const veh = vehicles.find((v) => v.objectIndex === dec.objectIndex);
      assert.ok(veh, `expected vehicle with objectIndex=${dec.objectIndex}`);
      assert.ok(veh.weapons.length >= 1, `${veh.def.name} should have built-in weapon runtime state`);

      const wObjIdx = dec.weaponObjectIndices?.[0] ?? 0;
      assert.ok(wObjIdx > 0, `${veh.def.name} 0x1c weaponObjectIndices[0] must be non-zero`);
      assert.equal(wObjIdx, veh.weapons[0].objectIndex);

      const wPkt = createdWeapons.get(wObjIdx);
      assert.ok(wPkt, `0x20 for vehicle weapon obj=${wObjIdx} must exist in snapshot`);
      assert.ok(
        wPkt.idx < i,
        `0x20 (idx=${wPkt.idx}) must precede 0x1c (idx=${i}) for ${veh.def.name}`,
      );
      assert.equal(wPkt.def, veh.weapons[0].definitionIndex);
      assert.equal(wPkt.parent, veh.objectIndex);
      checkedVehicles++;
    }
    assert.ok(checkedVehicles >= 4, "expected multiple Blood Gulch vehicles verified");
  });

  it("fires vehicle weapons from gunner/driver weapon seats on primary & secondary trigger and damages targets", () => {
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler, "expected bloodgulch floor sampler");
    const world = new WorldState(sampler);

    const warthog = world.getAllVehicles().find((v) => v.def.name.includes("mp_warthog"));
    const scorpion = world.getAllVehicles().find((v) => v.def.name.includes("scorpion_mp"));
    assert.ok(warthog, "expected Warthog");
    assert.ok(scorpion, "expected Scorpion");

    // Place Warthog in open area facing +X
    warthog.position = { x: 65, y: -120, z: 2.0 };
    warthog.forward = { x: 1, y: 0, z: 0 };
    warthog.up = { x: 0, y: 0, z: 1 };

    const driver = world.spawnPlayer(0, "Driver", 0);
    const gunner = world.spawnPlayer(1, "Gunner", 0);
    const target = world.spawnPlayer(2, "Target", 1);

    // Seat driver (seat 0) and gunner (seat 2)
    warthog.occupants[0] = driver.playerIndex;
    driver.vehicleId = warthog.id;
    driver.seatIndex = 0;

    warthog.occupants[2] = gunner.playerIndex;
    gunner.vehicleId = warthog.id;
    gunner.seatIndex = 2;
    gunner.yaw = 0; // aiming +X
    gunner.pitch = 0;

    // Place enemy target directly in front (+X) at 5 wu
    target.position = { x: 70, y: -120, z: 2.2 };
    target.floorZ = 2.2;
    const initialShield = target.shieldVitality;

    // Driver pressing primary trigger on Warthog must NOT fire the turret
    driver.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    world.stepPlayer(driver.playerIndex);
    assert.equal(world.activeProjectiles.length, 0, "Warthog driver must not fire turret");

    // Gunner pressing primary trigger MUST fire the LAAG chaingun and damage target
    gunner.controlFlags = CONTROL_FLAG_PRIMARY_TRIGGER;
    world.stepPlayer(gunner.playerIndex);
    assert.ok(world.activeProjectiles.length >= 1, "Warthog gunner should spawn turret projectile");
    assert.equal(world.activeProjectiles[0].ownerIndex, gunner.playerIndex);
    assert.equal(world.activeProjectiles[0].sourceVehicleId, warthog.id);

    // Step projectiles so bullet hits target (and does NOT hit driver or Warthog)
    for (let t = 0; t < 5; t++) {
      world.stepProjectiles();
    }
    assert.ok(
      target.shieldVitality < initialShield,
      `target should take damage from Warthog turret (before=${initialShield}, after=${target.shieldVitality})`,
    );
    assert.equal(driver.shieldVitality, 1.0, "Warthog driver must not be hit by own gunner");

    // Scorpion driver (seat 0, flags=0x1c includes gunner bit 0x08) firing secondary MG trigger
    const tankDriver = world.spawnPlayer(3, "Tanker", 0);
    scorpion.position = { x: 80, y: -120, z: 2.0 };
    scorpion.forward = { x: 1, y: 0, z: 0 };
    scorpion.up = { x: 0, y: 0, z: 1 };
    scorpion.occupants[0] = tankDriver.playerIndex;
    tankDriver.vehicleId = scorpion.id;
    tankDriver.seatIndex = 0;
    tankDriver.yaw = 0;
    tankDriver.pitch = 0;
    tankDriver.controlFlags = CONTROL_FLAG_SECONDARY_TRIGGER;
    const projBefore = world.activeProjectiles.length;
    world.stepPlayer(tankDriver.playerIndex);
    assert.ok(
      world.activeProjectiles.length > projBefore,
      "Scorpion driver pressing secondary trigger should fire coaxial MG",
    );
  });
});

describe("Fix #5 — Multi-Seat Warthog Entry (Driver / Passenger / Gunner)", { skip: !HAS_BLOODGULCH }, () => {
  it("enters gunner (2) from rear, passenger (1) from right, and driver (0) from left, and encodes 0x0a seat_index", () => {
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler, "expected bloodgulch floor sampler");
    const world = new WorldState(sampler);

    const warthog = world.getAllVehicles().find((v) => v.def.name.includes("mp_warthog"));
    assert.ok(warthog, "expected Warthog");

    // Place Warthog facing +X: forward=(1,0,0), left=(0,1,0), right=(0,-1,0), rear=(-1,0,0)
    warthog.position = { x: 50, y: -100, z: 2.0 };
    warthog.forward = { x: 1, y: 0, z: 0 };
    warthog.up = { x: 0, y: 0, z: 1 };

    // 1. Player near rear (-X) -> Gunner seat (seatIndex = 2)
    const pGunner = world.spawnPlayer(0, "Gunner", 0);
    pGunner.position = { x: 48.5, y: -100, z: 1.6 };
    pGunner.prevControlFlags = 0;
    pGunner.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(pGunner.playerIndex);

    assert.equal(pGunner.vehicleId, warthog.id);
    assert.equal(pGunner.seatIndex, 2, "pressing E at Warthog rear should enter gunner seat (2)");
    assert.equal(warthog.occupants[2], pGunner.playerIndex);

    const gunnerEvents = world.drainEvents();
    const gunnerEnter = gunnerEvents.find((e) => e.type === "vehicle_entered");
    assert.ok(gunnerEnter && gunnerEnter.type === "vehicle_entered");
    assert.equal(gunnerEnter.seatIndex, 2);

    // Verify 0x0a wire encoding carries seat_index = 2
    const pkt0a = encodePlayerActionEvent0a({
      playerIndex: gunnerEnter.playerIndex + 1,
      subParam: 0,
      actionType: ACTION_EVENT_ENTER_VEHICLE_A,
      targetObjectIndex: gunnerEnter.vehicleObjectIndex,
      seatOrParam: gunnerEnter.seatIndex,
      secondaryObjectIndex: NETWORK_OBJECT_INDEX_NONE,
    });
    const dec0a = decodePlayerActionEvent0a(pkt0a);
    assert.ok(dec0a);
    assert.equal(dec0a.actionType, ACTION_EVENT_ENTER_VEHICLE_A);
    assert.equal(dec0a.seatOrParam, 2);
    assert.equal(dec0a.targetObjectIndex, warthog.objectIndex);

    // 2. Player near right side (-Y) -> Passenger seat (seatIndex = 1)
    const pPassenger = world.spawnPlayer(1, "Passenger", 0);
    pPassenger.position = { x: 50, y: -101.0, z: 1.6 };
    pPassenger.prevControlFlags = 0;
    pPassenger.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(pPassenger.playerIndex);

    assert.equal(pPassenger.vehicleId, warthog.id);
    assert.equal(pPassenger.seatIndex, 1, "pressing E at Warthog right side should enter passenger seat (1)");
    assert.equal(warthog.occupants[1], pPassenger.playerIndex);

    // 3. Player near left side (+Y) -> Driver seat (seatIndex = 0)
    const pDriver = world.spawnPlayer(2, "Driver", 0);
    pDriver.position = { x: 50, y: -99.0, z: 1.6 };
    pDriver.prevControlFlags = 0;
    pDriver.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(pDriver.playerIndex);

    assert.equal(pDriver.vehicleId, warthog.id);
    assert.equal(pDriver.seatIndex, 0, "pressing E at Warthog left side should enter driver seat (0)");
    assert.equal(warthog.occupants[0], pDriver.playerIndex);
  });

  it("transforms seat entry points accurately when Warthog is rotated 90 degrees (facing +Y)", () => {
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler, "expected bloodgulch floor sampler");
    const world = new WorldState(sampler);

    const warthog = world.getAllVehicles().find((v) => v.def.name.includes("mp_warthog"));
    assert.ok(warthog, "expected Warthog");

    // Facing +Y: forward=(0,1,0), left=(-1,0,0), right=(+1,0,0), rear=(0,-1,0)
    warthog.position = { x: 50, y: -100, z: 2.0 };
    warthog.forward = { x: 0, y: 1, z: 0 };
    warthog.up = { x: 0, y: 0, z: 1 };

    // Rear (-Y) -> Gunner (2)
    const p1 = world.spawnPlayer(0, "P1", 0);
    p1.position = { x: 50, y: -101.5, z: 1.6 };
    p1.prevControlFlags = 0;
    p1.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(p1.playerIndex);
    assert.equal(p1.seatIndex, 2);

    // Right (+X) -> Passenger (1)
    const p2 = world.spawnPlayer(1, "P2", 0);
    p2.position = { x: 51.0, y: -100, z: 1.6 };
    p2.prevControlFlags = 0;
    p2.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(p2.playerIndex);
    assert.equal(p2.seatIndex, 1);

    // Left (-X) -> Driver (0)
    const p3 = world.spawnPlayer(2, "P3", 0);
    p3.position = { x: 49.0, y: -100, z: 1.6 };
    p3.prevControlFlags = 0;
    p3.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(p3.playerIndex);
    assert.equal(p3.seatIndex, 0);
  });
});
