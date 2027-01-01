# 11 — Vehicles: Tag Layouts, Seat Entry/Exit, 30 Hz Physics, Splatters & Network Sync

**Status:** Verified reference specification; implemented in `server/` (Phases 9A–9B). See [HALO_CE_PHYSICS_SPEC.md](HALO_CE_PHYSICS_SPEC.md) §6.  
**Target:** Halo: Combat Evolved PC Retail / Dedicated Server (`haloceded.exe` / `haloce.exe`, build 1.0.10 / `bloodgulch.map`)  
**Companion Specs:** [HALO_CE_PHYSICS_SPEC.md](HALO_CE_PHYSICS_SPEC.md), [HALO_CE_NETWORK_SPEC.md](../network/HALO_CE_NETWORK_SPEC.md)

---

## 1. `scnr` Vehicle Spawns & `vehi` / `phys` Tag Layouts (`maps/bloodgulch.map`)

### 1.1 `scnr` Vehicle Placements & Palette

| Reflexive | Offset | Stride | Blood Gulch Count | File Offset |
| --- | --- | --- | --- | --- |
| `vehicles` (placements) | `scnr+0x240` | `0x78` (120 B) | `28` | `0x8835f8` |
| `vehicle_palette` | `scnr+0x24c` | `0x30` (48 B) | `5` | `0x884318` |

**Placement Layout (`scnr+0x240`, stride `0x78`):**

| Offset | Type | Field | Notes |
| --- | --- | --- | --- |
| `+0x00` | `int16` | `type_index` | Index into `scnr+0x24c` `vehicle_palette` |
| `+0x02` | `int16` | `name_index` | Index into `scnr` object names |
| `+0x04` | `uint16` | `not_placed_flags` | Skip spawn if bit `0` (`0x0001`) is set |
| `+0x06` | `uint16` | `desired_permutation` | Model permutation index |
| `+0x08..+0x10` | `float[3]` | `position` (`x, y, z`) | World-space spawn coordinates |
| `+0x14..+0x1c` | `float[3]` | `rotation` (`yaw, pitch, roll`) | Euler angles in radians |
| `+0x20..+0x3f` | `uint16[]` | multiplayer spawn / gametype flags | All `0x0000` on Blood Gulch default placements (`0`, `2`, `6`, `8`, `18`, `20`) |

**Blood Gulch `vehicle_palette` (`scnr+0x24c`, 5 entries):**

| `type_index` | Tag Datum | Tag Name |
| --- | --- | --- |
| `0` | `0xe3d40260` | `vehicles\warthog\mp_warthog` |
| `1` | `0xe45702e3` | `vehicles\scorpion\scorpion_mp` |
| `2` | `0xe4b70343` | `vehicles\ghost\ghost_mp` |
| `3` | `0xe5050391` | `vehicles\rwarthog\rwarthog` |
| `4` | `0xe54003cc` | `vehicles\banshee\banshee_mp` |

*(Blood Gulch also contains `vehicles\c gun turret\c gun turret_mp` `[1781]` `0xe86906f5` in the tag table, not in the default vehicle palette.)*

### 1.2 `vehi` Tag Layout & Blood Gulch Constants

`vehi` inherits from `obje` and `unit`. The `phys` tag reference is at `obje+0x80` (`tag4 = 'phys'`, `datum` at `+0x8c`), and the `seats` reflexive is at `unit+0x2e4` (stride `0x11c`).

**Vehicle Type Enum (`vehi+0x2f4`, `int16`):**
- `0` = `human_tank` (Scorpion)
- `1` = `human_jeep` (Warthog / Rocket Warthog)
- `2` = `human_boat`
- `3` = `human_plane`
- `4` = `alien_scout` (Ghost)
- `5` = `alien_fighter` (Banshee)
- `6` = `turret`

| Field | Offset | Warthog `[608]` (`0xaa71f8`) | Scorpion `[739]` (`0xad4e78`) | Ghost `[835]` (`0xaf08bc`) | Banshee `[972]` (`0xb2426c`) |
| --- | --- | --- | --- | --- | --- |
| `origin_offset` (`x, y, z`) | `+0x14..+0x1c` | `(0.0, 0.0, 0.0)` | `(0.0, 0.0, 0.0)` | `(0.0, 0.0, 0.0)` | `(0.0, 0.0, 0.0)` |
| `powered_seats` (`count` / `up, down` s) | `+0x2cc` | `1` (`1.0 s`, `0.1 s`) | `1` (`1.0 s`, `0.1 s`) | `1` (`2.0 s`, `1.0 s`) | `1` (`2.0 s`, `1.0 s`) |
| `seats` count | `+0x2e4` | `3` | `5` | `1` | `1` |
| `flags` (`uint32`) | `+0x2f0` | `0x00000cd1` | `0x000008d1` | `0x000029c5` | `0x00001984` |
| `type` (`int16`) | `+0x2f4` | `1` (`human_jeep`) | `0` (`human_tank`) | `4` (`alien_scout`) | `5` (`alien_fighter`) |
| `max_forward_speed` (wu/tick) | `+0x2f8` | `0x3e8ccccd` (`0.275000`) | `0x3e0f5c29` (`0.140000`) | `0x3e666666` (`0.225000`) | `0x3e6147ae` (`0.220000`) |
| `max_reverse_speed` (wu/tick) | `+0x2fc` | `0x3df5c28f` (`0.120000`) | `0x3df5c28f` (`0.120000`) | `0x00000000` (`0.000000`) | `0x3cf5c28f` (`0.030000`) |
| `speed_acceleration` (wu/tick²) | `+0x300` | `0x3b378034` (`0.002800`) | `0x3b03126f` (`0.002000`) | `0x3ba3d70a` (`0.005000`) | `0x3c03126f` (`0.008000`) |
| `speed_deceleration` (wu/tick²) | `+0x304` | `0x3c343958` (`0.011000`) | `0x3bc49ba6` (`0.006000`) | `0x00000000` (`0.000000`) | `0x3c83126f` (`0.016000`) |
| `max_left_turn` (deg; Banshee: rad) | `+0x308` | `0x41f00000` (`30.000000`) | `0x00000000` (`0.000000`) | `0x00000000` (`0.000000`) | `0x3fc90ff9` (`1.570800` rad) |
| `max_right_turn` (deg) | `+0x30c` | `0xc1f00000` (`-30.000000`) | `0x00000000` (`0.000000`) | `0x00000000` (`0.000000`) | `0x00000000` (`0.000000`) |
| `wheel_circumference` (wu) | `+0x310` | `0x3f800000` (`1.000000`) | `0x40000000` (`2.000000`) | `0x00000000` (`0.000000`) | `0x00000000` (`0.000000`) |
| `turn_rate` (deg/s; Banshee: rad/tick) | `+0x314` | `0x43340000` (`180.000000`) | `0x00000000` (`0.000000`) | `0x00000000` (`0.000000`) | `0x3e051eb8` (`0.130000` rad/tick) |
| `blur_speed` (wu/tick) | `+0x318` | `0x3da3d70a` (`0.080000`) | `0x3d4ccccd` (`0.050000`) | `0x00000000` (`0.000000`) | `0x00000000` (`0.000000`) |
| `max_left/right_slide`, `slide_accel/decel` | `+0x330..+0x33c` | `0.0, 0.0, 0.0, 0.0` | `0.0, 0.0, 0.0, 0.0` | `0.0, 0.0, 0.0, 0.0` | `0.0, 0.0, 0.0, 0.0` |
| `flip_min` / `flip_max` | `+0x340 / +0x344` | `0.200000` / `0.750000` | `0.200000` / `0.750000` | `0.200000` / `0.750000` | `0.200000` / `0.750000` |

*(Rocket Warthog `[913]` `vehicles\rwarthog\rwarthog` has identical `+0x2cc..+0x344` kinematics to Warthog `[608]`. Note `[Verified: haloceded.exe:0x00522e40, 0x00524c20, 0x00525eb0, 0x00523aea]`: `vehi+0x310` is strictly `wheel_circumference` used only to wrap visual wheel spin `fmod(obj+0x4e0, vehi+0x310)`, whereas **`vehi+0x314` is `turn_rate`** — `180.0` deg/s = `0.10471976` rad/tick on Warthog/Rocket Warthog, and `0.13` rad/tick read directly by Banshee `0x00525eb0`.)*

**Verified `seats` (`unit+0x2e4`, stride `0x11c`):**
- **Warthog:** `[0]` `W-driver` (`flags=0x00000014`), `[1]` `W-passenger` (`flags=0x00000060`), `[2]` `W-gunner` (`flags=0x00000198`)
- **Scorpion:** `[0]` `scorpion-driver` (`flags=0x0000001c`), `[1]` `scorpionLF` (`0x200`), `[2]` `scorpionRF` (`0x200`), `[3]` `scorpionLB` (`0x200`), `[4]` `scorpionRB` (`0x200`)
- **Ghost:** `[0]` `G-driver` (`flags=0x0000001c`)
- **Banshee:** `[0]` `B-driver` (`flags=0x0000001c`)

### 1.3 `phys` Tag Layout & Blood Gulch IEEE-754 Hex Table

Verified in `maps/bloodgulch.map` (and campaign maps with `moment_scale != 1.0`, e.g., `maps/a30.map`):
- `phys+0x5c`: `inertial_matrix_and_inverse` reflexive (`count = 2`, `ptr` at `phys+0x60`, stride `0x24` = `9 × float32` column-major 3×3 matrix):
  - **Entry `[0]` (`*(int*)(phys + 0x60) + 0x00`):** Local inertia tensor **`I_local`** (symmetric 3×3; diagonal `(I_xx, I_yy, I_zz)` equals `phys+0x50..0x58`).
  - **Entry `[1]` (`*(int*)(phys + 0x60) + 0x24`, read at `haloceded.exe:0x004f31ba`):** Local inverse inertia tensor **`I_local⁻¹ = (IM[0])⁻¹`**.
  - **Pre-scaling in compiled `.map` files (`[Verified: haloceded.exe:0x004f1180, 0x004f3120, 0x004f37c0]`):** Both `IM[0]` and `IM[1]` are **already pre-scaled by `phys.mass` (`+0x08`) and `phys.moment_scale` (`+0x04`)** at map compile time (`IM[0] * IM[1] = I_{3×3}`). The active matrix-inertia solver (`phys.radius <= 0.0f` → `0x004f1600` / `0x004f3120`) **never** reads `phys+0x04` (`moment_scale`) at runtime; `phys+0x04` is only read by the legacy scalar-moment fallback `0x004f37c0` (`haloce.exe:0x0050d790`, taken only when `phys.radius > 0.0f`).
- `phys+0x68`: `powered_mass_points` reflexive (`ptr` at `phys+0x6c`, stride `0x80`; `+0x20` `uint32 flags`: `0x01` `ground_friction`, `0x02` `water_friction`, `0x04` `air_friction`, `0x08` `water_lift`, `0x10` `air_lift`, `0x20` `thrust`, `0x40` `antigrav`).
- `phys+0x74`: `mass_points` reflexive (`ptr` at `phys+0x78`, stride `0x80`):
  - `+0x20` (`int16`): `powered_mass_point_index` (`-1` if unpowered).
  - `+0x28` (`float`): `relative_mass` (authoring weight only; never read at runtime).
  - `+0x2c` (`float`): **`mp.mass`** — pre-normalized in compiled `.map` files as `phys.mass * (mp.relative_mass / sum(mp.relative_mass))` so that **`sum(mp.mass) == phys.mass`** (`5000.0` Warthog across 15 MPs with `sum(rel_mass) = 24.5`: tires `612.2449` front / `306.1224` rear, hull `102.0408..612.2449`; `20000.0` Scorpion `18 × 1111.1110`; `2000.0` Ghost `5 × 400.0`; `4000.0` Banshee `22 × 181.8182`).
  - `+0x34` (`float`): `mp.density` (used in water buoyancy `mp.mass / mp.density`).
  - `+0x38..+0x40` (`float[3]`): `position` (model-local, shifted by `-phys.center_of_mass` in `0x004f0df0`).
  - `+0x44..+0x4c` (`float[3]`): `forward`; `+0x50..+0x58` (`float[3]`): `up`.
  - `+0x5c` (`int16`): `friction_type` (`0` = `point`, `1` = `forward`, `2` = `left`, `3` = `up`).
  - `+0x60` (`float`): `friction_parallel_scale`; `+0x64` (`float`): `friction_perpendicular_scale`.
  - `+0x68` (`float`): `radius` (contact sphere radius in world units).

