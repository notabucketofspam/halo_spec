import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SbspFloorSampler,
  type PhysicsDef,
  type VehicleDef,
} from "../src/game/bsp.js";
import {
  decodeUnitVehicleEnterExit09,
  encodeUnitVehicleExit09,
} from "../src/game/messages.js";
import {
  CONTROL_FLAG_ACTION,
  GRAVITY_PER_TICK_SQ,
  VEHICLE_FLAG_FLIPPING,
  VEHICLE_OVERTURNED_EJECT_TICKS,
  VEHICLE_TYPE_BANSHEE,
  VEHICLE_TYPE_JEEP,
  VEHICLE_TYPE_TANK,
  WorldState,
} from "../src/game/world.js";

function makeMassPointWarthogDef(): VehicleDef {
  const physics: PhysicsDef = {
    datum: 0xe3840211,
    tagIndex: 529,
    name: "vehicles\\warthog\\warthog",
    mass: 4000,
    centerOfMass: { x: 0, y: 0, z: 0 },
    gravityScale: 1.0,
    groundFriction: 0.25,
    groundDepth: 0.15,
    groundDampFrac: 0.2,
    groundNormalK0: 0.5,
    groundNormalK1: 0.70710677,
    airFriction: 0.005,
    inertia: { x: 1200, y: 2000, z: 2400 },
    poweredMassPoints: [
      {
        name: "front",
        flags: 1, // powered drive
        antigravStrength: 0,
        antigravOffset: 0,
        antigravHeight: 0,
        antigravDampFrac: 0,
        antigravNormalK1: 0.70710677,
        antigravNormalK0: 0.5,
      },
      {
        name: "back",
        flags: 1, // powered drive
        antigravStrength: 0,
        antigravOffset: 0,
        antigravHeight: 0,
        antigravDampFrac: 0,
        antigravNormalK1: 0.70710677,
        antigravNormalK0: 0.5,
      },
    ],
    massPoints: [
      { name: "fl", poweredMassPointIndex: 0, flags: 0, relativeMass: 1, mass: 1000, position: { x: 1.0, y: 0.7, z: -0.2 }, radius: 0.35 },
      { name: "fr", poweredMassPointIndex: 0, flags: 0, relativeMass: 1, mass: 1000, position: { x: 1.0, y: -0.7, z: -0.2 }, radius: 0.35 },
      { name: "bl", poweredMassPointIndex: 1, flags: 0, relativeMass: 1, mass: 1000, position: { x: -1.0, y: 0.7, z: -0.2 }, radius: 0.35 },
      { name: "br", poweredMassPointIndex: 1, flags: 0, relativeMass: 1, mass: 1000, position: { x: -1.0, y: -0.7, z: -0.2 }, radius: 0.35 },
    ],
  };
  return {
    datum: 0xe3840210,
    tagIndex: 528,
    name: "vehicles\\warthog\\mp_warthog",
    flags: 0x0f,
    type: VEHICLE_TYPE_JEEP,
    maxForwardSpeed: Math.fround(0.275),
    maxReverseSpeed: Math.fround(0.15),
    speedAcceleration: Math.fround(0.015),
    speedDeceleration: Math.fround(0.015),
    maxLeftTurn: 30,
    maxRightTurn: -30,
    turnRate: 180,
    flipMin: -1.0,
    flipMax: 1.0,
    seats: [
      { flags: 0x14, label: "W-driver", exitOffset: { x: 0, y: 1.2, z: 0.1 } },
      { flags: 0x60, label: "W-passenger", exitOffset: { x: 0, y: -1.2, z: 0.1 } },
    ],
    physicsDatum: physics.datum,
    physics,
  };
}

