# Halo CE Physics, Movement & Collision Specification

**Status:** Clean-Room Reference Specification  
**Target:** Halo: Combat Evolved PC Retail / Dedicated Server (`haloce.exe` / `haloceded.exe`, build 1.0.10 / `bloodgulch.map`)  
**Scope:** 30 Hz biped simulation tick order, `0x23` reconciliation loop, runtime globals and struct offsets, `matg`/`cyborg_mp` tag constants, per-tick movement/slope/jump/crouch rules, `sbsp` + `scnr`/`scen`/`coll` collision geometry, vehicle 30 Hz physics and splatters, projectile/grenade ballistics, damage knockback impulses, and deferred engine features.

> **Companion Specs (3-Pillar Architecture):**  
> - [HALO_CE_NETWORK_SPEC.md](../network/HALO_CE_NETWORK_SPEC.md) — GT2 transport, bitstream codecs (`0x0d`, `0x15`, `0x23`, `0x26`, `0x29`), and wire framing.  
> - [HALO_CE_GAMEPLAY_SPEC.md](../gameplay/HALO_CE_GAMEPLAY_SPEC.md) — Vitality, shields & damage, weapons/melee/grenades, pickups/powerups, spawning/despawn/respawn, gametypes, and match lifecycle.

---

## 1. Simulation Tick & Function Call Graph (`haloce.exe`)

### 1.1 30 Hz Tick Execution Order

Fixed simulation timestep: `30 Hz` (`~33.3 ms`; `TICK_DT = 1/30`).

```mermaid
flowchart TD
    subgraph Input["Input & Control Packing"]
        A["FUN_0045c0f0<br/>(tick / simulation step)"] --> B["FUN_00477130<br/>(local player update)"]
        B --> C["FUN_00566eb0<br/>(control packing -> 0x0d)"]
    end
    subgraph Gate["Network Movement Gate"]
        G["0x26 handler FUN_004dd160<br/>-> FUN_00476070 (advances DAT_00692ea0)"] -.-> D
    end
    subgraph Sim["Object / Biped Physics Update"]
        D["Object update<br/>(FUN_00476c30 gated by FUN_00475c90)"] --> E["FUN_00565a70 / FUN_0055c560<br/>(biped update wrapper)"]
        E --> F["FUN_00560490<br/>(throttle, crouch ramp, accel)"]
        F --> H["FUN_00562490<br/>(slope projection, gravity, integration)"]
        H --> I["FUN_0050a8c0<br/>(BSP contact collection)"]
        I --> J["FUN_0050a0c0<br/>(3D contact-plane slide)"]
        H --> K["FUN_00562150<br/>(jump timer & eligibility)"]
        K --> L["FUN_005621b0<br/>(jump takeoff impulse)"]
    end
```

- **Input Packing:** `FUN_0045c0f0` → `FUN_00477130` → `FUN_00566eb0` packs local player input into the action ring buffer and wire message `0x0d`.
- **Client Movement Gate:** Normal-tick local player movement (`FUN_00476c30` → `FUN_00566eb0`) is gated behind `FUN_00475c90`, which returns `0` while `DAT_00692ea0` remains `-1`. Only the `0x26` handler (`FUN_004dd160`) calls `FUN_00476070` to insert the update and advance `DAT_00692ea0` to `update_id` (see [17_server_updates_26_and_23.md](../network/17_server_updates_26_and_23.md)).
- **Biped Physics Pipeline:** Object update dispatches `FUN_00565a70` / `FUN_0055c560` → `FUN_00560490` (throttle unpacking, crouch ramp, desired speed/accel) → `FUN_00562490` (slope projection, velocity ramp, position integration, gravity, floor/wall/ceiling collision via `FUN_0050a8c0` + `FUN_0050a0c0`) → `FUN_00562150` (jump cooldown timer and held-jump check) → `FUN_005621b0` (jump takeoff velocity assignment).
- **Critical Ordering:** Gravity (`vz -= _DAT_005ad5bc`), 3D swept pill collision resolution (`FUN_004f08f0` + `FUN_004f00f0`), `local_614` subtraction, floor clamping, and uncrouch headroom checking (`outputFlags & 4`) in `FUN_00510ff0` / `FUN_00562490` run **before** `FUN_00510cb0` / `FUN_00562150` → `FUN_00510d10` / `FUN_005621b0`.

### 1.1.1 Verified `haloce.exe` ↔ `haloceded.exe` Function Mapping

| `haloce.exe` | `haloceded.exe` | Role |
| --- | --- | --- |
| `FUN_00560490` | `FUN_0050eff0` | Biped physics update: throttle/desired speed/accel using start-of-tick `crouchScale`, crouch ramp (`bipd+0x4cc`), airborne `local_614` crouch-shift offset, calls `FUN_00510ff0`, skips `FUN_00510cb0` when `outputFlags & 4` is set. |
| `FUN_00562490` | `FUN_00510ff0` | Slope tangent projection, velocity ramp, airborne gravity **before** sweep (`-_DAT_005ad5bc`), folds `local_614` into `sweepDisp.z`, calls `FUN_004f08f0`, subtracts `local_614` back out of `outVel.z`, floor/ground selection, and standing-height uncrouch headroom check (`outputFlags |= 4`). |
| `FUN_0050a8c0` | `FUN_004f08f0` | Swept 3D pill collision entry and contact-plane collection. Confirmed 1:1 parity with `haloce.exe` `FUN_0050a8c0` (no client-side scenery padding). |
| `FUN_0050a0c0` | `FUN_004f00f0` | Iterative 3D contact-plane slide solver: 1-plane slide `v - (v·n)n`, 2-plane crease projection along `cross(n0, n1)`, and 3-plane complete stop `(0, 0, 0)` only when no 1-plane slide or 2-plane crease satisfies all active halfspaces (concave corner). |
| `FUN_0055d7a0` | `FUN_0050c300` | Biped capsule bounds / lower- and upper-sphere construction (`r = 0.2`, lower sphere `z + 0.2`, upper sphere `z + 0.5` standing / `z + 0.3` crouched). See [01_haloce_collision_and_scenery_mapping.md](01_haloce_collision_and_scenery_mapping.md). |
| `FUN_0050a8c0` → `FUN_00509d50` → `FUN_00509ad0` → `FUN_00508720` + `FUN_00508b10` → `FUN_005076a0` | `FUN_004f08f0` → `FUN_004efd80` → `FUN_004efb00` → `FUN_004ee750` + `FUN_004eeb40` → `FUN_004ed6d0` | Verified scenery collision dispatch chain (exact 1:1 parity): object types `1, 6, 7, 8`; `0x34`-stride `real_matrix4x3` node transforms inverted via `FUN_004ceba0` / `FUN_004b7b20` and query sphere transformed via `FUN_004cf1e0` / `FUN_004b8160`; 3-pass contact test in `FUN_005076a0` / `FUN_004ed6d0` (vertices `FUN_00507370` / `FUN_004ed3a0`, edges `FUN_005073f0` / `FUN_004ed420`, surfaces `FUN_00507560` / `FUN_004ed590`). See [01_haloce_collision_and_scenery_mapping.md](01_haloce_collision_and_scenery_mapping.md). |
| `FUN_00562150` | `FUN_00510cb0` | Grounded jump cooldown timer (`obj+0x504`, capped at `0x7f`) and held-jump check (`> 5`). |
| `FUN_005621b0` | `FUN_00510d10` | Jump takeoff impulse along the object's `up` vector (`obj+0x80..88`, `(0, 0, 1)` for a biped — **not** the ground surface normal): if `dot(v, up) < jumpVel`, adds `(jumpVel - dot(v, up)) * up`. |

### 1.2 `0x23` & `0x24` Reconciliation Loop

`haloceded.exe` emits local player position message **`0x23`** (on foot, `0x004d4c90`) or **`0x24`** (driving a vehicle when `seat.flags & 0x04` and `use_new_vehicle_update_scheme != 0`, `0x004d4da0`) once every **15 ticks** (`500 ms` = `2 Hz`, verified 38/38 in `captures/halo_move.pcap`).