| Field | Offset | Warthog `[638]` (`0xab8a18`) | Scorpion `[754]` (`0xae25cc`) | Ghost `[853]` (`0xaf83c8`) | Banshee `[983]` (`0xb2fb20`) |
| --- | --- | --- | --- | --- | --- |
| `radius` | `+0x00` | `0xbf800000` (`-1.0`) | `0xbf800000` (`-1.0`) | `0xbf800000` (`-1.0`) | `0xbf800000` (`-1.0`) |
| `moment_scale` | `+0x04` | `0x3f800000` (`1.0`) | `0x3f800000` (`1.0`) | `0x3f800000` (`1.0`) | `0x3f800000` (`1.0`) |
| `mass` | `+0x08` | `0x459c4000` (`5000.0`) | `0x469c4000` (`20000.0`) | `0x44fa0000` (`2000.0`) | `0x457a0000` (`4000.0`) |
| `center_of_mass` (`x, y, z`) | `+0x0c..+0x14` | `(0.1069, 0.0, 0.3218)` | `(-0.0338, 0.0, 0.4236)` | `(-0.0882, 0.0, 0.2546)` | `(-0.1166, 0.0, 0.5979)` |
| `gravity_scale` | `+0x1c` | `0x3f800000` (`1.0`) | `0x3f800000` (`1.0`) | `0x3f800000` (`1.0`) | `0x3f800000` (`1.0`) |
| `ground_friction` | `+0x20` | `0x3e6b851f` (`0.23`) | `0x3e4ccccd` (`0.20`) | `0x3e4ccccd` (`0.20`) | `0x3e4ccccd` (`0.20`) |
| `ground_depth` | `+0x24` | `0x3e19999a` (`0.15`) | `0x3e800000` (`0.25`) | `0x3e19999a` (`0.15`) | `0x3e19999a` (`0.15`) |
| `ground_damp_frac` | `+0x28` | `0x3d4ccccd` (`0.05`) | `0x3d4ccccd` (`0.05`) | `0x3d4ccccd` (`0.05`) | `0x3d4ccccd` (`0.05`) |
| `ground_normal_k1` | `+0x2c` | `0x3f3504f7` (`0.707107`) | `0x3f3504f7` (`0.707107`) | `0x3f3504f7` (`0.707107`) | `0x3f3504f7` (`0.707107`) |
| `ground_normal_k0` | `+0x30` | `0x3f000000` (`0.50`) | `0x3f000000` (`0.50`) | `0x3f000000` (`0.50`) | `0x3f000000` (`0.50`) |
| `water_friction` / `depth` / `density` | `+0x38..+0x40` | `0.05` / `0.50` / `1.0` | `0.05` / `0.50` / `1.0` | `0.05` / `0.25` / `4.0` | `0.05` / `0.50` / `1.0` |
| `air_friction` | `+0x48` | `0x3ba3d70a` (`0.005`) | `0x3a83126f` (`0.001`) | `0x3b23d70a` (`0.0025`) | `0x3ba3d70a` (`0.005`) |
| `xx/yy/zz_moment` (`IM[0]` diag) | `+0x50..+0x58` | `(595.05, 1689.02, 1990.22)` | `(8785.95, 16731.9, 21959.7)` | `(282.34, 480.78, 521.48)` | `(1497.57, 992.69, 1470.97)` |
| `IM[1]` (`I_local⁻¹` diag) | `(*+0x60)+0x24` | `(1.6910e-3, 5.9206e-4, 5.0557e-4)` | `(1.1443e-4, 5.9766e-5, 4.5783e-5)` | `(3.5419e-3, 2.0800e-3, 1.9177e-3)` | `(6.7440e-4, 1.0074e-3, 6.8659e-4)` |
| `powered_mass_points` | `+0x68` | `2` (`front`, `back`) | `2` (`left`, `right`) | `2` (`front/back antigrav`) | `2` (`body/wing antigrav`) |
| `mass_points` | `+0x74` | `15` (4 tires + 11 hull) | `18` (treads + hull) | `5` (hull + wings) | `22` (canopy + hull + wings) |

**Antigravity `powered_mass_points` (`flags = 0x00000040`, offset `+0x24..+0x38`):**

| Vehicle | PMP | `ag_strength` (`+0x24`) | `ag_offset` (`+0x28`) | `ag_height` (`+0x2c`) | `ag_damp_frac` (`+0x30`) | `ag_normal_k1` (`+0x34`) | `ag_normal_k0` (`+0x38`) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Ghost | `front antigrav` | `0x3fc00000` (`1.5`) | `0x00000000` (`0.0`) | `0x3f400000` (`0.75`) | `0x3ca3d70a` (`0.02`) | `0x3f000000` (`0.5`) | `0x3e8483ed` (`0.258819`) |
| Ghost | `back antigrav` | `0x3fc00000` (`1.5`) | `0x00000000` (`0.0`) | `0x3f400000` (`0.75`) | `0x3ca3d70a` (`0.02`) | `0x3f000000` (`0.5`) | `0x3e8483ed` (`0.258819`) |
| Banshee | `body antigrav` | `0x3f800000` (`1.0`) | `0x00000000` (`0.0`) | `0x3f400000` (`0.75`) | `0x3c23d70a` (`0.01`) | `0x3dcccccd` (`0.1`) | `0x00000000` (`0.0`) |
| Banshee | `wing antigrav` | `0x3f800000` (`1.0`) | `0x00000000` (`0.0`) | `0x3e800000` (`0.25`) | `0x3c23d70a` (`0.01`) | `0x3dcccccd` (`0.1`) | `0x00000000` (`0.0`) |

---

## 2. Seat Entry, Exit & Biped Attachment (`haloceded.exe` String Anchors)

Confirmed string anchors in `haloceded.exe`:
- `0x0055e26c`: `unit_enter_vehicle`
- `0x0055e210`: `unit_exit_vehicle`
- `0x0055e128`: `vehicle_driver`
- `0x0055e118`: `vehicle_gunner`
- `0x0055e138`: `vehicle_riders`
- `0x00565f00`: `message_server_player_exit_vehicle_packet`

**Client/Server Input Flow & Exit Packet Routing (`[Verified: haloce.exe:0x0047ba50, 0x0047bee0, 0x0056fb00, 0x0056fb70, 0x0056fd40, haloceded.exe:0x0050b0c0, 0x0051e300, 0x0051e400, 0x0051e5d0, 0x005173b0]`):**
- Client sends action key (`control_flags` bit `6` = `0x0040`, `action`) in `0x0d`.
- **Vehicle Enter (`0x0a`):** Server validates nearby vehicle seat / flipped state and broadcasts **`0x0a`** with `sub_param = 0`, `action_type = 8` (enter vehicle; `action_type = 9` shares the exact same enter-vehicle jump target `haloce.exe:0x0047bfa6` → `FUN_00569e30` and **never** exits a vehicle), or `action_type = 11` (flip). Never send `0x08` mid-life on enter/exit.
- **Vehicle Exit (`0x09`, NOT `0x0a`):** Vehicle exit is strictly Channel 1 **`0x09`** (`[object_index (9b, biped), immediate_exit (1b bool)]`, `hf == 0` only):
  - **`immediate_exit = 0` (Animated Exit):** On voluntary exit (`control_flags & 0x40` in `haloceded.exe:0x0050b0c0` or `FUN_0051e400` / `FUN_0051d580`), `haloceded.exe` **keeps the unit attached** (`obj+0x11c` = vehicle, `obj+0x2f0` = seat index), starts the `antr` seat-exit animation (`*(int16*)(anim_unit_seat + 0x10)` when count `> 8` via `FUN_004c1ac0` + `FUN_00520b10`), clears `obj+0x10 &= ~1`, sets `unit+0x2a3 = 0x1b`, and broadcasts `0x09` with `immediate_exit = 0` (`FUN_0051e300(unit, 0)`). On `haloce.exe:0x0056fb00`, `immediate_exit == 0` sets `AL = 1` (`0x0056fb39`) and invokes `FUN_0056fb70()` to play the matching `0x1b` exit animation (falling back to immediate detach `FUN_0056fd40(biped, 0, 1, 0)` only if `FUN_0056fb70()` returns `0`).
  - **Animation Completion & Detach (`case 0x1b`):** Neither `haloceded.exe` nor `haloce.exe` detaches the biped until the `0x1b` exit animation finishes (`FUN_00520b50(unit+0xd0) == 2`). In `haloceded.exe:0x005173b0` (`haloce.exe:0x005688e0`) `case 0x1b`, both sides extract the final animation root velocity (`FUN_004c0670` + `FUN_004e11b0` + `FUN_004b81d0`), call `FUN_0051e5d0(unit, 1, 1, 1)` (`haloce.exe:0x0056fd40(unit, 1, 1, 1)`) to detach (`obj+0x11c = -1`, `obj+0x2f0 = -1`) and run the safe-exit wall check, and add the exit root velocity to `unit+0x68..0x70`. Because `param_2 == 1`, no second `0x09` is sent.
  - **`immediate_exit = 1` (Instant Detach / Snap):** Used for non-biped units (`obj+0xb4 == 1`), overturned ejection, teleports, or forced death ejections (`FUN_0051e5d0(unit, 0, 1, 1)` → broadcasts `0x09` with `immediate_exit = 1`). `haloce.exe:0x0056fb00` skips `FUN_0056fb70()` and calls `FUN_0056fd40(biped, 0, 1, 0)` directly.
- While seated, the biped's parent handle (`obj+0x11c`) references the vehicle datum and `obj+0x2f0` holds the seat index. Driver controls route throttle/steering from `0x0d` into the vehicle's `powered_mass_points`; gunner/passenger seats route aim/fire without driving the hull.

**Verified Safe-Exit Wall Check & 2-Pass Fallback (`[Verified: haloceded.exe:0x0050cdf0, 0x0050c520, 0x00557fa8, 0x004f0ab0, 0x005ad4f0, 0x004ef980, 0x004ee9f0, 0x00401a30; haloce.exe:0x0055e290, 0x0055d9c0, 0x005fcc68, 0x0050aa80, 0x00509950, 0x005089c0, 0x00401a20]` — 1:1 Client/Server Parity):**
1. **Initial Detach Placement (`FUN_0051e5d0` / `FUN_0056fd40`):** Resolves the seat exit marker (`seat+0x24`) via `FUN_004e0810` (`haloce.exe:0x004f9990`), offsets `biped->position` by `(node0_pos - marker_pos) - (0, 0, model_root_z)`, detaches via `FUN_004e0da0` (`FUN_004f9f20`), clears `obj+0x2f0 = -1`, and for bipeds (`obj+0xb4 == 0`) calls **`FUN_0050cdf0(biped)`** (`haloce.exe:0x0055e290`).
2. **Orientation Reset & 2-Pass Search (`FUN_0050cdf0` / `FUN_0055e290`):** Flattens `biped->forward` (`z = 0`, normalized, fallback `(1, 0, 0)`), resets `biped->up = (0, 0, 1)`, and sets `biped+0x4cc |= 1` (airborne).
   - **Pass 1 (Exit-Marker Local Search):** Calls `FUN_0050c520` (`haloce.exe:0x0055d9c0`) centered at the detached biped's lower-sphere center (from `FUN_0050c300` / `FUN_0055d7a0`), with `scale = 2.0 * collision_radius` (`0.4` wu for `cyborg_mp`) and `use_local_basis = 1`.
   - **Pass 2 (Vehicle Bounding-Sphere Fallback):** If Pass 1 finds no valid spot (e.g., exit marker blocked by a BSP wall), calls `FUN_0050c520` / `FUN_0055d9c0` again centered at the **vehicle's world bounding-sphere center (`vehicle+0xa0..0xa8`)** with **`scale = vehicle->bounding_radius` (`vehicle+0xac`)** and `use_local_basis = 1`.
