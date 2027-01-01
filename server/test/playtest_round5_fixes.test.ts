import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SbspFloorSampler,
  tryLoadMapFloorSampler,
  type VehicleDef,
} from "../src/game/bsp.js";
import {
  decodeUnitVehicleEnterExit09,
  encodeUnitVehicleExit09,
} from "../src/game/messages.js";
import {
  CONTROL_FLAG_ACTION,
  VEHICLE_EXIT_ANIM_TICKS,
  VEHICLE_TYPE_JEEP,
  WorldState,
} from "../src/game/world.js";

function makeWarthogDef(): VehicleDef {
  return {
    datum: 0xe3840210,
    tagIndex: 528,
    name: "vehicles\\warthog\\mp_warthog",
    flags: 0,
    type: VEHICLE_TYPE_JEEP,
    maxForwardSpeed: Math.fround(0.275),
    maxReverseSpeed: Math.fround(0.15),
    speedAcceleration: Math.fround(0.01),
    speedDeceleration: Math.fround(0.01),
    maxLeftTurn: 30,
    maxRightTurn: -30,
    turnRate: 180,
    flipMin: -1.0,
    flipMax: 1.0,
    seats: [
      { flags: 0x14, label: "W-driver", exitOffset: { x: 0, y: 1.2, z: 0.1 } },
      { flags: 0x60, label: "W-passenger", exitOffset: { x: 0, y: -1.2, z: 0.1 } },
    ],
    physicsDatum: 0,
  };
}