function makeMassPointScorpionDef(): VehicleDef {
  const physics: PhysicsDef = {
    datum: 0xe3840221,
    tagIndex: 531,
    name: "vehicles\\scorpion\\scorpion",
    mass: 40000,
    centerOfMass: { x: 0, y: 0, z: 0 },
    gravityScale: 1.0,
    groundFriction: 0.3,
    groundDepth: 0.15,
    groundDampFrac: 0.2,
    groundNormalK0: 0.5,
    groundNormalK1: 0.70710677,
    airFriction: 0.005,
    inertia: { x: 20000, y: 30000, z: 35000 },
    poweredMassPoints: [
      {
        name: "left",
        flags: 1,
        antigravStrength: 0,
        antigravOffset: 0,
        antigravHeight: 0,
        antigravDampFrac: 0,
        antigravNormalK1: 0.70710677,
        antigravNormalK0: 0.5,
      },
      {
        name: "right",
        flags: 1,
        antigravStrength: 0,
        antigravOffset: 0,
        antigravHeight: 0,
        antigravDampFrac: 0,
        antigravNormalK1: 0.70710677,
        antigravNormalK0: 0.5,
      },
    ],
    massPoints: [
      { name: "fl", poweredMassPointIndex: 0, flags: 0, relativeMass: 1, mass: 10000, position: { x: 1.6, y: 1.1, z: -0.25 }, radius: 0.5 },
      { name: "fr", poweredMassPointIndex: 1, flags: 0, relativeMass: 1, mass: 10000, position: { x: 1.6, y: -1.1, z: -0.25 }, radius: 0.5 },
      { name: "bl", poweredMassPointIndex: 0, flags: 0, relativeMass: 1, mass: 10000, position: { x: -1.6, y: 1.1, z: -0.25 }, radius: 0.5 },
      { name: "br", poweredMassPointIndex: 1, flags: 0, relativeMass: 1, mass: 10000, position: { x: -1.6, y: -1.1, z: -0.25 }, radius: 0.5 },
    ],
  };
  return {
    datum: 0xe3840220,
    tagIndex: 530,
    name: "vehicles\\scorpion\\mp_scorpion",
    flags: 0x0f,
    type: VEHICLE_TYPE_TANK,
    maxForwardSpeed: Math.fround(0.15),
    maxReverseSpeed: Math.fround(0.1),
    speedAcceleration: Math.fround(0.01),
    speedDeceleration: Math.fround(0.01),
    maxLeftTurn: 30,
    maxRightTurn: -30,
    turnRate: 90,
    flipMin: -1.0,
    flipMax: 1.0,
    seats: [
      { flags: 0x14, label: "S-driver", exitOffset: { x: 0, y: 1.8, z: 0.2 } },
    ],
    physicsDatum: physics.datum,
    physics,
  };
}