3. **27-Point Local-Basis Fallback Order (`haloceded.exe:0x00557fa8` / `haloce.exe:0x005fcc68`):** Each pass rotates 27 unit vectors into the biped's `(forward, left, up)` frame and tests them in order:
   - `[0]` `(0, 0, 0)` (exact origin) → `[1]` `(+1, 0, 0)` (+forward) → `[2]` `(0, 0, +1)` (+up / roof) → `[3..5]` forward-up & forward-±left-up diagonals → `[6..7]` forward-±left horizontal diagonals → `[8..9]` ±left-up diagonals → `[10]` `(-1, 0, 0)` (-forward) → `[11..12]` `(0, ±1, 0)` (±left / opposite side) → `[13..17]` backward-±left & backward-up diagonals → `[18..26]` downward (`z < 0`) hemisphere directions.
4. **Per-Candidate 5-Step Validation (`FUN_0050c520` / `FUN_0055d9c0`, collision mask `0x0020c3a0`, or `0x0000c2a0` if `bipd+0x2f4 & 0x20`):**
   - **BSP Leaf/Cluster:** `FUN_004eace0` (`haloce.exe:0x00504cb0`) must return `leaf != -1` with `cluster != -1`.
   - **Pill Fit + 17-Direction Nudge (`FUN_004f0ab0` / `FUN_0050aa80`):** Queries `FUN_004efd80` with radius `h/2 + 3*r`; tests static capsule overlap (`FUN_004edba0` + `FUN_004eedd0`). If overlapping, tries **17 world-space unit offsets** (`haloceded.exe:0x005ad4f0`, scaled by `2*r = 0.4` wu: 8 horizontal cardinal/diagonals → `+Z` up → 8 upper-hemisphere diagonals), accepting the first clear nudge whose downward sweep of `2*r` lands on a walkable surface (`normal.z > 0.76604444` = `cos 40°`), else falling back to the first clear nudge swept back toward the candidate.
   - **Vertical Capsule Clearance (`FUN_004ef980` / `FUN_00509950`):** Tests capsule segment `(cand, +up * h, r)` against `sbsp` (`FUN_004ec070`); must be clear (`0`).
   - **Vehicle `coll` Non-Penetration (`FUN_004ee9f0` / `FUN_005089c0`):** Swept/static capsule test against the exited vehicle's `coll` BSP; must be clear (`0`).
   - **Bidirectional LOS Raycasts (`FUN_00401a30` → `FUN_004ef1c0` / `haloce.exe:0x00401a20`):** Raycast from `vehicle_center` → `cand` (ignoring biped; must miss or hit only `vehicle`) **and** `cand` → `vehicle_center` (ignoring vehicle; must miss or hit only `biped`), preventing exits through thin walls.
   - **Commit:** Subtracts `bipd+0x42c` (`0.2`) from `cand.z` if `(bipd+0x2f4 & 8) == 0`, writes `biped+0x5c..0x64`, wakes physics (`FUN_004e2a40`), and updates cluster/location (`FUN_004dfb80`).

**Verified `haloceded.exe` Function Addresses:**

| Symbol / Role | Address | Notes |
| --- | --- | --- |
| `hs_unit_enter_vehicle` (script wrapper) | `0x00476530` | Table entry `0x005523c8` (string `0x0055e26c`); calls `0x0051bcd0(unit, vehicle, seat_label)` |
| `unit_enter_vehicle` | `0x0051bcd0` | Exits current seat if already seated, matches `seat_label` via `_stricmp(label, seat+0x04)` over `vehi+0x2e4`/`0x2e8` (stride `0x11c`), checks availability (`0x0051eba0`, `0x00517170`), then calls `0x00518900` |
| `unit_attach_to_seat` | `0x00518900` | Inner seat-attachment routine called by `0x0051bcd0` |
| `hs_unit_exit_vehicle` (script wrapper) | `0x00476690` | Table entry `0x00552454` (string `0x0055e210`); calls `0x0051d580` with `unit_datum` in `EAX` |
| `unit_exit_vehicle` | `0x0051d580` | Handles both animated exit (`obj+0xb4 != 1`) and immediate exit (`obj+0xb4 == 1`) |

**Verified Runtime Object Offsets & Seat Exit Placement:**
- `obj+0x11c` (`puVar[0x47]`): parent vehicle handle (`0xffffffff` when unseated).
- `obj+0x2f0` (`(int16)puVar[0xbc]`): seat index (`-1` / `0xffff` when unseated).
- `obj+0x324` / `obj+0x328` (`puVar[0xc9]` / `puVar[0xca]`): occupant/driver reference handles (cleared to `0xffffffff` on exit).
- `obj+0x32c` / `obj+0x330` (`puVar[0xcb]` / `puVar[0xcc]`): last vehicle handle and `game_time_globals->elapsed_ticks` timestamp written on exit.
- `obj+0x2a7`: animation state byte (set to `2` on immediate exit); `veh+0x2a3` set to `0x1b` on animated exit.
- On immediate exit, `unit_exit_vehicle` resolves the seat marker transform via `FUN_004e0810(parent, seat+0x24, out_matrix, 1)`, computes the delta from the unit's current bounding center (`+0x28..+0x30`), subtracts biped center height (`local_cc`), detaches via `FUN_004e0da0`, clears `obj+0x2f0 = -1`, updates position/orientation via `FUN_004df9f0`, and wakes physics via `FUN_004e2a40`.
- For animated exit, it checks `FUN_00517bf0`, triggers the seat exit animation (`FUN_004c1ac0` + `FUN_00520b10`), clears collision bit `0` on `obj+0x10`, and notifies `FUN_0042c380`.

**Verified Flip Mechanics (`FUN_00522e40`):**
- **Runtime Flip State (`obj+0x4cc..0x4d2`):**
  - `obj+0x4cc` (`puVar3[0x133]`): vehicle flags bitfield — bit `4` (`0x0010`) = flip in progress.
  - `obj+0x4d1` (`char`): flip direction (`1`–`4`).
  - `obj+0x4d2` (`uint8`): flip timer (increments by `1` per tick; aborts when `> 0x1d` = `29`, i.e., **30 ticks / 1.0 s** max duration).
- **Upright Termination Threshold:** Flip stops early and clears `obj+0x4d1`, `obj+0x4d2`, and `obj+0x4cc &= ~0x10` once `up.z >= 0.9f` (`0x3f666666`, `puVar3[0x22]`).
- **Flip Angular Velocity Impulse (per tick while active):**
  ```c
  float dir_sign = (flip_dir == 2 || flip_dir == 4) ? 0.3f : -0.3f; // 0x3e99999a / 0xbe99999a
  float axis[3] = (flip_dir == 4 || flip_dir == 3)
      ? cross(up, forward)   // FUN_004052d0(up, forward)
      : forward;
  float rate = clamp(up.z * -2.0f, vehi->flip_min [0x340], vehi->flip_max [0x344]) * dir_sign;
  if (flip_dir == 2 || flip_dir == 1) {
      axis = cross(up, forward) + (-forward.z) * (forward x up);
  }
  veh.ang_vel = axis * rate;
  if (vehi->type == 0 /* human_tank */) {
      veh.vel = forward * dot(veh.vel, forward);
  } else if (vehi->type == 5 /* alien_fighter */) {
      veh.vel.z = max(veh.vel.z, -0.01f); // 0xbc23d70a
  }
  flip_timer += 1;
  ```
- **Overturned Auto-Eject (`[Verified: haloceded.exe:0x0050b0c0, 0x004f3120, 0x004f37c0, 0x004f1600, 0x00525e30, 0x0059a34c]`):**
  - Evaluated every tick inside `biped_update_overturned_eject` (`0x0050b0c0`) whenever the biped is seated in a vehicle (`obj+0x47*4 = obj+0x11c != -1`, `parent+0xb4 == 1`).
  - **Exact Writer of `vehi+0x10 & 0x02`:** Bit `1` (`0x02`) of `obj+0x10` is the universal ground-contact flag (not a dedicated "overturned" flag). Both vehicle physics integrators — `vehicle_physics_integrate_matrix` (`0x004f3120`, `phys.radius <= 0`) and `vehicle_physics_integrate_sphere` (`0x004f37c0`, `phys.radius > 0`) — set `obj+0x10 |= 0x02` whenever **at least `1` mass point** has positive ground penetration (`mp_state[0x1d] > 0.0f` → `*mp_state |= 0x02` in `0x004f1600`/`0x004f37c0`), and clear `obj+0x10 &= ~0x02` when `0` mass points touch.
  - **Exact Trigger Condition:** `DAT_0059a34c != 0` (global bool, default `1`) **AND** `vehicle->up.z < 0.0f` (`*(float*)(veh + 0x88) < 0.0f`) **AND** `(vehicle->obj_flags & 0x02) != 0` (`*(byte*)(veh + 0x10) & 2`) **AND** `network_game_mode != 1` (host/server/SP).
  - **No Timer, Hysteresis, or Airborne/Banshee Exemption:** **0 ticks (instantaneous)** — no countdown timer, no `up.z` hysteresis, and **no `alien_fighter` (Banshee, `vehi+0x2f4 == 5`) or airborne exemption** (`0x00525e30` → `0x00525eb0`/`0x005263b0` → `0x004f1180` sets `obj+0x10 |= 0x02` identically when grazing terrain with any mass point). Immediately detaches the biped (writing `unit+0x32c = vehicle`, `unit+0x330 = elapsed_ticks`, running safe-exit `FUN_0050cdf0`, waking physics `FUN_004e2a40`) and broadcasts `0x09` with `immediate_exit = 1` (`FUN_0051e300(biped, 1)`).
- **Flip vs. Biped Push Impulse (`[Verified: haloceded.exe:0x004f24b0, 0x0050bfc0]`):**
  - Flipping a vehicle (`vehi+0x4cc & 0x10`) does **NOT** suppress the vehicle-vs-biped push impulse: `FUN_004f24b0` unconditionally computes `push = (dir * max(||v_veh||, 0.1f) + v_veh) * 0.5f` and applies it via `FUN_0050bfc0()` (which only checks `bipd+0x17c & 0x100000` and halves the impulse for alive bipeds) **before** checking `unit+0x32c`/`unit+0x330`.
  - The `90`-tick (`3.0 s`) grace period (`*param_1 == unit+0x32c && elapsed_ticks <= unit+0x330 + 0x5a`) runs only **after** `FUN_0050bfc0()` and the `FUN_004f0ab0` nudge-out succeed, suppressing only `globals\vehicle_collision` splatter damage, not the push impulse.
- **Note:** `0x00565f00` (`message_server_player_exit_vehicle_packet`) has no direct code xrefs in `haloceded.exe`. `unit_exit_vehicle` (`0x0051d580`) has a single direct xref from `hs_unit_exit_vehicle` (`0x004766be`).

---

## 3. 30 Hz Vehicle Physics, Collision & Splatters