describe("Playtest Round 5 fixes (#4 animated 0x09 exit, #2 safe-exit wall fallback, #5/#6 coll BSP)", () => {
  it("Fix #4: voluntary exit emits 0x09 immediateExit=false, stays attached during 0x1b, suppresses 0x23/0x24, and detaches without a second 0x09", () => {
    const world = new WorldState(null, {
      spawnPoints: [{ x: 10, y: 10, z: 0, facing: 0, teamIndex: 0 }],
    });
    const def = makeWarthogDef();
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const p = world.spawnPlayer(0, "Driver", 0);
    p.position = { x: 10.2, y: 10, z: 0 };

    // Enter driver seat
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    world.drainEvents();
    assert.equal(p.vehicleId, veh.id);
    assert.equal(p.seatIndex, 0);

    // Release E and wait out post-enter cooldown
    p.controlFlags = 0;
    for (let i = 0; i < 15; i++) {
      world.stepPlayer(0);
    }
    world.drainEvents();

    // Press E to begin voluntary animated exit
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    const startEvents = world.drainEvents();
    const exitEv = startEvents.find((e) => e.type === "vehicle_exited");
    assert.ok(exitEv && exitEv.type === "vehicle_exited", "expected vehicle_exited on E press");
    assert.equal(exitEv.immediateExit, false, "voluntary exit must set immediateExit=false");

    // Verify 0x09 wire encoding packs immediate_exit = 0
    const pkt09 = encodeUnitVehicleExit09({
      objectIndex: exitEv.playerObjectIndex,
      immediateExit: exitEv.immediateExit,
    });
    const dec09 = decodeUnitVehicleEnterExit09(pkt09);
    assert.deepEqual(dec09, { objectIndex: exitEv.playerObjectIndex, isExiting: false });

    // Player remains attached during the entire 0x1b exit animation and 0x23/0x24 are suppressed
    assert.equal(p.vehicleId, veh.id, "player must remain attached while 0x1b plays");
    assert.equal(p.seatIndex, 0, "seatIndex must remain valid while 0x1b plays");
    assert.equal(p.vehicleExitAnimTicks, VEHICLE_EXIT_ANIM_TICKS - 1);

    p.controlFlags = 0;
    for (let tick = 1; tick < VEHICLE_EXIT_ANIM_TICKS; tick++) {
      assert.equal(world.consumeLocalPos23Update(0), null, "0x23 must be suppressed during exit anim");
      assert.equal(world.consumeLocalVehicle24Update(0), null, "0x24 must be suppressed during exit anim");
      const isLastTick = tick === VEHICLE_EXIT_ANIM_TICKS - 1;
      if (isLastTick) {
        veh.throttle = Math.fround(0.18);
        veh.velocity = { x: Math.fround(0.18), y: 0, z: 0 };
      }
      world.stepPlayer(0);
      if (!isLastTick) {
        assert.equal(p.vehicleId, veh.id, `player must remain attached on exit tick ${tick}`);
      }
    }

    // On completion: detached cleanly, 1x vehicle velocity inherited, NO second vehicle_exited
    assert.equal(p.vehicleId, null, "player must detach when 0x1b timer expires");
    assert.equal(p.seatIndex, -1);
    assert.equal(p.vehicleExitAnimTicks, 0);
    assert.equal(veh.occupants[0], null);
    assert.ok(veh.velocity.x > 0.01, `expected positive vehicle velocity at detach, got ${veh.velocity.x}`);
    assert.ok(
      Math.abs(p.vx - veh.velocity.x) < 1e-5,
      `expected exact 1x inherited vehicle velocity (${veh.velocity.x}), got ${p.vx}`,
    );
    const completionEvents = world.drainEvents();
    assert.equal(
      completionEvents.some((e) => e.type === "vehicle_exited"),
      false,
      "completing 0x1b must NOT emit a second vehicle_exited / 0x09",
    );
  });

  it("Fix #4 (forced ejection): overturned vehicle uses immediateExit=true (0x09 immediate_exit=1)", () => {
    const world = new WorldState(null, {
      spawnPoints: [{ x: 10, y: 10, z: 0, facing: 0, teamIndex: 0 }],
    });
    const def = makeWarthogDef();
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 10, y: 10, z: 0 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const p = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    p.vehicleId = veh.id;
    p.seatIndex = 0;

    // Overturn the vehicle
    veh.up = { x: 0, y: 0, z: -1 };
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    const events = world.drainEvents();
    const exitEv = events.find((e) => e.type === "vehicle_exited");
    assert.ok(exitEv && exitEv.type === "vehicle_exited");
    assert.equal(exitEv.immediateExit, true, "overturned ejection must use immediateExit=true");
    assert.equal(p.vehicleId, null, "overturned ejection must detach immediately");
  });

  it("Fix #2: exiting a Warthog parked driver-side flush against a BSP wall places player on roof/opposite side, never behind wall", () => {
    // Build a synthetic room: flat walkable floor for x in [-10, 10], y in [-10, 0.85] at z = 0,
    // and a solid vertical wall at y = 0.85 facing -Y (blocking driver-side exit at y = +1.2).
    const floorTris = [
      {
        minX: -10, maxX: 10, minY: -10, maxY: 0.85,
        nx: 0, ny: 0, nz: 1,
        ax: -10, ay: -10, az: 0,
        bx: 10, by: -10, bz: 0,
        cx: 10, cy: 0.85, cz: 0,
        source: "sbsp",
      },
      {
        minX: -10, maxX: 10, minY: -10, maxY: 0.85,
        nx: 0, ny: 0, nz: 1,
        ax: -10, ay: -10, az: 0,
        bx: 10, by: 0.85, bz: 0,
        cx: -10, cy: 0.85, cz: 0,
        source: "sbsp",
      },
    ];
    const wallTris = [
      {
        minX: -10, maxX: 10, minY: 0.84, maxY: 0.86, minZ: -1, maxZ: 5,
        hnx: 0, hny: -1,
        nx: 0, ny: -1, nz: 0,
        ax: -10, ay: 0.85, az: -1,
        bx: 10, by: 0.85, bz: -1,
        cx: 10, cy: 0.85, cz: 5,
        source: "sbsp",
      },
      {
        minX: -10, maxX: 10, minY: 0.84, maxY: 0.86, minZ: -1, maxZ: 5,
        hnx: 0, hny: -1,
        nx: 0, ny: -1, nz: 0,
        ax: -10, ay: 0.85, az: -1,
        bx: 10, by: 0.85, bz: 5,
        cx: -10, cy: 0.85, cz: 5,
        source: "sbsp",
      },
    ];
    const sampler = new SbspFloorSampler(floorTris, wallTris);
    const world = new WorldState(sampler, {
      spawnPoints: [{ x: 0, y: 0, z: 0, facing: 0, teamIndex: 0 }],
    });
    const def = makeWarthogDef();
    // Warthog facing +X at y = 0.0 -> driver-side (+left = +Y) exitOffset is y = +1.2 (behind wall at y = 0.85!)
    const veh = world.spawnVehicle({
      index: 0,
      typeIndex: 0,
      notPlacedFlags: 0,
      position: { x: 0, y: 0, z: 0.45 },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
      vehicleDatum: def.datum,
      def,
    });
    const p = world.spawnPlayer(0, "Driver", 0);
    veh.occupants[0] = 0;
    p.vehicleId = veh.id;
    p.seatIndex = 0;
    p.yaw = 0;

    // Trigger voluntary exit and step through 0x1b animation
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    p.controlFlags = 0;
    for (let i = 0; i < VEHICLE_EXIT_ANIM_TICKS && p.vehicleId !== null; i++) {
      world.stepPlayer(0);
    }

    assert.equal(p.vehicleId, null, "player should be detached");
    assert.ok(
      p.position.y < 0.85 - 0.19,
      `exiting player must NOT clip behind wall at y=0.85; got pos=(${p.position.x.toFixed(2)}, ${p.position.y.toFixed(2)}, ${p.position.z.toFixed(2)})`,
    );
    // Bidirectional LOS from vehicle bounding center to player lower-sphere center must be clear of the wall
    const vehCenter = { x: veh.position.x, y: veh.position.y, z: veh.position.z + 0.25 };
    const candCenter = { x: p.position.x, y: p.position.y, z: p.position.z + 0.2 };
    assert.equal(sampler.raycastWorld(vehCenter, candCenter), null, "forward LOS to exit must be clear");
    assert.equal(sampler.raycastWorld(candCenter, vehCenter), null, "reverse LOS to exit must be clear");
    assert.equal(sampler.doesCapsuleOverlapWorld(p.position, 0.2, 0.7), false, "exit capsule must not overlap wall");
  });

  it("Fix #6: walking biped collides accurately against Blood Gulch rock scenery coll faces without strafe snap-back", () => {
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler, "maps/bloodgulch.map must be present");

    const world = new WorldState(sampler, {
      spawnPoints: [{ x: 35.5, y: -88.69, z: 0.5, facing: 0, teamIndex: 0 }],
    });
    const p = world.spawnPlayer(0, "Walker", 0);
    const floorZ = sampler.sampleFloorZ(35.5, -88.69, 2.0) ?? 0;
    p.position = { x: 35.5, y: -88.69, z: floorZ };
    p.floorZ = floorZ;
    p.airborne = false;
    p.yaw = 0; // facing +X directly toward scen:boulder[0] at (37.93, -88.69, 0.09)

    // Walk forward into the boulder for 40 ticks, then strafe diagonally along its face
    let hitRock = false;
    for (let i = 0; i < 40; i++) {
      p.digitalThrottle = { forward: true, back: false, left: false, right: false };
      const before = { ...p.position };
      world.stepPlayer(0);
      // Once near the boulder, check if forward motion was blocked/deflected by its coll faces
      if (p.position.x > 36.2 && Math.hypot(p.position.x - before.x, p.position.y - before.y) < 0.07) {
        hitRock = true;
      }
    }
    assert.ok(hitRock, `expected biped walking toward scen:boulder[0] to contact its coll hull (final x=${p.position.x.toFixed(2)})`);
    assert.ok(p.position.x < 37.93, `biped must not pass through boulder[0] center x=37.93, got ${p.position.x.toFixed(2)}`);

    // Now strafe right (-Y) while holding forward into the rock for 20 ticks: must slide smoothly without snapping back
    const startY = p.position.y;
    let maxStepJump = 0;
    for (let i = 0; i < 20; i++) {
      p.digitalThrottle = { forward: true, back: false, left: false, right: true };
      const before = { ...p.position };
      world.stepPlayer(0);
      const stepDist = Math.hypot(p.position.x - before.x, p.position.y - before.y);
      if (stepDist > maxStepJump) maxStepJump = stepDist;
    }
    assert.ok(p.position.y < startY - 0.15, `expected smooth strafe slide along rock face (-Y), startY=${startY.toFixed(2)}, endY=${p.position.y.toFixed(2)}`);
    assert.ok(maxStepJump < 0.12, `expected no snap-back jump while strafing rock, maxStepJump=${maxStepJump.toFixed(4)}`);
  });

  it("Fix #5: walking biped collides against parked Blood Gulch Warthog & Ghost coll BSP hulls without clipping inside", () => {
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler, "maps/bloodgulch.map must be present");

    const warthogDef = sampler.vehicles.palette.find((v) => v.name.includes("warthog") && !v.name.includes("rwarthog"));
    const ghostDef = sampler.vehicles.palette.find((v) => v.name.includes("ghost"));
    assert.ok(warthogDef, "Warthog palette entry must exist");
    assert.ok(ghostDef, "Ghost palette entry must exist");
    assert.ok(
      (warthogDef.collTriangles?.length ?? 0) > 20,
      `expected parsed Warthog coll BSP triangles, got ${warthogDef.collTriangles?.length ?? 0}`,
    );
    assert.ok(
      (ghostDef.collTriangles?.length ?? 0) > 10,
      `expected parsed Ghost coll BSP triangles, got ${ghostDef.collTriangles?.length ?? 0}`,
    );

    const testVehicleHull = (vehDef: VehicleDef, label: string) => {
      const world = new WorldState(sampler, {
        spawnPoints: [{ x: 65, y: -115, z: 1.0, facing: 0, teamIndex: 0 }],
      });
      const floorZ = sampler.sampleFloorZ(65, -115, 5.0) ?? 0;
      const veh = world.spawnVehicle({
        index: 0,
        typeIndex: 0,
        notPlacedFlags: 0,
        position: { x: 65, y: -115, z: floorZ + (vehDef.groundClearance ?? 0.4) },
        rotation: { yaw: 0, pitch: 0, roll: 0 },
        vehicleDatum: vehDef.datum,
        def: vehDef,
      });

      const p = world.spawnPlayer(0, "Walker", 0);
      const startX = veh.position.x - 2.6;
      const startFloorZ = sampler.sampleFloorZ(startX, veh.position.y, 5.0) ?? floorZ;
      p.position = { x: startX, y: veh.position.y, z: startFloorZ };
      p.floorZ = startFloorZ;
      p.airborne = false;
      p.yaw = 0; // walk +X directly into the parked vehicle rear

      for (let i = 0; i < 50; i++) {
        p.digitalThrottle = { forward: true, back: false, left: false, right: false };
        world.stepPlayer(0);
      }

      assert.equal(p.dead, false, `${label}: walking into parked vehicle must not kill player`);
      // Without the vehicle, 50 ticks from startX = vehX - 2.6 would reach ~vehX + 1.0.
      // With the parsed `coll` BSP hull, the biped is stopped in front of vehX (Warthog rear hull or Ghost cockpit bulkhead).
      assert.ok(
        p.position.x < veh.position.x - 0.15 || Math.abs(p.position.y - veh.position.y) > 0.35,
        `${label}: biped must stop at or slide around parked vehicle coll hull, not clip through center (x=${p.position.x.toFixed(2)}, y=${p.position.y.toFixed(2)}, veh=(${veh.position.x.toFixed(2)},${veh.position.y.toFixed(2)}))`,
      );
      const horizDist = Math.hypot(p.position.x - veh.position.x, p.position.y - veh.position.y);
      assert.ok(
        horizDist > 0.2,
        `${label}: biped must not clip into vehicle center, horizDist=${horizDist.toFixed(3)}`,
      );
    };

    testVehicleHull(warthogDef, "Warthog");
    testVehicleHull(ghostDef, "Ghost");
  });
});