describe("Playtest Round 6 polish fixes (overturned auto-eject, Warthog anti-tumble, Scorpion collision, flip push)", () => {
  it("Fix #5: requires 4 consecutive ticks of up.z < 0 && groundContacts > 0 before overturned auto-eject (0x09 immediateExit=true)", () => {
    const world = new WorldState(null, {
      spawnPoints: [{ x: 10, y: 10, z: 0, facing: 0, teamIndex: 0 }],
    });
    const def = makeMassPointWarthogDef();
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: 0.5 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const p = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    p.vehicleId = veh.id;
    p.seatIndex = 0;
    p.controlFlags = 0; // NO action key pressed!
    p.prevControlFlags = 0;

    // 1. Overturned while airborne (high above ground, groundContacts == 0) must NOT auto-eject
    veh.position = { x: 10, y: 10, z: 8.0 };
    veh.up = { x: 0, y: 0, z: -1 };
    veh.atRest = false;
    veh.groundContacts = 0;
    world.stepPlayer(0);
    assert.equal(p.vehicleId, veh.id, "airborne overturned vehicle must not auto-eject");
    assert.equal(veh.overturnedGroundTicks, 0, "airborne tick must keep overturnedGroundTicks at 0");
    world.drainEvents();

    // 2. Overturned WITH ground contact -> grace hysteresis for ticks 1..3, auto-eject on tick 4
    for (let t = 1; t < VEHICLE_OVERTURNED_EJECT_TICKS; t++) {
      veh.position = { x: 10, y: 10, z: 0.1 };
      veh.up = { x: 0, y: 0, z: -1 };
      veh.atRest = false;
      world.stepPlayer(0);
      assert.equal(
        p.vehicleId,
        veh.id,
        `must not auto-eject before ${VEHICLE_OVERTURNED_EJECT_TICKS} consecutive ticks (tick ${t})`,
      );
      assert.equal(veh.overturnedGroundTicks, t);
    }

    // Tick 4 triggers immediateExit=true
    veh.position = { x: 10, y: 10, z: 0.1 };
    veh.up = { x: 0, y: 0, z: -1 };
    veh.atRest = false;
    world.stepPlayer(0);
    const events = world.drainEvents();
    const exitEv = events.find((e) => e.type === "vehicle_exited");
    assert.ok(exitEv && exitEv.type === "vehicle_exited", "expected immediate vehicle_exited event on tick 4");
    assert.equal(exitEv.immediateExit, true, "overturned auto-eject must set immediateExit=true");
    assert.equal(p.vehicleId, null, "player must be detached immediately on tick 4");
    assert.equal(p.lastVehicleId, veh.id, "lastVehicleId must record exited vehicle for 90-tick grace");
    assert.equal(p.lastVehicleExitTick, world.gameTick, "lastVehicleExitTick must record exit tick");

    // Verify 0x09 wire packet round-trips immediateExit=true
    const pkt09 = encodeUnitVehicleExit09({
      objectIndex: exitEv.playerObjectIndex,
      immediateExit: exitEv.immediateExit,
    });
    const decoded = decodeUnitVehicleEnterExit09(pkt09);
    assert.ok(decoded, "expected decoded 0x09 packet");
    assert.equal(decoded.isExiting, true);
  });

  it("Banshee 1-2 tick terrain graze with up.z < 0 does not eject pilot and resets counter when recovering", () => {
    const world = new WorldState(null, {
      spawnPoints: [{ x: 10, y: 10, z: 0, facing: 0, teamIndex: 0 }],
    });
    const bansheeDef: VehicleDef = {
      ...makeMassPointWarthogDef(),
      datum: 0xe3840230,
      tagIndex: 532,
      name: "vehicles\\banshee\\banshee_mp",
      type: VEHICLE_TYPE_BANSHEE,
      turnRate: 0.13,
      seats: [{ flags: 0x14, label: "B-driver", exitOffset: { x: 0, y: 1.2, z: 0.1 } }],
    };
    const banshee = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: 0.1 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: bansheeDef.datum,
      def: bansheeDef,
    });
    const pilot = world.spawnPlayer(0, "Pilot", 0);
    banshee.occupants[0] = 0;
    pilot.vehicleId = banshee.id;
    pilot.seatIndex = 0;
    pilot.controlFlags = 0;
    pilot.prevControlFlags = 0;

    // 2-tick inverted terrain graze
    for (let t = 1; t <= 2; t++) {
      banshee.position = { x: 10, y: 10, z: 0.1 };
      banshee.up = { x: 0, y: 0, z: -0.25 };
      banshee.atRest = false;
      world.stepPlayer(0);
      assert.equal(pilot.vehicleId, banshee.id, `Banshee pilot must not be ejected on ${t}-tick terrain graze`);
      assert.equal(banshee.overturnedGroundTicks, t);
    }

    // Recover upright (up.z >= 0) -> counter must reset to 0
    banshee.position = { x: 10, y: 10, z: 0.1 };
    banshee.up = { x: 0, y: 0, z: 0.8 };
    banshee.atRest = false;
    world.stepPlayer(0);
    assert.equal(pilot.vehicleId, banshee.id);
    assert.equal(banshee.overturnedGroundTicks, 0, "counter must reset when up.z >= 0");

    // 2 more inverted graze ticks then lift off ground (groundContacts === 0) -> resets again
    for (let t = 1; t <= 2; t++) {
      banshee.position = { x: 10, y: 10, z: 0.1 };
      banshee.up = { x: 0, y: 0, z: -0.25 };
      banshee.atRest = false;
      world.stepPlayer(0);
      assert.equal(pilot.vehicleId, banshee.id);
      assert.equal(banshee.overturnedGroundTicks, t);
    }
    banshee.position = { x: 10, y: 10, z: 5.0 };
    banshee.up = { x: 0, y: 0, z: -0.25 };
    banshee.atRest = false;
    world.stepPlayer(0);
    assert.equal(pilot.vehicleId, banshee.id);
    assert.equal(banshee.overturnedGroundTicks, 0, "counter must reset when groundContacts === 0");
    world.drainEvents();

    // Now sustain 4 consecutive ticks of up.z < 0 && groundContacts > 0 -> ejects with immediateExit=true
    for (let t = 1; t <= VEHICLE_OVERTURNED_EJECT_TICKS; t++) {
      banshee.position = { x: 10, y: 10, z: 0.1 };
      banshee.up = { x: 0, y: 0, z: -0.5 };
      banshee.atRest = false;
      world.stepPlayer(0);
      if (t < VEHICLE_OVERTURNED_EJECT_TICKS) {
        assert.equal(pilot.vehicleId, banshee.id);
      }
    }
    const events = world.drainEvents();
    const exitEv = events.find((e) => e.type === "vehicle_exited");
    assert.ok(exitEv && exitEv.type === "vehicle_exited", "expected Banshee auto-eject after 4 consecutive ticks");
    assert.equal(exitEv.immediateExit, true, "Banshee overturned auto-eject must set immediateExit=true");
    assert.equal(pilot.vehicleId, null);
  });

  it("Driven Warthog bumping a sleeping Warthog wakes it, keeps it awake through end-of-tick, and flags forceImmediateSync05", () => {
    const world = new WorldState(null, {
      spawnPoints: [{ x: 0, y: 0, z: 0, facing: 0, teamIndex: 0 }],
    });
    // Use an intentionally tight collBoundingRadius (< outer mass-point extent ~1.57) to verify
    // the vehicle-vs-vehicle broadphase uses Math.max(boundingRadius, maxMassPointExtent).
    const hogDef: VehicleDef = {
      ...makeMassPointWarthogDef(),
      collBoundingRadius: 0.4,
    };

    // Sleeping Warthog at x = 10.0 on the ground
    const sleeper = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10.0, y: 0, z: 0.55 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: hogDef.datum,
      def: hogDef,
    });
    sleeper.atRest = true;
    sleeper.sleepTimer = 0;
    sleeper.forceImmediateSync05 = false;
    sleeper.pendingSleepSync05 = false;
    sleeper.lastSync05Tick = 10;
    sleeper.lastSync05AtRest = true;

    // Driven Warthog barely grazing sleeper's rear mass points (tiny penetration that would
    // otherwise re-sleep on the same tick if !hasExtForce were not checked):
    // sleeper rear MPs at x = 9.0, y = ±0.7 (r = 0.35); driven front MPs at x + 1.0, y = ±0.7 (r = 0.35).
    // At x = 7.31, front MPs are at x = 8.31 => dist = 0.69 < rSum = 0.70 (tiny 0.01 wu graze).
    const driven = world.spawnVehicle({
      index: 1,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 7.31, y: 0, z: 0.55 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: hogDef.datum,
      def: hogDef,
    });
    const driver = world.spawnPlayer(0, "Driver", 0);
    driven.occupants[0] = 0;
    driver.vehicleId = driven.id;
    driver.seatIndex = 0;
    driver.digitalThrottle = { forward: true, back: false, left: false, right: false };
    driven.atRest = false;

    // Step driver input (stepPlayer -> resolveVehicleCollisionsFor -> stepVehicle(driven)),
    // then advance the rest of the sim tick (stepVehicles -> stepVehicle(sleeper)).
    world.stepPlayer(0);
    world.stepVehicles();

    assert.equal(sleeper.atRest, false, "bumped sleeping Warthog must remain awake through end-of-tick");
    assert.equal(sleeper.sleepTimer, 0, "bumped sleeping Warthog sleepTimer must remain 0");
    assert.equal(sleeper.pendingSleepSync05, false, "bumped sleeping Warthog must not re-enter sleep on wake tick");
    assert.equal(
      sleeper.forceImmediateSync05,
      true,
      "bumped sleeping Warthog must set forceImmediateSync05=true for immediate 0x05 (atRest=0) broadcast",
    );
  });

  it("Fix #3 & #1: applies bidirectional ground damping (F_n < 0 on upward rebound) and k0/k1 steep-slope drive cutoff", () => {
    // 1. Bidirectional ground damping test:
    // Place Warthog barely touching flat floor (small penetration) with upward velocity vn > 0.
    // Because F_n = ((pen / groundDepth) * g - vn * groundDampFrac) * mass is NOT clamped >= 0,
    // a high upward vn produces negative normal force that pulls vz down faster than gravity alone.
    const world = new WorldState(null, {
      spawnPoints: [{ x: 0, y: 0, z: 0, facing: 0, teamIndex: 0 }],
    });
    const def = makeMassPointWarthogDef();
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0.54 }, // mp z = 0.54 - 0.2 = 0.34 < r = 0.35 => pen = 0.01 (tiny)
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    veh.atRest = false;
    veh.velocity = { x: 0, y: 0, z: 0.2 }; // strong upward rebound while still in contact
    const vzBefore = veh.velocity.z;
    world.stepVehicles();
    const dvz = veh.velocity.z - vzBefore;
    // Gravity alone would change vz by -GRAVITY_PER_TICK_SQ (-0.003565).
    // With bidirectional negative F_n damping (4 MPs * -0.2 * 0.2 = -0.16), dvz must be much more negative than -g!
    assert.ok(
      dvz < -GRAVITY_PER_TICK_SQ * 5,
      `expected bidirectional downward damping while rebounding in contact (dvz=${dvz}, -g=${-GRAVITY_PER_TICK_SQ})`,
    );

    // 2. Steep-slope k0/k1 drive cutoff test:
    // Slope with normal nz = 0.45 < k0 (0.50) must completely zero powered drive force (driveScale == 0).
    const slopeNz = 0.45;
    const slopeNx = -Math.sqrt(1 - slopeNz * slopeNz);
    // Plane passing through (0, 0, 0): slopeNx * x + slopeNz * z = 0 => z = -(slopeNx / slopeNz) * x
    const zAt = (x: number) => -(slopeNx / slopeNz) * x;
    const steepSampler = new SbspFloorSampler(
      [
        {
          minX: -10, maxX: 10, minY: -10, maxY: 10,
          nx: slopeNx, ny: 0, nz: slopeNz,
          ax: -10, ay: -10, az: zAt(-10),
          bx: 10, by: -10, bz: zAt(10),
          cx: 10, cy: 10, cz: zAt(10),
        },
        {
          minX: -10, maxX: 10, minY: -10, maxY: 10,
          nx: slopeNx, ny: 0, nz: slopeNz,
          ax: -10, ay: -10, az: zAt(-10),
          bx: 10, by: 10, bz: zAt(10),
          cx: -10, cy: 10, cz: zAt(-10),
        },
      ],
      [],
      [],
    );
    const steepWorld = new WorldState(steepSampler);
    const hog = steepWorld.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0.4 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const driver = steepWorld.spawnPlayer(0, "Driver", 0);
    hog.occupants[0] = 0;
    driver.vehicleId = hog.id;
    driver.seatIndex = 0;
    driver.digitalThrottle = { forward: true, back: false, left: false, right: false };
    hog.throttle = def.maxForwardSpeed;
    hog.atRest = false;
    hog.velocity = { x: 0, y: 0, z: 0 };
    steepWorld.stepVehicles();
    // With nz = 0.45 < k0 = 0.50, driveScale = 0 so vehicle must NOT accelerate uphill (+X)
    assert.ok(
      hog.velocity.x <= 0.001,
      `expected steep slope (nz=0.45 < k0=0.50) to cut off uphill drive, got vx=${hog.velocity.x}`,
    );
  });

  it("Fix #2: Warthog-vs-Scorpion collision uses sqrt(m1*m2), wakes sleeping Scorpion, and does not launch Warthog", () => {
    const world = new WorldState();
    const hogDef = makeMassPointWarthogDef();
    const tankDef = makeMassPointScorpionDef();

    // Spawn Scorpion at index 0, sleeping (atRest = true)
    const scorpion = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10.0, y: 0, z: 0.7 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: tankDef.datum,
      def: tankDef,
    });
    scorpion.atRest = true;
    scorpion.forceImmediateSync05 = false;

    // Spawn Warthog at index 1 (higher index!), awake, overlapping Scorpion's rear mass points
    // Scorpion rear MPs at x = 10 - 1.6 = 8.4, y = ±1.1 (r = 0.5); Warthog front MPs at x + 1.0, y = ±0.7 (r = 0.35).
    // At x = 7.05, front MPs are at x = 8.05 => dist = hypot(0.35, 0.40) = 0.5315 < rSum = 0.85 (pen = 0.32 wu).
    const warthog = world.spawnVehicle({
      index: 1,
      typeIndex: 1,
      notPlacedFlags: 0,
      position: { x: 7.05, y: 0, z: 0.65 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: hogDef.datum,
      def: hogDef,
    });
    warthog.atRest = false;
    warthog.velocity = { x: 0.15, y: 0, z: 0 };

    world.stepVehicles();

    // Sleeping Scorpion must be woken and flagged for immediate 0x05 sync
    assert.equal(scorpion.atRest, false, "sleeping Scorpion must wake on collision with active Warthog");
    assert.equal(scorpion.forceImmediateSync05, true, "Scorpion must set forceImmediateSync05=true");
    assert.equal(warthog.forceImmediateSync05, true, "Warthog must set forceImmediateSync05=true");

    // extForce / extTorque must be zeroed after integration so forces never accumulate across ticks
    assert.equal(warthog.extForce.x, 0);
    assert.equal(warthog.extTorque.z, 0);
    assert.equal(scorpion.extForce.x, 0);

    // Warthog should be pushed back gently (geometric-mean mass sqrt(m1*m2)), NOT launched at extreme speed
    const hogSpeed = Math.hypot(warthog.velocity.x, warthog.velocity.y, warthog.velocity.z);
    assert.ok(
      hogSpeed < 0.6,
      `Warthog must not be launched at extreme speed by Scorpion collision (speed=${hogSpeed.toFixed(4)} wu/tick)`,
    );
    // Scorpion should receive a small forward nudge (+X)
    assert.ok(
      scorpion.velocity.x > 0,
      `Scorpion should be nudged in +X by rear impact, got vx=${scorpion.velocity.x}`,
    );
  });

  it("Fix #6: flipping an overturned Warthog does not launch the adjacent player at high speed", () => {
    const world = new WorldState(null, {
      spawnPoints: [{ x: 10, y: 10, z: 0, facing: 0, teamIndex: 0 }],
    });
    const def = makeMassPointWarthogDef();
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: 0.5 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    veh.up = { x: 0, y: 0, z: -1 };
    veh.atRest = false;

    const p = world.spawnPlayer(0, "Flipper", 0);
    // Stand right next to the overturned Warthog within flip interaction & hull overlap range
    p.position = { x: 10, y: 10.7, z: 0 };
    p.vx = 0;
    p.vy = 0;
    p.vz = 0;
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;

    // Trigger flip
    world.stepPlayer(0);
    assert.equal((veh.flags & VEHICLE_FLAG_FLIPPING) !== 0, true, "expected vehicle flip to start");

    // Step 20 ticks while the Warthog flips upright
    p.controlFlags = 0;
    let maxPlayerSpeed = 0;
    for (let t = 0; t < 20; t++) {
      world.stepVehicles();
      const spd = Math.hypot(p.vx, p.vy, p.vz);
      if (spd > maxPlayerSpeed) maxPlayerSpeed = spd;
    }

    assert.equal(p.dead, false, "flipping player must not be killed/splattered");
    // Alive-biped push impulse (FUN_0050bfc0) with nudge-out must stay bounded (~0.025-0.12 wu/tick),
    // never stacking to launch the player at high speed (> 0.25 wu/tick = 7.5 wu/s).
    assert.ok(
      maxPlayerSpeed < 0.25,
      `flipping Warthog must not launch adjacent player at high speed (maxSpeed=${maxPlayerSpeed.toFixed(4)} wu/tick)`,
    );
  });
});