- **Simulation Rate:** Fixed `30 Hz` (`TICK_DT = 1/30`, `0x3d088889`).
- **Exact Per-Tick Integration Order (`[Verified: haloceded.exe:0x00514540, 0x00522e40, 0x004f0df0, 0x004f1180, 0x004f1380, 0x004f1400, 0x004f1540, 0x004f1600, 0x004f3030, 0x004f3120, 0x004f2350, 0x004f2a00, 0x004f4da0, 0x004f4cb0, 0x004f4c30, 0x004f4bd0, 0x004f4e10, 0x004b7e50, 0x004b8450; haloce.exe:0x00565a70, 0x005745f0, 0x0050adc0, 0x0050b150, 0x0050b5d0, 0x0050d0f0, 0x0050c320, 0x0050ed70, 0x0050ec00, 0x004ceed0]` — 1:1 Client/Server Parity):**
  0. **`unit_update` Pre-Pass on the Vehicle (`0x00514540` / `0x00565a70`, invoked before `0x00522e40` via `'vehi'` vtable hierarchy `0x005ac6c8`):**
     - **Driver Input Copy (`0x0051478b..0x00514815`):** When `veh+0x324` (`driver_handle`) `!= -1`, `(veh+0x106 & 4) == 0` (alive), and (`driver+0x218 != -1` OR `driver+0x2a3` is neither `0x1a` enter nor `0x1b` exit), copies `veh+0x208 |= driver+0x208 & 0x3f`, **`veh+0x224..0x22c = driver+0x224..0x22c` (`desired_facing_vector`, un-rate-limited!)**, and `veh+0x278..0x280 = driver+0x278..0x280` (raw unit-circle throttle `[-1, +1]`). *(Rate-limiting by `unit+0x264/+0x268` in `0x00514d80..0x00515000` affects only `unit+0x23c..0x244` `aiming_vector`, never `+0x224..0x22c`; furthermore, on all Blood Gulch driver seats `seat.flags & 0x10` is set — `0x14` Warthog, `0x1c` Scorpion/Ghost/Banshee — so `0x0046e360` / `0x00476900` leaves `desired_facing` directly in world space `(cos yaw * cos pitch, sin yaw * cos pitch, sin pitch)` without vehicle-up rotation.)*
     - **Runtime `hover_power` Ramp (`veh+0x338` driver / `veh+0x33c` gunner, `0x005152f8..0x005153a5`):** Iterates `unit+0x2cc` `powered_seats` (`ptr` at `unit+0x2d0`, stride `0x44`: `+0x04` `float driver_powerup_time` s, `+0x08` `float driver_powerdown_time` s). Seat `0` (`veh+0x338`) is active whenever `(veh+0x106 & 4) == 0` and `(veh+0x324 != -1 || (veh+0x204 & 1) != 0)` (note `veh+0x324` is already bound during `0x1a` entry and stays bound until `0x1b` exit completes):
       - Active: `veh.hover_power = min(1.0f, veh.hover_power + 1.0f / (powerup_time * 30.0f))` (`+1/30`/tick Warthog/Scorpion; **`+1/60 = +0.016666668f`/tick** Ghost/Banshee, `2.0 s` = `60` ticks).
       - Inactive: `veh.hover_power = max(0.0f, veh.hover_power - 1.0f / (powerdown_time * 30.0f))` (`-1/3`/tick Warthog/Scorpion; **`-1/30 = -0.033333335f`/tick** Ghost/Banshee, `1.0 s` = `30` ticks).
  1. **Attachment & Brake/Slide Flags (`0x00522e40` / `0x005745f0`):** If attached (`obj+0x11c != -1`), zeroes `vel`/`ang_vel`, clears `obj+0x10 &= ~0x20`, and skips physics. Updates `obj+0x4cc` bit `2` (`0x04`: `obj+0x208 & 1` primary/slide) and bit `3` (`0x08` braking: `(obj+0x208 & 2) != 0` handbrake/jump OR `((vehi+0x2f0 & 0x10) != 0 && ((raw_throttle > 0 && smoothed_throttle < 0) || (raw_throttle < 0 && smoothed_throttle > 0)))`). Computes `left = cross(up, forward)` and **un-rate-limited** yaw aim error `yaw_err = atan2(dot(desired_facing [+0x224], left), dot(desired_facing [+0x224], forward))`.
  2. **Flip Override (`0x00522e40` / `0x005745f0`):** If `obj+0x4cc & 0x10`, clears `obj+0x10 &= ~0x20` and directly writes flip `ang_vel` (max `30` ticks or until `up.z >= 0.9f`).
  3. **Control Smoothing (`0x004f4da0`→`0x004f4cb0` & `0x004f4c30`→`0x004f4bd0` / `0x0050ed70` & `0x0050ec00`):**
     - **Throttle (`obj+0x4d4`) & Slide (`obj+0x4d8`) Exact Target & Diagonal-Input Saturation (`0x00523234..0x0052327a`):**
       - When braking (`obj+0x4cc & 8`), calls `0x004f4da0(&smoothed_throttle, &vehi->max_fwd, 0.0f, 1.0f)` (leaving `smoothed_slide` untouched).
       - When not braking, passes **raw unit-circle throttle `obj+0x278` (`[-1.0, +1.0]`, NOT `throttle * max_fwd`!)** as `target` into `0x004f4da0(&smoothed_throttle, &vehi->max_fwd, obj->throttle.x, 1.0f)` and `obj+0x27c` into `0x004f4da0(&smoothed_slide, &vehi->max_left_slide [+0x330], obj->throttle.y, 1.0f)`.
       - Inside `0x004f4da0(val, [max_pos, max_neg, accel, decel], target, scale)`: if `*val < target`, invokes `0x004f4cb0(val, params, +scale)` and clamps `*val = min(*val, target)`; if `*val > target`, invokes `0x004f4cb0(val, params, -scale)` and clamps `*val = max(*val, target)`.
       - Inside `0x004f4cb0(val, [max_pos, max_neg, accel, decel], step)` (`s = |step|`, `a = s * accel`, `d = s * decel`):
         - `step > 0`: if `*val <= -d`, `*val += d`; else if `*val < 0`, **`*val = (*val / d + 1.0f) * a`** (split-tick zero crossing); else `*val += a`; then clamps **`*val = min(*val, s * max_pos)`**.
         - `step < 0`: if `*val >= +d`, `*val -= d`; else if `*val > 0`, **`*val = (*val / d - 1.0f) * a`**; else `*val -= a`; then clamps **`*val = max(*val, -s * max_neg)`**.
       - **Crucial Consequence for Diagonal `W+A` / `W+D` (`throttle.x = ±0.70710677`):** Because `0.70710677 > max_forward_speed` (`0.275` Warthog, `0.14` Scorpion, `0.22` Banshee) and `-0.70710677 < -max_reverse_speed` (`-0.12` Warthog/Scorpion, `-0.03` Banshee), `0x004f4cb0` clamps `obj+0x4d4` at **`100%` of `max_forward_speed` / `-max_reverse_speed`** (NOT `0.7071 × max_speed`!). Only Ghost (`0x00525420`) multiplies `max_fwd * obj->throttle.x` and `max_fwd * obj->throttle.y` directly.
     - **Steering (`obj+0x4dc`):**
       - **`human_tank` (`vehi+0x2f4 == 0`):** If `smoothed_throttle == 0.0f`, `target_steer = 0.0f, scale = 1.0f` (Scorpion cannot pivot in place at zero throttle); else `target_steer = clamp(yaw_err * 0.63661975f /* 2/π */, -1.0f, 1.0f) * max_fwd`, `scale = 2.0f` (which doubles `accel`, `decel`, `max_fwd`, `max_rev` inside `0x004f4cb0`), smoothed via `0x004f4da0(&smoothed_steer, &vehi->max_fwd, target_steer, scale)`.
       - **All other types (`vehi+0x2f4 != 0`):** `signed_err = (smoothed_throttle >= 0.0f) ? +yaw_err : -yaw_err`, clamped to `desired_steer = clamp(signed_err, vehi->max_right_turn [+0x30c] * 0.017453292f, vehi->max_left_turn [+0x308] * 0.017453292f)`. Steps `obj+0x4dc` via `0x004f4c30` (`wrap = 0`) toward `desired_steer` by **`step = vehi->turn_rate [+0x314] * 0.017453292f * 0.033333335f`** (`180.0 * (π/180) * (1/30) = 0.10471976f` rad/tick = `6.0°/tick` on Warthog, reaching `±30°` lock in `5` ticks; `0` on Ghost), snapping to `desired_steer` without overshoot.
  4. **Sleep-Wake Gate (`0x00522e40` / `0x005745f0`):** Clears `obj+0x10 &= ~0x20` if any control matching `vehi+0x2f0` mask is non-zero (`&1` throttle `+0x4d4`, `&2` steer `+0x4dc`, `&4` hover/power `+0x338`, `&8` `+0x33c`, `&0x20` slide `+0x4d8`). If `(obj+0x10 & 0x20) != 0` (at rest), skips physics and runs the 15-tick settle decay (`0x005266d0` / `0x00577e70`) + suspension (`0x005270c0`) while `obj+0x4ce > 0`.
  5. **Vehicle-Type Force/Torque & PMP Setup (`vehi+0x2f4` switch):**
     - `0` **`human_tank` (`0x00524ab0` / `0x00576250`):** 2 PMPs (`left = throttle - steer`, `right = throttle + steer`), identity quaternions, no extra external `F`/`τ`.
     - `1` **`human_jeep` (`0x00524c20` / `0x005763c0`):** Updates visual wheel spin `obj+0x4e0 = fmod(obj+0x4e0 + smoothed_throttle, vehi+0x310)` (`+ vehi+0x310` if `< 0`). Sets 2 `0x60`-byte `pmp_state` entries (`front` `[0]`: `v_drive = smoothed_throttle`, `q = (0, 0, +sin(steer/2), cos(steer/2))`; `back` `[1]`: `v_drive = smoothed_throttle`, `q = (0, 0, -sin(steer/2), cos(steer/2))` — encoding **full `±steer` 4-wheel counter-steering** up to `±30°` front / `∓30°` rear); no extra external `F`/`τ`.
     - `4` **`alien_scout` / Ghost (`0x00525420` / `0x00576bc0`):** Sets all PMP antigrav power scalars (`pmp_state+0x18`) to `obj+0x338` (`0.0` unoccupied, ramps to `1.0` over `60` ticks when occupied), identity PMP quaternions. When `submersion < 0.5` and `up.z > -0.2`, adds external hover thrust (using raw `obj+0x278`/`0x27c` × `max_fwd`, `0.8×` when braking, accel `vehi+0x300` attenuated when grounded with `|yaw_err| > π/4`), yaw torque (`sqrt(|yaw_err| * 0.0069813174)`, delta clamped `±0.0034906587` × `phys+0x58`), upright pitch/roll leveling torque when `hover_frac < 1.0`, and braking pitch-up/lift impulse (all scaled by `obj+0x338` `hover_power`); ramps `hover_frac` (`obj+0x4ec`) by `±0.1`/tick from antigrav hit fraction × `max(up.z, 0.4)`.
     - `5` **`alien_fighter` / Banshee (`0x00525e30` → `0x00525eb0` / `0x005775d0`):** Sets both PMP antigrav power scalars (`pmp_state+0x18`) to `obj+0x338`, computes forward thrust via `0x005249e0` (`speed_accel`/`speed_decel`), and applies aim-alignment torque (bank roll from `vehi+0x308` = `1.5708` rad, angular rate from `vehi+0x314` = `0.13` rad/tick × `1/π`) scaled by average inertia `((Ixx+Iyy+Izz)/3) * hover_power`.
  6. **Mass-Point Solver (`0x004f1180` / `0x0050b150`):**
     - **COM-Shifted Physics Transform & PMP Wheel Quaternion Transpose (`0x004f0df0`, `0x004f1210..0x004f1258`, `0x004b7e50`):** If `phys.radius (+0x00) > 0.0f`, branches to legacy scalar-moment solver `0x004f37c0` (`0x0050d790`); all retail MP vehicles have `phys.radius = -1.0f` and execute the matrix-inertia path. `0x004f0df0` builds `R_veh` (`real_matrix4x3` with columns `[forward | cross(up, forward) | up]`) and shifts its translation to `obj.pos + R_veh * (-phys.center_of_mass)`, so each mass point's world position is `p = obj.pos + R_veh * (mp.pos - phys.center_of_mass)` and lever arm is `r = p - obj.pos`. For each `pmp_state`, `0x004f1180` converts `pmp_state.quat` (`+0x1c`) into `pmp_state.mat` (`+0x2c`) via `0x004b7e50` (which outputs the conjugate matrix `R(q*) = R(q)ᵀ`) **and immediately transposes its 3×3 block in-place** (`m[2]↔m[4]`, `m[3]↔m[7]`, `m[6]↔m[8]`), yielding standard right-handed local Z-rotation `R_pmp = R_z(±steer)` (`col 0 = (cos(±steer), sin(±steer), 0)`, `col 1 = (-sin(±steer), cos(±steer), 0)`, `col 2 = (0, 0, 1)`).
     - **World/Scenery Sphere Contact Query & Material Resolution (`0x004f1400`, `0x004f1380` / `0x0050b3d0`):**
       - **Fallback Safety Plane (`0x004f140a..0x004f1473`):** Initializes contact plane to `n = (0, 0, 1)`, `plane_d = -256.0f` (`0x005ad5cc..0x005ad5d8`), `material = -1`, and `d = mp.radius - (p.z + 256.0f)`.
       - **Static 3D Sphere Overlap (`0x004f1485` → `0x004efd80`):** Queries `FUN_004efd80(0x0000c0a0, p, mp.radius, 0.0f, mp.radius, veh_handle, contact_buf)` — strictly a **static 3D sphere overlap** at `p` with radius `r = mp+0x68` and capsule height `0.0f` (**not** a vertical raycast and **not** a swept sphere; broadphase adds `+0.0625f` = `1/16` wu padding).
       - **Collision Mask `0x0000c0a0`:** Tests `0x0020` (`sbsp` collision BSP) + `0x0080` (cluster objects) + `0x4000` (`scen` type `6` `coll` BSP, e.g., `tree_desert_whitebark` trunks/branches and boulders, via node-inverse `real_matrix4x3` in `0x004efb00`→`0x004ee750`→`0x004eeb40`) + `0x8000` (`mach` type `7` `coll` BSP). Skips `bipd` (`0x0100`), `vehi` (`0x0200`), and water (`0x0040`).
       - **Deepest-Feature Selection & Surface/Normal Rules (`0x004edba0` → `0x004ed800`, `0x004ed8d0`, `0x004eda60`):** Evaluates up to `256` vertices (`0x004ed800`: `||p - v|| < r`, `n = normalize(p - v)`, `d = r - ||p - v||`), `256` convex/crease edges (`0x004ed8d0`: interior segment projection `0 <= t < 1` and `d_perp < r`, `n = normalize((p - e0) - t*e)`, `d = r - d_perp`; coplanar/concave edges skipped in `0x004ed420`), and `256` front-facing polygons (`0x004eda60`: requires one-sided front-plane distance `0.0f <= s < r` where `s = dot(n_surf, p) - d_surf` and 2D point-in-polygon; `n = n_surf`, `d = r - s`), keeping the single contact with **maximum penetration `d`**.
       - **Surface Material Index Resolution (`0x004f1380`):** Converts the hit `collision_bsp` surface's raw `material` index (`surface+0x0a`, `int16`; `-1` → `-1`) into a `matg` `0..32` material type enum: for `sbsp` (`hit_obj == -1`), reads `*(int16*)(*(int*)(sbsp_hdr + 0xa8) + raw_mat * 0x14 + 0x12)` (`collision_materials` reflexive); for `scen`/`mach` (`hit_obj != -1`), reads `*(int16*)(*(int*)(coll + 0x238) + raw_mat * 0x48 + 0x24)` (`coll.materials` reflexive).
       - **No `n.z` Filter & Surface Flags:** `0x004f1400` applies **zero `n.z` filtering** — horizontal tree-trunk contacts (`n.z ≈ 0`) and downward overhead-branch contacts (`n.z < 0`) both produce `d > 0`, set `mp_flags |= 2`, and receive full 3D normal/friction response in `0x004f1600`. `invisible` (`0x02`) surfaces are collidable (`0x004eb660` only skips already-broken `0x08` `breakable` surfaces); `two_sided` (`0x01`) is **not** flipped in `0x004eda60` (`s < 0` back-faces are ignored); hitting an unbroken `0x08` `breakable` surface or non-`scen` object (`mach`) sets `mp_flags |= 4` (blocking sleep), and any object hit (`scen`/`mach`) invokes `0x004da5b0` touch notification.
     - **Per-Mass-Point Forces & Exact `phys.mass` vs. `mp.mass` Split (`0x004f1600` / `0x0050b5d0`):**
       - **Gravity (`0x004f160f..0x004f164a`, uses `phys.mass` `[phys+0x08]` once):** Initializes `F_total = (0, 0, -g * phys.gravity_scale * phys.mass)` (`g = _DAT_005ad5bc = 0.0035651792f` wu/tick²) and `τ_total = (0, 0, 0)`.
       - **Steered Basis Transform (`0x004f1774..0x004f180b`):** For unpowered mass points, `mp_fwd_w = R_veh * mp.forward` (`mp+0x44..0x4c`) and `mp_up_w = R_veh * mp.up` (`mp+0x50..0x58`). For powered mass points, calls `0x004b8450(&R_veh, &pmp_state.mat, &M_combined)` (`M_combined = R_veh * R_pmp`) and computes **`mp_fwd_w = R_veh * (R_pmp * mp.forward)`** and **`mp_up_w = R_veh * (R_pmp * mp.up)`** (local wheel steering in vehicle space first, then vehicle orientation to world space — **not** `R_pmp * (R_veh * mp.forward)`). Computes `v_mp = vel + ang_vel × r` and sets `mp_flags |= 1` if `||v_mp||² < 0.0011111111f` (`(1/30)²`, `0x0056b0c4`).
       - **`matg` Vehicle Terrain Multipliers (`0x004f199c..0x004f1a77`):** Looks up `mat = *(int*)(matg + 0x198) + mat_idx * 0x374` (`0 <= mat_idx < *(int*)(matg + 0x194)`, count `33`, fallback zeroed `&DAT_005e6ac8`). Multipliers are applied **only when `> 0.0f`** (`0.0f` = default `1.0×`): `ground_friction_eff = phys.ground_friction [+0x20] * ((mat[+0x94] > 0 && phys.mass < 7500.0f) ? mat[+0x94] : 1.0f)`, `k1_eff = phys.k1 [+0x2c] * (mat[+0x98] > 0 ? mat[+0x98] : 1.0f)`, `k0_eff = phys.k0 [+0x30] * (mat[+0x9c] > 0 ? mat[+0x9c] : 1.0f)`, `ground_depth_eff = phys.ground_depth [+0x24] * (mat[+0xa0] > 0 ? mat[+0xa0] : 1.0f)`, `ground_damp_frac_eff = phys.ground_damp_frac [+0x28] * (mat[+0xa4] > 0 ? mat[+0xa4] : 1.0f)`. **Verified in `bloodgulch.map`:** 32 of 33 `matg` materials (including `dirt [0]`, `sand [1]`, `stone [2]`, `metal(thick) [7]`, `plastic [27]`, `leaves [29]`) have `0.0f` across `+0x94..+0xa4` (`1.0×` effective); only `[31] ice` has `+0x94 = 0.125f` and is unused on Blood Gulch.
       - **Ground Normal Spring-Damper `F_n` (`0x004f1a78..0x004f1ad6`, uses total `phys.mass` `[phys+0x08]`):** When `d > 0`, sets `mp_flags |= 2` and computes `F_n = (((d / ground_depth_eff) * g - dot(n, v_mp) * ground_damp_frac_eff) * phys.mass) * n` (unclamped `>= 0`). Using full `phys.mass` defines `ground_depth` as the single-point full-vehicle-weight equilibrium depth (so 4 equal Warthog tires rest at `d ≈ ground_depth / 4`; using `mp.mass` would under-support the Warthog by `1836.7 / 5000 = 0.367×`).
       - **Tangential Ground Friction & Powered Drive (`0x004f1adc..0x004f1c55`, BOTH use `mp.mass` `[mp+0x2c]`):**
         - Base tangential slip friction: `c_fric = -(ground_friction_eff * mp.mass)`, `v_t = v_mp - dot(v_mp, n) * n`, `F_tan = c_fric * v_t`.
         - Powered wheel/tread drive (`pmp != NULL && (pmp.flags & 0x01) != 0 && v_drive != 0.0f`, where `v_drive` at `pmp_state+0x00` is target wheel surface speed in `wu/tick`): computes `gate = FUN_004f0d70(n.z, k0_eff, k1_eff)² * clamp(dot(n, mp_up_w), 0, 1)²`, `u = -v_drive * mp_fwd_w`, `u_t = u - dot(u, n) * n`, and **adds** `F_drive = (c_fric * gate) * u_t = +(ground_friction_eff * mp.mass * gate) * v_drive * (mp_fwd_w - dot(mp_fwd_w, n) * n)` onto `F_tan` **before** calling `0x004f1540`.
         - **Anisotropic Friction (`0x004f1540` / `0x0050b510`):** Reads `mp.friction_type` (`mp+0x5c`), `par_scale` (`mp+0x60`), and `perp_scale` (`mp+0x64`). If `type == 0` (`point`), returns early at `0x004f1572` leaving the force vector unscaled (**ignoring** `mp+0x60/+0x64`). For `type == 1` (`axis = mp_fwd_w`), `type == 2` (`axis = mp_fwd_w × mp_up_w`), or `type == 3` (`axis = mp_up_w`), decomposes `F_par = dot(F, axis) * axis`, `F_perp = F - F_par` (`0x004b9cb0`), and outputs `F = par_scale * F_par + perp_scale * F_perp`.
       - **Water & Air Drag / Buoyancy / Lift / Thrust (`0x004f1c58..0x004f1ffd`):**
         - **Linear `air_friction` (`0x004f1e11..0x004f1ec2`, offset `phys+0x48` — NOT `phys+0x30`, strictly LINEAR `v`, AND Anisotropically Scaled via `0x004f1540`):** Applied to every mass point whenever `submersion <= 0.0f` (**including grounded mass points with `d > 0`**!). Computes `c_air = -(mp.mass [mp+0x2c] * phys.air_friction [phys+0x48])`, sets `F_air = c_air * ((pmp && (pmp.flags & 0x04) && v_air_drive != 0.0f) ? (v_mp - v_air_drive * mp_fwd_w) : v_mp)`, and **passes `F_air` through `0x004f1540`**! *(On Warthog, tire MPs `[11..14]` have `ft = 1` with `par = 0.45` rear / `0.75` front, reducing forward air drag by `12.9%`; on Banshee, 7 MPs have `ft = 1, par = 0.25` and 4 wing MPs have `ft = 3 [up], par = 2.0, perp = 0.25`, cutting forward air drag by `37.5%` while doubling vertical wing glide damping.)*
         - **Water Buoyancy & Drag (`submersion > 0.0f`, uses `mp.mass` `[mp+0x2c]`):** Buoyancy (`+Z`: `(mp.mass / mp.density) * phys.water_density * clamp(submersion / phys.water_depth, 0, 1) * g * phys.gravity_scale`) and linear water drag (`-(mp.mass * phys.water_friction [+0x38]) * (v_mp - v_water_drive * mp_fwd_w)` → `0x004f1540`).
         - **Uses total `phys.mass` (`phys+0x08`):** Water lift (`pmp.flags & 0x08`), air lift (`pmp.flags & 0x10`: `|dot(v_mp, mp_fwd_w)| * lift * phys.mass * mp_up_w`), and jet thrust (`pmp.flags & 0x20`: `thrust * phys.mass * mp_fwd_w`).
       - **Antigravity Raycast (`pmp.flags & 0x40`, `0x004f1ffd..0x004f2154`, Ghost/Banshee — uses total `phys.mass` `[phys+0x08]`):** Raycasts from `p` along world `-Z` (`0x005561dc = (0, 0, -1)`) with length **`pmp.ag_height (+0x2c) + mp.radius (+0x68)`** (`0x004ef1c0`, mask `0xc0a0`). Effective hover clearance is `h = (ag_height + mp.radius) * hit_t - mp.radius`; compression is `c = (h <= 0) ? 1.0 : (1.0 - h / ag_height)`; applies **quadratic** spring-damper `F_ag = (c² * g - dot(hit_n, v_mp) * ag_damp_frac) * pmp_power * ag_strength * phys.mass * FUN_004f0d70(mp_up_w.z, ag_k0, ag_k1)` along `hit_n` and sets `mp_flags |= 0x10`.
       - Accumulates `F_total += F_mp` and `τ_total += r × F_mp`.
     - **External Accumulators:** Adds and zeroes vehicle-vs-vehicle accumulators (`obj+0x508..0x51c`) plus vehicle-type external `F`/`τ`.
  7. **Velocity/Orientation Integration, Per-Tick Units, 4-Pass BSP Sweep & Sleep Evaluation (`0x004f3120` / `0x0050d0f0`):**
     - **Per-Tick Impulse Units (No `dt = 1/30` Factor):** `vel` (`obj+0x68..0x70`) is in **`wu/tick`**, `ang_vel` (`obj+0x8c..0x94`) is in **`rad/tick`**, `F_total` is already in **`mass * wu/tick²`** (per-tick linear impulse), and `τ_total` is already in **`(mass * wu²) * rad/tick²`** (per-tick angular impulse). Neither `0x004f1600` nor `0x004f3120` multiplies by `dt = 1/30`.
     - **Symplectic Euler Step (`0x004f312f..0x004f3269`):**
       - `a = F_total * (1.0f / phys.mass)`, **`vel += a`**, **`pos_next = pos + vel`** (uses updated `vel`).
       - Builds column-major `R = [forward | up × forward | up]` (`0x004b88e0`), transforms pre-scaled `I_local⁻¹` (`*(int*)(phys + 0x60) + 0x24`) via `I_w⁻¹ = R * I_local⁻¹ * Rᵀ` (`0x004b8970`, `0x004b8880`), computes `α = I_w⁻¹ * τ_total` (`0x004b8a90`), and updates **`ang_vel += α`**.
       - **Zero Implicit Damping or Clamping:** `0x004f3120` applies **no** per-tick linear/angular velocity decay factor and **no** linear/angular speed cap; all active damping comes solely from `0x004f1600`'s explicit `mp.mass` friction/drag forces and BSP sweep hit pullback.
     - Rotates start-of-tick `(obj->forward, obj->up)` by `ang_vel` into candidate `(forward_next, up_next)` via `0x004f3030` (Rodrigues rotation `0x004b7c00` by `||ang_vel||` radians around `normalize(ang_vel)`, then normalizes `forward_next` and Gram-Schmidt orthonormalizes `up_next` against `forward_next`; note `obj+0x74..0x88` is **not** modified in-place yet).
     - **Exact 4-Pass Zero-Radius Mass-Point Raycast Anti-Tunneling Sweep (`0x004f3283..0x004f3620`):**
       - Runs up to **`4` passes**. In each pass, builds `M_next` from `(pos_next, forward_next, up_next)` shifted by `-phys.center_of_mass` (`0x004b7cf0` + `0x004b8160`), and for **every mass point `i = 0 .. phys.mp_count - 1`** casts a **zero-radius point ray** (`0x004ef1c0`, **not** COM and **not** sphere radius `mp.radius`) with mask **`0x0000c0a1`** (`0x0001` front-facing entry only + `0x0020` `sbsp` + `0x0080` cluster objects + `0x4000` `scen` `coll` + `0x8000` `mach` `coll`) from `p_old[i]` (`contact_buf[i]+0x04..0x0c`, start-of-tick world pos) along `disp[i] = (M_next * mp[i].pos) - p_old[i]`.
       - Accumulates `hit_mask |= (1 << i)` for any hitting mass point (written to `obj+0x520` after the loop) and selects the single hit across all mass points with **minimum `hit_t` (`0 <= hit_t < 1`)**.
       - **Clean Pass (`local_9 == 0`):** Calls `0x004df9f0(veh_handle, forward_next, up_next)` (`EDI = pos_next`) to commit `(pos_next, forward_next, up_next)` and rebuild `obj+0x1f2` node matrices (`0x004e2aa0`), then breaks out of the 4-pass loop.
       - **Hit Pullback & Velocity/Angular Clipping (`local_9 == 1`):** With hit normal `n` and winning mass-point displacement `disp_hit`:
         - `proj = dot(n, disp_hit)`
         - `dt_pull = (proj == 0.0f) ? 0.03125f /* 1/32 */ : (0.0078125f /* 1/128 */ / fabsf(proj))`
         - `t' = max(0.0f, hit_t - dt_pull)`
         - If `dot(n, vel) < 0.0f`: updates **`vel += (t' - 1.0f) * dot(n, vel) * n`** (writes `obj+0x68..0x70`) and recomputes **`pos_next = obj->pos + vel`** from start-of-tick `obj->pos`.
         - Unconditionally scales **`ang_vel *= t'`** (writes `obj+0x8c..0x94`) and re-rotates start-of-tick `(obj->forward, obj->up)` by the scaled `ang_vel` into `(forward_next, up_next)` via `0x004f3030`. *(If all 4 passes still hit, `0x004df9f0` is not called, leaving `obj->pos/forward/up` at start-of-tick values while retaining the clipped `vel` and `ang_vel`.)*
     - Updates `obj+0x10` flags (`0x02` ground, `0x04/0x08/0x10` water, `0x20` at-rest sleep).
  8. **Object-vs-Object Collision (`0x004f2350` / `0x0050c320`):** Resolves biped splatters (`0x004f24b0`) and vehicle-vs-vehicle mass-point sphere separation (`0x004f2a00`).
     - **Broadphase & Sleeping-Vehicle Test (`0x004f2350`):** Queries `FUN_004e1770` around the active vehicle's world bounding sphere (`veh+0xa0..0xa8`, radius `veh+0xac`). For each other vehicle (`type == 1`, valid `phys` via `0x004f0df0`), invokes `0x004f2a00` if `(other_idx < self_idx)` **OR** `(other+0x10 & 0x20) != 0` (sleeping/at-rest, so awake vehicles always test sleeping vehicles regardless of index order) **OR** `other->phys->radius > 0.0f`.
     - **Mutual Spring Force & Torque (`0x004f2a00` / `0x0050c9d0` — Total Vehicle Masses `M₁, M₂`):** Precomputes **`sqrt(M₁ * M₂)`** once before the mass-point loops (`0x004f2a29..0x004f2a54`) using **total vehicle masses `M₁ = phys1->mass` (`phys1+0x08`) and `M₂ = phys2->mass` (`phys2+0x08`)** — **NOT** per-mass-point `mp+0x2c`! For every overlapping mass-point sphere pair (`0 < dist < r1 + r2`, with `dist = 0` if `|dist| < 0.0001f`), computes `pen_half = (r1 + r2 - dist) * 0.5f` and `F_mag = 2 * (g / 0.2f) * pen_half * sqrt(M₁ * M₂)` (`_DAT_005ad5bc / _DAT_005ad5c8`, where `0.2f` wu is the full-vehicle-weight reference depth; dividing by `M_self` in `0x004f3120` yields per-pair `Δv_self = (g / 0.2f) * (r1 + r2 - dist) * sqrt(M_other / M_self)` in `wu/tick`). There is **no penetration clamp, no `-v_rel` velocity damping term, and no force/torque cap**. Contact point is `p1 + dir * (r1 - pen_half)` with lever arms `r_i = p_contact - veh_i.pos`; equal-and-opposite `F` and `r_i × F` are accumulated into `obj+0x508..0x51c` on both vehicles (gated by `*(int*)(veh + 0x04) != 1 || FUN_0051ec10(veh) == 1`, and for `veh2`, `veh2->phys->radius <= 0.0f`), clearing sleep (`obj+0x10 &= ~0x20`) and setting `obj+0x524 = 1`.
  9. **Post-Solver Hooks (`0x00522e40` / `0x005745f0`):** Suspension animation (`0x005270c0`), environment hit damage (`0x00526e80`), ground/airborne counters (`0x00527590`), sleep timer init (`obj+0x4ce = 15` when `obj+0x10 & 0x20`), flight altitude soft clamp for planes/fighters (`(1 << type) & 0x28`), and terminal-velocity occupant damage.

