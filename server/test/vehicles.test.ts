import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computePhysicsMassPointClearance,
  computeVehicleGroundClearance,
  parseMapVehicles,
  SbspFloorSampler,
  type VehicleDef,
} from "../src/game/bsp.js";
import {
  applyAnisotropicFriction,
  CONTROL_FLAG_ACTION,
  smoothVehicleControl004f4da0,
  VEHICLE_FLAG_FLIPPING,
  VEHICLE_TYPE_BANSHEE,
  VEHICLE_TYPE_GHOST,
  VEHICLE_TYPE_JEEP,
  VEHICLE_TYPE_TANK,
  WorldState,
} from "../src/game/world.js";

function loadBloodgulchBuffer(): Buffer {
  const candidates = [
    path.resolve(process.cwd(), "maps", "bloodgulch.map"),
    path.resolve(process.cwd(), "..", "maps", "bloodgulch.map"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return fs.readFileSync(c);
    }
  }
  throw new Error("Could not find maps/bloodgulch.map");
}

function assertClose(actual: number, expected: number, eps = 1e-4): void {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `Expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function makeVehicleDef(overrides: Partial<VehicleDef>): VehicleDef {
  const defaultFlags =
    overrides.type === VEHICLE_TYPE_GHOST
      ? 0x29c5
      : overrides.type === VEHICLE_TYPE_BANSHEE
        ? 0x1984
        : overrides.type === VEHICLE_TYPE_TANK
          ? 0x08d1
          : 0x0cd1;
  return {
    datum: 1,
    tagIndex: 1,
    name: "test_vehicle",
    flags: defaultFlags,
    type: VEHICLE_TYPE_JEEP,
    maxForwardSpeed: 0.275,
    maxReverseSpeed: 0.12,
    speedAcceleration: 0.0028,
    speedDeceleration: 0.011,
    maxLeftTurn: 30,
    maxRightTurn: -30,
    turnRate: 1,
    flipMin: -1,
    flipMax: 1,
    seats: [{ flags: 0x14, label: "W-driver" }],
    physicsDatum: 0xffffffff,
    physics: {
      datum: 1,
      tagIndex: 1,
      name: "test_phys",
      mass: 5000,
      gravityScale: 1,
      groundFriction: 0.23,
      groundDepth: 0.15,
      groundDampFrac: 0.05,
      airFriction: 0.005,
      poweredMassPoints: [],
      massPoints: [],
    },
    ...overrides,
  };
}

describe("Vehicle tag parsing (bloodgulch.map)", () => {
  it("parses all 28 placements and 5 palette entries with exact vehi/phys constants", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);

    assert.equal(data.spawns.length, 28);
    assert.equal(data.palette.length, 5);

    const names = data.palette.map((v) => v.name);
    assert.ok(names[0].includes("mp_warthog"));
    assert.ok(names[1].includes("scorpion_mp"));
    assert.ok(names[2].includes("ghost_mp"));
    assert.ok(names[3].includes("rwarthog"));
    assert.ok(names[4].includes("banshee_mp"));

    const [warthog, scorpion, ghost, , banshee] = data.palette;

    assert.equal(warthog.type, VEHICLE_TYPE_JEEP);
    assertClose(warthog.maxForwardSpeed, 0.275, 1e-5);
    assertClose(warthog.maxLeftTurn, 30, 1e-3);
    assertClose(warthog.maxRightTurn, -30, 1e-3);
    assertClose(warthog.turnRate, 180, 1e-3);
    assert.equal(warthog.seats.length, 3);
    assertClose(warthog.physics?.mass ?? 0, 5000, 0.1);
    assertClose(warthog.physics?.centerOfMass?.z ?? 0, 0.3218, 1e-3);
    assert.ok((warthog.physics?.inertia?.z ?? 0) > 1000, "warthog I_zz > 1000");

    assert.equal(scorpion.type, VEHICLE_TYPE_TANK);
    assertClose(scorpion.maxForwardSpeed, 0.14, 1e-5);
    assert.equal(scorpion.seats.length, 5);
    assertClose(scorpion.physics?.mass ?? 0, 20000, 0.1);
    assertClose(scorpion.physics?.centerOfMass?.z ?? 0, 0.4236, 1e-3);

    assert.equal(ghost.type, VEHICLE_TYPE_GHOST);
    assertClose(ghost.maxForwardSpeed, 0.225, 1e-5);
    assert.equal(ghost.seats.length, 1);
    assertClose(ghost.physics?.mass ?? 0, 2000, 0.1);
    assertClose(ghost.physics?.centerOfMass?.z ?? 0, 0.108, 1e-3);
    assertClose(ghost.physics?.poweredMassPoints[0]?.antigravHeight ?? 0, 0.75, 1e-4);

    assert.equal(banshee.type, VEHICLE_TYPE_BANSHEE);
    assertClose(banshee.maxForwardSpeed, 0.22, 1e-5);
    assertClose(banshee.turnRate, 0.13, 1e-3);
    assert.equal(banshee.seats.length, 1);
    assertClose(banshee.physics?.mass ?? 0, 4000, 0.1);
    assertClose(banshee.physics?.centerOfMass?.z ?? 0, 0.5979, 1e-3);

    // Parsed phys center-of-mass ground clearance (max_i(r - z) + com.z - d_eq) must be > 0 for all Blood Gulch vehicles
    assertClose(computePhysicsMassPointClearance(warthog.physics), 0.3543, 1e-3);
    assertClose(computeVehicleGroundClearance(warthog), 0.3543, 1e-3);
    assertClose(computePhysicsMassPointClearance(scorpion.physics), 0.4963, 1e-3);
    assertClose(computeVehicleGroundClearance(scorpion), 0.4963, 1e-3);
    assertClose(computePhysicsMassPointClearance(ghost.physics), 0.238, 1e-3);
    // Ghost multi-point antigrav equilibrium across all 3 hover mass points (3 * 1.5 = 4.5) -> 0.6647 wu
    assertClose(computeVehicleGroundClearance(ghost), 0.6647, 1e-3);
    // Banshee bottom-contacting mass points (N=4: 2 at 0.08, 2 at 0.07) -> d_eq = 0.0375 -> 0.6404 wu
    assertClose(computePhysicsMassPointClearance(banshee.physics), 0.6404, 1e-3);
    // Banshee (alien_fighter) rests on its hull/wing mass points when grounded (no antigrav hover offset)
    assertClose(computeVehicleGroundClearance(banshee), 0.6404, 1e-3);
  });

  it("returns empty arrays cleanly on invalid buffers", () => {
    const res = parseMapVehicles(Buffer.alloc(64));
    assert.deepEqual(res.spawns, []);
    assert.deepEqual(res.palette, []);
  });
});

describe("Vehicle runtime simulation", () => {
  it("enters and exits driver seat via CONTROL_FLAG_ACTION", () => {
    const world = new WorldState();
    const def = makeVehicleDef({
      seats: [
        { flags: 0x14, label: "W-driver" },
        { flags: 0x60, label: "W-passenger" },
      ],
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });

    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 10.5, y: 10, z: 0 };
    p.controlFlags = CONTROL_FLAG_ACTION;
    p.prevControlFlags = 0;

    world.stepPlayer(0);
    assert.equal(p.vehicleId, veh.id);
    assert.equal(p.seatIndex, 0);
    assert.equal(veh.occupants[0], 0);

    // Release E, wait out post-enter cooldown, then press action again to start animated 0x1b exit.
    p.controlFlags = 0;
    for (let i = 0; i < 15; i++) {
      world.stepPlayer(0);
    }
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    assert.equal(p.vehicleId, veh.id, "player remains attached during 0x1b exit animation");

    p.controlFlags = 0;
    for (let i = 0; i < 20 && p.vehicleId !== null; i++) {
      world.stepPlayer(0);
    }

    assert.equal(p.vehicleId, null);
    assert.equal(p.seatIndex, -1);
    assert.equal(veh.occupants[0], null);
    assert.ok(Math.hypot(p.position.x - veh.position.x, p.position.y - veh.position.y) > 0.5);
  });

  it("flips an inverted Warthog upright within 30 ticks", () => {
    const world = new WorldState();
    const def = makeVehicleDef({});
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    veh.up = { x: 0, y: 0, z: -0.9 };

    const p = world.spawnPlayer(0, "Chief", 0);
    p.position = { x: 0.5, y: 0, z: 0 };
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);

    assert.equal((veh.flags & VEHICLE_FLAG_FLIPPING) !== 0, true);
    assert.equal(p.vehicleId, null);

    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    assert.ok(veh.up.z >= 0.9);
    assert.equal((veh.flags & VEHICLE_FLAG_FLIPPING) !== 0, false);
  });

  it("drives Warthog up to maxForwardSpeed and turns", () => {
    const world = new WorldState();
    const def = makeVehicleDef({});
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const p = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    p.vehicleId = veh.id;
    p.seatIndex = 0;
    p.digitalThrottle = { forward: true, back: false, left: true, right: false };

    for (let i = 0; i < 120; i++) {
      world.stepVehicles();
    }
    assertClose(veh.throttle, 0.275, 1e-3);
    assert.notEqual(Math.atan2(veh.forward.y, veh.forward.x), 0);
  });

  it("does not rotate a stationary Warthog toward the driver's camera yaw", () => {
    const world = new WorldState();
    const def = makeVehicleDef({
      maxLeftTurn: 30,
      maxRightTurn: -30,
      turnRate: 180,
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const p = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    p.vehicleId = veh.id;
    p.seatIndex = 0;
    // Driver looks 90° to the left while completely stationary (no throttle)
    p.yaw = Math.PI / 2;
    p.digitalThrottle = { forward: false, back: false, left: false, right: false };

    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    assertClose(veh.forward.x, 1, 1e-5);
    assertClose(veh.forward.y, 0, 1e-5);
    assertClose(veh.angularVelocity.z, 0, 1e-6);
  });

  it("turns a moving Warthog proportionally to speed and steering angle", () => {
    const runTurn = (throttle: number, steerRad: number): { yawDelta: number; angVelZ: number } => {
      const world = new WorldState();
      const def = makeVehicleDef({
        maxForwardSpeed: 0.275,
        maxReverseSpeed: 0.12,
        speedAcceleration: 0,
        speedDeceleration: 0,
        maxLeftTurn: 30,
        maxRightTurn: -30,
        turnRate: 180,
      });
      const veh = world.spawnVehicle({
        index: 0,
        typeIndex: 0,
        notPlacedFlags: 0,
        position: { x: 0, y: 0, z: 0 },
        rotation: { yaw: 0, pitch: 0, roll: 0 },
        vehicleDatum: def.datum,
        def,
      });
      const p = world.spawnPlayer(0, "Driver", 0);
      veh.occupants[0] = 0;
      p.vehicleId = veh.id;
      p.seatIndex = 0;
      p.yaw = 0;
      p.digitalThrottle = {
        forward: throttle > 0,
        back: throttle < 0,
        left: steerRad > 0,
        right: steerRad < 0,
      };
      veh.throttle = Math.fround(throttle);
      veh.steer = Math.fround(steerRad);
      // One tick with fixed steer/throttle
      world.stepVehicles();
      return {
        yawDelta: Math.atan2(veh.forward.y, veh.forward.x),
        angVelZ: veh.angularVelocity.z,
      };
    };

    const steer30 = 30 * (Math.PI / 180);
    const halfSpeed = runTurn(0.1375, steer30);
    const fullSpeed = runTurn(0.275, steer30);
    const reverse = runTurn(-0.12, steer30);

    assert.ok(halfSpeed.yawDelta > 0, "forward left steer should turn left");
    assert.ok(fullSpeed.yawDelta > halfSpeed.yawDelta * 1.8, "full speed should turn ~2x faster than half speed");
    assertClose(fullSpeed.angVelZ / halfSpeed.angVelZ, 2.0, 0.15);
    assert.ok(reverse.yawDelta < 0, "reversing with positive wheel steer should reverse yaw direction");
    assert.ok(reverse.angVelZ < 0, "angularVelocity.z should be negative when reversing with positive steer");
  });

  it("hovers Ghost at antigrav equilibrium below antigravHeight", () => {
    const world = new WorldState();
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_GHOST,
      maxForwardSpeed: 0.225,
      maxReverseSpeed: 0,
      speedAcceleration: 0.005,
      speedDeceleration: 0.005,
      physics: {
        datum: 2,
        tagIndex: 2,
        name: "ghost_phys",
        mass: 2000,
        centerOfMass: { x: 0, y: 0, z: 0.108 },
        gravityScale: 1,
        groundFriction: 0.2,
        groundDepth: 0.15,
        groundDampFrac: 0.05,
        airFriction: 0.0025,
        poweredMassPoints: [
          {
            name: "front antigrav",
            flags: 0x40,
            antigravStrength: 1.5,
            antigravOffset: 0,
            antigravHeight: 0.75,
            antigravDampFrac: 0.02,
            antigravNormalK1: 0.5,
            antigravNormalK0: 0.2588,
          },
          {
            name: "back antigrav",
            flags: 0x40,
            antigravStrength: 1.5,
            antigravOffset: 0,
            antigravHeight: 0.75,
            antigravDampFrac: 0.02,
            antigravNormalK1: 0.5,
            antigravNormalK0: 0.2588,
          },
        ],
        massPoints: [
          {
            name: "hull back seat",
            poweredMassPointIndex: 1,
            flags: 0,
            relativeMass: 1,
            position: { x: -0.4, y: 0, z: 0.08 },
            radius: 0.22,
          },
          {
            name: "wing right",
            poweredMassPointIndex: 0,
            flags: 0,
            relativeMass: 1,
            position: { x: 0.3, y: -0.5, z: 0.06 },
            radius: 0.23,
          },
          {
            name: "wing left",
            poweredMassPointIndex: 0,
            flags: 0,
            relativeMass: 1,
            position: { x: 0.3, y: 0.5, z: 0.06 },
            radius: 0.23,
          },
        ],
      },
    });
    // Multi-point antigrav equilibrium across all 3 hover mass points (rear r-z=0.14, front wings r-z=0.17):
    // 1.5 * ((1 - (Z-0.248)/0.75)^2 + 2*(1 - (Z-0.278)/0.75)^2) = 1.0 -> Z ≈ 0.66473 wu
    const expectedZ = 0.66473;
    assertClose(computeVehicleGroundClearance(def), expectedZ, 1e-3);

    // Unoccupied Ghost has hoverPower == 0 and settles onto its hull mass points (~0.23 wu)
    const hullClearance = computePhysicsMassPointClearance(def.physics);
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 2,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: expectedZ },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    veh.atRest = false;

    for (let i = 0; i < 60; i++) {
      world.stepVehicles();
    }
    assertClose(veh.hoverPower, 0, 1e-5);
    assertClose(veh.position.z, hullClearance, 0.04);

    // When a driver enters, hoverPower ramps -> 1.0 and Ghost lifts smoothly to antigrav equilibrium
    const driver = world.spawnPlayer(0, "GhostDriver", 0);
    veh.occupants[0] = driver.playerIndex;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;

    for (let i = 0; i < 90; i++) {
      world.stepVehicles();
    }
    assertClose(veh.hoverPower, 1.0, 1e-5);
    assertClose(veh.position.z, expectedZ, 0.03);
    assert.ok(veh.position.z < 0.23 - 0.06 + 0.108 + 0.75, "Ghost must not float at full antigrav_height");
  });

  it("rests parked Banshee at mass-point clearance without spurious hover or vehicleFloor lift", () => {
    const floorZ = 2.0;
    const fakeSampler = {
      sampleFloor: () => ({ z: floorZ, nx: 0, ny: 0, nz: 1, surfaceFlags: 0 }),
      vehicleFloor: floorZ + 5.0,
      vehicleCeiling: floorZ + 20.0,
    };
    const world = new WorldState(fakeSampler as any);
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_BANSHEE,
      maxForwardSpeed: 0.22,
      speedAcceleration: 0.008,
      speedDeceleration: 0.016,
      physics: {
        datum: 5,
        tagIndex: 5,
        name: "banshee_phys",
        mass: 4000,
        centerOfMass: { x: 0, y: 0, z: 0.5979 },
        gravityScale: 1,
        groundFriction: 0.2,
        groundDepth: 0.15,
        groundDampFrac: 0.05,
        airFriction: 0.0025,
        poweredMassPoints: [
          {
            name: "body antigrav",
            flags: 0x40,
            antigravStrength: 1.0,
            antigravOffset: 0,
            antigravHeight: 0.75,
            antigravDampFrac: 0.02,
            antigravNormalK1: 0.5,
            antigravNormalK0: 0.2588,
          },
        ],
        massPoints: [
          {
            name: "hull back",
            poweredMassPointIndex: 0,
            flags: 0,
            relativeMass: 1,
            position: { x: -0.5, y: 0, z: 0.7 },
            frictionType: 1,
            radius: 0.4,
          },
          {
            name: "wing tip",
            poweredMassPointIndex: -1,
            flags: 0,
            relativeMass: 1,
            position: { x: 0, y: 0.8, z: 0.27 },
            frictionType: 1,
            radius: 0.35,
          },
        ],
      },
    });
    const expectedClearance = computePhysicsMassPointClearance(def.physics);
    assertClose(computeVehicleGroundClearance(def), expectedClearance, 1e-5);

    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 4,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: floorZ },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    assertClose(veh.position.z, floorZ + expectedClearance, 1e-4);

    // Driver sits in parked Banshee without pressing throttle: must stay at floorZ + expectedClearance
    const pilot = world.spawnPlayer(0, "Pilot", 0);
    veh.occupants[0] = 0;
    pilot.vehicleId = veh.id;
    pilot.seatIndex = 0;
    pilot.digitalThrottle = { forward: false, back: false, left: false, right: false };

    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    assertClose(veh.position.z, floorZ + expectedClearance, 1e-4);
    assertClose(veh.velocity.z, 0, 1e-5);
  });

  it("climbs with Banshee pitch", () => {
    const world = new WorldState();
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_BANSHEE,
      maxForwardSpeed: 0.22,
      speedAcceleration: 0.008,
      speedDeceleration: 0.016,
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 4,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 1 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const p = world.spawnPlayer(0, "Pilot", 0);
    veh.occupants[0] = 0;
    p.vehicleId = veh.id;
    p.seatIndex = 0;
    p.pitch = 0.5;
    p.digitalThrottle = { forward: true, back: false, left: false, right: false };

    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    assert.ok(veh.position.z > 2.0, `Banshee z=${veh.position.z}`);
  });

  it("splatters unseated bipeds at high speed and attributes kill to driver", () => {
    const world = new WorldState();
    const def = makeVehicleDef({});
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    const victim = world.spawnPlayer(1, "Victim", 1);
    veh.occupants[0] = 0;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;
    victim.position = { x: 0.5, y: 0, z: 0 };

    // Slow speed with low relative velocity does not splatter (FUN_004f24b0: ||v_veh|| <= 2/30 && ||v_rel||^2 <= (1/30)^2)
    veh.throttle = 0.05;
    victim.vx = 0.04;
    world.stepVehicles();
    assert.equal(victim.dead, false);
    assert.equal(victim.lastVehicleContactId, 0);
    assert.equal(victim.lastVehicleContactTimer, 60);

    // High speed splatters and credits driver
    veh.throttle = 0.25;
    victim.vx = 0;
    world.stepVehicles();
    assert.equal(victim.dead, true);
    assert.equal(driver.kills, 1);
  });

  it("walking into a parked Ghost does not splatter or kill the player", () => {
    const world = new WorldState();
    const ghostDef = makeVehicleDef({
      name: "vehicles\\ghost\\ghost_mp",
      type: VEHICLE_TYPE_GHOST,
    });
    const ghost = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: ghostDef.datum,
      def: ghostDef,
    });
    const walker = world.spawnPlayer(0, "Walker", 0);

    // Player walks into parked Ghost at normal walk speed (~0.075 wu/tick)
    walker.position = { x: 0.5, y: 0, z: 0 };
    walker.vx = -0.075;
    walker.vy = 0;
    walker.vz = 0;
    ghost.velocity = { x: 0, y: 0, z: 0 };

    world.stepVehicles();
    assert.equal(walker.dead, false, "walking into a parked Ghost must not kill the player");
    assert.equal(walker.bodyVitality, 1.0);
    assert.equal(walker.shieldVitality, 1.0);
    assert.equal(
      world.drainEvents().some((e) => e.type === "damaged" || e.type === "died"),
      false,
    );

    // Fast Ghost moving AWAY from the player also must not splatter
    ghost.velocity = { x: -0.25, y: 0, z: 0 };
    ghost.throttle = -0.25;
    walker.position = { x: 0.5, y: 0, z: 0 };
    walker.vx = 0;
    world.stepVehicles();
    assert.equal(walker.dead, false, "vehicle moving away from player must not splatter");
  });

  it("rests ground vehicles at floorZ + groundClearance without sinking", () => {
    const floorZ = 1.5;
    const fakeSampler = {
      sampleFloor: () => ({ z: floorZ, nx: 0, ny: 0, nz: 1, surfaceFlags: 0 }),
    };
    const world = new WorldState(fakeSampler as any);
    const def = makeVehicleDef({
      groundClearance: 0.07,
      physics: {
        datum: 1,
        tagIndex: 1,
        name: "warthog_phys",
        mass: 5000,
        gravityScale: 1,
        groundFriction: 0.23,
        groundDepth: 0.15,
        groundDampFrac: 0.05,
        groundNormalK1: 0,
        groundNormalK0: 0,
        airFriction: 0.005,
        inertialMatrixAndInverse: [],
        poweredMassPoints: [
          {
            name: "front",
            flags: 1,
            antigravStrength: 0,
            antigravOffset: 0,
            antigravHeight: 0,
            antigravDampFrac: 0,
            antigravNormalK1: 0,
            antigravNormalK0: 0,
          },
        ],
        massPoints: [
          {
            name: "tire front left",
            poweredMassPointIndex: 0,
            flags: 0,
            relativeMass: 3,
            position: { x: 0.67, y: 0.38, z: 0.19 },
            frictionType: 1,
            radius: 0.26,
          },
        ],
      },
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: floorZ },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    // Initial spawn elevates world-space COM (object+0x5c.z) to floorZ + groundClearance
    assertClose(veh.position.z, floorZ + 0.07, 1e-4);

    const driver = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;

    // Stationary on flat ground: settles at floorZ + 0.07 with vel.z = 0
    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    assertClose(veh.position.z, floorZ + 0.07, 1e-4);
    assertClose(veh.velocity.z, 0, 1e-5);

    // Driving forward on flat ground: stays at floorZ + 0.07 with vel.z = 0
    driver.digitalThrottle = { forward: true, back: false, left: false, right: false };
    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    assert.ok(veh.position.x > 10.1, "vehicle should move forward");
    assertClose(veh.position.z, floorZ + 0.07, 1e-4);
    assertClose(veh.velocity.z, 0, 1e-5);
  });

  it("soft-clamps Banshee altitude against sbsp vehicleFloor and vehicleCeiling", () => {
    const fakeSampler = {
      sampleFloor: () => ({ z: 0, nx: 0, ny: 0, nz: 1, surfaceFlags: 0 }),
      vehicleFloor: 0.0,
      vehicleCeiling: 11.0,
    };
    const world = new WorldState(fakeSampler as any);
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_BANSHEE,
      maxForwardSpeed: 0.22,
      speedAcceleration: 0.008,
      speedDeceleration: 0.016,
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 4,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 14.0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const pilot = world.spawnPlayer(0, "Pilot", 0);
    veh.occupants[0] = 0;
    pilot.vehicleId = veh.id;
    pilot.seatIndex = 0;
    pilot.pitch = 0.0;
    pilot.digitalThrottle = { forward: true, back: false, left: false, right: false };

    world.stepVehicles();
    assert.ok(veh.velocity.z < 0, `Expected downward soft-clamp above ceiling, got vz=${veh.velocity.z}`);
  });

  it("blocks/slides Warthog into a vertical ledge/wall (floorZ jump > 1.0 wu) instead of snapping onto the roof", () => {
    // Wall/ledge at x >= 5.0 with roof at z = 2.5 wu (jump > 1.0 wu) and a vertical wall plane at x = 5.0
    const wallSampler = {
      sampleFloor: (x: number) =>
        x >= 5.0
          ? { z: 2.5, nx: 0, ny: 0, nz: 1, surfaceFlags: 0 }
          : { z: 0.0, nx: 0, ny: 0, nz: 1, surfaceFlags: 0 },
      raycastWorld: (origin: { x: number; y: number; z: number }, end: { x: number; y: number; z: number }) => {
        if (origin.x < 5.0 && end.x >= 5.0 && origin.z < 2.5) {
          const t = (5.0 - origin.x) / (end.x - origin.x);
          return {
            t,
            point: { x: 5.0, y: origin.y + (end.y - origin.y) * t, z: origin.z },
            nx: -1,
            ny: 0,
            nz: 0,
          };
        }
        return null;
      },
    };
    const world = new WorldState(wallSampler as any);
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_JEEP,
      maxForwardSpeed: 0.275,
      speedAcceleration: 0.01,
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 3.0, y: 0, z: 0 },
      rotation: { yaw: 0.2, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;
    driver.yaw = 0.2;
    driver.digitalThrottle = { forward: true, back: false, left: false, right: false };

    for (let i = 0; i < 60; i++) {
      world.stepVehicles();
    }
    // Must stay at ground floor level (never snap onto the z=2.5 roof) and slide along Y
    assert.ok(veh.position.z < 1.0, `Warthog scaled the wall onto roof: z=${veh.position.z}`);
    assert.ok(veh.position.x < 5.0, `Warthog penetrated past wall x=5.0: x=${veh.position.x}`);
    assert.ok(veh.position.y > 0.2, `Warthog should slide along wall in +Y, got y=${veh.position.y}`);

    // Also verify floor-only ledge rejection (without raycastWorld wall hit)
    const ledgeOnlySampler = {
      sampleFloor: (x: number) =>
        x >= 5.0
          ? { z: 2.0, nx: 0, ny: 0, nz: 1, surfaceFlags: 0 }
          : { z: 0.0, nx: 0, ny: 0, nz: 1, surfaceFlags: 0 },
    };
    const world2 = new WorldState(ledgeOnlySampler as any);
    const veh2 = world2.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 4.8, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const driver2 = world2.spawnPlayer(0, "Driver2", 0);
    veh2.occupants[0] = 0;
    driver2.vehicleId = veh2.id;
    driver2.seatIndex = 0;
    driver2.digitalThrottle = { forward: true, back: false, left: false, right: false };
    veh2.throttle = 0.25;
    for (let i = 0; i < 20; i++) {
      world2.stepVehicles();
    }
    assert.ok(veh2.position.z < 1.0, `Warthog scaled floor-only ledge: z=${veh2.position.z}`);
    assert.ok(veh2.position.x < 5.0, `Warthog entered ledge footprint: x=${veh2.position.x}`);
  });

  it("glides airborne Banshee gently with throttle == 0 instead of dropping at full -g", () => {
    const world = new WorldState();
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_BANSHEE,
      maxForwardSpeed: 0.22,
      speedAcceleration: 0.008,
      speedDeceleration: 0.016,
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 4,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 10.0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const pilot = world.spawnPlayer(0, "Pilot", 0);
    veh.occupants[0] = 0;
    pilot.vehicleId = veh.id;
    pilot.seatIndex = 0;
    pilot.yaw = 0;
    pilot.pitch = 0;
    pilot.digitalThrottle = { forward: false, back: false, left: false, right: false };
    // Start airborne with forward airspeed and throttle == 0
    veh.throttle = 0;
    veh.velocity = { x: Math.fround(0.2), y: 0, z: 0 };

    const freeFallDrop30Ticks = 0.5 * 0.0035651773 * 30 * 30; // ~1.604 wu under full -g
    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    const actualDrop = 10.0 - veh.position.z;
    assert.ok(
      actualDrop < freeFallDrop30Ticks * 0.35,
      `Airborne Banshee dropped like a brick (${actualDrop.toFixed(3)} wu vs free-fall ${freeFallDrop30Ticks.toFixed(3)} wu)`,
    );
    assert.ok(veh.position.x > 3.0, `Airborne Banshee should preserve forward glide momentum, got x=${veh.position.x}`);
    assert.ok(veh.velocity.z > -0.025, `Banshee glide sink rate too steep: vz=${veh.velocity.z}`);
  });

  it("sets exiting player velocity to 1x vehicle velocity (not 2x) when exiting a moving vehicle", () => {
    const world = new WorldState();
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_JEEP,
      maxForwardSpeed: 0.275,
      speedAcceleration: 0.01,
      seats: [{ flags: 0x14, label: "W-driver", exitOffset: { x: 0, y: 0.6, z: 0.1 } }],
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;
    veh.throttle = Math.fround(0.25);
    veh.velocity = { x: Math.fround(0.25), y: 0, z: 0 };

    // Press ACTION to start animated 0x1b exit from the moving vehicle
    driver.controlFlags = CONTROL_FLAG_ACTION;
    driver.prevControlFlags = 0;
    world.stepPlayer(0);
    assert.equal(driver.vehicleId, veh.id, "driver stays attached until 0x1b exit anim finishes");

    // Step through the exit animation until detach tick
    driver.controlFlags = 0;
    for (let i = 0; i < 25 && driver.vehicleId !== null; i++) {
      veh.throttle = Math.fround(0.25);
      veh.velocity = { x: Math.fround(0.25), y: 0, z: 0 };
      world.stepPlayer(0);
    }
    assert.equal(driver.vehicleId, null);
    // Exiting player inherits exact 1x vehicle velocity at the detach tick (not 2x)
    assert.ok(veh.velocity.x > 0.01, `expected moving vehicle at detach, got vx=${veh.velocity.x}`);
    assertClose(driver.vx, veh.velocity.x, 1e-5);
    assertClose(driver.vy, veh.velocity.y, 1e-5);
    assertClose(driver.vz, veh.velocity.z, 1e-5);

    // Subsequent stepVehicles() on the same tick must NOT push-launch the exiting player to 2x velocity
    const vxAfterDetach = driver.vx;
    world.stepVehicles();
    assertClose(driver.vx, vxAfterDetach, 1e-4);
    assert.ok(driver.vx < 0.3, `Exiting player must not be launched at ~2x vehicle velocity, got vx=${driver.vx}`);
    assert.ok(Math.abs(driver.vz) < 0.05, `Exiting player must not be catapulted upward, got vz=${driver.vz}`);
  });

  it("caps Warthog turn rate and preserves lateral inertia/drift on turns", () => {
    const world = new WorldState();
    const def = makeVehicleDef({
      type: VEHICLE_TYPE_JEEP,
      maxForwardSpeed: 0.275,
      speedAcceleration: 0.0028,
      maxLeftTurn: 30,
      maxRightTurn: -30,
      turnRate: 180,
    });
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;
    veh.throttle = Math.fround(0.275);
    veh.velocity = { x: Math.fround(0.275), y: 0, z: 0 };
    veh.steer = Math.fround(30 * (Math.PI / 180));
    driver.digitalThrottle = { forward: true, back: false, left: true, right: false };

    world.stepVehicles();
    // Bounded angular velocity (no 0.052 rad/tick over-rotation)
    assert.ok(
      veh.angularVelocity.z > 0.01 && veh.angularVelocity.z <= 0.036,
      `Warthog angVelZ should be realistically bounded (<=0.036), got ${veh.angularVelocity.z}`,
    );
    // Lateral inertia: velocity lags slightly behind new forward heading (non-zero lateral slip)
    const lx = -veh.forward.y;
    const ly = veh.forward.x;
    const latVel = veh.velocity.x * lx + veh.velocity.y * ly;
    assert.ok(
      Math.abs(latVel) > 1e-4,
      `Warthog should exhibit lateral inertia/drift on turns, got latVel=${latVel}`,
    );
  });
});

describe("Mass-point rigid-body vehicle solver (haloceded.exe 30 Hz parity)", () => {
  it("wakes a parked sleeping Warthog on frag grenade explosion, imparts worldUp x impulse * pi spin, sets forceImmediateSync05, and settles via 15-tick 0.835 decay", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;
    assert.ok(warthogDef && warthogDef.physics && warthogDef.physics.massPoints.length === 15);

    // Verify newly parsed anisotropic friction scales on Warthog tires
    const frontTire = warthogDef.physics.massPoints.find((mp) => mp.name.includes("tire front"));
    assert.ok(frontTire);
    assertClose(frontTire.frictionParallelScale ?? 0, 0.75, 1e-4);
    assertClose(frontTire.frictionPerpendicularScale ?? 0, 0.45, 1e-4);

    const world = new WorldState(null);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    assert.equal(hog.atRest, true, "grounded unoccupied Warthog starts asleep");
    assert.equal(hog.forceImmediateSync05, false);

    // Detonate a frag grenade (instantaneousAcceleration = 4.0, flagsHi = 0x20) beside the Warthog
    const imp = world.applyDamageImpulseToVehicle(hog, { x: 0, y: 1, z: 0 }, 4.0, 0x20);
    assert.ok(imp, "frag grenade must impart non-null impulse");
    assert.equal(hog.atRest, false, "explosion must wake sleeping Warthog");
    assert.equal(hog.forceImmediateSync05, true, "explosion must set forceImmediateSync05 (obj+0x524 = 1)");
    assert.ok(hog.velocity.y > 0.05 && hog.velocity.z > 0.02, "impulse imparts lateral and upward velocity");
    // (worldUp x impulse) * pi = ((0,0,1) x (0, iy, iz)) * pi = (-iy * pi, 0, 0)
    assertClose(hog.angularVelocity.x, -imp.y * Math.PI, 1e-4);
    assertClose(hog.angularVelocity.y, imp.x * Math.PI, 1e-4);

    // Simulate until Warthog lands and re-enters atRest = true with sleepTimer = 15
    let enteredSleep = false;
    let sawDecay = false;
    for (let t = 0; t < 400; t++) {
      const prevAtRest = hog.atRest;
      const prevVx = hog.velocity.x;
      const prevVy = hog.velocity.y;
      const prevVz = hog.velocity.z;
      const prevTimer = hog.sleepTimer;
      world.stepVehicles();
      if (!prevAtRest && hog.atRest) {
        enteredSleep = true;
        assert.equal(hog.sleepTimer, 15, "sleep transition must arm 15-tick settle timer");
        assert.equal(hog.pendingSleepSync05, true, "sleep transition must queue final atRest=true 0x05");
      } else if (prevAtRest && prevTimer > 1) {
        const prevSpeed = Math.hypot(prevVx, prevVy, prevVz);
        const curSpeed = Math.hypot(hog.velocity.x, hog.velocity.y, hog.velocity.z);
        if (prevSpeed > 1e-5) {
          assertClose(curSpeed / prevSpeed, 0.835, 1e-2);
          sawDecay = true;
        }
      }
      if (enteredSleep && hog.sleepTimer === 0) {
        break;
      }
    }
    assert.equal(enteredSleep, true, "Warthog must settle back to atRest = true");
    assert.equal(hog.sleepTimer, 0, "15-tick settle timer must count down to 0");
    assert.equal(hog.velocity.x, 0);
    assert.equal(hog.velocity.y, 0);
    assert.equal(hog.velocity.z, 0);
    assert.equal(hog.angularVelocity.x, 0);
    assert.equal(hog.angularVelocity.y, 0);
    assert.equal(hog.angularVelocity.z, 0);
    assert.ok(sawDecay || hog.atRest, "settled via 0.835 decay");
  });

  it("drives a Blood Gulch Warthog smoothly via mass-point forces with orthonormal (forward, up) and wall anti-tunneling", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;

    // Flat ground at z = 0 with a vertical wall at x = 6.0
    const wallSampler = {
      bounds: { minX: -50, maxX: 50, minY: -50, maxY: 50, minZ: -10, maxZ: 50 },
      sampleFloor: () => ({ z: 0, nx: 0, ny: 0, nz: 1, walkable: true }),
      sampleFloorZ: () => 0,
      raycastWorld: (origin: { x: number; y: number; z: number }, end: { x: number; y: number; z: number }) => {
        if (origin.x < 6.0 && end.x >= 6.0) {
          const t = (6.0 - origin.x) / (end.x - origin.x);
          return {
            t,
            point: { x: 6.0, y: origin.y + (end.y - origin.y) * t, z: origin.z + (end.z - origin.z) * t },
            nx: -1,
            ny: 0,
            nz: 0,
          };
        }
        return null;
      },
    } as any;

    const world = new WorldState(wallSampler);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    hog.occupants[0] = driver.playerIndex;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;

    // Accelerate and steer left for 30 ticks
    driver.digitalThrottle = { forward: true, back: false, left: true, right: false };
    driver.yaw = 0.5;
    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
      const fLen = Math.hypot(hog.forward.x, hog.forward.y, hog.forward.z);
      const uLen = Math.hypot(hog.up.x, hog.up.y, hog.up.z);
      const dotFU =
        hog.forward.x * hog.up.x + hog.forward.y * hog.up.y + hog.forward.z * hog.up.z;
      assertClose(fLen, 1.0, 1e-4);
      assertClose(uLen, 1.0, 1e-4);
      assert.ok(Math.abs(dotFU) < 1e-4, `forward/up must stay orthogonal, dot=${dotFU}`);
    }
    assert.ok(hog.position.x > 0.45, `Warthog should accelerate forward, got x=${hog.position.x}`);
    assert.ok(Math.atan2(hog.forward.y, hog.forward.x) > 0.05, "Warthog should turn left via 2-PMP steering");

    // Now drive straight into the x = 6.0 wall for 80 ticks: must never tunnel past x = 6.0
    driver.digitalThrottle = { forward: true, back: false, left: false, right: false };
    driver.yaw = 0;
    hog.forward = { x: 1, y: 0, z: 0 };
    hog.up = { x: 0, y: 0, z: 1 };
    for (let i = 0; i < 80; i++) {
      world.stepVehicles();
      assert.ok(hog.position.x < 6.0, `Warthog tunneled through wall at x=6.0 (x=${hog.position.x})`);
    }
  });

  it("rests an unoccupied Blood Gulch Ghost on hull mass points (hoverPower == 0) and lifts to equilibrium when driver enters (hoverPower -> 1)", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const ghostDef = data.palette.find((v) => v.name.includes("ghost_mp"))!;
    assert.ok(ghostDef && ghostDef.physics && ghostDef.physics.massPoints.length === 5);

    const world = new WorldState(null);
    const ghost = world.spawnVehicle({
      index: 0,
      typeIndex: 2,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: ghostDef.datum,
      def: ghostDef,
    });
    const hullRestZ = computePhysicsMassPointClearance(ghostDef.physics);
    const hoverEqZ = computeVehicleGroundClearance(ghostDef);

    // Unoccupied: hoverPower == 0, rests on hull mass points (~0.238 wu)
    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }
    assertClose(ghost.hoverPower, 0.0, 1e-5);
    assertClose(ghost.position.z, hullRestZ, 0.03);

    // Driver enters: hoverPower ramps -> 1.0 and Ghost lifts smoothly to ~0.665 wu
    const driver = world.spawnPlayer(0, "Pilot", 0);
    ghost.occupants[0] = driver.playerIndex;
    driver.vehicleId = ghost.id;
    driver.seatIndex = 0;
    ghost.atRest = false;

    for (let i = 0; i < 90; i++) {
      world.stepVehicles();
    }
    assertClose(ghost.hoverPower, 1.0, 1e-5);
    assertClose(ghost.position.z, hoverEqZ, 0.04);
  });

  it("collides cleanly with Blood Gulch tree_desert_whitebark[19] trunk at (39.59, -96.76) without snapping into overhead branches", () => {
    const candidates = [
      path.resolve(process.cwd(), "maps", "bloodgulch.map"),
      path.resolve(process.cwd(), "..", "maps", "bloodgulch.map"),
    ];
    const mapPath = candidates.find((c) => fs.existsSync(c));
    assert.ok(mapPath, "maps/bloodgulch.map must exist");

    const sampler = SbspFloorSampler.fromMapFile(mapPath);
    const trunkContact = sampler.queryMassPointSphereContact({ x: 38.5, y: -96.0, z: 0.5 }, 0.4);
    assert.ok(
      trunkContact && trunkContact.source?.includes("tree_desert_whitebark[19]"),
      "queryMassPointSphereContact must detect tree_desert_whitebark[19] trunk",
    );
    assert.ok(
      Math.abs(trunkContact.nz) < 0.5,
      `tree trunk contact must have horizontal normal, got nz=${trunkContact.nz}`,
    );

    const world = new WorldState(sampler);
    const hogDef = sampler.vehicles.palette.find((v) => v.name.includes("mp_warthog"))!;
    assert.ok(hogDef);

    const startFloor = sampler.sampleFloor(35.0, -96.0, 3.0, 5.0);
    const startZ = (startFloor?.z ?? 0) + hogDef.groundClearance + 0.05;
    const aimYaw = Math.atan2(-96.76 - -96.0, 39.59 - 35.0);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 35.0, y: -96.0, z: startZ },
      rotation: { yaw: aimYaw, pitch: 0, roll: 0 },
      vehicleDatum: hogDef.datum,
      def: hogDef,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    hog.occupants[0] = driver.playerIndex;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;

    let maxZ = -Infinity;
    let blockedAtTrunk = false;
    for (let t = 1; t <= 120; t++) {
      world.applyInput(driver.playerIndex, {
        updateId: t & 0x3f,
        digitalThrottle: { forward: true, back: false, left: false, right: false },
        yaw: aimYaw,
        pitch: 0,
      });
      world.stepPlayer(driver.playerIndex);
      if (hog.position.z > maxZ) maxZ = hog.position.z;
      if (t >= 60 && t <= 75 && hog.position.x < 39.2 && hog.velocity.x <= 0.01) {
        blockedAtTrunk = true;
      }
    }

    assert.ok(
      blockedAtTrunk,
      `Warthog must collide with tree trunk rather than passing straight through (final x=${hog.position.x})`,
    );
    assert.ok(
      maxZ < 1.2,
      `Warthog must not be lifted/stuck in overhead tree branches (maxZ=${maxZ}, branch ~1.88)`,
    );
    assert.ok(
      hog.up.z > 0.8,
      `Warthog must remain upright against tree trunk (up.z=${hog.up.z})`,
    );
  });

  it("0x004f1540 leaves frictionType=0 (point) unscaled and projects pmp.flags&1 drive force through anisotropic scaling", () => {
    // 1) frictionType === 0 (point) returns F_tan unscaled regardless of fPar/fPerp
    const pointOut = applyAnisotropicFriction(
      10, -20, 5,
      1, 0, 0,
      0, 1, 0,
      0, 0, 1,
      0,
      0.0,
      0.25,
    );
    assertClose(pointOut.x, 10, 1e-6);
    assertClose(pointOut.y, -20, 1e-6);
    assertClose(pointOut.z, 5, 1e-6);

    // 2) frictionType === 1 (forward) scales parallel by fPar and perpendicular by fPerp
    const fwdOut = applyAnisotropicFriction(
      10, -20, 4,
      1, 0, 0,
      0, 1, 0,
      0, 0, 1,
      1,
      0.75,
      0.45,
    );
    assertClose(fwdOut.x, 7.5, 1e-6);
    assertClose(fwdOut.y, -9.0, 1e-6);
    assertClose(fwdOut.z, 1.8, 1e-6);

    // 3) Powered drive force (pmp.flags & 1) is added to F_tan BEFORE anisotropic projection
    //    so fPar scales the forward drive force on a flat ground contact.
    const testDef = makeVehicleDef({
      type: VEHICLE_TYPE_JEEP,
      maxForwardSpeed: 0.2,
      speedAcceleration: 0.1,
      speedDeceleration: 0.1,
      physics: {
        datum: 1,
        tagIndex: 1,
        name: "aniso_drive_test",
        radius: -1,
        mass: 1000,
        centerOfMass: { x: 0, y: 0, z: 0 },
        gravityScale: 1,
        groundFriction: 0.2,
        groundDepth: 0.15,
        groundDampFrac: 0.05,
        groundNormalK1: 0.70710677,
        groundNormalK0: 0.5,
        airFriction: 0.0,
        inertia: { x: 500, y: 500, z: 500 },
        poweredMassPoints: [
          {
            name: "front",
            flags: 1,
            antigravStrength: 0,
            antigravOffset: 0,
            antigravHeight: 0,
            antigravDampFrac: 0,
            antigravNormalK1: 0,
            antigravNormalK0: 0,
          },
        ],
        massPoints: [
          {
            name: "w0",
            poweredMassPointIndex: 0,
            modelNodeIndex: 0,
            flags: 0,
            relativeMass: 1,
            mass: 250,
            position: { x: 1, y: 1, z: -0.2 },
            forward: { x: 1, y: 0, z: 0 },
            up: { x: 0, y: 0, z: 1 },
            frictionType: 1,
            frictionParallelScale: 0.5,
            frictionPerpendicularScale: 0.2,
            radius: 0.3,
          },
          {
            name: "w1",
            poweredMassPointIndex: 0,
            modelNodeIndex: 0,
            flags: 0,
            relativeMass: 1,
            mass: 250,
            position: { x: 1, y: -1, z: -0.2 },
            forward: { x: 1, y: 0, z: 0 },
            up: { x: 0, y: 0, z: 1 },
            frictionType: 1,
            frictionParallelScale: 0.5,
            frictionPerpendicularScale: 0.2,
            radius: 0.3,
          },
          {
            name: "w2",
            poweredMassPointIndex: 0,
            modelNodeIndex: 0,
            flags: 0,
            relativeMass: 1,
            mass: 250,
            position: { x: -1, y: 1, z: -0.2 },
            forward: { x: 1, y: 0, z: 0 },
            up: { x: 0, y: 0, z: 1 },
            frictionType: 1,
            frictionParallelScale: 0.5,
            frictionPerpendicularScale: 0.2,
            radius: 0.3,
          },
          {
            name: "w3",
            poweredMassPointIndex: 0,
            modelNodeIndex: 0,
            flags: 0,
            relativeMass: 1,
            mass: 250,
            position: { x: -1, y: -1, z: -0.2 },
            forward: { x: 1, y: 0, z: 0 },
            up: { x: 0, y: 0, z: 1 },
            frictionType: 1,
            frictionParallelScale: 0.5,
            frictionPerpendicularScale: 0.2,
            radius: 0.3,
          },
        ],
      },
    });
    const world = new WorldState(null);
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0.4 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: testDef.datum,
      def: testDef,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = driver.playerIndex;
    driver.vehicleId = veh.id;
    driver.seatIndex = 0;
    driver.digitalThrottle = { forward: true, back: false, left: false, right: false };
    driver.yaw = 0;

    world.stepVehicles();
    // Each of the 4 MPs: F_drive_scaled = (0.2 * 250 * 0.1) * 0.5 = 2.5 => total Fx = 10 => dvx = 10 / 1000 = 0.01
    assertClose(veh.velocity.x, 0.01, 1e-5);
  });

  it("Blood Gulch Warthog colliding with parked Scorpion at 0.10 wu overlap receives dv ~= 0.003565 wu/tick (no launch)", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const hogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;
    const tankDef = data.palette.find((v) => v.name.includes("scorpion_mp"))!;
    assert.ok(hogDef?.physics && tankDef?.physics);
    assertClose(hogDef.physics.mass, 5000, 0.1);
    assertClose(tankDef.physics.mass, 20000, 0.1);

    // Isolate a single front-Warthog vs rear-Scorpion MP pair overlapping by exactly 0.10 wu along X
    // using the exact Blood Gulch vehicle total masses (5000 vs 20000) and inertia tensors.
    const singlePairHogDef: VehicleDef = {
      ...hogDef,
      physics: {
        ...hogDef.physics,
        centerOfMass: { x: 0, y: 0, z: 0 },
        massPoints: [
          {
            ...hogDef.physics.massPoints[0],
            position: { x: 1.0, y: 0, z: 0 },
            radius: 0.3,
          },
          {
            ...hogDef.physics.massPoints[1],
            position: { x: -1.0, y: 0.5, z: 0 },
            radius: 0.3,
          },
          {
            ...hogDef.physics.massPoints[2],
            position: { x: -1.0, y: -0.5, z: 0 },
            radius: 0.3,
          },
        ],
      },
    };
    const singlePairTankDef: VehicleDef = {
      ...tankDef,
      physics: {
        ...tankDef.physics,
        centerOfMass: { x: 0, y: 0, z: 0 },
        massPoints: [
          {
            ...tankDef.physics.massPoints[0],
            position: { x: -1.0, y: 0, z: 0 },
            radius: 0.5,
          },
          {
            ...tankDef.physics.massPoints[1],
            position: { x: 1.0, y: 0.5, z: 0 },
            radius: 0.5,
          },
          {
            ...tankDef.physics.massPoints[2],
            position: { x: 1.0, y: -0.5, z: 0 },
            radius: 0.5,
          },
        ],
      },
    };

    const world = new WorldState(null);
    // Place both at z = 10 (no ground contact friction) with r1 + r2 = 0.80, dist = 0.70 => overlap = 0.10 wu
    // Warthog front MP at x = 0 + 1.0 = 1.0; Scorpion rear MP at x = 2.7 - 1.0 = 1.7 => dist = 0.70 wu
    const scorpion = world.spawnVehicle({
      index: 0,
      typeIndex: 1,
      notPlacedFlags: 0,
      position: { x: 2.7, y: 0, z: 10.0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: singlePairTankDef.datum,
      def: singlePairTankDef,
    });
    scorpion.atRest = true;

    const warthog = world.spawnVehicle({
      index: 1,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0.0, y: 0, z: 10.0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: singlePairHogDef.datum,
      def: singlePairHogDef,
    });
    warthog.atRest = false;

    world.stepVehicles();

    // Expected: F = 2 * (g / 0.2) * (0.10 * 0.5) * sqrt(5000 * 20000) = 0.0035651792 * 5000
    // dv_warthog = -F / 5000 = -0.0035651792 wu/tick; dv_scorpion = +F / 20000 = +0.0008912948 wu/tick
    assertClose(Math.abs(warthog.velocity.x), 0.0035651792, 1e-5);
    assert.ok(warthog.velocity.x < 0, `Warthog must be pushed in -X away from Scorpion, got ${warthog.velocity.x}`);
    assertClose(scorpion.velocity.x, 0.0008912948, 1e-5);
    assert.equal(warthog.extForce.x, 0, "extForce must be zeroed after integration");
    assert.equal(scorpion.extForce.x, 0, "Scorpion extForce must be zeroed after integration");
  });

  it("parses Blood Gulch Warthog turnRate=180.0 (vehi+0x314), powered_seats[0] ramps, and reaches full 30-deg steering lock in 5 ticks", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;
    const ghostDef = data.palette.find((v) => v.name.includes("ghost_mp"))!;
    const bansheeDef = data.palette.find((v) => v.name.includes("banshee_mp"))!;
    const scorpionDef = data.palette.find((v) => v.name.includes("scorpion_mp"))!;

    assertClose(warthogDef.turnRate, 180.0, 1e-4);
    assertClose(warthogDef.wheelCircumference ?? 0, 1.0, 1e-4);
    assertClose(warthogDef.driverPowerupTime ?? 0, 1.0, 1e-4);
    assertClose(warthogDef.driverPowerdownTime ?? 0, 0.1, 1e-4);
    assertClose(scorpionDef.driverPowerupTime ?? 0, 1.0, 1e-4);
    assertClose(scorpionDef.driverPowerdownTime ?? 0, 0.1, 1e-4);
    assertClose(ghostDef.driverPowerupTime ?? 0, 2.0, 1e-4);
    assertClose(ghostDef.driverPowerdownTime ?? 0, 1.0, 1e-4);
    assertClose(bansheeDef.driverPowerupTime ?? 0, 2.0, 1e-4);
    assertClose(bansheeDef.driverPowerdownTime ?? 0, 1.0, 1e-4);

    // Warthog steering lock: 180 deg/s = 6 deg/tick -> 30 deg (pi/6 rad) in exactly 5 ticks
    const world = new WorldState(null);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    hog.occupants[0] = driver.playerIndex;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;

    const fullLockRad = Math.fround(30 * (Math.PI / 180));
    driver.yaw = Math.PI / 2; // +90 deg aim -> requests full +30 deg left lock
    for (let t = 1; t <= 4; t++) {
      world.stepVehicles();
      assert.ok(hog.steer < fullLockRad - 1e-4, `tick ${t} should be below full 30-deg lock, got ${hog.steer}`);
    }
    world.stepVehicles(); // tick 5
    assertClose(hog.steer, fullLockRad, 1e-4);

    // Verify Warthog powered_seats[0] ramp: +1/30 per tick up, -1/3 per tick down
    assertClose(hog.hoverPower, 5 / 30, 1e-4);
    hog.occupants[0] = null;
    driver.vehicleId = null;
    driver.seatIndex = -1;
    world.stepVehicles(); // -1/3 -> clamped to 0.0
    assertClose(hog.hoverPower, 0.0, 1e-5);

    // Verify Ghost powered_seats[0] ramp: +1/60 per tick up (60 ticks), -1/30 per tick down (30 ticks)
    const ghost = world.spawnVehicle({
      index: 1,
      typeIndex: 2,
      notPlacedFlags: 0,
      position: { x: 20, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: ghostDef.datum,
      def: ghostDef,
    });
    const pilot = world.spawnPlayer(1, "Pilot", 0);
    ghost.occupants[0] = pilot.playerIndex;
    pilot.vehicleId = ghost.id;
    pilot.seatIndex = 0;
    for (let t = 0; t < 30; t++) {
      world.stepVehicles();
    }
    assertClose(ghost.hoverPower, 0.5, 1e-3);
    for (let t = 0; t < 30; t++) {
      world.stepVehicles();
    }
    assertClose(ghost.hoverPower, 1.0, 1e-5);
    ghost.occupants[0] = null;
    pilot.vehicleId = null;
    pilot.seatIndex = -1;
    for (let t = 0; t < 15; t++) {
      world.stepVehicles();
    }
    assertClose(ghost.hoverPower, 0.5, 1e-3);
    for (let t = 0; t < 15; t++) {
      world.stepVehicles();
    }
    assertClose(ghost.hoverPower, 0.0, 1e-5);
  });

  it("saturates diagonal W+A Warthog throttle at 100% max_fwd (0.275 wu/tick), performs split-tick zero-crossing, and gates Scorpion steering at zero throttle", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;
    const scorpionDef = data.palette.find((v) => v.name.includes("scorpion_mp"))!;

    // 1) Diagonal W+A (rawThrottle = +0.70710677) saturates at 100% max_fwd (0.275 wu/tick), NOT 0.7071 * 0.275
    const world = new WorldState(null);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    hog.occupants[0] = driver.playerIndex;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;
    driver.digitalThrottle = { forward: true, back: false, left: true, right: false };
    driver.yaw = 0;

    for (let t = 0; t < 120; t++) {
      world.stepVehicles();
    }
    assertClose(hog.throttle, 0.275, 1e-5);

    // 2) Split-tick zero-crossing (`0x004f4cb0`): (*val / d + 1.0) * a when crossing 0.0 upward,
    // and (*val / d - 1.0) * a when crossing 0.0 downward
    const crossedUp = smoothVehicleControl004f4da0(-0.0055, 0.275, 0.12, 0.0028, 0.011, 1.0, 1.0);
    assertClose(crossedUp, (-0.0055 / 0.011 + 1.0) * 0.0028, 1e-6); // +0.0014

    const crossedDown = smoothVehicleControl004f4da0(0.0055, 0.275, 0.12, 0.0028, 0.011, -1.0, 1.0);
    assertClose(crossedDown, (0.0055 / 0.011 - 1.0) * 0.0028, 1e-6); // -0.0014

    // 3) Scorpion steering: forced to target=0, scale=1 when smoothed_throttle == 0; scale=2 otherwise
    const tank = world.spawnVehicle({
      index: 1,
      typeIndex: 1,
      notPlacedFlags: 0,
      position: { x: 25, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: scorpionDef.datum,
      def: scorpionDef,
    });
    const tankDriver = world.spawnPlayer(1, "Tanker", 0);
    tank.occupants[0] = tankDriver.playerIndex;
    tankDriver.vehicleId = tank.id;
    tankDriver.seatIndex = 0;
    tankDriver.yaw = Math.PI / 2; // +90 deg yaw_err
    tankDriver.digitalThrottle = { forward: false, back: false, left: false, right: false };

    for (let t = 0; t < 10; t++) {
      world.stepVehicles();
    }
    assertClose(tank.throttle, 0.0, 1e-6);
    assertClose(tank.steer, 0.0, 1e-6);

    // Once moving forward, Scorpion ramps steer at scale=2.0 (2 * accel = 0.004/tick) toward maxFwd
    tankDriver.digitalThrottle = { forward: true, back: false, left: false, right: false };
    world.stepVehicles();
    assertClose(tank.throttle, scorpionDef.speedAcceleration, 1e-6);
    assertClose(tank.steer, scorpionDef.speedAcceleration * 2.0, 1e-6);
  });

  it("0x24 emits update_id = U paired with post_step(U) pos/vel/angVel/fwd/up", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;

    const world = new WorldState(null);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    hog.occupants[0] = driver.playerIndex;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;

    for (let u = 1; u <= 15; u++) {
      world.applyInput(driver.playerIndex, {
        updateId: u,
        digitalThrottle: { forward: true, back: false, left: false, right: false },
        yaw: 0.4,
        pitch: 0,
      });
      world.stepPlayer(driver.playerIndex);
    }

    const postPos = { ...hog.position };
    const postVel = { ...hog.velocity };
    const postAngVel = { ...hog.angularVelocity };
    const postFwd = { ...hog.forward };
    const postUp = { ...hog.up };

    const upd24 = world.consumeLocalVehicle24Update(driver.playerIndex);
    assert.ok(upd24);
    assert.equal(upd24.updateId, 15, "0x24 must emit update_id = U (15), not U - 1");
    assert.deepEqual(upd24.position, postPos);
    assert.deepEqual(upd24.velocity, postVel);
    assert.deepEqual(upd24.angularVelocity, postAngVel);
    assert.deepEqual(upd24.forward, postFwd);
    assert.deepEqual(upd24.up, postUp);
  });

  it("0x004f2a00 side-swipe between two Blood Gulch Warthogs at 1.31 wu lateral offset produces symmetric linear forces and exact roll/yaw torques around p_contact", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;
    const phys = warthogDef.physics!;
    const com = phys.centerOfMass!;
    const m = phys.mass;
    const im = phys.inertialMatrixAndInverse!;
    const g = Math.fround(0.0035651773);

    const world = new WorldState(null);
    // Glancing side-swipe at 1.31 wu lateral offset (+Y): hog1 approaches at slight
    // yaw (0.25 rad) so its front-left tire/fender grazes parked hog2's right side
    // in free air (z = 10), testing non-identity R_veh, p_contact, linear symmetry,
    // and roll/yaw torque signs.
    const pos1 = { x: 0.0, y: 0.0, z: 10.0 };
    const pos2 = { x: 0.0, y: 1.31, z: 10.0 };
    const yaw1 = 0.25;

    const hog1 = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: pos1,
      rotation: { yaw: yaw1, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    const hog2 = world.spawnVehicle({
      index: 1,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: pos2,
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    hog1.atRest = false;
    hog2.atRest = true; // sleeping parked Warthog grazed by awake hog1

    // Reference 0x004f2a00 calculation using R_veh = [forward | cross(up, forward) | up]
    const f1x = hog1.forward.x, f1y = hog1.forward.y, f1z = hog1.forward.z;
    const u1x = hog1.up.x, u1y = hog1.up.y, u1z = hog1.up.z;
    const l1x = u1y * f1z - u1z * f1y;
    const l1y = u1z * f1x - u1x * f1z;
    const l1z = u1x * f1y - u1y * f1x;

    let expF1x = 0, expF1y = 0, expF1z = 0;
    let expT1x = 0, expT1y = 0, expT1z = 0;
    let expF2x = 0, expF2y = 0, expF2z = 0;
    let expT2x = 0, expT2y = 0, expT2z = 0;
    let hitPairs = 0;

    for (const mp1 of phys.massPoints) {
      const r1 = mp1.radius > 0 ? mp1.radius : 0.3;
      const mx1 = mp1.position.x - com.x;
      const my1 = mp1.position.y - com.y;
      const mz1 = mp1.position.z - com.z;
      const p1x = pos1.x + f1x * mx1 + l1x * my1 + u1x * mz1;
      const p1y = pos1.y + f1y * mx1 + l1y * my1 + u1y * mz1;
      const p1z = pos1.z + f1z * mx1 + l1z * my1 + u1z * mz1;
      for (const mp2 of phys.massPoints) {
        const r2 = mp2.radius > 0 ? mp2.radius : 0.3;
        const p2x = pos2.x + (mp2.position.x - com.x);
        const p2y = pos2.y + (mp2.position.y - com.y);
        const p2z = pos2.z + (mp2.position.z - com.z);
        const dx = p2x - p1x;
        const dy = p2y - p1y;
        const dz = p2z - p1z;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 0.0001 || dist >= r1 + r2) continue;
        hitPairs += 1;

        const dirX = dx / dist;
        const dirY = dy / dist;
        const dirZ = dz / dist;
        const penHalf = (r1 + r2 - dist) * 0.5;
        const pcx = p1x + dirX * (r1 - penHalf);
        const pcy = p1y + dirY * (r1 - penHalf);
        const pcz = p1z + dirZ * (r1 - penHalf);
        const fMag = 2.0 * (g / 0.2) * penHalf * Math.sqrt(m * m);

        // veh1 pushed along -dir, veh2 pushed along +dir
        const cf1x = -dirX * fMag, cf1y = -dirY * fMag, cf1z = -dirZ * fMag;
        const cf2x = +dirX * fMag, cf2y = +dirY * fMag, cf2z = +dirZ * fMag;

        const r1x = pcx - pos1.x, r1y = pcy - pos1.y, r1z = pcz - pos1.z;
        const r2x = pcx - pos2.x, r2y = pcy - pos2.y, r2z = pcz - pos2.z;

        expF1x = Math.fround(expF1x + cf1x);
        expF1y = Math.fround(expF1y + cf1y);
        expF1z = Math.fround(expF1z + cf1z);
        expT1x = Math.fround(expT1x + (r1y * cf1z - r1z * cf1y));
        expT1y = Math.fround(expT1y + (r1z * cf1x - r1x * cf1z));
        expT1z = Math.fround(expT1z + (r1x * cf1y - r1y * cf1x));

        expF2x = Math.fround(expF2x + cf2x);
        expF2y = Math.fround(expF2y + cf2y);
        expF2z = Math.fround(expF2z + cf2z);
        expT2x = Math.fround(expT2x + (r2y * cf2z - r2z * cf2y));
        expT2y = Math.fround(expT2y + (r2z * cf2x - r2x * cf2z));
        expT2z = Math.fround(expT2z + (r2x * cf2y - r2y * cf2x));
      }
    }
    assert.ok(hitPairs > 0, "expected overlapping mass-point pairs at 1.31 wu lateral offset");

    world.stepVehicles();

    // Woken sleeping Warthog must stay awake and flag immediate 0x05
    assert.equal(hog2.atRest, false);
    assert.equal(hog2.forceImmediateSync05, true);
    assert.equal(hog1.extForce.x, 0);
    assert.equal(hog2.extForce.x, 0);

    // Equal-and-opposite linear forces (hog1 pushed -Y, hog2 pushed +Y)
    assert.ok(hog1.velocity.y < 0, `hog1 must be pushed in -Y, got vy=${hog1.velocity.y}`);
    assert.ok(hog2.velocity.y > 0, `hog2 must be pushed in +Y, got vy=${hog2.velocity.y}`);
    assertClose(hog1.velocity.x, -hog2.velocity.x, 1e-6);
    assertClose(hog1.velocity.y, -hog2.velocity.y, 1e-6);
    assertClose(hog1.velocity.z + g, -(hog2.velocity.z + g), 1e-6);
    assertClose(hog1.velocity.x, expF1x / m, 1e-5);
    assertClose(hog1.velocity.y, expF1y / m, 1e-5);
    assertClose(hog2.velocity.x, expF2x / m, 1e-5);
    assertClose(hog2.velocity.y, expF2y / m, 1e-5);

    // Roll (angVel.x), pitch (angVel.y), and yaw (angVel.z) must match R * I_local^-1 * R^T * tau
    const t1LocX = f1x * expT1x + f1y * expT1y + f1z * expT1z;
    const t1LocY = l1x * expT1x + l1y * expT1y + l1z * expT1z;
    const t1LocZ = u1x * expT1x + u1y * expT1y + u1z * expT1z;
    const a1LocX = im[9] * t1LocX + im[10] * t1LocY + im[11] * t1LocZ;
    const a1LocY = im[12] * t1LocX + im[13] * t1LocY + im[14] * t1LocZ;
    const a1LocZ = im[15] * t1LocX + im[16] * t1LocY + im[17] * t1LocZ;
    const expW1x = f1x * a1LocX + l1x * a1LocY + u1x * a1LocZ;
    const expW1y = f1y * a1LocX + l1y * a1LocY + u1y * a1LocZ;
    const expW1z = f1z * a1LocX + l1z * a1LocY + u1z * a1LocZ;

    const expW2x = im[9] * expT2x + im[10] * expT2y + im[11] * expT2z;
    const expW2y = im[12] * expT2x + im[13] * expT2y + im[14] * expT2z;
    const expW2z = im[15] * expT2x + im[16] * expT2y + im[17] * expT2z;

    assertClose(hog1.angularVelocity.x, expW1x, 1e-5);
    assertClose(hog1.angularVelocity.y, expW1y, 1e-5);
    assertClose(hog1.angularVelocity.z, expW1z, 1e-5);
    assertClose(hog2.angularVelocity.x, expW2x, 1e-5);
    assertClose(hog2.angularVelocity.y, expW2y, 1e-5);
    assertClose(hog2.angularVelocity.z, expW2z, 1e-5);
    // Physically correct roll (below-COM tire contact) and yaw torques must be non-zero
    assert.ok(Math.abs(hog1.angularVelocity.x) > 1e-4, "expected non-zero roll torque on hog1");
    assert.ok(Math.abs(hog1.angularVelocity.z) > 1e-4, "expected non-zero yaw torque on hog1");
    assert.ok(Math.abs(hog2.angularVelocity.x) > 1e-4, "expected non-zero roll torque on hog2");
    assert.ok(Math.abs(hog2.angularVelocity.z) > 1e-4, "expected non-zero yaw torque on hog2");
  });

  it("parked Warthog re-arms pendingSleepSync05 after 15-tick settle decay completes so final 0x05 carries exact settled pose", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;

    const world = new WorldState(null);
    const hog = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0.7 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: warthogDef.datum,
      def: warthogDef,
    });
    hog.atRest = false;

    let sawInitialSleep = false;
    let sawFinalSettledSync = false;
    for (let t = 0; t < 400; t++) {
      const prevAtRest = hog.atRest;
      const prevTimer = hog.sleepTimer;
      world.stepVehicles();
      if (!prevAtRest && hog.atRest) {
        sawInitialSleep = true;
        assert.equal(hog.pendingSleepSync05, true);
        // Simulate index.ts consuming the initial sleep-entry 0x05
        hog.pendingSleepSync05 = false;
      } else if (prevAtRest && prevTimer === 1 && hog.sleepTimer === 0) {
        sawFinalSettledSync = hog.pendingSleepSync05;
        assert.equal(hog.velocity.x, 0);
        assert.equal(hog.velocity.y, 0);
        assert.equal(hog.velocity.z, 0);
        assert.equal(hog.angularVelocity.x, 0);
        assert.equal(hog.angularVelocity.y, 0);
        assert.equal(hog.angularVelocity.z, 0);
        break;
      }
    }
    assert.equal(sawInitialSleep, true, "Warthog must enter atRest = true");
    assert.equal(
      sawFinalSettledSync,
      true,
      "completion of 15-tick sleepTimer decay must re-arm pendingSleepSync05 for final settled 0x05",
    );
  });

  it("entering and exiting a parked Warthog on a gentle Blood Gulch slope with thr=0 keeps atRest=true with zero creep (|Δpos| === 0)", () => {
    const candidates = [
      path.resolve(process.cwd(), "maps", "bloodgulch.map"),
      path.resolve(process.cwd(), "..", "maps", "bloodgulch.map"),
    ];
    const mapPath = candidates.find((c) => fs.existsSync(c));
    assert.ok(mapPath, "maps/bloodgulch.map must exist");
    const buf = fs.readFileSync(mapPath);
    const sampler = SbspFloorSampler.fromMapFile(mapPath);
    const data = parseMapVehicles(buf);
    const warthogDef = data.palette.find((v) => v.name.includes("mp_warthog"))!;
    assert.equal(warthogDef.flags, 0x0cd1);
    assert.equal(warthogDef.flags & 0x2f, 0x01);

    // Find a real Blood Gulch Warthog spawn on a gentle slope (0.85 < nz < 0.999)
    const hogSpawns = data.spawns.filter(
      (s) => s.def.name.includes("mp_warthog") && (s.notPlacedFlags & 1) === 0,
    );
    let chosenSpawn = hogSpawns[0]!;
    let chosenNormalZ = 1.0;
    for (const sp of hogSpawns) {
      const sample = sampler.sampleFloor(sp.position.x, sp.position.y, sp.position.z + 1.0, 2.0);
      if (sample && sample.nz < 0.999 && sample.nz > 0.85) {
        chosenSpawn = sp;
        chosenNormalZ = sample.nz;
        break;
      }
    }
    assert.ok(
      chosenNormalZ < 0.999,
      `Expected a Blood Gulch Warthog spawn on a gentle slope, got nz=${chosenNormalZ}`,
    );

    const world = new WorldState(sampler);
    const hog = world.spawnVehicle(chosenSpawn);
    // Let it settle cleanly to atRest=true, sleepTimer=0, simulating already-synced parked state
    hog.atRest = false;
    for (let t = 0; t < 400 && !(hog.atRest && hog.sleepTimer === 0); t++) {
      world.stepVehicles();
    }
    assert.equal(hog.atRest, true, "Warthog must settle to atRest=true on gentle slope");
    assert.equal(hog.sleepTimer, 0, "Warthog must finish 15-tick settle decay");
    hog.pendingSleepSync05 = false;
    hog.forceImmediateSync05 = false;
    hog.lastSync05AtRest = true;

    const parkedPos = { ...hog.position };
    const driver = world.spawnPlayer(0, "IdleDriver", 0);
    driver.position = { x: hog.position.x, y: hog.position.y, z: hog.position.z };

    // Enter driver seat with thr = 0 and look off-axis (steering alone must not wake 0x0cd1)
    world.applyInput(0, { updateId: 1, yaw: 0.8, pitch: 0, controlFlags: CONTROL_FLAG_ACTION });
    world.stepPlayer(0);
    world.stepVehicles();
    assert.equal(driver.vehicleId, hog.id);
    assert.equal(hog.atRest, true, "entering parked Warthog with thr=0 must not wake it");

    // Sit idle for 35 ticks while hoverPower ramps 0 -> 1.0 and steer ramps off-axis
    for (let t = 0; t < 35; t++) {
      world.applyInput(0, { updateId: (2 + t) & 0x3f, yaw: 0.8, pitch: 0, controlFlags: 0 });
      world.stepPlayer(0);
      world.stepVehicles();
      assert.equal(hog.atRest, true, `Warthog must stay atRest=true while idle (tick ${t})`);
    }
    assertClose(hog.hoverPower, 1.0, 1e-5);

    // Initiate voluntary animated exit (18-tick 0x1b animation) with thr = 0
    world.applyInput(0, { updateId: 40, yaw: 0.8, pitch: 0, controlFlags: CONTROL_FLAG_ACTION });
    world.stepPlayer(0);
    world.stepVehicles();
    assert.ok(driver.vehicleExitAnimTicks > 0, "voluntary exit starts 0x1b animation");

    for (let t = 0; t < 40 && driver.vehicleId !== null; t++) {
      world.applyInput(0, { updateId: (41 + t) & 0x3f, yaw: 0.8, pitch: 0, controlFlags: 0 });
      world.stepPlayer(0);
      world.stepVehicles();
      assert.equal(hog.atRest, true, `Warthog must stay atRest=true during 0x1b exit (tick ${t})`);
    }
    assert.equal(driver.vehicleId, null, "driver must detach after 0x1b exit animation");
    assert.equal(hog.atRest, true, "Warthog must remain atRest=true after exit");

    const deltaPos = Math.hypot(
      hog.position.x - parkedPos.x,
      hog.position.y - parkedPos.y,
      hog.position.z - parkedPos.z,
    );
    assert.equal(deltaPos, 0, `expected zero position creep (|Δpos| === 0), got ${deltaPos}`);
    assert.equal(
      hog.forceImmediateSync05,
      false,
      "already-synced atRest Warthog with zero movement must not emit a redundant 0x05 on exit",
    );

    // Re-enter after post-exit cooldown and apply forward throttle -> must wake via flags & 0x01
    driver.position = { x: hog.position.x, y: hog.position.y, z: hog.position.z };
    for (let t = 0; t < 15; t++) {
      world.applyInput(0, { updateId: (10 + t) & 0x3f, controlFlags: 0 });
      world.stepPlayer(0);
    }
    world.applyInput(0, { updateId: 25, controlFlags: CONTROL_FLAG_ACTION });
    world.stepPlayer(0);
    assert.equal(driver.vehicleId, hog.id);
    world.applyInput(0, {
      updateId: 26,
      controlFlags: 0,
      digitalThrottle: { forward: true, back: false, left: false, right: false },
    });
    world.stepPlayer(0);
    world.stepVehicles();
    assert.equal(hog.atRest, false, "non-zero throttle must wake Warthog via vehi.flags & 0x01");
  });

  it("entering a parked Ghost or Banshee (flags & 0x04) still wakes it via hoverPower > 0", () => {
    const buf = loadBloodgulchBuffer();
    const data = parseMapVehicles(buf);
    const ghostDef = data.palette.find((v) => v.name.includes("ghost_mp"))!;
    const bansheeDef = data.palette.find((v) => v.name.includes("banshee_mp"))!;
    assert.ok((ghostDef.flags & 0x04) !== 0, "Ghost must have vehi.flags & 0x04");
    assert.ok((bansheeDef.flags & 0x04) !== 0, "Banshee must have vehi.flags & 0x04");

    for (const [label, def] of [
      ["Ghost", ghostDef],
      ["Banshee", bansheeDef],
    ] as const) {
      const world = new WorldState(null);
      const veh = world.spawnVehicle({
        index: 0,
        typeIndex: 0,
        notPlacedFlags: 0,
        position: { x: 0, y: 0, z: 0.4 },
        rotation: { yaw: 0, pitch: 0, roll: 0 },
        vehicleDatum: def.datum,
        def,
      });
      veh.atRest = true;
      veh.sleepTimer = 0;
      veh.hoverPower = 0;

      const driver = world.spawnPlayer(0, `${label}Pilot`, 0);
      driver.position = { x: veh.position.x, y: veh.position.y, z: veh.position.z };

      // Enter driver seat with thr = 0
      world.applyInput(0, { updateId: 1, controlFlags: CONTROL_FLAG_ACTION });
      world.stepPlayer(0);
      world.stepVehicles();

      assert.equal(driver.vehicleId, veh.id, `${label} pilot must be seated`);
      assert.ok(veh.hoverPower > 0, `${label} hoverPower must ramp > 0 on seat entry`);
      assert.equal(
        veh.atRest,
        false,
        `${label} (flags & 0x04) must wake via hoverPower > 0 even with thr=0`,
      );
    }
  });
});