- **Post-Step `update_id` Alignment (`[Verified: haloceded.exe:0x00458a80, 0x0046e690, 0x00515980, 0x004df6c0, 0x00470d80, 0x004d4c90, 0x004d4da0; haloce.exe:0x004ca9c0, 0x004e1400, 0x004ea460, 0x004ea870, 0x004ea900]`):**
  - On `haloce.exe`, `0x004e1400` → `0x004ea460` records prediction node `node(U)` **before** stepping client tick `U` (`0x0d` with `update_id = U`), so **`node(U + 1)` holds `pre_step(U + 1) == post_step(U)`**.
  - On `haloceded.exe`, `0x0046e690` → `0x00515980` unpacks `0x0d` (`update_id = U`) and sets `biped+0x4bc = U, biped+0x4b8 = 1`, `0x004df6c0` steps physics for tick `U`, `0x00470d80` captures `player+0xf4 = U` and `player+0xf8..0x100 = (biped+0x11c != -1 ? veh : biped)->pos`, and `0x004d4c90`/`0x004d4da0` transmits **`update_id = U` paired with the POST-STEP state of tick `U`** (for `0x24`, `pos = player+0xf8..0x100` plus live post-step `veh` `vel`, `ang_vel`, `forward`, `up`). *(Relative to a client currently sending tick `N` with 1 tick in flight, the server's latest completed `update_id` is `U = N - 1`, carrying the **post-step** state of `U` — never the pre-step state of `U`.)*

1. **`FUN_004e8ca0` (`0x23`) / `FUN_004e8da0` (`0x24`):** Receives the ack and validates `local_player_update_sequence_number` via `FUN_004ea2c0` (5-bit mod-32 half-range sliding window; `delta` in `1..15` accepted, duplicates/out-of-window discarded). `FUN_004e8da0` also orthonormalizes `0x24`'s two 8-bit normals (`left = up × forward`, `up = forward × left`, `normalize`).
2. **`FUN_004ea260` (`0x23`) / `FUN_004e8da0` (`0x24`):** Dispatches accepted authoritative snapshot to `FUN_004ea900` (no position-error threshold — every accepted `0x23`/`0x24` reconciles).
3. **`FUN_004ea900` + `FUN_004ea870`:** `FUN_004ea870(history, U, 1)` frees nodes up to **and including `U`** and returns **`starting_update = node(U + 1)`** (`post_step(U)`).
   - **On foot (`local_80 == 0`):** Restores biped state from `node(U + 1)`, **overwrites `biped.pos` (`+0x5c..0x64`) only** from `0x23`, and replays `node(U + 1) .. tail` through `FUN_00565a70` + `FUN_0055c560`.
   - **Driving (`local_80 != 0`, requires `param_6 != 0` `0x24`, driver seat `0x00570410`, `node(U+1)` driving flag, not `0x1a`/`0x1b`, and `veh+0x524 == 0`):** Restores predicted `veh+0x338/+0x33c` (`hover_power`) and `veh+0x4cc..0x5bf` (`smoothed_throttle` `+0x4d4`, `smoothed_slide` `+0x4d8`, `smoothed_steer` `+0x4dc`, `ghost_hover_frac` `+0x4ec`, etc.) from `node(U + 1)`, **overwrites `veh` `pos` (via `0x005743c0`→`0x004f8bd0`), `vel`, `ang_vel`, `forward`, and `up`** from `0x24`, and replays `node(U + 1) .. tail` through `FUN_004fb800(veh_handle)` (see [11_vehicles_physics_and_sync.md](11_vehicles_physics_and_sync.md) §4).

---

## 2. Key Globals & Runtime Struct Offsets (`haloce.exe`)

### 2.1 Global Variables

| Address | Symbol / Role | Notes |
| --- | --- | --- |
| `DAT_006b47b0` | Network mode | Distinguishes client/host/local simulation paths. |
| `DAT_0068cd70` | `game_time_globals` | Active tick state / timing globals. |
| `DAT_00637be4` (`haloceded.exe`: `_DAT_005ad5bc`) | Gravity (`float`) | `0x3b69a5c8` = `0.0035651792f` wu/tick² (subtracted from `vz` each airborne tick **before** collision sweep). |
| `DAT_00692ea0` | Movement gate tick index | Starts at `-1`; advanced to `update_id` only by `0x26` handler `FUN_004dd160` → `FUN_00476070`. |
| `DAT_00815918` | `players_globals` | Offset `+0x11` is input inhibit flag. |
| `DAT_00815920` (`haloceded.exe`: `DAT_006e1460`) | `players` table | Datum array of runtime player structs (stride `0x200`). |
| `DAT_007fb710` (`haloceded.exe`: `DAT_006c69d0`) | `object_table` | Datum array of runtime object/unit/biped structs. See [07_tag_hex_and_runtime_globals_reference.md](07_tag_hex_and_runtime_globals_reference.md). |

#### Verified `haloceded.exe` Floating-Point Constants

| Address | Raw Hex (IEEE-754 f32) | Value | Role |
| --- | --- | --- | --- |
| `_DAT_005ad5bc` | `0x3b69a5c8` | `0.0035651792f` | Gravity per tick² subtracted from `vz` before sweep (`FUN_00510ff0`). |
| `DAT_0056b088` | `0x3c000000` | `1/128` (`0.0078125f`) | Ground-contact downward bias along ground normal (`FUN_00510ff0`). |
| `DAT_0056b1a0` | `0x40000000` | `2.0f` | Scalar constant in `haloceded.exe` `.rdata`. |
| literal in `FUN_0050eff0` | `0x3d088889` | `1/30` (`0.033333335f`) | Fixed 30 Hz simulation timestep multiplier (`TICK_DT`). |

### 2.2 Player Struct Offsets (`DAT_00815920` entries)

| Offset | Type | Field / Role | Notes |
| --- | --- | --- | --- |
| `+0x02` | `int16` | `local_player_index` | Local player slot index. |
| `+0x34` | `uint32` | `unit_handle` | Datum handle to controlled biped/unit object. |
| `+0x6c` | `float` | Speed multiplier (`psVar5 + 0x36`) | Initialized to `0x3f800000` (`1.0f`) in `FUN_00476340`, `FUN_00476500`, `FUN_0045cdd0`. Written by `0x15` `field[16]` in `FUN_00469840` (sending `0.0f` zeroes horizontal velocity in `FUN_00560490`). Also written by `FUN_0046f010` (`1.0`/`1.25`/`0.75`), `FUN_00470ec0` (`1.0`/`1.1`/`1.2`), `FUN_00472000` (clamped `0.9..1.5`). |
| `+0x70` | `int16` | `last_teleport_flag` | Anti-loop teleporter flag index (cleared once player moves `> 1.0` wu from exit). |
| `+0x88` | `uint32` | `0x15` `field[14]` | `0xffffffff` = NONE (verified in `captures/halo_normal_join.pcap` frame 10). |
| `+0x8c` | `bool` | `0x15` `field[15]` | Copied from `0x15` stats struct `+0x20` by `FUN_00469840`. |
| `+0x120` | struct[] | Action ring buffer | Queued client input history used during `0x23` replay. |

### 2.3 Unit / Biped Runtime Struct Offsets (`DAT_007fb710` entries)

> **Note:** Runtime struct offsets below are distinct from `bipd` tag-definition offsets in [§3.2](#32-characterscyborg_mpcyborg_mp-bipd-tag-index-147). For example, runtime `obj+0x4cc` holds biped flags, whereas tag `bipd+0x4cc` holds the crouch transition rate (`1/6`).

| Offset | Type | Field / Role | Notes |
| --- | --- | --- | --- |
| `+0x10` | `uint32` | Object flags | Base object state flags. |
| `+0x5c..0x64` | `float[3]` | Position (`x, y, z`) | World position; overwritten directly by `0x23` reconciliation (`FUN_004ea900`). |
| `+0x68..0x70` | `float[3]` | Velocity (`vx, vy, vz`) | Translational velocity in world units/tick (`puVar1[0x1a..0x1c]`). |
| `+0x80..0x88` | `float[3]` | `up` vector | Object world-space up axis (`puVar1[0x20..0x22]`, `(0, 0, 1)` for a biped; used by `FUN_00510d10` for jump takeoff impulse — **not** the ground surface normal). |
| `+0x106` | `uint8/16` | Dead / disabled | Controls whether unit accepts simulation/movement updates. |
| `+0x1f2` | `offset` | Node matrix array | Object `real_matrix4x3` node matrix array offset (stride `0x34`). |
| `+0x204` | `uint32` | Unit flags | Includes unit bit `0x40`. |
| `+0x218` | `uint32` | Player handle | Back-reference datum handle to owning player slot. |
| `+0x278..0x284` | `float[3]` | Throttle | Unpacked movement throttle vector. |
| `+0x4cc` | `uint32` | Biped flags | Bit `0` (`0x01`) = airborne, bit `1` (`0x02`) = slipping, bit `2` (`0x04`), bit `3` (`0x08`), bit `4` (`0x10`) = copied from `bipd+0x2f4 & 0x20`. |
| `+0x4d0` | `int8` | `landing_timer` | Ticks elapsed since landing; reset to `0` in `FUN_00510ac0`, incremented in `FUN_00510bb0`. |
| `+0x4d1` | `int8` | `landing_duration` | Recovery duration in ticks (`FUN_00510ac0`); ends recovery when `+0x4d0 >= +0x4d1`. |
| `+0x504` | `int8/uint8` | `jumpTimer` | Grounded ticks since last jump takeoff (capped at `0x7f` = `127`). Incremented only while grounded in `FUN_00562150`; reset to `0` in `FUN_005621b0`. |
| `+0x508` | `int16` | `landing_type` (`puVar4[0x142]`) | `-1` = none, `0` = soft landing, `1` = hard landing (sets `param_1[0x12] = 1.0f` in `FUN_0050eff0`, zeroing desired horizontal speed). |
| `+0x50c` | `float` | `crouchScale` (`puVar4[0x143]`) | `0.0` = standing, `1.0` = fully crouched; stepped linearly by `bipd+0x4cc` (`1/6`) per tick. |
| `+0x514..0x520` | `float[3]` | Ground surface normal | Active walkable ground contact normal — distinct from `+0x80..0x88` `up`. |

---

## 3. Verified Tag Constants (`bloodgulch.map`)

### 3.1 `matg` (`globals\globals`, `player_information` reflexive `+0x170` → `+0x174`)

Consumed by `haloce.exe` `FUN_00560490` (`haloceded.exe` `FUN_0050eff0`). Raw IEEE-754 hex and file offsets verified in [07_tag_hex_and_runtime_globals_reference.md](07_tag_hex_and_runtime_globals_reference.md):

| Reflexive Field | Raw Hex (`bloodgulch.map`) | Name | Value | Per-Tick Equivalent (`÷ 30`) |
| --- | --- | --- | --- | --- |
| `puVar16[0x0d]` | `0x40100000` | Run forward speed | `2.25` wu/s | `0.075` wu/tick |
| `puVar16[0x0e]` | `0x40000000` | Run backward speed | `2.0` wu/s | `0.06666667` wu/tick (`2.0 / 30`) |
| `puVar16[0x0f]` | `0x40000000` | Run sideways (strafe) speed | `2.0` wu/s | `0.06666667` wu/tick (`2.0 / 30`) |
| `puVar16[0x10]` | `0x3ea3d70a` | Run acceleration | `0.32` wu/s²-param | `0.01066667` wu/tick (`0.32 / 30`) |
| `puVar16[0x11]` | `0x3f666666` | Sneak (crouch) forward speed | `0.9` wu/s | `0.03` wu/tick (`0.4×` run forward) |
| `puVar16[0x12]` | `0x3f266666` | Sneak (crouch) backward speed | `0.65` wu/s | `0.02166667` wu/tick (`0.65 / 30`) |
| `puVar16[0x13]` | `0x3f19999a` | Sneak (crouch) sideways speed | `0.6` wu/s | `0.02` wu/tick (`0.6 / 30`) |
| `puVar16[0x14]` | `0x3e23d70a` | Sneak (crouch) acceleration | `0.16` wu/s²-param | `0.00533333` wu/tick (`0.16 / 30`) |
| `puVar16[0x15]` | `0x3d0f5c29` | Airborne acceleration | `0.035` wu/s²-param | `0.00116667` wu/tick (`0.035 / 30`) |

### 3.2 `characters\cyborg_mp\cyborg_mp` (`bipd`, tag index `147`)

| Tag Offset | Raw Hex (IEEE-754 f32) | Value | Meaning / Constant |
| --- | --- | --- | --- |
| `bipd+0x364` | `0x3fa00000` | `1.25` | Downhill max speed multiplier (`SLOPE_DOWN_SCALE`) |
| `bipd+0x370` | `0x3f266666` | `0.65` | Uphill min speed multiplier (`SLOPE_UP_SCALE`) |
| `bipd+0x3b4` | `0x3d8f5c29` | `0.07` | Jump upward velocity per tick (`JUMP_VELOCITY_PER_TICK`) |
| `bipd+0x3d4` | `0x3f19999a` | `0.6` | Soft landing max duration (seconds; `18.0` ticks at 30 Hz, `FUN_00510ac0`) |
| `bipd+0x3d8` | `0x3f800000` | `1.0` | Hard landing max duration (seconds; `30.0` ticks at 30 Hz, `FUN_00510ac0`) |
| `bipd+0x3dc` | `0x3fc00000` | `1.5` | `soft_landing_velocity` (wu/s; `0.05` wu/tick) |
| `bipd+0x3e0` | `0x40a00000` | `5.0` | `hard_landing_velocity` (wu/s; `0.16666667` wu/tick) |
| `bipd+0x3e4` | `0x41000000` | `8.0` | `maximum_fall_velocity` (wu/s; `0.26666667` wu/tick) |
| `bipd+0x400` | `0x3f1eb852` | `0.62` | `standing_camera_height` (wu) |
| `bipd+0x404` | `0x3eb33333` | `0.35` | `crouching_camera_height` (wu) |
| `bipd+0x408` | `0x3e4ccccd` | `0.2` | `crouch_transition_time` (seconds; `6` ticks at 30 Hz) |
| `bipd+0x424` | `0x3f333333` | `0.7` | Standing collision height (`STANDING_HEIGHT`) |
| `bipd+0x428` | `0x3f000000` | `0.5` | Crouched collision height (`CROUCH_HEIGHT`) |
| `bipd+0x42c` | `0x3e4ccccd` | `0.2` | Collision cylinder/pill radius (`DEFAULT_BIPED_RADIUS`) |
| `bipd+0x4cc` | `0x3e2aaaab` | `1/6` (`0.16666667f`) | Crouch transition step per tick (`CROUCH_TRANSITION_PER_TICK`, 6 ticks full) |
| `bipd+0x4d0` | `0x3f3504f3` | `0.70710677` (`cos 45°`) | Max walkable floor normal Z (`MAX_WALKABLE_NORMAL_Z`) |
| `bipd+0x4d4` | `0xbeaf1d43` | `-0.34202012` (`-sin 20°`) | Downhill slope scaling start (`SLOPE_DOWN_START`) |
| `bipd+0x4d8` | `0xbf3504f3` | `-0.70710677` (`-sin 45°`) | Downhill slope scaling max (`SLOPE_DOWN_MAX`) |
| `bipd+0x4dc` | `0x3eaf1d43` | `+0.34202012` (`+sin 20°`) | Uphill slope scaling start (`SLOPE_UP_START`) |
| `bipd+0x4e0` | `0x3f3504f3` | `+0.70710677` (`+sin 45°`) | Uphill slope scaling max (`SLOPE_UP_MAX`) |

### 3.3 Additional Physics & Server Parameters

| Constant | Value | Source / Notes |
| --- | --- | --- |
| `GRAVITY_PER_TICK_SQ` | `0.0035651792f` | `haloceded.exe` `_DAT_005ad5bc` / `haloce.exe` `DAT_00637be4` (`0x3b69a5c8`) |
| `TICK_DT` | `1/30` (`0.033333335f`) | Fixed 30 Hz timestep factor used in `FUN_0050eff0` |
| `JUMP_COOLDOWN_TICKS` | `5` | `FUN_00562150` requires `jumpTimer > 5` (6-tick grounded cooldown) |
| `DEFAULT_STEP_UP_HEIGHT` | `0.25` | Legacy riser reference (not used by the swept collision path) |
| `DEFAULT_MAX_STEP_UP` | `0.65` | Legacy step-up reference (not used by the swept collision path) |
| `DEFAULT_GROUND_EPSILON` | `0.03` | Legacy ground tolerance reference (not used by the swept collision path) |
| `LOCAL_POS_UPDATE_INTERVAL_TICKS` | `15` | `500 ms` (`2 Hz`) `0x23` emission cadence (`captures/halo_move.pcap`) |

---

## 4. Per-Tick Biped Physics Rules & Order of Operations

Verified against `haloceded.exe` (`FUN_0050eff0` → `FUN_00510ff0` → `FUN_004f08f0`/`FUN_004f00f0` → `FUN_00510cb0`/`FUN_00510d10`) and `captures/halo_move.pcap`. All per-tick constants, `TICK_DT = 1/30` (`0x3d088889`), `vx/vy/vz`, `position`, and `crouchScale` updates use IEEE-754 single-precision (`float32`).

1. **Start-of-Tick Snapshot (`FUN_0050eff0`):**
   - Store `prevPosition = position` (tick `N - 1`) and `onGroundBefore = !airborne`.
   - Snapshot `startCrouchScale = crouchScale` (`float32`) and compute the sweep `pillHeight = STANDING_HEIGHT + (CROUCH_HEIGHT - STANDING_HEIGHT) * startCrouchScale` **before** ramping `crouchScale`.
2. **Digital Throttle Unpacking (`FUN_004d7b60` / `FUN_0055c560`):**
   - 4-bit wire mask: bit 3 (`0x8`) forward, bit 2 (`0x4`) back, bit 1 (`0x2`) left, bit 0 (`0x1`) right.
   - `fwd = (+forward) - (-back)`, `strafe = (+left) - (-right)`.
   - Normalize `(fwd, strafe)` onto the unit circle if `fwd² + strafe² >= THROTTLE_DEADZONE_SQ` (`0.010000001f`, i.e., `|t| >= 0.1`, matching `haloce.exe:0x0055c560`); otherwise zero both. Diagonal inputs therefore have component magnitude `1/√2 ≈ 0.7071`.
3. **Desired Velocity, `speedMultiplier`, Yaw Basis & Hard-Landing Lock (`FUN_0050eff0` + `FUN_00510ff0`):**
   - Using **start-of-tick** `c = startCrouchScale` (`invC = 1 - c`), `player+0x6c` `speedMultiplier` (default `1.0f`), and `TICK_DT = 1/30` (`0.033333335f`):
     - `fwdMax = (fwd > 0) ? (0.9 * c + 2.25 * invC) : (0.65 * c + 2.0 * invC)`
     - `strafeMax = 0.6 * c + 2.0 * invC`
     - `localFwd = fwd * fwdMax * speedMultiplier * TICK_DT`, `localStrafe = strafe * strafeMax * speedMultiplier * TICK_DT`.
   - World-space horizontal basis: forward along `(cos yaw, sin yaw)`, left strafe along `(-sin yaw, cos yaw)`.
   - `horizVx = cosY * localFwd - sinY * localStrafe`, `horizVy = sinY * localFwd + cosY * localStrafe`.
   - **Hard-landing movement lock (`FUN_0050eff0`):** When `landingType == 1` (`obj+0x508`, active during hard-landing recovery), zero desired horizontal velocity (`desiredVx = desiredVy = 0`, `desiredLocalFwd = desiredLocalStrafe = 0`) so grounded acceleration decelerates the biped toward `0` while crouch ramping continues normally.
   - Because forward (`2.25`) and strafe (`2.0`) scale independently after unit-circle normalization, diagonal `W+A` speed is strictly less than cardinal forward speed `0.075` wu/tick.
4. **Acceleration Ramp & Pre-Sweep Gravity (`FUN_00510ff0`):**
   - `maxAccel = onGroundBefore ? ((0.16 * TICK_DT) * c + (0.32 * TICK_DT) * invC) : (0.035 * TICK_DT)`.
   - **Grounded (`onGroundBefore && groundNz > 0.0001`):**
     - Project desired direction onto the ground tangent plane: `dirZ = -(dirX * groundNx + dirY * groundNy) / groundNz`, then normalize `(dirX, dirY, dirZ)` in 3D.
     - Compute asymmetric slope speed multiplier `computeSlopeSpeedScale(dirZ)`:
       - `dirZ <= -sin 45°` → `1.25`
       - `-sin 45° < dirZ < -sin 20°` → linear interpolation from `1.0` to `1.25`
       - `-sin 20° <= dirZ <= +sin 20°` → `1.0`
       - `+sin 20° < dirZ < +sin 45°` → linear interpolation from `1.0` to `0.65`
       - `dirZ >= +sin 45°` → `0.65`
     - `targetV = dir * (hypot(localFwd, localStrafe) * slopeScale)`.
     - Clamp 3D velocity delta `targetV - v` to magnitude `maxAccel`.
   - **Airborne:** Clamp 2D horizontal velocity delta `(horizVx - vx, horizVy - vy)` to `AIR_ACCEL_PER_TICK` (`0.035 * TICK_DT`), then apply `vz -= GRAVITY_PER_TICK_SQ` (`_DAT_005ad5bc` = `0.0035651792f`) **before** the collision sweep. There is **no** airborne terminal velocity, vertical air drag, or fall-speed clamp in `FUN_00510ff0`.
5. **Crouch Transition Ramp & `local_614` Offset (`FUN_0050eff0`):**
   - Step `crouchScale` linearly toward `1.0` (if `CONTROL_FLAG_CROUCH` held) or `0.0` (released) by `1/6` (`0x3e2aaaab`) per tick, snapping cleanly at the bounds (`6` ticks full transition).
   - Compute `deltaCrouch = crouchScale - startCrouchScale`.
   - Compute `local614 = (airborne && Math.abs(deltaCrouch) > 0.01) ? (STANDING_HEIGHT - CROUCH_HEIGHT) * deltaCrouch : 0`.
6. **Unified Analytical Swept Pill Collision, Velocity-vs-Displacement Separation, `local_614` Subtraction & Post-Sweep Landing Recovery (`FUN_004ee4f0` + `FUN_004f00f0` + `FUN_00510ac0`/`FUN_00510bb0`):**
   - Form `sweepDisp = (vx, vy, vz + local614)`. When `onGroundBefore` is true, subtract `DAT_0056b088` (`0.0078125f` = `1/128`) along `n_ground` **before** calling `resolvePillCollisionSwept` (matching `haloceded.exe` `FUN_00510ff0` `0x00511681`). This presses the capsule into walkable floors/slopes on downhill ticks so it reliably maintains contact without `air=0 / air=1` oscillation, while naturally carrying `-0.0078125 * n_ground` into `outVel`/`outPos` if the biped walks off a ledge and hits nothing.
   - Run `resolvePillCollisionSwept(prevPos, sweepDisp, 0.2, pillHeight, dynamicObstacles, dynamicVehicles)` (up to `MAX_SLIDE_ITERATIONS = 16` analytical TOI iterations) using **start-of-tick** `pillHeight`, with velocity-vs-displacement separation matching `FUN_004ee4f0` + `FUN_004f00f0`:
     - Resolves closed-form sphere/capsule vs. vertex, edge, and convex polygon TOI across `ceilingGrid` (`nz < 0`), `wallGrid` (`nz >= 0`, `nz < cos 45°`), walkable `floorGrid` (`nz >= cos 45°`), `DynamicCapsuleObstacle` entries (Minkowski-summed live non-self biped capsules), and `dynamicVehicles` (`DynamicVehicleCollObstacle` transformed `coll` BSP meshes), capping tested primitives per grid/type at `MAX_PRIMS_PER_TYPE = 256` (matching `FUN_004ee4f0`'s per-type primitive buffer cap).
     - Maintains up to `MAX_SLIDE_ITERATIONS` (`16`) active planes with `dot(n, disp) < -0.0001f`, deduplicating near-identical normals at `dot > 0.999999` (~0.08°) with **in-place replacement** (so curved/faceted edges differing by `0.1..2.5°` are never dropped and exact duplicates always clear `rem`). After each hit, scales `remFraction *= (1 - t)` and projects the **original primal `sweepDisp`** against the active plane set scaled by `remFraction` (`clipVelocityAgainstPlanes(sweepDisp, normals) * remFraction`) so the `-1/128 * n_ground` stickiness bias is preserved in 2-plane ground+scenery creases; enforces 1-plane slide `v - (v·n)n`, 2-plane crease projection along `cross(n0, n1)`, and 3-plane complete stop `(0, 0, 0)` only in genuine concave corners.
     - Appends a `synthetic_up` `(0, 0, 1)` fallback contact when `activePlaneCount >= 2` (and `hits.length < MAX_SLIDE_ITERATIONS`), matching `FUN_004f00f0`.
     - Propagates `surfaceFlags` (such as `0x04` `climbable` and `0x08` `breakable`); note that `0x01` `two_sided` is **never** flipped in swept pill collision (`0x0044d920` flips `(n, d)` only on `surface.plane` bit 31 `0x80000000`, and `0x004ee4f0` strictly rejects back-faces with `dot(n, disp) >= -0.0001f`).
   - Subtract `local614` back out of persistent vertical velocity: `vz = outVel.z - local614`. When `resolvePillCollisionSwept` returns zero hits, `sweepDisp` carries directly into `vx, vy, vz + local614` so `-0.0078125 * n_ground` carries into ledge step-off naturally.
   - **Grounded contact selection (`FUN_00510ff0` `0x00511e65..0x005120a8`):**
     - No `stepUpHeight = 0.25` riser-ignore filter, no pre-sweep `clampedToWalkableFloor` raycast clamp, no post-sweep `sampleFloor` Z-clamping, no `sampleWalkableFloorSupport` ledge-edge hack, and no sloped-wall floor-clamp re-embedding push-out are used in `stepPlayer`.
     - **Walkable / climbable contact:** any contact with `n.z >= MAX_WALKABLE_NORMAL_Z` (`cos 45°`) or a climbable contact (`surfaceFlags & 0x04`, `pushDot <= 0.5`) sets `airborne = false`, updates `groundNx/Ny/Nz` from the contact normal, and retains the clipped tangent velocity (keeping `nextZ` from the 3D capsule sweep). Climbable vertical planes (`groundNz <= 0.0001`) dispatch the vertical-plane climbing branch in step 4.
     - **Zero-contact lift-off / ledge step-off:** when `resolvePillCollisionSwept` returns zero contacts, the biped transitions to `airborne = true` preserving post-sweep position and velocity (gravity `-_DAT_005ad5bc` resumes on the next tick).
   - **Post-sweep landing recovery & fall damage (`FUN_00510ac0` / `FUN_00510bb0` / `FUN_00510510`):**
     - On airborne→grounded transition (`!onGroundBefore && !airborne`), computes `impactSpeed = max(0, -dot(preSweepVel, n_ground))`:
       - `softLandingVelocity <= impactSpeed < hardLandingVelocity` (`0.05..0.16666667` wu/tick): sets `landingType = 0` (`obj+0x508`), `landingTimer = 0`, `landingDuration = trunc(18.0 * t)`.
       - `impactSpeed >= hardLandingVelocity` (`0.16666667` wu/tick): sets `landingType = 1` (activating the step 3 horizontal movement lock), `landingTimer = 0`, `landingDuration = trunc(30.0 * t)` interpolated up to `maximum_fall_velocity` (`0.26666667` wu/tick).
       - Evaluates `FUN_00510510` fall/distance damage (`globals\falling` when `impactSpeed > 0.1462569`, else `globals\distance` when `preSweepVz < -0.3430028`).
     - On subsequent grounded ticks while `landingType != -1`, increments `landingTimer` (`obj+0x4d0`) and clears `landingType = -1` once `landingTimer >= landingDuration` (or `landingDuration <= 0`).
7. **Uncrouch Headroom Check (`outputFlags & 4` in `FUN_00510ff0`):**
   - When `crouchScale !== 0` and crouch is released, call `hasStandingHeadroom(position, 0.2, STANDING_HEIGHT)` against all `nz < 0` ceiling/underside triangles.
   - If blocked: keep crouched (`crouchScale = startCrouchScale`), set `crouchBlocked = true`, and **skip** step 8 (jump timer & takeoff).
8. **Jump Timer & World-Up Takeoff (`FUN_00510cb0` → `FUN_00510d10`):**
   - Only when `!crouchBlocked && !airborne`: increment `jumpTimer` (`+0x504`), capped at `127` (`0x7f`).
   - If `CONTROL_FLAG_JUMP` is **held** (no rising-edge requirement — allows continuous bunny-hopping) **and** `jumpTimer > 5` (6th grounded tick):
     - `FUN_00510d10` reads the object's `up` vector `obj+0x80..88` (`puVar1[0x20..0x22]`, `(0, 0, 1)` for a biped — **not** the ground surface normal).
     - If `dot(v, up) < 0.07` (`bipd+0x3b4`), applies impulse `v += (0.07 - dot(v, up)) * up` (`if (vz < 0.07) vz = 0.07`), injecting zero horizontal velocity on ramps.
     - Set `airborne = true` and reset `jumpTimer = 0`.
   - **Discrete Jump Arc (`v0 = 0.07`, `g = 0.0035651792f`):**
     - Tick `T`: `z = floorZ`, `vz = 0.07`, `airborne = true`, `jumpTimer = 0`.
     - Tick `T + 1`: `vz = 0.07 - g = 0.0664348208f`, `z = floorZ + vz`.
     - Apex: tick `T + 19` (`sum_{k=1}^{19} (v0 - k·g) ≈ 0.652616` wu).
     - Landing: ticks `T + 38..41` on flat ground (grounded tick `1` sets `jumpTimer = 1`).
9. **Counters:** Increment `inputTickCounter` and advance 3-bit `remoteSeq` (`(remoteSeq + 1) & 0x07`, matching 3-bit `remote_player_update_sequence_number`).

> **Validated Baseline (`captures/halo_move.pcap`):** Ground acceleration matches `haloceded.exe` over 9 ticks (`0.44867` vs `0.44838` wu) and steady-state forward speed (`0.075` wu/tick).

---

## 5. World Collision Geometry (`sbsp` + `scnr`/`scen`/`coll`) & Slide Response

### 5.1 `.map` Navigation & Tag Pointer Resolution

- Tag index header at file offset `buf.readUInt32LE(0x10)` (`indexOffset`):
  - `+0x00`: `tagArrayBase`, `+0x04`: `scenarioDatum`, `+0x0c`: `tagCount`.
  - `baseAddr = tagArrayBase - 0x28`; `tagPtrToOff(ptr) = ptr - baseAddr + indexOffset`.
- **`sbsp` collision BSP:** `scnr+0x5a4` (`structure_bsps` reflexive; entry `+0x00` = `sbspFileOff`, `+0x08` = `sbspMagic`, `sbspPtrToOff(ptr) = ptr - sbspMagic + sbspFileOff`) → header pointer at `sbspFileOff` → `collision_bsp` reflexive at `sbspHdr+0xb0`.
- **`collision_bsp` layout (8 reflexives × 12 bytes):**
  - Index `1`: planes (stride `16 B`: float32 `nx, ny, nz, d`).
  - Index `5`: surfaces (stride `12 B`: `rawPlane` with bit 31 = `flipped`, `firstEdge`, `+0x08` `surfaceFlags` uint8 bitmask: `0x01` `two_sided`, `0x02` `invisible`, `0x04` `climbable`, `0x08` `breakable`).
  - Index `6`: edges (stride `24 B`: `startVert, endVert, fwdEdge, revEdge, leftSurf, rightSurf`).
  - Index `7`: vertices (stride `16 B`: float32 `x, y, z`).
  - Surface loops walk up to 64 half-edges, reverse if `flipped`, and fan-triangulate from `loop[0]`. For `scen:*` `coll` polygons with `loop.length > 3`, each fan triangle `(loop[0], loop[i], loop[i+1])` records a 3-bit `boundaryEdgeMask` (`(i === 1 ? 1 : 0) | 2 | (i === loop.length - 2 ? 4 : 0)`) distinguishing real polygon boundary edges from synthetic interior fan-triangulation diagonals so swept pill queries never snag on fake diagonals across flat multi-vertex boulder faces.

### 5.2 `scnr` Scenery Placement → `scen` → `coll` Transforms

- `scnr+0x210`: scenery placements reflexive (stride `0x48`):
  - `+0x00`: `int16 typeIdx`, `+0x04`: `uint16 notPlacedFlags` (skip if bit 0 set), `+0x06`: `uint16 desiredPerm`.
  - `+0x08..0x10`: translation `(tx, ty, tz)`.
  - `+0x14..0x1c`: Euler angles `(yaw, pitch, roll)`.
- `scnr+0x21c`: scenery palette reflexive (stride `0x30`, `+0x0c` = `scenDatum`).
- `scen+0x70`: tag ID `"coll"`, `scen+0x7c`: `collDatum` (`model_collision_geometry`).
- `coll+0x28c`: nodes reflexive (stride `0x40`, `+0x34` = `bsps` count/ptr, BSP stride `0x60`; selects `desiredPerm < count ? desiredPerm : 0`).
- **`mod2` Default Node Transforms, `obje.origin_offset` & Conjugate Quaternion Convention (`[Verified: haloceded.exe:0x004e2aa0, 0x004c26a0, 0x004b7e50; haloce.exe:0x004fbc20, 0x004daa10, 0x004ceed0]`):** `scen+0x28` tag ID `"mod2"`, `scen+0x34` `mod2Datum`, `scen+0x14..+0x1c` `obje.origin_offset` (`float32[3]`, applied as a root translation `T(+obje.origin_offset)` before `M_anim[0]` for root nodes with `parentIndex < 0`), `mod2+0xb8` nodes reflexive (stride `0x9c`: `+0x20` `int16 firstChild`, `+0x22` `int16 nextSibling`, `+0x24` `int16 parentIndex`, `+0x28..0x30` default translation `(tx, ty, tz)`, `+0x34..0x40` default rotation quaternion `(i, j, k, w)`).
  - **Conjugate `mod2` Quaternion-to-Matrix (`0x004b7e50` / `0x004ceed0`):** Halo CE `mod2` / `antr` tags store **conjugate** quaternions (`v' = q* v q`, i.e., the **transpose** of standard Hamilton `v' = q v q*`). With `s = 2.0f / (i² + j² + k² + w²)`, `0x004b7e50` writes `real_matrix4x3` (`scale = 1.0f` at `m[0]`, columns `forward = m[1..3]`, `left = m[4..6]`, `up = m[7..9]`, translation `m[10..12]`):
    - `col 0` (`m[1..3]`): `(1 - s*(j² + k²),  s*(i*j - k*w),  s*(i*k + j*w))`
    - `col 1` (`m[4..6]`): `(s*(i*j + k*w),  1 - s*(i² + k²),  s*(j*k - i*w))`
    - `col 2` (`m[7..9]`): `(s*(i*k - j*w),  s*(j*k + i*w),  1 - s*(i² + j²))`
    *(Note: unlike `0x004f1180` which explicitly transposes `0x004b7e50`'s 3×3 output for runtime PMP wheel steering quaternions, `0x004e2aa0` / `0x004fbc20` uses `0x004b7e50` / `0x004ceed0` **untransposed** for all `mod2`/`antr` node matrices.)*
  - **`scnr` Scenery Scale (`[Verified: haloceded.exe:0x004e42a0, 0x004dfbd0, 0x004dfce0, 0x004e2aa0]`):** `scnr` scenery placements have **no scale field** (`obj+0xb0 == 0.0f` on spawn, so `M_node.scale == 1.0f` unless modified at runtime via HaloScript `object_set_scale`, which scales only root `node[0]`'s `scale` and `translation` when `obj+0xb0 > 0.0f`). On Blood Gulch, `boulder_crouch` has node 0 translation `(0, 0, +0.16186)`, `boulder_doublewide` and `a50_rock_large` have `(0, 0, +0.28688)`, and `tree_leafy_fallentrunk` has `(0, 0, +0.2579)`.
- **Exact Euler Placement Matrix (`[Verified: haloceded.exe:0x004df0b0, 0x004e42a0, 0x004ba060, 0x004b7d90, 0x004b8160]`):** `M * v = scale * (R * v) + t` with **`R = Rx(roll) * Ry(-pitch) * Rz(yaw)`** (**extrinsic Z-then-Y-then-X**: `Rz(yaw)` innermost on the right, `Rx(roll)` outermost on the left — **NOT** intrinsic `Rz(yaw) * Ry(-pitch) * Rx(roll)`!). With `cy = cos(yaw), sy = sin(yaw), cp = cos(pitch), sp = sin(pitch), cr = cos(roll), sr = sin(roll)`, `0x004b7d90` writes:
  - `forward` (`col 0`, `m[1..3]`): `(cy*cp,  sy*cr - cy*sp*sr,  sy*sr + cy*sp*cr)`
  - `left` (`col 1`, `m[4..6]`): `(-sy*cp,  cy*cr + sy*sp*sr,  cy*sr - sy*sp*cr)`
  - `up` (`col 2`, `m[7..9]`): `(-sp,  -cp*sr,  cp*cr)`
  *(Verified critical on Blood Gulch placements with simultaneous non-zero yaw/pitch/roll: `boulder[0]` `(2.361, 0.112, 0.102)`, `boulder_doublewide[6]` `(-0.738, -0.290, 0.255)`, and `boulder_crouch[7]` `(-2.249, 0.092, -0.074)`.)*
- **Blood Gulch Verification:** `scnr+0x210` contains `47` total placements: `19` with `coll` loaded and `28` decorative placements with no `coll` tag (`skipped_no_coll`). Verified against `boulder_large_grey[3]` at `(94.55, -97.67, 3.75)`, `boulder[0]` at `(37.93, -88.69, 0.09)`, and `tree_desert_whitebark[19]` underside at `(39.59, -96.76)`.

### 5.3 Surface Classification & Spatial Indexing

| Class | Normal Z Criterion | Stored Representation |
| --- | --- | --- |
| **Floor candidate** | `nz >= 0.25` | `FloorTri` with upward-oriented unit normal. **Walkable** if `nz >= 0.70710677` (`cos 45°`). |
| **Wall candidate** | `-0.5 < nz < 0.70710677` | `WallTri` with normalized horizontal normal `(hnx, hny)` and full 3D normal (legacy 2D API compatibility; `nz < 0` faces are skipped in `resolvePillCollision` in favor of `ceilingGrid`). |
| **Ceiling / Underside candidate** | `nz < 0` (`nz < -1e-4`) | `CeilingTri` with downward 3D normal (`nz < 0`); covers flat ceilings (`nz <= -0.95`), shallow undersides (`nz <= -0.5`), and steep sloped undersides (`-0.5 < nz < 0`). |

*(The band `0.25 <= nz < 0.70710677` is intentionally indexed as both a non-walkable floor sample and a wall face; the band `-0.5 < nz < 0` is indexed into `ceilingGrid` so it is always resolved in 3D.)*

- **Spatial Grid:** Floors (`floorGrid`), walls (`wallGrid`), and ceilings (`ceilingGrid`) are indexed in separate 2D XY uniform grids (`WALL_GRID_CELL_SIZE = 4.0`) with monotonic integer stamp deduplication (`floorSeenStamps` / `seenStamps` / `ceilSeenStamps`).

### 5.4 Biped Pill/Capsule Queries & 3D Slide Response

Biped collision volume: radius `r = 0.2` (`bipd+0x42c`), height `h = 0.7 * (1 - crouchScale) + 0.5 * crouchScale`.

- **Analytical Swept Capsule Resolution (`resolvePillCollisionSwept`, active path):**
  - Invoked every tick during biped simulation with start-of-tick `pillHeight`, `sweepDisp = (vx, vy, vz + local614)`, live non-self `DynamicCapsuleObstacle` entries, and live `dynamicVehicles` (`DynamicVehicleCollObstacle` transformed `coll` BSP meshes) (matching `haloceded.exe` `FUN_004ee4f0` + `FUN_004f00f0`).
  - Represents the biped strictly as the 3D capsule segment `A = (x, y, z + r)` to `B = (x, y, z + pillHeight - r)` with `r = 0.2` (matching `haloceded.exe` `FUN_0050c300`: lower sphere at `z + 0.2`, upper sphere at `z + 0.5` standing / `z + 0.3` crouched).
  - Queries **`ceilingGrid` (`nz < 0`), `wallGrid` (`nz >= 0`, `nz < cos 45°`), walkable `floorGrid` (`nz >= cos 45°`), `DynamicCapsuleObstacle` biped-vs-biped capsules** (`combinedRadius = r_self + r_other`, `combinedSegLen = segLen_self + segLen_other`, `surfaceFlags = 0`), and **`dynamicVehicles`** using closed-form analytical sphere/capsule vs. vertex, edge (respecting `boundaryEdgeMask` on fan-triangulated `scen:*` `coll` polygons with `loop.length > 3` so interior diagonals are skipped), and convex polygon TOI (up to `MAX_SLIDE_ITERATIONS = 16` iterations, capped at `MAX_PRIMS_PER_TYPE = 256` per grid/type).
  - Separates velocity and displacement clipping with up to `MAX_SLIDE_ITERATIONS` (`16`) active planes (`dot(n, disp) < -0.0001f`), exact-duplicate normal deduplication (`dot > 0.999999` with in-place replacement), primal-velocity `clipVelocityAgainstPlanes(sweepDisp, normals) * remFraction` projection, 1-plane slide `v - (v·n)n`, 2-plane crease projection `dot(v, d) * d` (`d = normalize(cross(n_i, n_j))`), 3-plane complete stop `(0, 0, 0)` only when no 1-plane slide or 2-plane crease satisfies all active halfspaces, and a `synthetic_up` `(0, 0, 1)` fallback contact when `activePlaneCount >= 2`.
  - Propagates `surfaceFlags` on hits (`0x04` `climbable`, `0x08` `breakable`; `0x01` `two_sided` is **not** flipped — all polygons are one-sided front-facing in `0x004ed590` / `0x004ee4f0`).
- **Standing Headroom Check (`hasStandingHeadroom`):**
  - Tests the standing pill (`[z + r, z + STANDING_HEIGHT - r]`) against all `nz < 0` triangles in `ceilingGrid` when crouched and crouch is released (`outputFlags & 4`).
- **Biped-vs-Scenery & Biped-vs-Vehicle Collision (`[Verified: haloceded.exe:0x0050eff0, 0x00510ff0, 0x004f08f0, 0x004efd80, 0x004efb00, 0x004ee750, 0x004eeb40, 0x004ed6d0, 0x004ed3a0, 0x004ed420, 0x004ed590, 0x004ecca0, 0x004ecdd0, 0x004ed1e0, 0x004ee4f0, 0x004e2aa0, 0x00523840, 0x004b7b20, 0x004b8160; haloce.exe:0x00562490, 0x0050a8c0, 0x00509d50, 0x00509ad0, 0x00508720, 0x00508b10, 0x005076a0, 0x004fbc20, 0x004ceba0, 0x004cf1e0]`):**
  - **Collision Mask (`FUN_00510ff0` → `FUN_004f08f0`):**
    - Normal alive biped: **`0x0020c3a0`** (`0x20` `sbsp` + `0x80` cluster objects + `0x100` biped `type 0` + `0x200` vehicle `type 1` + `0x4000` scenery `type 6` + `0x8000` `device_machine` `type 7` + `0x200000` skip bipeds with `biped+0x4cc & 0x10`).
    - If `bipd+0x2f4 & 0x20` (`local_648 & 0x100`): **`0x0000c2a0`** (clears `0x100` biped and `0x200000`; still collides with vehicles, scenery, and machines).
    - If dead (`obj+0x106 & 4` → `local_648 & 0x80`): **`0x0000c0a0`** (`sbsp` + scenery + machines only; skips both bipeds and vehicles).
    - If `biped+0x4cc & 8` (`local_648 & 0x40`): **`0x00000000`** (all collision disabled).
    - **Bit `0x00400000` (`use_vehicle_physics`) is NEVER set by `biped_physics_update`.**
  - **Scenery (`type 6`) & Vehicle (`type 1`) Both Use `coll` BSP:** In `FUN_004efb00` (`haloce.exe:0x00509ad0`), `case 1, 6, 7, 8` only branches to the `phys` mass-point sphere path (`FUN_004f0df0` → `FUN_004f10d0`, testing `phys+0x74/+0x78` mass points as spheres of radius `mp+0x68`) when `type == 1` **and** `(param_1 & 0x400000) != 0`. Because biped physics leaves `0x00400000` clear, **walking bipeds collide against both scenery AND vehicles using their `coll` tag BSP (`collision_model_geometry`)** via `FUN_004ee750` → `FUN_004eeb40` — not bounding spheres/cylinders and not `phys` mass points.
  - **Vehicle & Object Runtime Node Matrix Positioning (`vehi+0x1f2`, `0x004e2aa0` / `haloce.exe:0x004fbc20`):**
    - For any unattached object (`obj+0x11c == -1`) with a `mod2` tag (`obje+0x34 != -1`), root `node[0]`'s runtime `real_matrix4x3` at `obj + *(int16*)(obj + 0x1f2)` is:
      `M_node[0] = T(obj.pos [+0x5c..0x64]) * R_obj(forward, up) * T(-phys.center_of_mass [-(phys+0x0c..0x14), applied whenever obje+0x8c != -1]) * T(+obje.origin_offset [obje+0x14..0x1c]) * M_anim[0]`,
      and child nodes (`i > 0`, BFS via `mod2` `+0x20`/`+0x22`) compose `M_node[i] = M_node[parent_idx (+0x24)] * M_anim[i]` (`0x004b8450`).
    - **Critical `-phys.center_of_mass` + `mod2` Node Offset on Vehicles:** Because vehicles have `obje+0x8c != -1`, **`0x004e2aa0` / `0x004fbc20` shifts every vehicle's entire `mod2`/`coll` skeleton by `-phys.center_of_mass` before applying `mod2`/`antr` node translations** (`M_anim` defaults from `0x004c26a0` / base `antr` `0x004c06f0` + `'vehi'` `+0x48` overlay `0x00523840` for steering, roll, throttle, velocity, wheel spin, and `obj+0x4f4` suspension). Combining `-phys.center_of_mass` with `mod2` `node[0]` (`frame hull`) default translation places `node[0]` at `obj.pos + R_veh * (-0.1069, 0, +0.0982)` on Warthog (`node[0].t = (0, 0, +0.4200)` minus `com = (0.1069, 0, 0.3218)`), `R_veh * (-0.0948, 0, +0.0382)` on Scorpion (`(-0.1286, 0, +0.4618) - (-0.0338, 0, 0.4236)`), `R_veh * (+0.4810, 0, -0.0835)` on Ghost (`(0.3928, 0, 0.1711) - (-0.0882, 0, 0.2546)`), and `R_veh * (+0.0966, 0, -0.1729)` on Banshee (`(-0.0200, 0, 0.4250) - (-0.1166, 0, 0.5979)`), plus all multi-node child `coll` BSPs (Warthog 16 active `coll` nodes, Scorpion 9, Ghost 3, Banshee 4). Omitting `-phys.center_of_mass` shifts vehicle `coll` geometry upward by `0.25..0.60` wu relative to `haloce.exe`.
  - **Broadphase Node-Inverse Query & World-Space Minkowski Capsule Expansion (`0x004eeb40` → `0x004ed6d0` → `0x004ee4f0`):**
    - **Broadphase Only in Node-Local Space (`0x004f08f0` → `0x004eeb40`):** `0x004f08f0` forms a single world-space broadphase sphere around the swept vertical capsule (`p_low = biped.pos + (0, 0, r)`, `L = pillHeight - 2*r`, `r = 0.2`): `C_broad = p_low + 0.5 * disp + (0, 0, 0.5 * L)`, `R_broad = 0.5 * ||disp|| + 0.5 * L + r` (`+ 0.0625` in `0x004efd80`). For each active `coll` node, `0x004eeb40` inverts `M_node` (`0x004b7b20`: `inv_scale = 1 / scale`, `inv_rot = rot^T`, `inv_pos = inv_rot * (-pos * inv_scale)`), transforms **only `(C_broad, R_broad)`** into node-local space (`C_local = M_inv * C_broad`, `R_local = inv_scale * R_broad`), and runs `0x004eb2c0` to collect candidate local vertex/edge/surface indices. *(The capsule segment and `disp` are **not** transformed into tilted node-local space, because a world-vertical capsule is no longer local-Z-aligned when the node is pitched or rolled.)*
    - **3-Pass Forward Transform & World-Space Capsule End-Spheres + Cylinder Shaft (`0x004ed6d0` with `EAX = M_node`):** Transforms each candidate feature to world space via `M_node` and Minkowski-expands it by the vertical capsule `([0, (0,0,L)], r)` so `0x004ee4f0` sweeps the single point `p_low` by `disp`:
      1. **Vertices (`0x004ed3a0` → `0x004ecca0`):** `v_w = M_node * v_local`; emits sphere `(v_w, r)` (lower sphere), sphere `(v_w - (0,0,L), r)` (upper sphere, if `L > 0`), and vertical cylinder `(base = v_w - (0,0,L), axis = (0,0,L), r)` (**cylinder shaft vs. vertex**, if `L > 0`).
      2. **Convex Edges (`0x004ed420` → `0x004ecdd0`):** Filters coplanar/concave edges in local space (`±0.0001`), transforms `e0_w = M_node * e0_local`, `e_w = M_node.scale * R_node * e_local`, and emits cylinder `(e0_w, e_w, r)` (lower sphere), cylinder `(e0_w - (0,0,L), e_w, r)` (upper sphere, if `L > 0`), plus (when `L > 0` and `hypot(e_w.x, e_w.y) >= 0.0001f`) **two vertical 4-vertex parallelogram quads** with horizontal normals `±normalize(-e_w.y, e_w.x, 0)` extruded by `r` spanning `[e0_w, e0_w + e_w] × [0, -L]` (**cylinder shaft vs. 3D edge**).
      3. **Surfaces (`0x004ed590` → `0x004ed1e0`):** Flips local plane `(n_l, d_l)` **only** if `surface.plane < 0` (`0x80000000` bit; `two_sided` `0x01` is **never** flipped), transforms vertices `v_w = M_node * v_local`, rotates normal **`n_w = R_node * n_l`** (unit-length directly, as `R_node` in `real_matrix4x3` is pure orthonormal rotation separate from `M_node.scale`) and `d_w = M_node.scale * d_l + dot(n_w, M_node.pos)`, and emits the 2D-projected polygon extruded by `r` — **shifting `v_w.z -= L` and `d_w -= L * n_w.z` when `L > 0` and `n_w.z < 0.0f`** (testing the upper sphere against downward-facing faces and the lower sphere against `n_w.z >= 0` faces). Hit normals in `0x004ee4f0` (`0x004edd70` spheres, `0x004edf00` cylinders, `0x004ee210` extruded polygons) are therefore computed directly in **world space**.
  - **Exact Collidability Flags & Tolerances:**
    - Broadphase sphere padding: **`+0.0625`** (`1/16` wu) added to query radius (`FUN_004efd80`).
    - Object filter (`FUN_004efb00`): skips `obj == self`, `(obj+0x10 & 0x1) != 0` (hidden/no-collision), `(obj+0x10 & 0x01000000) != 0` (non-collidable), dead bipeds (`obj+0xb4 == 0 && (obj+0x106 & 4) != 0`), bounding-sphere miss (`dist² > (query_radius + 0.0625 + obj+0xac)²`), and type bitmask miss (`(param_1 & (1 << ((obj_type + 8) & 0x1f))) == 0`).
    - `coll` & region gates (`FUN_004ee750` / `FUN_004eeb40`): requires `obje+0x7c != -1` (has `coll` tag), `node.region (+0x20) != -1`, `obj+0x180[region] != 0xff` (region not destroyed), `node.bsps_count (+0x34) > 0` (clamped to `min(perm, bsps_count - 1)`), and `bsp.bsp3d_nodes_count > 0`.
    - Swept TOI contact normal tolerance (`FUN_004ee4f0`): rejects contacts with `dot(normal, disp) >= -0.0001`.
  - **Biped Standing on `scen` / `vehi` `coll` vs. `sbsp` & Sleep Inhibition (`[Verified: haloce.exe:0x00562490, 0x005076a0, 0x00509ad0, 0x00508b10, 0x00508720, 0x0055f360, 0x00560490]`):**
    - **No Extra Vertical Offset:** `collision_get_object_model_nodes` (`0x00508720`) passes `obj + *(int16*)(obj + 0x1f2)` (live `mod2` world node matrices) into `collision_gather_model_bsp` (`0x00508b10`) → `collision_bsp_emit_planes` (`0x005076a0`). `0x005076a0` emits swept-pill features using the exact same `pillHeight`/`pillRadius` and zero extra Z offset as `sbsp`. However, `0x00507370`/`0x005073f0`/`0x00507560` force `surface_index = -1` whenever `obj_handle != -1`, so the `sbsp`-only adjacent-surface edge-snap in `biped_physics_step_pill` (`0x00562490`, gated on `param_1[0x24] != -1`) does not run on `scen`/`vehi` `coll` top surfaces.
    - **Vehicle Contact Sleep Inhibition (`param_1[0x28] |= 0x10`):** In `0x00562490`, any contact with `(flags & 0x08) != 0` OR (`obj_handle != -1 && ((1 << obj_type) & 0x40) == 0`, i.e., **any non-scenery object, including `vehi` `type 1` whether moving or sleeping `vehi+0x10 & 0x20`**) sets `param_1[0x28] |= 0x10`. Both `biped_physics_update_client` (`0x0055f360`) and `biped_physics_update_host` (`0x00560490`) clear `biped+0x10 &= ~0x20` whenever `(param_1[0x28] & 0x10) != 0`, preventing a biped from sleeping on a vehicle while allowing sleep on `sbsp` and `scen` (`type 6`). `0x00562490` also prioritizes `obj_type == 1` (`vehi`) when recording `param_1[0x26]` (`biped+0x4d4`, `60`-tick attribution timer).

---

## 6. Vehicle 30 Hz Physics, Collision & Splatters

Consolidated from [11_vehicles_physics_and_sync.md](11_vehicles_physics_and_sync.md) and [14_match_lifecycle_and_remaining_constants.md](14_match_lifecycle_and_remaining_constants.md).

- **`vehi` / `phys` simulation (`[Verified: haloceded.exe:0x00514540, 0x00522e40, 0x004f0df0, 0x004f1180, 0x004f1400, 0x004f1540, 0x004f1600, 0x004f3030, 0x004f3120, 0x004f37c0, 0x004f2350, 0x004f2a00, 0x004f4da0, 0x004f4cb0, 0x004f4c30, 0x005266d0; haloce.exe:0x00565a70, 0x005745f0, 0x0050adc0, 0x0050b150, 0x0050b3d0, 0x0050b510, 0x0050b5d0, 0x0050d000, 0x0050d0f0, 0x0050d790, 0x0050c320, 0x0050c9d0, 0x0050ed70, 0x0050ec00]` — 1:1 Client/Server Parity):** Fixed `30 Hz` (`TICK_DT = 1/30`, `0x3d088889`). Object type vtable `'vehi'` at `0x005ac648` (`+0x34` = `FUN_00522e40`, preceded each tick by `'unit'` `+0x34` = `FUN_00514540` copying un-rate-limited `driver+0x224` `desired_facing` and raw unit-circle `driver+0x278` throttle, and ramping `veh+0x338` `hover_power` by `+1/(powerup_s*30)` / `-1/(powerdown_s*30)` from `unit+0x2cc` `powered_seats`). Per-tick order in `0x00522e40`: brake/slide flags & un-rate-limited `yaw_err = atan2(dot(desired_facing, left), dot(desired_facing, forward))` → active flip override → control smoothing (`0x004f4da0` passes raw `throttle.x` `[-1, +1]` as target so diagonal `±0.7071` saturates at `100%` `max_fwd`/`-max_rev` on Warthog/Scorpion/Banshee; `0x004f4c30` steps wheel steering by `vehi+0x314 * (π/180) * (1/30)` = `180°/s` = `0.10472` rad/tick on Warthog, while `vehi+0x310` is `wheel_circumference`) → sleep-wake gate → `vehi+0x2f4` class dispatch (`0` Tank `0x00524ab0`, `1` Jeep `0x00524c20` with `q_z(±steer/2)` transposed in `0x004f1180` to `R_z(±steer)` and composed as `R_veh * (R_pmp * mp_fwd)`, `2` Boat `0x00524d40`, `3` Plane `0x00525050`, `4` Ghost `0x00525420`, `5` Banshee `0x00525e30`, `6` Turret `0x004f1180`) → mass-point solver (`0x004f1180`, including linear `air_friction` at `phys+0x48` whenever `submersion <= 0.0f` passed through `0x004f1540` anisotropic scaling, and `matg+0x194/+0x198` stride-`0x374` `+0x94..+0xa4` terrain multipliers which are all `0.0` = `1.0×` across Blood Gulch surfaces) → velocity/orientation integration & 4-pass zero-radius mass-point raycast BSP sweep (`0x004f3120`, mask `0xc0a1`) → object-vs-object splatter/vehicle-vs-vehicle (`0x004f2350`→`0x004f2a00`).
- **Pre-scaled inertia tensor, per-tick impulse units & mixed `phys.mass` vs. `mp.mass` scaling (`0x004f1180`, `0x004f1540`, `0x004f1600`, `0x004f3120`):**
  - **Compiled `phys` Mass & Inertia (`phys+0x08`, `mp+0x2c`, `phys+0x5c/+0x60`):** Each mass point (`phys+0x74/+0x78`, stride `0x80`) stores pre-normalized `mp.mass` at `mp+0x2c` such that **`sum(mp.mass) == phys.mass` (`phys+0x08`)** (`mp+0x28` `relative_mass` is unused at runtime). `inertial_matrix_and_inverse` (`phys+0x5c` count `= 2`, `phys+0x60` ptr, stride `0x24` = `9 × float32`) holds `I_local` at `[0]` (`+0x00`, diagonal `= phys+0x50..0x58`) and `I_local⁻¹` at `[1]` (`+0x24`, read at `0x004f31ba`), **both already pre-scaled by `phys.mass` and `phys.moment_scale` (`phys+0x04`)** in compiled `.map` files (`IM[0] * IM[1] = I_{3×3}`). `phys+0x04` is never read when `phys.radius <= 0.0f` (only used by legacy fallback `0x004f37c0` when `phys.radius > 0.0f`).
  - **Symplectic Euler in Per-Tick Units (`0x004f3120`):** Velocities are stored in `wu/tick` (`vel`) and `rad/tick` (`ang_vel`); `F_total` is in `mass * wu/tick²` and `τ_total` is in `(mass * wu²) * rad/tick²`, with **no `dt = 1/30` multiplication** and **zero implicit linear/angular velocity damping or speed clamping** (`vel += F_total / phys.mass`, `pos_next = pos + vel`; `I_w⁻¹ = R * I_local⁻¹ * Rᵀ` with column-major `R = [forward | up × forward | up]`, `ang_vel += I_w⁻¹ * τ_total`).
  - **Exact `phys.mass` vs. `mp.mass` Force Split (`0x004f1600`):**
    - **Total `phys.mass` (`phys+0x08`):** Whole-vehicle gravity `(0, 0, -phys.gravity_scale * g * phys.mass)` (once), per-point ground normal spring-damper `F_n = (((d / ground_depth_eff) * g - dot(n, v_mp) * ground_damp_frac_eff) * phys.mass) * n` (unclamped `>= 0`; `ground_depth` is full-vehicle-weight single-point compression), quadratic antigravity spring-damper (`pmp.flags & 0x40`: `(c² * g - dot(n, v_mp) * ag_damp_frac) * pmp_power * ag_strength * phys.mass * FUN_004f0d70(mp_up.z, ag_k0, ag_k1)` along `hit_n`), water/air lift (`pmp.flags & 0x08/0x10`), and jet thrust (`pmp.flags & 0x20`).
    - **Per-point `mp.mass` (`mp+0x2c`):** Tangential ground slip friction `F_tan = -(ground_friction_eff * mp.mass) * v_t`, powered wheel/tread drive (`pmp.flags & 0x01`: adds `+(ground_friction_eff * mp.mass * FUN_004f0d70(n.z, k0_eff, k1_eff)² * clamp(dot(n, mp_up), 0, 1)²) * v_drive * (mp_fwd - dot(mp_fwd, n) * n)` into `F_tan` **before** `0x004f1540`), water buoyancy, water drag/`pmp.flags & 0x02`, and air drag/`pmp.flags & 0x04`.
    - **Anisotropic Friction (`0x004f1540`):** `mp+0x5c == 0` (`point`) returns early at `0x004f1572` (**ignoring** `mp+0x60/+0x64`); `1` (`mp_fwd`), `2` (`mp_fwd × mp_up`), and `3` (`mp_up`) project onto `axis` and scale parallel by `mp+0x60` and perpendicular by `mp+0x64`.
- **Static sphere world/scenery contact query (`0x004f1400`, `0x004efd80`, `0x004edba0`):** Mass points (`phys+0x74`, stride `0x80`) are COM-shifted by `p = obj.pos + R * (mp.pos - phys.center_of_mass)` (`0x004f0df0`, `phys+0x0c..0x14`) with `v_mp = vel + ang_vel × (p - obj.pos)`. Initializes fallback safety plane `n = (0, 0, 1), d = -256.0f`, then runs a **static 3D sphere overlap** (`FUN_004efd80` at `p`, radius `r = mp+0x68`, height `0.0f`, broadphase padding `+0.0625f`) with mask **`0x0000c0a0`** (`0x20` `sbsp` + `0x80` cluster objects + `0x4000` `scen` `coll` BSP + `0x8000` `mach` `coll` BSP; skips bipeds/vehicles). `FUN_004edba0` selects the single deepest-penetrating feature (`max d`, `0 < d <= r`) across vertices (`0x004ed800`), convex edges (`0x004ed8d0`), and front-facing polygons (`0x004eda60`, one-sided `0 <= dot(n, p) - d_plane < r`, `two_sided` `0x01` not flipped; `invisible` `0x02` collidable; unbroken `breakable` `0x08` or `mach` sets `mp_flags |= 4`). There is **no `n.z` filter** — horizontal tree trunks and `n.z < 0` overhead branches receive full 3D normal/friction response (with `n.z < k0` cutting off only `pmp.flags & 0x01` drive force).
- **Vehicle-vs-vehicle collision (`0x004f2350` → `0x004f2a00`):** Broadphase queries `veh+0xa0..0xa8` / radius `veh+0xac` (`FUN_004e1770`) and tests another vehicle if `other_idx < self_idx`, `(other+0x10 & 0x20) != 0` (sleeping), or `other->phys->radius > 0.0f`. Precomputes **`sqrt(M₁ * M₂)`** from **total vehicle masses `M₁ = phys1->mass` (`phys1+0x08`) and `M₂ = phys2->mass` (`phys2+0x08`)** (**not** per-mass-point `mp+0x2c`). For each overlapping mass-point sphere pair (`0 < dist < r1 + r2`), applies `F_mag = 2 * (g / 0.2f) * ((r1 + r2 - dist) * 0.5f) * sqrt(M₁ * M₂)` (`0.2f` = `_DAT_005ad5c8` full-vehicle-weight reference depth, giving per-pair `Δv_self = (g / 0.2f) * (r1 + r2 - dist) * sqrt(M_other / M_self)`) and `r × F` into `obj+0x508..0x51c` with **no penetration clamp, no `-v_rel` damping, and no force/torque cap**.
- **Unoccupied at-rest sleep/wake & `0x05` broadcast (`0x004f3120`, `0x005266d0`, `0x00524990`, `0x00524430`):** Sets `obj+0x10 |= 0x20` when all mass points have `||v_mp||² < (1/30)²`, `>= 3` have ground contact, `0` touch dynamic/breakable surfaces, `||vel||² < (1/30)²`, `||ang_vel||² < (π/60)²`, `||F/m||² < (1/1800)²`, and `||I⁻¹τ||² < (π/1800)²`. Sleeping vehicles skip physics and decay `vel`/`ang_vel` by `0.835×`/tick for `15` ticks (`obj+0x4ce`, `0x005266d0`) before zeroing. Woken (`obj+0x10 &= ~0x20`) by controls (`vehi+0x2f0 & 0x2f`), flip, `jpt!` impulse (`0x00523c10`), or vehicle-vs-vehicle collision (`0x004f2a00`); the latter two set `*(uint8*)(obj + 0x524) = 1` to bypass the `4`-tick (`7.5 Hz`) `vehicle_incremental_rate` throttle in `0x00524990` for an immediate unreliable `0x05` update (`at_rest = (obj+0x10 >> 5) & 1`).
- **Overturned auto-eject & flip (`0x0050b0c0`, `0x00522e40`, `0x004f24b0`, `0x0050bfc0`):**
  - **Overturned auto-eject (`[Verified: haloceded.exe:0x0050b0c0, 0x004f3120, 0x004f37c0, 0x004f1600, 0x00525e30]`):** Instantaneous (**0-tick**, no timer, no `up.z` hysteresis, and **no `alien_fighter`/Banshee exemption**) whenever `DAT_0059a34c != 0` (default `1`), `vehicle->up.z < 0.0f` (`veh+0x88`), `(vehicle->obj_flags & 0x02) != 0` (set in `0x004f3120`/`0x004f37c0` whenever `>= 1` mass point has ground penetration `> 0`), and `network_game_mode != 1`; immediately detaches and sends `0x09` (`immediate_exit = 1`).
  - **Flip angular impulse (`0x00522e40`):** `obj+0x4cc & 0x10` (active), `obj+0x4d1` (`flip_dir` `1..4`), `obj+0x4d2` (`flip_timer`, aborts after **`30` ticks** / `1.0 s`). Stops early once **`up.z >= 0.9f`** (`0x3f666666`). Applies `dir_sign = ±0.3f` (`0x3e99999a`) × `clamp(up.z * -2.0f, vehi+0x340, vehi+0x344)` along `forward` or `cross(up, forward)`. Flipping does **not** suppress the `0x004f24b0` → `0x0050bfc0` biped push impulse (the `90`-tick `unit+0x32c`/`unit+0x330` grace check only suppresses splatter damage after the push).
- **Vehicle-environment collision (`FUN_00526e80`):** Reads `matg+0x188` `fd+0x48` (`globals\vehicle_hit_environment`, `0xe8d3075d`). Computes `dv = ||v_curr - v_prev||`; threshold **`dv > 0.02f`** (`0x3ca3d70a`), scale `clamp((dv - 0.02f) * 45.454544f, 0.0f, 1.0f)`.
- **Vehicle-vs-biped splatter physics (`FUN_004f24b0`):**
  - Pre-damage push impulse via `FUN_0050bfc0()`: `dir = normalize(normalize(biped - veh) + (0, 0, 0.8f))`, `spd = max(||v_veh||, 0.1f)`, `push = (dir * spd + v_veh) * 0.5f`.
  - **Anti-splatter cooldown:** Same vehicle (`biped+0x32c`) within **`90` ticks** (`3.0 s`) deals no damage.
  - **No-damage threshold:** If **both** `||v_veh|| <= 0.06666667f` (`2.0/30` wu/tick) **and** `||v_biped - v_veh||² <= 0.0011111111f` (`(1.0/30)²`), returns with no damage. Otherwise applies `globals\vehicle_collision` (`fd+0x68`, `1000.0f`).
  - **Attribution timer:** `obj+0x4d3` = `60` ticks (`2.0 s`, `FUN_0050eff0`).
- **Vehicle exit animation & safe-exit wall check (`haloceded.exe:0x0051e400`, `0x005173b0`, `0x0051e5d0`, `0x0050cdf0`, `0x0050c520`; `haloce.exe:0x0056fb00`, `0x0056fb70`, `0x0056fd40`, `0x0055e290`, `0x0055d9c0`):** Voluntary exit sends `0x09` with `immediate_exit = 0` and keeps the biped attached (`obj+0x11c`, `obj+0x2f0`) through the `0x1b` exit animation; detachment and the 2-pass 27-point safe-exit wall check (`0x00557fa8` / `0x005fcc68`, Pass 1 around exit marker at `2*r = 0.4` wu, Pass 2 around vehicle bounding center at `vehicle+0xac`, each with 17-direction nudge `0x005ad4f0` and bidirectional LOS raycasts) execute on `case 0x1b` completion. See [11_vehicles_physics_and_sync.md](11_vehicles_physics_and_sync.md) §2 for full step-by-step details.

> **Intentional Server Improvements vs. Retail (`server/`):**
> - **Overturned auto-eject hysteresis (`VEHICLE_OVERTURNED_EJECT_TICKS = 4`, ~133 ms):** Requires `4` consecutive ticks of `up.z < 0 && groundContacts > 0` before emitting `0x09` (`immediate_exit = 1`), preventing single-tick grazing/tumble ejections that occur under retail's 0-tick trigger.
> - **Seat action cooldown / exit grace (`VEHICLE_ACTION_COOLDOWN_TICKS = 15`, 0.5 s):** Applies a 15-tick post-enter / post-exit cooldown on the `E` (`action`) toggle to prevent accidental back-to-back enter/exit bounces across jittery client inputs.
> - **Anti-cheap-splatter velocity & closing-speed gate (`VEHICLE_SPLATTER_MIN_VEH_SPEED = 0.08` wu/tick ≈ `2.4` wu/s):** In addition to retail's `relSpeedSq > (1/30)²` and `90`-tick cooldown checks, requires `||v_veh|| >= 0.08` wu/tick **and** positive closing speed (`dot(v_veh, normalize(victim - veh)) > 0`) so walking into a parked or barely creeping vehicle never causes a splatter.
> - **Flip push-impulse cap:** While a vehicle is actively flipping (`VEHICLE_FLAG_FLIPPING`, `0x0010`), caps the victim's velocity along the push direction to `||push||` rather than stacking additive impulses on every overlapping tick, preventing excessive launch velocities during flips.

---

## 7. Projectile & Grenade Ballistics

Consolidated from [12_weapons_projectiles_and_melee.md](12_weapons_projectiles_and_melee.md). See [HALO_CE_GAMEPLAY_SPEC.md](../gameplay/HALO_CE_GAMEPLAY_SPEC.md) §2 for weapon/damage/fuse tables.

- **Per-tick integration (`'proj'`, vtable `0x005aca30`, `FUN_004aa9f0`):** Compiled `.map` tags store `proj+0x1e4` (`initial_velocity`) and `proj+0x1e8` (`final_velocity`) already in **wu/tick** (`wu/s ÷ 30`). Each tick applies `vel.z -= GRAVITY_PER_TICK_SQ * proj.air_gravity_scale` (`proj+0x1cc`; **not** `proj+0x1e0`, which is `air_damage_range.max`), sweeps the segment `[prev_pos, prev_pos + vel]` against `sbsp`, `scen` `coll`, and dynamic `bipd`/`vehi` capsules, and decelerates toward `final_velocity` when no hit occurs.
- **Plasma Pistol charged-bolt homing (`FUN_004aa9f0`, `proj` idx `1544` / `0xe77c0608`):** `proj+0x1ec` (`0x3f137207`) = **`0.575959` rad/s (`33.0°/s`)** = **`0.019199` rad/tick** at 30 Hz. Lead factor ramps linearly from `0.0` at `<= 2.0 wu` to `1.0` at `>= 10.0 wu` (`clamp((d - 2.0) * 0.125, 0.0, 1.0)`), adds a periodic wobble, checks front hemisphere (`dot(to_target, vel) > 0.0f`), and rotates velocity toward the target via `FUN_004b9b30`.
- **Grenade throw velocity (`FUN_00520380`):** Spawns along unit aiming vector (`obj+0x23c..0x244`) at **`*(float*)(bipd + 0x2c0) * (1/30)`** (`0x3d088889`). For `cyborg_mp` (`bipd+0x2c0 = 10.0f`), base throw speed is **`0.33333334f` wu/tick (`0x3eaaaaab`)** with no `+0.05` Z boost. Partial/dropped throws blend toward `0.02..0.04666667` wu/tick.

---

## 8. Damage Knockback & Impulse (`FUN_004dc790`, `FUN_0050bfc0`, `FUN_00523c10`)

Consolidated from [14_match_lifecycle_and_remaining_constants.md](14_match_lifecycle_and_remaining_constants.md).

- **Impulse direction & magnitude (`FUN_004dc790`):**
  - If `obj_tag+0x20 > 0.0001f`: `dir = normalize(damage_dir.x, damage_dir.y, damage_dir.z + 0.45f)` (`0x3ee66666` vertical lift bias), `mag = (obj_tag+0x20) * (jpt!+0x1f4) * (1/30)`, `impulse = dir * mag`.
- **Biped (`FUN_0050bfc0`):** Alive bipeds (`(obj+0x106 & 4) == 0`) take **`0.5×`** impulse; sets `obj+0x4cc |= 0x03` (`airborne | slipping`). Dead bipeds add random angular velocity scaled by `||impulse|| * (π/2)`.
- **Vehicle (`FUN_00523c10`):** Applies **`2×`** impulse when `jpt!+0x1c8 & 0x20` is set. Adds `vel += impulse` and `ang_vel += (world_up × impulse) * π` (`0x40490fdb`, using world `+Z` `(0, 0, 1)` at `0x005a76a8 → 0x005561a4`, NOT vehicle local `up`), clears `obj+0x10 &= ~0x20` (wakes at-rest vehicles), and sets `*(uint8*)(obj + 0x524) = 1` (forces immediate `0x05` broadcast).
- **Blood Gulch `jpt!+0x1f4` (`instantaneous_acceleration`):** Rocket explosion `6.0` (`0x40c00000`), Frag explosion `4.0` (`0x40800000`), Plasma explosion/attached `4.0` (`0x40800000`), `cyborg\melee` fallback `1.5` (`0x3fc00000`), MP weapon melee / bullets / `vehicle_collision` `0.0`.

---

## 9. Deferred / Out-of-Scope Engine Features

- **Device Machines (`mach`, `scnr+0x294` placements stride `0x40` / `scnr+0x2a0` palette stride `0x30`):** Audited across all 43 `.map` files in `maps/`. Among the 29 MP maps (19 retail + `tube.map` + 9 `cursed-*.map`), only 3 reference `mach`: `deathisland.map` (`0` placements, 1 non-`coll` `beam emitter`), `infinity.map` (`2` placements, 2 non-`coll` `beam emitter`s), and `wizard.map` (`4` placements, 2 `wiz_alert_light`/`alert_light` wall fixtures with `coll`, 6 surfaces each). Campaign maps (`a10..d40`) carry `4..357` `mach` placements (doors, elevators, cryotubes, displays) with `1..20` palette entries having `coll`. Because zero retail MP maps contain static platform/door/ramp `mach` geometry, `mach` `coll` loading is intentionally deferred until dynamic device/door state is specified.
- **Static World Geometry Only:** Dynamic/moving scenery objects, elevators/devices/machinery (`scnr+0x294`), water/physics volumes, and BSP/portal PVS acceleration are out of scope for the current reference baseline.
- **Server-Side Replay / Lag Compensation:** Server-side `0x26` input-queue replay and lag compensation are deferred.