> **Ground-Contact Spring & Anti-Tumble Stability (`[Verified: haloceded.exe:0x004f1600, 0x004f1400, 0x004f0d70]`):**
> - **Penetration Depth `d` (`0x004f1400`):** No explicit clamp in `0x004f1400` or `0x004f1600` (bounded naturally by `0 < d <= mp.radius`).
> - **Material Multipliers (`0x004f1600`):** When a hit material (`matg+0x194/+0x198`, stride `0x374`) has a positive multiplier, it scales `ground_friction` (`mat+0x94`, only if `phys.mass < 7500.0f`), `ground_normal_k1` (`mat+0x98`), `ground_normal_k0` (`mat+0x9c`), `ground_depth` (`mat+0xa0`), and `ground_damp_frac` (`mat+0xa4`).
> - **Normal Spring-Damper & `k0`/`k1` Scope:** `F_n = (((d / ground_depth) * g - dot(n, v_mp) * ground_damp_frac) * phys.mass) * n` uses full `phys.mass` and is **not** clamped to `>= 0` (actively damping upward rebound while in contact). `FUN_004f0d70(x, k0, k1) = clamp((x - k0) / (k1 - k0), 0, 1)` (`ground_normal_k0 = 0.50`, `ground_normal_k1 = 0.707107`) is **not** applied to `F_n` or `r × F`; it attenuates only the powered drive force (`pmp.flags & 1`) by `(FUN_004f0d70(n.z, k0, k1) * clamp(dot(n, mp_up), 0, 1))²`. There is no torque clamp; Warthog bump stability comes from COM-shifted lever arms (`0x004f0df0`), bidirectional normal damping, steep-slope/tilt drive cut-off, anisotropic tire friction (`0x004f1540`), and 4-pass BSP sweep `ang_vel *= t'` (`0x004f3120`).

