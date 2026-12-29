import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  computePhysicsMassPointClearance,
  computeVehicleGroundClearance,
  parseMapVehicles,
  type VehicleDef,
} from "../src/game/bsp.js";
import {
  CONTROL_FLAG_ACTION,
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
  return {
    datum: 1,
    tagIndex: 1,
    name: "test_vehicle",
    flags: 0,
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
    assertClose(computePhysicsMassPointClearance(ghost.physics), 0.138, 1e-3);
    // Ghost antigrav equilibrium with N_hover = 2 powered mass points (1.5 front split across 2 wings + 1.5 rear = 3.0) -> 0.5802 wu
    assertClose(computeVehicleGroundClearance(ghost), 0.5802, 1e-3);
    // Banshee non-antigrav bottom-contacting mass points (N_contact = 2 wing tips at r - z = 0.07) -> d_eq = 0.075 -> 0.5929 wu
    assertClose(computePhysicsMassPointClearance(banshee.physics), 0.5929, 1e-3);
    // Banshee (alien_fighter) rests on its non-antigrav hull/wing mass points when grounded (no antigrav hover offset)
    assertClose(computeVehicleGroundClearance(banshee), 0.5929, 1e-3);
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

    // Release then press action again to exit.
    p.controlFlags = 0;
    world.stepPlayer(0);
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);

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
    // Multi-point antigrav equilibrium across N_hover = 2 powered mass points:
    // 1.5 * (1 - (Z-0.248)/0.75)^2 + 1.5 * (1 - (Z-0.278)/0.75)^2 = 1.0 -> Z ≈ 0.58025 wu
    const expectedZ = 0.58025;
    assertClose(computeVehicleGroundClearance(def), expectedZ, 1e-3);

    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 2,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: expectedZ },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });

    for (let i = 0; i < 60; i++) {
      world.stepVehicles();
    }
    assertClose(veh.position.z, expectedZ, 0.02);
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
});
