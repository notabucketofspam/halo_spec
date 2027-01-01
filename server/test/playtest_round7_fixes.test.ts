import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tryLoadMapFloorSampler, type VehicleDef } from "../src/game/bsp.js";
import {
  PLAYER_ARMOR_COLORS_HEX,
  TEAM_ARMOR_COLORS_RGB,
  decodeUnitCreate1d,
  resolvePlayerArmorChangeColors,
} from "../src/game/messages.js";
import { buildInitialSnapshotPlan } from "../src/game/snapshot.js";
import {
  CONTROL_FLAG_ACTION,
  VEHICLE_ACTION_COOLDOWN_TICKS,
  VEHICLE_EXIT_ANIM_TICKS,
  WorldState,
} from "../src/game/world.js";
import {
  JOIN_MAGIC_CONSTANT,
  decodeChannel0Frame,
  encodeJoinGameRequest0e,
  parseJoinGameRequest0e,
} from "../src/net/channel0.js";

function computeVehicleLeft(forward: { x: number; y: number; z: number }, up: { x: number; y: number; z: number }) {
  const lx = up.y * forward.z - up.z * forward.y;
  const ly = up.z * forward.x - up.x * forward.z;
  const lz = up.x * forward.y - up.y * forward.x;
  const len = Math.hypot(lx, ly, lz) || 1;
  return { x: lx / len, y: ly / len, z: lz / len };
}

function makeSimpleVehicleDef(label: string, marker: string, datum: number): VehicleDef {
  return {
    datum,
    tagIndex: datum & 0xffff,
    name: label,
    flags: 0x0cd1,
    vehicleType: 0,
    maxForwardSpeed: 0.4,
    maxReverseSpeed: 0.2,
    speedAccel: 0.05,
    speedDecel: 0.05,
    maxLeftTurn: 0.5,
    maxRightTurn: 0.5,
    turnRate: 1.0,
    seats: [{ flags: 0x14, label, marker }],
    weaponDatums: [],
    physics: {
      datum: 0,
      tagIndex: 0,
      name: "phys",
      radius: 1.0,
      mass: 2000,
      centerOfMass: { x: 0, y: 0, z: 0.2 },
      gravityScale: 1,
      groundFriction: 0.2,
      groundDepth: 0.15,
      groundDampFrac: 0.05,
      groundNormalK1: 0.1,
      groundNormalK0: 0.05,
      airFriction: 0.005,
      inertia: { x: 1, y: 1, z: 1 },
      poweredMassPoints: [],
      massPoints: [],
    },
  };
}