> **Rest-Height Vertical Offset Note (Ghost / Banshee ~0.05 wu):** Three exact `phys`/antigrav details govern resting Z: (1) `0x004f0df0` shifts all mass points by `-phys.center_of_mass` (`phys+0x0c..0x14`), (2) `0x004f1600` casts antigrav rays of length `ag_height + mp.radius` and subtracts `mp.radius` from the hit distance, and (3) antigrav spring force is **quadratic** (`c² * g`), with `pmp_power = vehi+0x338` equal to `0.0` when unoccupied (so unoccupied hover vehicles settle onto hull `mass_points` via `ground_depth = 0.15` rather than hovering).

- **Unoccupied Sleep/Wake & `jpt!` Explosion Impulse (`[Verified: haloceded.exe:0x004f3120, 0x00522e40, 0x005266d0, 0x004dc790, 0x00523c10, 0x004f2a00]`):**
  - **At-Rest Sleep Condition (`obj+0x10 |= 0x20` in `0x004f3120`):** Set **only** when ALL 7 conditions hold simultaneously:
    1. Every mass point has `||v_mp||² < 0.0011111111f` (`(1/30)²`, `mp_flags & 1`).
    2. At least **3** mass points have ground contact (`mp_flags & 2`).
    3. Zero mass points touch a breakable or non-scenery dynamic object (`mp_flags & 4 == 0`).
    4. `||vel||² < 0.0011111111f` (`(1/30)²` wu²/tick², `< 1.0` wu/s).
    5. `||ang_vel||² < 0.0027415568f` (`(π/60)²` rad²/tick², `< π/2` rad/s).
    6. `||F / m||² < 3.0864197e-07f` (`(1/1800)²` wu²/tick⁴, `< 0.5` wu/s²).
    7. `||I⁻¹ τ||² < 3.0461742e-06f` (`(π/1800)²` rad²/tick⁴, `< π/2` rad/s²).
  - **15-Tick Settle Decay (`0x005266d0` / `0x00577e70`):** When `obj+0x10 & 0x20` becomes set, `0x00522e40` sets `*(int16*)(obj + 0x4ce) = 15`. While sleeping and `obj+0x4ce > 0`, `0x005266d0` decrements `obj+0x4ce`, multiplies `vel` and `ang_vel` by **`0.835f`**, integrates `pos`/`(forward, up)`, and zeroes `vel`/`ang_vel` to `(0, 0, 0)` when `obj+0x4ce == 0`.
  - **Wake Triggers (clear `obj+0x10 &= ~0x20`):**
    - **`jpt!` Explosion Impulse (`0x004dc790` → `0x00523c10`):** Computes `dir = normalize(dmg_dir.x, dmg_dir.y, dmg_dir.z + 0.45f)`, `mag = (obje+0x20) * (jpt!+0x1f4) * (1/30)`, `impulse = dir * mag` (doubled `2×` when `jpt!+0x1c8 & 0x20` is set). `0x00523c10` adds `vel += impulse`, adds **`ang_vel += (world_up × impulse) * π`** (using **world `+Z` `(0, 0, 1)`** at `0x005a76a8 → 0x005561a4`, NOT vehicle local `up`), clears `obj+0x10 &= ~0x20`, and sets **`*(uint8*)(obj + 0x524) = 1`** to force an immediate `0x05` broadcast.
    - **Vehicle-vs-Vehicle Collision (`0x004f2350` → `0x004f2a00`):** Active vehicles still test mass-point sphere overlap against sleeping vehicles; on contact, accumulates separation force/torque into `obj+0x508..0x51c` on both vehicles, clears `obj+0x10 &= ~0x20`, and sets `*(uint8*)(obj + 0x524) = 1`.
    - **Driver Controls & Flip (`0x00522e40`):** Non-zero controls matching `vehi+0x2f0 & 0x2f` or active flip (`obj+0x4cc & 0x10`) clear `obj+0x10 &= ~0x20`.
    - **Slope Gravity:** Cannot wake an already-sleeping vehicle (solver is skipped), but on steep slopes while awake, `||F / m||² >= 3.0864197e-07f` prevents sleep from engaging until the vehicle settles.
