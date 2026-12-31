import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_BIPED_RADIUS,
  DEFAULT_GROUND_EPSILON,
  DEFAULT_MAX_WALKABLE_NORMAL_Z,
  SURFACE_FLAG_TWO_SIDED,
  SbspFloorSampler,
  buildSceneryTransform,
  clipVelocityAgainstPlanes,
  makeCeilingTri,
  makeWallTri,
  parseMapVehicles,
  quaternionToTransform3,
  testSweptSphereEdge,
  testSweptSphereTri,
  testSweptSphereVertex,
  testSweptVerticalEdgeQuad,
  tryLoadMapFloorSampler,
} from "../src/game/bsp.js";
import fs from "node:fs";
import path from "node:path";
import { GROUND_STICK_BIAS, WorldState } from "../src/game/world.js";

describe("Blood Gulch sbsp floor height sampler", () => {
  const sampler = tryLoadMapFloorSampler("bloodgulch");

  it("loads walkable collision triangles from bloodgulch.map", () => {
    assert.ok(sampler, "expected maps/bloodgulch.map to be present");
    assert.ok(sampler.triangleCount > 1000, `expected >1000 triangles, got ${sampler.triangleCount}`);
  });

  it("matches Red and Blue base spawn heights and canyon floor points", () => {
    assert.ok(sampler);
    const cases: Array<{ label: string; x: number; y: number; refZ: number; expectedZ: number }> = [
      { label: "Red base spawn 0", x: 98.493, y: -157.639, refZ: 1.705, expectedZ: 1.703 },
      { label: "Red base exterior 4", x: 99.185, y: -146.672, refZ: 0.139, expectedZ: 0.138 },
      { label: "Blue base spawn 6", x: 43.914, y: -80.679, refZ: 1.704, expectedZ: 1.703 },
      { label: "Blue base exterior 10", x: 39.59, y: -89.477, refZ: 0.085, expectedZ: 0.084 },
      { label: "Reported stuck point", x: 90.067, y: -172.286, refZ: 1.705, expectedZ: 0.206 },
      { label: "Center canyon", x: 65.0, y: -120.0, refZ: 0.0, expectedZ: 0.136 },
    ];

    for (const c of cases) {
      const z = sampler.sampleFloorZ(c.x, c.y, c.refZ);
      assert.ok(z !== null, `expected floor hit for ${c.label}`);
      assert.ok(
        Math.abs(z - c.expectedZ) < 0.01,
        `${c.label}: expected z≈${c.expectedZ}, got ${z.toFixed(4)}`,
      );
    }
  });

  it("updates WorldState floorZ when moving onto lower canyon terrain", () => {
    assert.ok(sampler);
    const world = new WorldState(sampler);
    const p = world.spawnPlayer(0, "Red1", 0);
    assert.ok(
      Math.abs(p.floorZ - 1.70473) < 0.001,
      `expected exact bloodgulch spawn[0] floorZ≈1.70473, got ${p.floorZ}`,
    );

    const prevGroundNz = p.groundNz;
    p.position.x = 90.067;
    p.position.y = -172.286;
    world.tick();
    assert.ok(
      Math.abs(p.floorZ - 0.206) < 0.015,
      `expected floorZ to update to ~0.206, got ${p.floorZ.toFixed(4)}`,
    );
    assert.equal(p.airborne, true, "expected player to become airborne on first tick off ledge");
    assert.equal(
      p.vz,
      Math.fround(-prevGroundNz * GROUND_STICK_BIAS),
      "expected 1/128 ground-stick bias along prior ground normal on first tick off ledge (FUN_00510ff0)",
    );
    world.tick();
    assert.ok(p.vz < 0, "expected negative vertical velocity on second tick off ledge");
    assert.ok(p.position.z < 1.705, "expected player to descend toward canyon floor");
  });

  it("samples footprint max Z with ground clearance and reports walkability", () => {
    assert.ok(sampler);
    const center = sampler.sampleFloorZ(98.493, -157.639, 1.705);
    const foot = sampler.sampleFloorFootprint(98.493, -157.639, 1.705);
    assert.ok(center !== null && foot !== null);
    assert.ok(
      foot.z >= center + DEFAULT_GROUND_EPSILON - 1e-4,
      `expected footprint z (${foot.z.toFixed(4)}) >= center+eps (${(center + DEFAULT_GROUND_EPSILON).toFixed(4)})`,
    );
    assert.equal(foot.walkable, true);
  });

  it("does not snap z up or zero velocity on steep non-walkable floor samples", () => {
    const steepSampler = new SbspFloorSampler([
      // Flat floor at z=0
      {
        minX: -5, maxX: 5, minY: -5, maxY: 5, nz: 1.0,
        ax: -5, ay: -5, az: 0, bx: 5, by: -5, bz: 0, cx: 5, cy: 5, cz: 0,
      },
      // Steep slope (nz=0.4 < 0.707) just ahead at x > 0.05 rising above z=0.05
      {
        minX: 0.05, maxX: 5, minY: -5, maxY: 5, nz: 0.4,
        ax: 0.05, ay: -5, az: 0.2, bx: 5, by: 0, bz: 0.6, cx: 0.05, cy: 5, cz: 0.2,
      },
    ]);
    const world = new WorldState(steepSampler);
    const p = world.spawnPlayer(0, "Red1", 0);
    p.position = { x: 0.045, y: 0, z: 0 };
    p.floorZ = 0;
    p.yaw = 0; // +X
    p.digitalThrottle = { forward: true, back: false, left: false, right: false };

    world.tick();
    assert.equal(p.position.z, 0, "expected steep slope floor sample not to snap z upward");
    assert.ok(p.vx > 0, `expected velocity not to be zeroed by steep floor sample, got vx=${p.vx}`);
  });
});