describe("Gameplay & UX Bug Fixes (Ghost Exit Side, Enter/Exit Cooldown, Armor Color)", () => {
  it("Fix #1: Ghost driver exit places biped on the RIGHT side while Warthog driver exit places on the LEFT side (bloodgulch.map)", () => {
    const bsp = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(bsp, "bloodgulch.map must be available");
    const world = new WorldState(bsp);
    const p = world.spawnPlayer(0, "Chief", 0);

    const ghost = world.getAllVehicles().find((v) => v.def.name.includes("ghost_mp"));
    const warthog = world.getAllVehicles().find((v) => v.def.name.includes("mp_warthog"));
    assert.ok(ghost, "expected ghost_mp in bloodgulch");
    assert.ok(warthog, "expected mp_warthog in bloodgulch");

    // Verify mod2 + antr parsed exitOffset sign on bloodgulch.map
    assert.ok(ghost.def.seats[0]?.exitOffset, "Ghost G-driver seat must have parsed exitOffset");
    assert.ok(
      ghost.def.seats[0].exitOffset.y < 0,
      `Ghost G-driver exitOffset.y must be negative (right side), got ${ghost.def.seats[0].exitOffset.y}`,
    );
    assert.ok(warthog.def.seats[0]?.exitOffset, "Warthog W-driver seat must have parsed exitOffset");
    assert.ok(
      warthog.def.seats[0].exitOffset.y > 0,
      `Warthog W-driver exitOffset.y must be positive (left side), got ${warthog.def.seats[0].exitOffset.y}`,
    );

    // Exit Ghost driver seat -> right side (dot(bipedPos - ghostPos, ghostLeft) < 0)
    p.vehicleId = ghost.id;
    p.seatIndex = 0;
    ghost.occupants[0] = p.playerIndex;
    world.forceEjectFromVehicle(p);
    const ghostLeft = computeVehicleLeft(ghost.forward, ghost.up);
    const ghostDotLeft =
      (p.position.x - ghost.position.x) * ghostLeft.x +
      (p.position.y - ghost.position.y) * ghostLeft.y +
      (p.position.z - ghost.position.z) * ghostLeft.z;
    assert.ok(
      ghostDotLeft < 0,
      `Ghost driver exit must land on RIGHT side (dotLeft < 0), got ${ghostDotLeft.toFixed(4)}`,
    );

    // Exit Warthog driver seat -> left side (dot(bipedPos - warthogPos, warthogLeft) > 0)
    p.vehicleId = warthog.id;
    p.seatIndex = 0;
    warthog.occupants[0] = p.playerIndex;
    world.forceEjectFromVehicle(p);
    const hogLeft = computeVehicleLeft(warthog.forward, warthog.up);
    const hogDotLeft =
      (p.position.x - warthog.position.x) * hogLeft.x +
      (p.position.y - warthog.position.y) * hogLeft.y +
      (p.position.z - warthog.position.z) * hogLeft.z;
    assert.ok(
      hogDotLeft > 0,
      `Warthog driver exit must land on LEFT side (dotLeft > 0), got ${hogDotLeft.toFixed(4)}`,
    );
  });

  it("Fix #2: rapid E (0x0040) presses cannot exit immediately after entering or re-enter immediately after exiting until cooldown expires", () => {
    const world = new WorldState(null, {
      spawnPoints: [{ x: 10, y: 10, z: 0, facing: 0, teamIndex: 0 }],
    });
    const def = makeSimpleVehicleDef("W-driver", "driver", 0xe3d40260);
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

    // 1. Enter vehicle on rising edge of E
    p.prevControlFlags = 0;
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    world.drainEvents();
    assert.equal(p.vehicleId, veh.id);
    assert.equal(p.vehicleActionCooldownTicks, VEHICLE_ACTION_COOLDOWN_TICKS);

    // 2. Rapid E press while post-enter cooldown is active -> must NOT start exit
    for (let t = 0; t < VEHICLE_ACTION_COOLDOWN_TICKS - 1; t++) {
      // Alternate E off/on every other tick to produce fresh rising edges
      p.controlFlags = t % 2 === 0 ? 0 : CONTROL_FLAG_ACTION;
      world.stepPlayer(0);
      const evs = world.drainEvents();
      assert.equal(
        evs.some((e) => e.type === "vehicle_exited"),
        false,
        `rapid E press during post-enter cooldown (tick ${t}) must not trigger exit`,
      );
      assert.equal(p.vehicleId, veh.id);
      assert.equal(p.vehicleExitAnimTicks, 0);
    }

    // Ensure E is released on the tick cooldown hits 0, then press E -> must now start exit
    p.controlFlags = 0;
    world.stepPlayer(0);
    world.drainEvents();
    assert.equal(p.vehicleActionCooldownTicks, 0);

    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    const exitStartEvents = world.drainEvents();
    assert.ok(
      exitStartEvents.some((e) => e.type === "vehicle_exited" && e.immediateExit === false),
      "E press after post-enter cooldown must start animated 0x1b exit",
    );

    // 3. Complete 0x1b exit animation (rapid E presses during exit anim must also be ignored)
    for (let t = 1; t < VEHICLE_EXIT_ANIM_TICKS; t++) {
      p.controlFlags = t % 2 === 0 ? CONTROL_FLAG_ACTION : 0;
      world.stepPlayer(0);
      const evs = world.drainEvents();
      assert.equal(
        evs.some((e) => e.type === "vehicle_exited" || e.type === "vehicle_entered"),
        false,
        "E presses during 0x1b exit animation must be ignored",
      );
    }
    assert.equal(p.vehicleId, null, "player must be detached after 0x1b completes");
    assert.equal(p.vehicleActionCooldownTicks, VEHICLE_ACTION_COOLDOWN_TICKS);

    // 4. Move right next to vehicle and spam E during post-exit cooldown -> must NOT re-enter
    p.position = { x: veh.position.x, y: veh.position.y, z: veh.position.z };
    for (let t = 0; t < VEHICLE_ACTION_COOLDOWN_TICKS - 1; t++) {
      p.controlFlags = t % 2 === 0 ? 0 : CONTROL_FLAG_ACTION;
      world.stepPlayer(0);
      const evs = world.drainEvents();
      assert.equal(
        evs.some((e) => e.type === "vehicle_entered"),
        false,
        `rapid E press during post-exit cooldown (tick ${t}) must not re-enter`,
      );
      assert.equal(p.vehicleId, null);
    }

    // 5. After post-exit cooldown expires, E cleanly re-enters
    p.controlFlags = 0;
    world.stepPlayer(0);
    world.drainEvents();
    assert.equal(p.vehicleActionCooldownTicks, 0);

    p.position = { x: veh.position.x, y: veh.position.y, z: veh.position.z };
    p.controlFlags = CONTROL_FLAG_ACTION;
    world.stepPlayer(0);
    assert.equal(p.vehicleId, veh.id, "E press after post-exit cooldown must re-enter vehicle");
  });

  it("Fix #3: Channel 0 0x0e profile colorIndex round-trips into 0x1d changeColors (FFA profile palette & Team Red/Blue)", () => {
    // 1. Encode & decode Channel 0 0x0e join request with colorIndex = 6 (Green: 0x00ff01)
    const joinFrame = encodeJoinGameRequest0e({
      magic: JOIN_MAGIC_CONSTANT,
      password: "",
      cdKeyResponse: "testkeyhash",
      playerFlag: 0,
      playerName: "GreenSpartan",
      color0: 6,
      color1: 0,
      metadata: Buffer.alloc(4),
      xoredMapChecksum: 0x12345678,
    });
    const decodedFrame = decodeChannel0Frame(joinFrame);
    assert.ok(decodedFrame, "CH0 frame must decode");
    const joinReq = parseJoinGameRequest0e(decodedFrame.payload);
    assert.ok(joinReq, "0x0e join request must parse");
    assert.equal(joinReq.color0, 6, "parsed color0 must equal client's profile color index 6");

    // 2. FFA snapshot: 0x1d changeColors must encode Green (not default White 1,1,1)
    const ffaWorld = new WorldState(null, { teamPlay: false });
    const ffaPlan = buildInitialSnapshotPlan(
      ffaWorld,
      0,
      joinReq.playerName,
      joinReq.playerFlag & 1,
      "MOTD",
      7,
      joinReq.color0,
    );
    assert.equal(ffaPlan.spawned.colorIndex, 6);
    const ffaUnit1d = ffaPlan.broadcastPackets.find((pkt) => pkt.msgId === 0x1d);
    assert.ok(ffaUnit1d, "snapshot must include 0x1d UnitCreate for spawned player");
    const decodedFfa = decodeUnitCreate1d(ffaUnit1d.payload);
    assert.ok(decodedFfa, "0x1d must decode cleanly");

    const expectedGreen = resolvePlayerArmorChangeColors(6, 0, false);
    const greenHex = PLAYER_ARMOR_COLORS_HEX[6];
    assert.equal(greenHex, 0x00ff01);
    assert.deepEqual(decodedFfa.changeColors, expectedGreen);
    // Must NOT be all-white (1, 1, 1)
    assert.ok(decodedFfa.changeColors[0] < 0.01, "Green armor R channel must be ~0, not white 1.0");
    assert.ok(decodedFfa.changeColors[1] > 0.99, "Green armor G channel must be ~1.0");

    // 3. Team game snapshot: 0x1d changeColors must use Team Red (1,0,0) / Team Blue (0,0,1)
    const teamWorld = new WorldState(null, { teamPlay: true });
    const redPlan = buildInitialSnapshotPlan(teamWorld, 0, "RedPlayer", 0, "MOTD", 7, 6);
    const bluePlan = buildInitialSnapshotPlan(teamWorld, 1, "BluePlayer", 1, "MOTD", 7, 6);
    const red1d = decodeUnitCreate1d(redPlan.broadcastPackets.find((pkt) => pkt.msgId === 0x1d)!.payload)!;
    const blue1d = decodeUnitCreate1d(bluePlan.broadcastPackets.find((pkt) => pkt.msgId === 0x1d)!.payload)!;
    assert.deepEqual(red1d.changeColors.slice(0, 3), [...TEAM_ARMOR_COLORS_RGB[0]]);
    assert.deepEqual(blue1d.changeColors.slice(0, 3), [...TEAM_ARMOR_COLORS_RGB[1]]);
  });
});