- **Debug / Update Anchors in `haloceded.exe`:**
  - `0x00561cd4`: `debug_objects_vehicle_powered_mass_points` (cvar table entry `0x0059b288`, type `5` / bool, default `0`)
  - `0x00561724`: `collision_debug_flag_use_vehicle_physics`
  - `0x005618fc`: `collision_debug_flag_objects_vehicles`
  - `0x0056a1f0`: `vehicle_collision` (damage/tag entry `0x005ae378`)

**Verified `haloceded.exe` Vehicle Physics Architecture:**
- **Object Type Vtable (`0x005ac648`, `'vehi'` / `69 68 65 76`):**
  - Sibling to `'bipd'` (`0x005ac580`, update at `+0x34` = `0x0050b0c0` → calls `FUN_0050eff0`).
  - `'vehi'` update at `+0x34` (`0x005ac67c`): **`FUN_00522e40`** (main 30 Hz vehicle physics update).
  - Post-update at `+0x38`: `0x00527640`.
- **Runtime Vehicle Struct Offsets (`puVar3` in `FUN_00522e40`):**
  - `obj+0x5c..0x64` (`puVar3[0x17..0x19]`): world position `(x, y, z)`.
  - `obj+0x68..0x70` (`puVar3[0x1a..0x1c]`): translational velocity `(vx, vy, vz)`.
  - `obj+0x74..0x7c` (`puVar3[0x1d..0x1f]`): forward vector.
  - `obj+0x80..0x88` (`puVar3[0x20..0x22]`): up vector (`obj+0x88` = `up.z`).
  - `obj+0x8c..0x94` (`puVar3[0x23..0x25]`): angular velocity `(wx, wy, wz)`.
  - `obj+0x11c` (`puVar3[0x47]`): parent handle (zeroes velocity & angular velocity when attached).
  - `obj+0x208` (`puVar3[0x82]`): control flags (bit `0` = primary/slide, bit `1` = handbrake).
  - `obj+0x278` (`puVar3[0x9e]`): desired throttle; `obj+0x27c` (`puVar3[0x9f]`): desired slide/strafe.
  - `obj+0x4cc` (`puVar3[0x133]`): vehicle state flags (bit `0` = blur, bit `3` = braking, bit `4` = flipping). *(Note: `obj+0x4cc..0x4dc` are subtype-specific union fields — on `bipd`, `+0x4cc` holds biped flags and `+0x4d0/+0x4d1` hold `landing_timer`/`landing_duration`, whereas on `vehi`, `+0x4d1` holds `flip_dir` and `+0x4d2` holds `flip_timer`.)*
  - `obj+0x4ce` (`int16`): settle/sleep countdown timer (reset to `0xf` = `15` ticks on sleep).
  - `obj+0x4d4` / `obj+0x4d8` / `obj+0x4dc` (`puVar3[0x135..0x137]`): smoothed throttle, slide, and steering angle.
- **`vehi+0x2f4` Type Dispatch Switch (`FUN_00522e40`):**
  - `0` (`human_tank` / Scorpion): `FUN_00524ab0` — differential tread drive (`left = throttle - steer`, `right = throttle + steer`), identity PMP quaternions, calls `FUN_004f1180`.
  - `1` (`human_jeep` / Warthog): `FUN_00524c20` — 2-PMP steering (`front = +steer/2`, `back = -steer/2` quaternion), calls `FUN_004f1180`.
  - `2` (`human_boat`): `FUN_00524d40`.
  - `3` (`human_plane`): `FUN_00525050`.
  - `4` (`alien_scout` / Ghost): `FUN_00525420`.
  - `5` (`alien_fighter` / Banshee): `FUN_00525e30`.
  - `6` (`turret`): `FUN_004f1180(vehicle, 0, contacts, NULL, NULL)`.
- **Vehicle-Environment Collision Damage (`FUN_00526e80`):**
  - Reads `matg+0x188` `falling_damage[0]` (`fd+0x48` = `globals\vehicle_hit_environment`, `[1885]` `0xe8d3075d`).
  - Computes `dv = |vel - prev_vel|` across the mass-point solver step.
  - Threshold: `dv > 0.02f` (`0x3ca3d70a`).
  - Scale: `clamp((dv - 0.02f) * 45.454544f, 0.0f, 1.0f)` (`45.454544f = 1 / 0.022f`, saturating at `dv = 0.042f`).
  - Applies `FUN_004db080(damage_data, vehicle_handle, 0xffff, -1, -1, 0)` if any mass point had contact flag `0x02`.
- **Falling Vehicle Terminal-Velocity Check (`FUN_00522e40`):**
  - When `vehi+0x2f0 & 0x40` is set and `veh.vel.z < -fd->max_falling_velocity` (`fd+0x8c` = `0.3430028f`, `0x3eaf9e10`), applies `fd+0x38` (`globals\distance`, `105.0f` damage) to every occupant in the child list via `FUN_004db080`.
- **Vehicle-vs-Biped Contact Recording (`FUN_0050eff0`):**
  - `FUN_00510ff0` stores the collided object handle (preferring object type `1` vehicles) into `param_1[0x26]`.
  - `FUN_0050eff0` caches that handle into `obj+0x4d4` (`puVar4[0x135]`) and starts a **60-tick (`0x3c`, `2.0 s`)** attribution timer at `obj+0x4d3` so kills immediately after a vehicle knockback are credited to the vehicle/driver.
- **`matg+0x188` `falling_damage` `jpt!` Tags (`maps/bloodgulch.map`, file offset `0x00c5aa2c`):**

| Field Offset | Index | Datum | Tag Name | `flags` (`+0x1c4`) | `lower_bound` (`+0x1d0`) | `upper_min/max` (`+0x1d4/0x1d8`) |
| --- | --- | --- | --- | --- | --- | --- |
| `fd+0x1c` | `1883` | `0xe8d1075b` | `globals\falling` | `0x00010000` | `10.0` (`0x41200000`) | `155.0` (`0x431b0000`) |
| `fd+0x38` | `1884` | `0xe8d2075c` | `globals\distance` | `0x00010000` | `105.0` (`0x42d20000`) | `105.0` (`0x42d20000`) |
| `fd+0x48` | `1885` | `0xe8d3075d` | `globals\vehicle_hit_environment` | `0x00000000` | `0.0` (`0x00000000`) | `0.0` (`0x00000000`) |
| `fd+0x58` | `1886` | `0xe8d4075e` | `globals\vehicle_killed_unit` | `0x00000000` | `0.0` (`0x00000000`) | `0.0` (`0x00000000`) |
| `fd+0x68` | `1887` | `0xe8d5075f` | `globals\vehicle_collision` | `0x00090000` | `1000.0` (`0x447a0000`) | `1000.0` (`0x447a0000`) |
| `fd+0x78` | `1888` | `0xe8d60760` | `globals\flaming_death` | `0x00070000` | `5000.0` (`0x459c4000`) | `5000.0` (`0x459c4000`) |

---

## 4. Network Synchronization (`0x05`, `0x09`, `0x1c`, `0x24`, `0x28`, `0x2a`)

From [HALO_CE_NETWORK_SPEC.md](../network/HALO_CE_NETWORK_SPEC.md) §5.1–§5.4 and `haloceded.exe` string anchors:

| ID | Header | Payload Fields | Role |
| --- | --- | --- | --- |
| `0x05` | `H_VEH` (`58`b: `seq`, `baseline_id`, `object_index`, `time`, `update_baseline`) | `[boolean (at_rest), locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2]` | Headered vehicle / physics update (unreliable `hf=1` incremental, upgraded to reliable `hf=0` full sync on baseline-dirty or rest transitions via `0x004deee0`) |
| `0x08` | *(empty)* | `[player_index, object_index (biped), integer_large, object_index (parent/vehicle), ...]` | Player → biped / vehicle / weapon bind (spawn & late-join only; never sent mid-life) |
| `0x09` | *(empty)* | `[object_index (biped, 9b), boolean (immediate_exit, 1b)]` (`10`b) | Unit vehicle **exit** (strictly exit — never sent on vehicle enter; `0` = animated `0x1b` exit, `1` = instant detach) |
| `0x0a` | *(empty)* | `[player_index, sub_param, target, action_type (8/9=enter, 11=flip), seat_param, secondary]` (`87`b) | Player action event (enter / flip) |
| `0x1c` | *(empty)* | `[definition_index, object_index, integer_medium, player_index, object_index (parent), object_index × 4 (weapons), integer_small, point3d, fixed_width_normal_8bit × 2, translational_velocity, angular_velocity]` | Vehicle / unit-with-weapons creation (`FUN_00575810`; note **`0x1e`** is projectile/grenade creation, not vehicle creation) |
| `0x24` | *(empty)* | `[local_player_update_sequence_number, update_id, object_index, locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2]` | Local player vehicle physics update |
| `0x28` | `H_RPOS` (`14`b) | `[object_index, locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2]` | Remote player vehicle position & physics |
| `0x2a` | `H_RP` (`15`b) | Same 7 action fields as `0x25` + `[object_index (vehicle), locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2]` | Vehicle-seated remote player update |

**Verified `haloceded.exe` Vehicle Sync Cadence Defaults (type `8` = `int32` ticks at `30 Hz`):**