describe("Analytical swept sphere/capsule TOI and 16-iteration slide solver", () => {
  it("computes exact vertex TOI on head-on, grazing miss, and initial penetration", () => {
    const r = 0.2;
    const v = { x: 1.0, y: 0.0, z: 0.0 };

    // Head-on: starts at x=0, disp=+1.0, hits vertex sphere at x=0.8 -> t=0.8
    const headOn = testSweptSphereVertex({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, v, r);
    assert.ok(headOn, "expected head-on vertex hit");
    assert.ok(Math.abs(headOn.t - 0.8) < 1e-6, `expected t=0.8, got ${headOn.t}`);
    assert.ok(Math.abs(headOn.nx - -1) < 1e-6);

    // Grazing miss: y=0.25 > r=0.2
    const miss = testSweptSphereVertex({ x: 0, y: 0.25, z: 0 }, { x: 1, y: 0, z: 0 }, v, r);
    assert.equal(miss, null, "expected miss when lateral offset > radius");

    // Initial penetration: dist=0.1 < r=0.2 -> t=0
    const pen = testSweptSphereVertex({ x: 0.9, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, v, r);
    assert.ok(pen, "expected initial-penetration hit");
    assert.equal(pen.t, 0);
  });

  it("computes exact edge TOI on head-on and axial miss", () => {
    const r = 0.2;
    const edgeA = { x: 1.0, y: -1.0, z: 0.0 };
    const edgeB = { x: 1.0, y: 1.0, z: 0.0 };

    // Head-on perpendicular to edge -> hits at x=0.8 -> t=0.8
    const hit = testSweptSphereEdge({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, edgeA, edgeB, r);
    assert.ok(hit, "expected edge hit");
    assert.ok(Math.abs(hit.t - 0.8) < 1e-6, `expected t=0.8, got ${hit.t}`);
    assert.ok(Math.abs(hit.nx - -1) < 1e-6);

    // Outside axial span (y=2.0 > 1.0) -> miss
    const miss = testSweptSphereEdge({ x: 0, y: 2.0, z: 0 }, { x: 1, y: 0, z: 0 }, edgeA, edgeB, r);
    assert.equal(miss, null, "expected miss outside edge axial span");
  });

  it("computes exact triangle surface TOI on head-on and initial penetration", () => {
    const r = 0.2;
    const a = { x: 1, y: -2, z: -2 };
    const b = { x: 1, y: 2, z: -2 };
    const c = { x: 1, y: 0, z: 2 };
    const normal = { nx: -1, ny: 0, nz: 0 };

    // Starts at x=0, disp=+1.0, surface at x=1 -> hits at x=0.8 -> t=0.8
    const hit = testSweptSphereTri({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, a, b, c, normal, r);
    assert.ok(hit, "expected triangle surface hit");
    assert.ok(Math.abs(hit.t - 0.8) < 1e-6, `expected t=0.8, got ${hit.t}`);
    assert.ok(Math.abs(hit.nx - -1) < 1e-6);

    // Initial penetration: starts at x=0.9 (sd = 0.1 in [0, r)) -> t=0
    const pen = testSweptSphereTri({ x: 0.9, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, a, b, c, normal, r);
    assert.ok(pen, "expected initial-penetration triangle hit");
    assert.equal(pen.t, 0);
  });

  it("separates output velocity from (1 - t) position scaling on mid-tick 45-degree wall hit", () => {
    const invSqrt2 = Math.SQRT1_2;
    // Large 45-degree wall facing (-invSqrt2, -invSqrt2, 0) passing through (0.5, 0, 0)
    const wall = makeWallTri(
      0.5, 0, -2,
      -1.5, 2, -2,
      -1.5, 2, 2,
      -invSqrt2, -invSqrt2, 0,
    );
    const wall2 = makeWallTri(
      0.5, 0, -2,
      -1.5, 2, 2,
      0.5, 0, 2,
      -invSqrt2, -invSqrt2, 0,
    );
    assert.ok(wall && wall2);
    const sampler = new SbspFloorSampler([], [wall, wall2]);

    // Distance from origin to wall plane is 0.5 * invSqrt2.
    // Subtract r=0.2 so sphere contacts plane at dist = 0.5 * invSqrt2 - 0.2.
    // Moving along +X by dispX = 2 * (0.5 * invSqrt2 - 0.2) * sqrt(2) hits at t = 0.5!
    const distToPlane = 0.5 * invSqrt2 - DEFAULT_BIPED_RADIUS;
    const dispX = (distToPlane / invSqrt2) * 2;
    const res = sampler.resolvePillCollisionSwept(
      { x: 0, y: 0, z: 0 },
      { x: dispX, y: 0, z: 0 },
      DEFAULT_BIPED_RADIUS,
    );
    assert.equal(res.hit, true);
    // Full-tick slide projection of (dispX, 0, 0) onto n = (-invSqrt2, -invSqrt2, 0)
    // is (dispX * 0.5, -dispX * 0.5, 0) — NOT attenuated by (1 - t) = 0.5.
    const expectedVx = dispX * 0.5;
    const expectedVy = -dispX * 0.5;
    assert.ok(
      Math.abs(res.outVx - expectedVx) < 1e-4 && Math.abs(res.outVy - expectedVy) < 1e-4,
      `expected full-tick slide vel (${expectedVx.toFixed(5)}, ${expectedVy.toFixed(5)}), got (${res.outVx.toFixed(5)}, ${res.outVy.toFixed(5)})`,
    );
  });

  it("handles emergent step-up geometry for 0.05, 0.15, and 0.25 wu risers", () => {
    const r = DEFAULT_BIPED_RADIUS; // 0.2
    const makeRiserSampler = (h: number) => {
      // Vertical riser face at x=0.5 spanning z in [0, h]
      const w1 = makeWallTri(0.5, -2, 0, 0.5, 2, 0, 0.5, 2, h, -1, 0, 0);
      const w2 = makeWallTri(0.5, -2, 0, 0.5, 2, h, 0.5, -2, h, -1, 0, 0);
      assert.ok(w1 && w2);
      return new SbspFloorSampler([], [w1, w2]);
    };

    // 1. h = 0.05 wu riser -> lower sphere center at z=0.2 hits top edge at z=0.05:
    //    nz = (0.2 - 0.05) / 0.2 = 0.75 >= cos 45° (0.7071)
    const s05 = makeRiserSampler(0.05);
    const r05 = s05.resolvePillCollisionSwept({ x: 0.25, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0 }, r);
    assert.equal(r05.hit, true);
    assert.ok(
      Math.abs(r05.normals[0].nz - 0.75) < 1e-3,
      `expected nz≈0.75 on 0.05 riser, got ${r05.normals[0].nz.toFixed(4)}`,
    );
    assert.ok(r05.normals[0].nz >= DEFAULT_MAX_WALKABLE_NORMAL_Z);

    // 2. h = 0.15 wu riser -> nz = 0.25 < cos 45°, deflects upward
    const s15 = makeRiserSampler(0.15);
    const r15 = s15.resolvePillCollisionSwept({ x: 0.25, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0 }, r);
    assert.equal(r15.hit, true);
    assert.ok(
      Math.abs(r15.normals[0].nz - 0.25) < 1e-3,
      `expected nz≈0.25 on 0.15 riser, got ${r15.normals[0].nz.toFixed(4)}`,
    );
    assert.ok(r15.outVz > 0, `expected upward deflection on 0.15 riser, got outVz=${r15.outVz}`);

    // 3. h = 0.25 wu vertical riser -> blocks cleanly with horizontal normal
    const s25 = makeRiserSampler(0.25);
    const r25 = s25.resolvePillCollisionSwept({ x: 0.25, y: 0, z: 0 }, { x: 0.2, y: 0, z: 0 }, r);
    assert.equal(r25.hit, true);
    assert.ok(Math.abs(r25.normals[0].nx - -1) < 1e-4);
    assert.ok(Math.abs(r25.outVx) < 1e-5, `expected blocked vx≈0 on 0.25 riser, got ${r25.outVx}`);
  });

  it("preserves slide velocity on convex 3-plane seam and halts on concave 3-plane corner", () => {
    const s = Math.SQRT1_2;
    // Convex 3-plane rock seam: all normals face slightly back in -X, spread around Y/Z.
    // Moving diagonally along (0.2, 1, 0) satisfies a 1-plane slide along one face.
    const convexPlanes = [
      { nx: -0.9, ny: 0.3, nz: 0.316 },
      { nx: -0.9, ny: -0.3, nz: 0.316 },
      { nx: -0.9, ny: 0.0, nz: -0.436 },
    ];
    const convexRes = clipVelocityAgainstPlanes({ x: 0.2, y: 1.0, z: 0.0 }, convexPlanes);
    assert.ok(
      Math.hypot(convexRes.vx, convexRes.vy, convexRes.vz) > 0.1,
      `expected convex seam to preserve slide velocity, got (${convexRes.vx}, ${convexRes.vy}, ${convexRes.vz})`,
    );

    // Concave 3-plane corner: orthogonal walls facing -X, -Y, -Z.
    const concavePlanes = [
      { nx: -1, ny: 0, nz: 0 },
      { nx: 0, ny: -1, nz: 0 },
      { nx: 0, ny: 0, nz: -1 },
    ];
    const concaveRes = clipVelocityAgainstPlanes({ x: s, y: s, z: s }, concavePlanes);
    assert.equal(concaveRes.vx, 0);
    assert.equal(concaveRes.vy, 0);
    assert.equal(concaveRes.vz, 0);
    assert.equal(concaveRes.activePlaneCount, 3);
  });
});

describe("Dynamic Biped Capsule Collision (Minkowski sum)", () => {
  it("blocks horizontal movement at combined radius (0.4 wu) and slides diagonally", () => {
    const sampler = new SbspFloorSampler([], []);
    const obstacle = { x: 1.0, y: 0.0, z: 0.0, radius: 0.2, height: 0.7, objectId: 2 };

    // Straight-on move into stationary obstacle
    const straight = sampler.resolvePillCollisionSwept(
      { x: 0.4, y: 0.0, z: 0.0 },
      { x: 0.5, y: 0.0, z: 0.0 },
      0.2,
      0.7,
      true,
      [obstacle],
    );
    assert.equal(straight.hit, true);
    assert.ok(
      straight.x <= 0.6 + 1e-4 && straight.x >= 0.6 - 1e-4,
      `expected stop at x=0.6 (dist 0.4), got ${straight.x}`,
    );
    assert.equal(straight.hits[0]?.surfaceFlags, 0);
    assert.equal(straight.hits[0]?.source, "biped:2");

    // Diagonal move slides smoothly around the cylinder
    const diag = sampler.resolvePillCollisionSwept(
      { x: 0.4, y: 0.15, z: 0.0 },
      { x: 0.4, y: 0.05, z: 0.0 },
      0.2,
      0.7,
      true,
      [obstacle],
    );
    assert.equal(diag.hit, true);
    const dist = Math.hypot(diag.x - obstacle.x, diag.y - obstacle.y);
    assert.ok(dist >= 0.4 - 1e-4, `expected dist >= 0.4, got ${dist}`);
    assert.ok(diag.y > 0.15, `expected diagonal slide to advance in +Y, got ${diag.y}`);
  });

  it("clears crouched obstacle (0.5 wu) at lower Z than standing obstacle (0.7 wu)", () => {
    const sampler = new SbspFloorSampler([], []);
    const standing = { x: 1.0, y: 0.0, z: 0.0, radius: 0.2, height: 0.7, objectId: 2 };
    const crouched = { x: 1.0, y: 0.0, z: 0.0, radius: 0.2, height: 0.5, objectId: 3 };

    // Moving horizontally at z = 0.6: clears crouched (top=0.5), hits standing (top=0.7)
    const hitStanding = sampler.resolvePillCollisionSwept(
      { x: 0.4, y: 0.0, z: 0.6 },
      { x: 1.0, y: 0.0, z: 0.0 },
      0.2,
      0.7,
      true,
      [standing],
    );
    assert.equal(hitStanding.hit, true);

    const clearCrouched = sampler.resolvePillCollisionSwept(
      { x: 0.4, y: 0.0, z: 0.6 },
      { x: 1.0, y: 0.0, z: 0.0 },
      0.2,
      0.7,
      true,
      [crouched],
    );
    assert.equal(clearCrouched.hit, false);
  });
});

describe("Coll BSP transforms, two_sided culling & world-space Minkowski swept pill", () => {
  it("mod2 conjugate quaternionToTransform3 matches haloceded.exe:0x004b7e50 column vectors", () => {
    const rawI = 0.25;
    const rawJ = -0.4;
    const rawK = 0.6;
    const rawW = 0.64;
    const len = Math.hypot(rawI, rawJ, rawK, rawW);
    const i = rawI / len;
    const j = rawJ / len;
    const k = rawK / len;
    const w = rawW / len;

    const xf = quaternionToTransform3(1.5, -2.25, 0.75, rawI, rawJ, rawK, rawW);

    // haloceded.exe:0x004b7e50 exact column vectors:
    // col 0 = (1 - 2(j² + k²), 2(ij - kw), 2(ik + jw))
    // col 1 = (2(ij + kw), 1 - 2(i² + k²), 2(jk - iw))
    // col 2 = (2(ik - jw), 2(jk + iw), 1 - 2(i² + j²))
    const eps = 1e-12;
    assert.ok(Math.abs(xf.m00 - (1 - 2 * (j * j + k * k))) < eps);
    assert.ok(Math.abs(xf.m10 - 2 * (i * j - k * w)) < eps);
    assert.ok(Math.abs(xf.m20 - 2 * (i * k + j * w)) < eps);

    assert.ok(Math.abs(xf.m01 - 2 * (i * j + k * w)) < eps);
    assert.ok(Math.abs(xf.m11 - (1 - 2 * (i * i + k * k))) < eps);
    assert.ok(Math.abs(xf.m21 - 2 * (j * k - i * w)) < eps);

    assert.ok(Math.abs(xf.m02 - 2 * (i * k - j * w)) < eps);
    assert.ok(Math.abs(xf.m12 - 2 * (j * k + i * w)) < eps);
    assert.ok(Math.abs(xf.m22 - (1 - 2 * (i * i + j * j))) < eps);

    assert.equal(xf.tx, 1.5);
    assert.equal(xf.ty, -2.25);
    assert.equal(xf.tz, 0.75);

    // Orthonormality check: det(R) = +1
    const det =
      xf.m00 * (xf.m11 * xf.m22 - xf.m12 * xf.m21) -
      xf.m01 * (xf.m10 * xf.m22 - xf.m12 * xf.m20) +
      xf.m02 * (xf.m10 * xf.m21 - xf.m11 * xf.m20);
    assert.ok(Math.abs(det - 1.0) < 1e-12, `expected det=1, got ${det}`);
  });

  it("buildSceneryTransform matches extrinsic Rx(roll) * Ry(-pitch) * Rz(yaw) (0x004b7d90)", () => {
    const yaw = -0.74;
    const pitch = -0.29;
    const roll = 0.25;

    const mul3 = (A: number[][], B: number[][]): number[][] =>
      [0, 1, 2].map((r) =>
        [0, 1, 2].map((c) => A[r][0] * B[0][c] + A[r][1] * B[1][c] + A[r][2] * B[2][c]),
      );

    const Rz = [
      [Math.cos(yaw), -Math.sin(yaw), 0],
      [Math.sin(yaw), Math.cos(yaw), 0],
      [0, 0, 1],
    ];
    const pNeg = -pitch;
    const RyNeg = [
      [Math.cos(pNeg), 0, Math.sin(pNeg)],
      [0, 1, 0],
      [-Math.sin(pNeg), 0, Math.cos(pNeg)],
    ];
    const Rx = [
      [1, 0, 0],
      [0, Math.cos(roll), -Math.sin(roll)],
      [0, Math.sin(roll), Math.cos(roll)],
    ];
    const expected = mul3(Rx, mul3(RyNeg, Rz));

    const xf = buildSceneryTransform(64.06, -169.22, 3.27, yaw, pitch, roll);
    const actual = [
      [xf.m00, xf.m01, xf.m02],
      [xf.m10, xf.m11, xf.m12],
      [xf.m20, xf.m21, xf.m22],
    ];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        assert.ok(
          Math.abs(actual[r][c] - expected[r][c]) < 1e-12,
          `R[${r}][${c}] mismatch: got ${actual[r][c]}, expected ${expected[r][c]}`,
        );
      }
    }
    assert.equal(xf.tx, 64.06);
    assert.equal(xf.ty, -169.22);
    assert.equal(xf.tz, 3.27);
  });

  it("does not block movement from the back side of a two_sided (0x01) player_clip surface", () => {
    // Vertical player_clip quad at x = 1.0 facing -X (normal = (-1, 0, 0)), flagged two_sided (0x01).
    const w1 = makeWallTri(
      1, -2, 0,
      1, 2, 0,
      1, 2, 3,
      -1, 0, 0,
      "sbsp:player_clip",
      SURFACE_FLAG_TWO_SIDED,
    );
    const w2 = makeWallTri(
      1, -2, 0,
      1, 2, 3,
      1, -2, 3,
      -1, 0, 0,
      "sbsp:player_clip",
      SURFACE_FLAG_TWO_SIDED,
    );
    assert.ok(w1 && w2);
    const sampler = new SbspFloorSampler([], [w1, w2]);

    // Front-side approach (disp = (+0.5, 0, 0), dot(n, disp) = -0.5 < -0.0001): MUST block at x = 1 - r = 0.8.
    const front = sampler.resolvePillCollisionSwept(
      { x: 0.5, y: 0, z: 0 },
      { x: 0.5, y: 0, z: 0 },
      0.2,
      0.7,
    );
    assert.equal(front.hit, true);
    assert.ok(Math.abs(front.x - 0.8) < 1e-4, `expected front block at x=0.8, got ${front.x}`);

    // Back-side approach (disp = (-0.8, 0, 0), dot(n, disp) = +0.8 > 0): MUST pass straight through!
    const back = sampler.resolvePillCollisionSwept(
      { x: 1.4, y: 0, z: 0 },
      { x: -0.8, y: 0, z: 0 },
      0.2,
      0.7,
    );
    assert.equal(back.hit, false, "two_sided surface must NOT block from its back side");
    assert.ok(Math.abs(back.x - 0.6) < 1e-5, `expected unblocked x=0.6, got ${back.x}`);
  });

  it("expands convex edges with 2 vertical parallelogram shaft quads and shifts downward polygons by z -= L", () => {
    // 1. Angled 3D edge crossing chest height z = 0.35 (midway between footOffset=0.2 and headOffset=0.5).
    const v0 = { x: 1.0, y: -1.0, z: 0.1 };
    const v1 = { x: 1.0, y: 1.0, z: 0.6 };
    const qHit = testSweptVerticalEdgeQuad(
      { x: 0.7, y: 0.0, z: 0.2 },
      { x: 0.2, y: 0.0, z: 0.0 },
      v0,
      v1,
      0.3,
      0.2,
    );
    assert.ok(qHit !== null, "expected vertical parallelogram shaft quad hit");
    assert.ok(Math.abs(qHit.t - 0.5) < 1e-5, `expected t=0.5, got ${qHit.t}`);
    assert.ok(Math.abs(qHit.nx - -1.0) < 1e-5 && Math.abs(qHit.ny) < 1e-5 && qHit.nz === 0);

    // 2. Downward-facing angled polygon (n.z < 0): must shift by z -= L so upper sphere hits at exact plane.
    // 45-deg sloped underside passing through (1, 0, 0.7) with normal (-1/sqrt2, 0, -1/sqrt2).
    const invSqrt2 = Math.SQRT1_2;
    const c1 = makeCeilingTri(
      1.0, -2.0, 0.7,
      1.0, 2.0, 0.7,
      2.0, 2.0, -0.3,
      -invSqrt2, 0, -invSqrt2,
      "scen:overhang",
    );
    const c2 = makeCeilingTri(
      1.0, -2.0, 0.7,
      2.0, 2.0, -0.3,
      2.0, -2.0, -0.3,
      -invSqrt2, 0, -invSqrt2,
      "scen:overhang",
    );
    assert.ok(c1 && c2);
    const sampler = new SbspFloorSampler([], [], undefined, [c1, c2]);
    // Standing biped (r=0.2, pillHeight=0.7 => headOffset=0.5, L=0.3) at z=0.0 walks +X into overhang.
    // Upper sphere at (x, 0, z + 0.5) stays on shifted plane x + z = 1.7 - 0.5 - 0.2*sqrt(2) = 0.91716
    // and slides downward along the 45-deg overhang after impact.
    const res = sampler.resolvePillCollisionSwept(
      { x: 0.7, y: 0, z: 0.0 },
      { x: 0.4, y: 0, z: 0.0 },
      0.2,
      0.7,
    );
    assert.equal(res.hit, true, "expected upper sphere to hit downward-facing overhang");
    assert.ok(res.normals[0].nz < -0.5, `expected downward normal, got nz=${res.normals[0].nz}`);
    const expectedPlaneSum = 1.7 - 0.5 - 0.2 * Math.SQRT2;
    assert.ok(
      Math.abs(res.x + res.z - expectedPlaneSum) < 1e-4,
      `expected final pos on shifted overhang plane x+z=${expectedPlaneSum.toFixed(4)}, got ${(res.x + res.z).toFixed(4)}`,
    );
    assert.ok(res.z < -0.05, `expected downward slide along overhang, got z=${res.z.toFixed(4)}`);
  });

  it("walks smoothly into tilted Blood Gulch boulder and parked Warthog/Ghost coll hulls without snagging or clipping", () => {
    const mapPath = path.resolve(process.cwd(), "..", "maps", "bloodgulch.map");
    if (!fs.existsSync(mapPath)) {
      return;
    }
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler);

    // 1. Tilted Blood Gulch boulder `scen:boulder[0]` at (37.93, -88.69, 0.09), ypr=(2.36, 0.11, 0.10).
    {
      const world = new WorldState(sampler);
      const p = world.spawnPlayer(0, "BoulderWalker", 0);
      const startX = 35.5;
      const startY = -88.0;
      const fl = sampler.sampleFloor(startX, startY, 2.0);
      assert.ok(fl);
      p.position = { x: Math.fround(startX), y: Math.fround(startY), z: Math.fround(fl.z) };
      p.prevPosition = { ...p.position };
      p.floorZ = fl.z;
      p.groundNx = fl.nx;
      p.groundNy = fl.ny;
      p.groundNz = fl.nz;
      p.airborne = false;
      // Walk obliquely toward boulder center (37.93, -88.69)
      p.yaw = Math.atan2(-88.69 - startY, 37.93 - startX);
      p.digitalThrottle = { forward: true, back: false, left: false, right: false };

      let minDist = Infinity;
      let totalProgress = 0;
      for (let tick = 0; tick < 60; tick++) {
        const prevX = p.position.x;
        const prevY = p.position.y;
        world.tick();
        const step = Math.hypot(p.position.x - prevX, p.position.y - prevY);
        totalProgress += step;
        const d = Math.hypot(p.position.x - 37.93, p.position.y - -88.69);
        if (d < minDist) minDist = d;
      }
      assert.ok(minDist > 0.5, `clipped into tilted boulder center: minDist=${minDist.toFixed(3)}`);
      assert.ok(totalProgress > 1.5, `snagged on tilted boulder: totalProgress=${totalProgress.toFixed(3)}`);
    }

    // 2. Parked Warthog and Ghost `coll` hulls on Blood Gulch.
    const buf = fs.readFileSync(mapPath);
    const vehicles = parseMapVehicles(buf);
    const warthogDef = vehicles.palette.find((v) => v.name.toLowerCase().includes("warthog"));
    const ghostDef = vehicles.palette.find((v) => v.name.toLowerCase().includes("ghost"));
    assert.ok(warthogDef && warthogDef.collTriangles && warthogDef.collTriangles.length > 0);
    assert.ok(ghostDef && ghostDef.collTriangles && ghostDef.collTriangles.length > 0);

    for (const [label, def] of [
      ["warthog", warthogDef],
      ["ghost", ghostDef],
    ] as const) {
      const world = new WorldState(sampler);
      const vx = 65.0;
      const vy = -120.0;
      const fl = sampler.sampleFloor(vx, vy, 2.0);
      assert.ok(fl);
      const clearance = def.physics?.groundClearance ?? 0.5;
      world.spawnVehicle({
        index: 0,
        paletteIndex: 0,
        position: { x: vx, y: vy, z: fl.z + clearance },
        rotation: { yaw: 0, pitch: 0, roll: 0 },
        def,
      });

      const p = world.spawnPlayer(0, `${label}Walker`, 0);
      const startX = vx - 3.0;
      const startY = vy + 0.6; // oblique approach into front fender
      const pfl = sampler.sampleFloor(startX, startY, 2.0);
      assert.ok(pfl);
      p.position = { x: Math.fround(startX), y: Math.fround(startY), z: Math.fround(pfl.z) };
      p.prevPosition = { ...p.position };
      p.floorZ = pfl.z;
      p.groundNx = pfl.nx;
      p.groundNy = pfl.ny;
      p.groundNz = pfl.nz;
      p.airborne = false;
      p.yaw = Math.atan2(vy - startY, vx - startX);
      p.digitalThrottle = { forward: true, back: false, left: false, right: false };

      let minDist = Infinity;
      let totalSlide = 0;
      for (let tick = 0; tick < 60; tick++) {
        const prevX = p.position.x;
        const prevY = p.position.y;
        world.tick();
        totalSlide += Math.hypot(p.position.x - prevX, p.position.y - prevY);
        const d = Math.hypot(p.position.x - vx, p.position.y - vy);
        if (d < minDist) minDist = d;
      }
      assert.ok(
        minDist > 0.4,
        `${label}: clipped into vehicle COM center (minDist=${minDist.toFixed(3)})`,
      );
      assert.ok(
        totalSlide > 1.5,
        `${label}: snagged instead of sliding around coll hull (totalSlide=${totalSlide.toFixed(3)})`,
      );
    }
  });

  it("testSweptSphereTri extrudes along the 3D surface normal rather than a dominant coordinate axis", () => {
    // 45-degree sloped triangle in X-Z plane: normal = (1/sqrt(2), 0, 1/sqrt(2)), plane x + z = 0.
    // Vertices span x in [0, 1], y in [-1, 1], z = -x.
    const invSqrt2 = Math.SQRT1_2;
    const a = { x: 0, y: -1, z: 0 };
    const b = { x: 1, y: -1, z: -1 };
    const c = { x: 0, y: 1, z: 0 };
    const normal = { nx: invSqrt2, ny: 0, nz: invSqrt2 };
    const r = 0.2;

    // 1. True interior contact near the bottom edge (x = 0.95, y = -0.95, z = -0.95):
    //    sphere center P = Q + r*n has P.x = 0.95 + 0.1414 = 1.0914 > 1.0 (outside 2D XY shadow),
    //    yet the true normal-projected contact point Q is strictly inside the triangle.
    const insideHit = testSweptSphereTri(
      { x: 0.95 + r * invSqrt2, y: -0.95, z: -0.95 + r * invSqrt2 + 0.05 },
      { x: 0, y: 0, z: -0.1 },
      a,
      b,
      c,
      normal,
      r,
    );
    assert.ok(insideHit !== null, "sphere whose normal-projected contact lies inside tilted tri must hit");

    // 2. Outside-edge miss above the top edge (x = -0.08, y = 0, z = +0.08):
    //    sphere center P = Q + r*n has P.x = -0.08 + 0.1414 = +0.0614 (inside 2D XY shadow),
    //    yet the true normal-projected contact point Q is strictly outside the triangle (x < 0).
    const outsideMiss = testSweptSphereTri(
      { x: -0.08 + r * invSqrt2, y: 0, z: 0.08 + r * invSqrt2 + 0.05 },
      { x: 0, y: 0, z: -0.1 },
      a,
      b,
      c,
      normal,
      r,
    );
    assert.equal(outsideMiss, null, "sphere whose normal-projected contact lies outside tilted tri must not false-hit");
  });

  it("maintains rock-steady Z (airborne=false, |Δz| < 1e-4) standing 30 ticks on Blood Gulch boulders and parked Warthog", () => {
    const mapPath = path.resolve(process.cwd(), "..", "maps", "bloodgulch.map");
    if (!fs.existsSync(mapPath)) {
      return;
    }
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler);
    const world = new WorldState(sampler);
    for (let i = 0; i < 30; i++) {
      world.stepVehicles();
    }

    const warthog = [...world.vehicles.values()].find((v) =>
      v.def.name.toLowerCase().includes("warthog"),
    );
    assert.ok(warthog, "expected parked Warthog on Blood Gulch");

    const spots: Array<{ label: string; x: number; y: number; dropZ: number }> = [
      { label: "boulder_crouch[7]", x: 85.69, y: -150.11, dropZ: 0.65 },
      { label: "boulder_doublewide[6]", x: 64.24, y: -169.39, dropZ: 4.55 },
      {
        label: "parked Warthog",
        x: warthog.position.x,
        y: warthog.position.y,
        dropZ: warthog.position.z + 1.5,
      },
    ];

    for (const spot of spots) {
      const p = world.spawnPlayer(0, "Stander", 0);
      p.position = {
        x: Math.fround(spot.x),
        y: Math.fround(spot.y),
        z: Math.fround(spot.dropZ),
      };
      p.prevPosition = { ...p.position };
      p.vx = 0;
      p.vy = 0;
      p.vz = 0;
      p.airborne = true;
      p.floorZ = -Infinity;
      p.digitalThrottle = { forward: false, back: false, left: false, right: false };

      // Let biped drop and settle onto the top surface
      for (let t = 0; t < 45; t++) {
        world.stepPlayer(0);
      }
      assert.equal(p.airborne, false, `${spot.label}: expected biped to settle grounded`);

      const restZ = p.position.z;
      for (let t = 0; t < 30; t++) {
        world.stepPlayer(0);
        assert.equal(p.airborne, false, `${spot.label} tick ${t}: unexpected airborne flicker`);
        const dz = Math.abs(p.position.z - restZ);
        assert.ok(
          dz < 1e-4,
          `${spot.label} tick ${t}: vertical oscillation |Δz|=${dz.toFixed(6)} (restZ=${restZ.toFixed(5)}, z=${p.position.z.toFixed(5)})`,
        );
      }
      world.removePlayer(0);
    }
  });

  it("slides monotonically without snagging when walking into and strafing along tilted Blood Gulch boulder", () => {
    const mapPath = path.resolve(process.cwd(), "..", "maps", "bloodgulch.map");
    if (!fs.existsSync(mapPath)) {
      return;
    }
    const sampler = tryLoadMapFloorSampler("bloodgulch");
    assert.ok(sampler);
    const world = new WorldState(sampler);
    const p = world.spawnPlayer(0, "StrafeWalker", 0);

    // Approach tilted `scen:boulder[0]` at (37.93, -88.69, 0.09) with forward + left strafe.
    const startX = 36.4;
    const startY = -88.69;
    const fl = sampler.sampleFloor(startX, startY, 2.0);
    assert.ok(fl);
    p.position = { x: Math.fround(startX), y: Math.fround(startY), z: Math.fround(fl.z) };
    p.prevPosition = { ...p.position };
    p.floorZ = fl.z;
    p.groundNx = fl.nx;
    p.groundNy = fl.ny;
    p.groundNz = fl.nz;
    p.airborne = false;
    p.yaw = 0; // facing +X directly at boulder[0] while strafing +Y (left)
    p.digitalThrottle = { forward: true, back: false, left: true, right: false };

    let minDist = Infinity;
    let totalProgress = 0;
    for (let tick = 0; tick < 50; tick++) {
      const prevX = p.position.x;
      const prevY = p.position.y;
      world.stepPlayer(0);
      const dy = p.position.y - prevY;
      const step = Math.hypot(p.position.x - prevX, dy);
      totalProgress += step;
      // Lateral strafe progress (+Y) must remain monotonic with zero backward snag
      assert.ok(
        dy >= -1e-4,
        `tick ${tick}: backward lateral snag dy=${dy.toFixed(5)} along tilted boulder[0]`,
      );
      const d = Math.hypot(p.position.x - 37.93, p.position.y - -88.69);
      if (d < minDist) minDist = d;
    }

    assert.ok(minDist > 0.5, `clipped into boulder[0] center: minDist=${minDist.toFixed(3)}`);
    assert.ok(totalProgress > 2.0, `snagged along boulder[0]: totalProgress=${totalProgress.toFixed(3)}`);
    assert.ok(p.position.y > startY + 1.5, `failed to strafe smoothly past boulder[0]: endY=${p.position.y.toFixed(3)}`);
  });
});