| Cvar Name | String Anchor | Table Entry | Value Addr | Default (Ticks) | Rate (Hz / Period) | Reader Function |
| --- | --- | --- | --- | --- | --- | --- |
| `local_player_vehicle_update_rate` | `0x005623f0` | `0x0059aeb8` | `0x0059a40c` | `15` (`0x0000000f`) | `2.0 Hz` (`0.5 s`) | `0x004d4da0` (read @ `0x004d4eb1`) |
| `remote_player_vehicle_update_rate` | `0x0056232c` | `0x0059af08` | `0x0059a41c` | `15` (`0x0000000f`) | `2.0 Hz` (`0.5 s`) | `0x004d4600` (read @ `0x004d46ec`) |
| `remote_player_vehicle_baseline_update_rate` | `0x00562300` | `0x0059af18` | `0x0059a420` | `90` (`0x0000005a`) | `0.333 Hz` (`3.0 s`) | *(no direct code xref in `haloceded.exe`)* |
| `vehicle_incremental_rate` | `0x00561370` | `0x0059b7a8` | `0x0059a348` | `4` (`0x00000004`) | `7.5 Hz` (`0.133 s`) | `0x00524990` (read @ `0x005249b1`) |

**Verified `0x05` Unoccupied Vehicle Broadcast Scheduling & Delta Encoding (`[Verified: haloceded.exe:0x00524990, 0x00524430, 0x004d93e0]`):**
- **Cadence & Immediate-Wake Predicate (`0x00524990`):** Returns `1` (send `0x05`) if `obj+0x0c` (`last_update_tick`) `== -1`, OR `game_time_globals->elapsed_ticks >= last_update_tick + vehicle_incremental_rate` (`4` ticks = `7.5 Hz`), OR **`*(uint8*)(obj + 0x524) == 1`** (set by `jpt!` impulse `0x00523c10` and vehicle-vs-vehicle collision `0x004f2a00`, bypassing the 4-tick throttle for an immediate next-tick broadcast).
- **Packet Packing & Reliability (`0x004deee0`, `0x00524430` → `0x004d93e0`):**
  - **Reliable `hf = 0` Transition Upgrade (`0x004deee0`):** `0x004deee0` upgrades `0x05` from an unreliable delta (`hf = 1`, `update_baseline = 0`) to a **reliable full sync (`hf = 0`, `update_baseline = 1`)** whenever `(vehi+0x10 & 0x04000000) != 0` (`network_baseline_dirty`) or on the first tick `at_rest` (`+0x10 & 0x20`) transitions to `1` (`+0x09 == 0`, setting `+0x09 = 1`). Subsequent parked ticks pack `hf = 1` deltas that emit `0` bits against the matching baseline.
  - When `use_new_vehicle_update_scheme` (`0x0059a425`) is non-zero and the vehicle has an active driver (`0x0051ec10`), incremental `0x05` (`hf = 1`, `param_4 != 0`) returns `0` (driven vehicles sync via `0x24`/`0x28`/`0x2a`); full/baseline `0x05` (`hf = 0`, `param_4 == 0`) is not suppressed by this check.
  - Packs `at_rest = (uint8)((*(uint32*)(obj + 0x10) >> 5) & 1)` as the leading boolean, followed by `pos` (`+0x5c..0x64`), `vel` (`+0x68..0x70`), `ang_vel` (`+0x8c..0x94`), `forward` (`+0x74..0x7c`), and `up` (`+0x80..0x88`).
  - Delta-encodes against the baseline snapshot at `obj+0x528` via `0x004d93e0` on the **unreliable** incremental update stream (emitting `0` bits when unchanged at rest), clears `*(uint8*)(obj + 0x524) = 0`, and increments the 8-bit sequence counter `obj+0x527` (`0xff → 0`).

**Verified `0x24` Driven-Vehicle Tick Phase & Client Reconciliation (`[Verified: haloceded.exe:0x004b3bf0, 0x004c8570, 0x004c97d0, 0x0046b290, 0x004cacb0, 0x0046d360, 0x00458a80, 0x0046e690, 0x00515980, 0x004df6c0, 0x004e2680, 0x00470ee0, 0x00470d80, 0x004d4290, 0x004d4da0; haloce.exe:0x004ca9c0, 0x004e1400, 0x004ea460, 0x0045c0f0, 0x00477130, 0x004e8da0, 0x004ea870, 0x004ea900, 0x005743c0, 0x004f8bd0]`):**
1. **Server Per-Tick Execution Order (`haloceded.exe`):**
   - **Pre-Tick `0x0d` Drain (`0x004b3bf0` → `0x004c8570` → `0x004c97d0`, then `0x0046b290` → `0x004cacb0` → `0x0046d360`):** Network pump queues incoming client `0x0d` actions (`update_id = U`, `ticks`) into `player+0x28` (`120`-slot ring buffer). Before `0x00458a80`, `0x0046d360` pops 1 tick via `0x00474680` into the `0x5fb704` server update ring buffer, marking `completed = 1` on the final tick of `update_id = U`.
   - **Action Unpack onto Driver Biped (`0x00458a80` → `0x0046e690` → `0x0046e360` + `0x00515980`):** Writes `throttle` (`+0x278..0x280`), `control_flags` (`+0x208`), and `desired_facing` (`+0x224..0x22c`) onto the driver biped (`player+0x34`), and sets `biped+0x4bc = U`, `biped+0x4b8 = 1` (or repeats `player+0xf4` if no new `0x0d` was queued; sets `biped+0x4b8 = 0` only on intermediate ticks of a multi-tick `0x0d`).
   - **Object & Vehicle Physics Step (`0x00458a80` → `0x004df6c0` → `0x004e2680` → `0x004de8a0`):** Steps `unit_update` (`0x00514540`, copying `driver+0x208/+0x224/+0x278` onto `vehicle` and ramping `veh+0x338` `hover_power`) followed immediately by `vehicle_update` (`0x00522e40`), integrating the vehicle to the **post-step state of `update_id = U`** and rebuilding `veh+0x1f2` node matrices (`0x004e2aa0`).
   - **Action Queue Catch-Up (`0x00458a80` → `0x00470ee0`, when `param_1 == 0`):** If `player+0x28` exceeds high-water marks (`DAT_00599734` / `DAT_00599738`), drains extra queued `0x0d` ticks through `0x00515980` + `0x004e2680(vehicle)` (when `0x004717b0` && `use_new_vehicle_update_scheme`).
   - **Post-Step Capture (`0x00458a80` → `0x00470d80`):** When `biped+0x4b8 == 1`, clears `biped+0x4b8 = 0`, writes **`player+0xf4 = biped+0x4bc` (`U`)**, dereferences `parent = biped+0x11c` (`vehicle`), and writes **`player+0xf8..0x100 = vehicle+0x5c..0x64` (`pos`)**.
   - **`0x24` Emission (`0x00458a80` → `0x004d4290` → `0x004d4da0`):** Every `local_player_vehicle_update_rate` (`15` ticks = `2.0 Hz`, `player+0xf0`), when `0x004717b0` (`seat.flags & 0x04` via `0x0051eca0`) and `0x0059a425 != 0`, sends `0x24` with `seq = player+0xe8` (5-bit mod-32), **`update_id = player+0xf4` (`U`)**, `object_index`, **`pos = player+0xf8..0x100`**, and live **`vel` (`veh+0x68..0x70`), `ang_vel` (`veh+0x8c..0x94`), `forward` (`veh+0x74..0x7c`), `up` (`veh+0x80..0x88`)**.
   - **Post-Step Invariant:** **`0x24` (and `0x23`) strictly carries the POST-STEP state of tick `update_id` (`U`), NEVER `update_id - 1` (pre-step)!** Sending pre-step `pos` for `update_id = U`, or pairing `prevVehPos` (`U - 1`) with live `vel/ang_vel/forward/up` (`U`), introduces a full 1-tick (`0.275` wu = `0.84` m on Warthog) 2 Hz rubber-band snap every `15` ticks.
2. **Client Prediction Snapshot Timing & `haloce.exe:0x004ea900` Restore vs. Overwrite:**
   - **Pre-Step Client Snapshot (`haloce.exe:0x004ca9c0` → `0x004e1400` → `0x004ea460`):** Before simulating client tick `U`, `0x004ea460` allocates `0x418`-byte node `node(U)` storing the **pre-step** state of `U` and sends `0x0d` (`update_id = U`). Thus **`node(U + 1)` stores `pre_step(U + 1) == post_step(U)`**.
   - **Lookup in `0x004ea900` → `0x004ea870(history, U, 1)`:** Frees all prediction nodes up to **and including `U`**, and returns **`piVar5 = starting_update = node(U)->next = node(U + 1)`** (`post_step(U)`). Aborts if `biped+0x11c == -1`, `!is_driver_seat(biped+0x2f0)` (`0x00570410`), `param_6 == 0` (`0x23` is ignored while driving), `(uint8)piVar5[10] != 1`, `biped+0x2a3` is `0x1a`/`0x1b`, or `*(uint8*)(veh + 0x524) != 0` (clears `+0x524 = 0` and skips once).
   - **Vehicle Fields RESTORED from Client Prediction Node `node(U + 1)` (NOT transmitted in `0x24`):**
     - `veh+0x338` (`hover_power_driver` = `piVar5[0xc5]`) and `veh+0x33c` (`hover_power_gunner` = `piVar5[0xc6]`).
     - **`veh+0x4cc..0x5bf` (`0x3d` dwords = `244` bytes, `piVar5[200..260]`):** includes `veh+0x4cc` (`vehicle_flags`), `veh+0x4ce` (`sleep_timer`), `veh+0x4d0..0x4d3` (airborne/flip/ground counters), **`veh+0x4d4` (`smoothed_throttle`), `veh+0x4d8` (`smoothed_slide`), `veh+0x4dc` (`smoothed_steering`)**, `veh+0x4e0` (`wheel_spin`), **`veh+0x4ec` (`ghost_hover_frac`), `veh+0x4f0` (`banshee_turn_frac`)**, `veh+0x4f4..0x503` (suspension), and `veh+0x508..0x520` (v-v accumulators & sweep mask). *(Any server divergence in control smoothing or `hover_power` therefore persists across `0x24` reconciliations and causes immediate 2 Hz divergence during replay.)*
   - **Vehicle Fields OVERWRITTEN from `0x24` (`0x004e8da0` → `0x004ea900`):**
     - Orthonormalizes decoded `forward` and `up` in `0x004e8da0` (`left = up × forward`, `up = forward × left`, `normalize(forward)`, `normalize(up)`).
     - Calls `0x005743c0(veh_handle)` (`EAX = &pkt.pos`): offsets seated children `child+0x34c..0x354 += (pkt.pos - veh.pos)`, then calls `0x004f8bd0` to overwrite **`veh+0x5c..0x64` (`pos`)** and update cluster/node matrices (`0x004fbc20`).
     - Overwrites **`veh+0x68..0x70` (`vel`)**, **`veh+0x8c..0x94` (`ang_vel`)**, **`veh+0x74..0x7c` (`forward`)**, and **`veh+0x80..0x88` (`up`)**.
   - **Replay (`0x004ea900`):** Replays `piVar10 = node(U + 1) .. tail` by unpacking each node's action onto the driver biped (`0x00476900` + `0x00566eb0`) and calling `0x004fb800(veh_handle)` (`DAT_006b76b0 = 1`) for `piVar10->ticks` iterations.

**Other Vehicle Sync Anchors:**
- `0x005622b8`: `use_new_vehicle_update_scheme`
- `0x00565fac`: `message_server_vehicle_update_packet`
- `0x00568c38`: `Received vehicle_update update [%d], on [%d] (%d). [%d] actions, [%d] vehicle updates`
- `0x00568f0c`: `Received %s total vehicle update [%d].`
- `0x00568f78`: `[%d]: Threw away local player vehicle ack [%d] (%d), previous ack [%d] (%d).`
- `0x00568fc8`: `[%d]: Received vehicle ack for update [%d].`
