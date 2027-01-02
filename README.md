# Halo: Custom Edition Specification & Clean-Room Server

Clean-room protocol/physics/gameplay specifications for **Halo: Combat Evolved** (`haloce.exe` / `haloceded.exe`, build `1.0.10.0621` / map format `0x261`), accompanied by a TypeScript dedicated server (`server/`) and a Python sample client (`tools/`).

## Documentation

- [Halo: Custom Edition Specification Index](docs/README.md)
  - [Network Protocol Spec](docs/network/HALO_CE_NETWORK_SPEC.md) — GT2 transport, GameSpy QR1/QR2/SB2/GCD, bitstream codecs, and all 57 messages (`0x00`–`0x38`).
  - [Physics Spec](docs/physics/HALO_CE_PHYSICS_SPEC.md) — 30 Hz biped & vehicle simulation, projectile/grenade ballistics, knockback, and `sbsp`/`scnr`/`scen`/`coll` collision.
  - [Gameplay Spec](docs/gameplay/HALO_CE_GAMEPLAY_SPEC.md) — Vitality/shields/damage, weapons/combat/melee/grenades, pickups/powerups, gametypes, and match lifecycle.

## Dedicated Server (`server/`)

Requires **Node.js >= 20**.

### Build, Typecheck & Test

```bash
cd server
npm install
npm run build        # or: tsc --build
npm run typecheck    # npx tsc --noEmit
npm test             # 400 tests across 83 suites
```

### Running Locally

```bash
cd server
npm run dev -- --verbose
# or after building:
node . --name "My Halo CE Server"
```

### CLI Options (`server/src/cli.ts`)

| Flag | Default | Description |
| --- | --- | --- |
| `--port <1-65535>` (alias `-port`) | `2302` | UDP port to listen on (binds `0.0.0.0:<port>`). |
| `--name <hostname>` | `"HALO SERVER"` | Server display name in server browser / QR1 / QR2. |
| `--public` | off | Send Halo CE 1.10 QR2 heartbeats (`60 s`) & keepalives (`20 s`) to `s1.master.hosthpc.com:27900`. |
| `--password <str>` | `""` | Optional server join password. |
| `--checksum <hex\|dec>` | stock lookup | Override map checksum sent/validated during `CH0 0x0e`. |
| `--gamever <str>` | `"01.00.10.0621"` | Override GameSpy `gamever` string. |
| `--snapshot-steps <0-7>` | `7` | Number of initial world snapshot stages to transmit. |
| `--debug-spawn` | off | Spawn players at the debug spawn point. |
| `--log-level <level>` | `info` | `error` \| `warn` \| `info` \| `debug` \| `trace`. |
| `--log-topics <csv>` (alias `--debug <csv>`) | — | Comma-separated topics (`lifecycle`, `combat`, `input`, `sync`, `vehicle`, `net`, `wire`, `all`); bumps `info` → `debug`. |
| `-v`, `--verbose` (alias `-verbose`) | off | Shorthand for `--log-level debug --log-topics lifecycle,combat,sync,vehicle`. |
| `--trace` | off | Shorthand for `--log-level trace --log-topics all` (includes GT2/wire hex dumps). |
| `-h`, `--help` | — | Print CLI usage and exit. |

*(Note: The active map currently defaults to `bloodgulch`; there is no `--map` CLI flag yet.)*

### WAN Hosting & Deployment

1. **Copy retail `.map` files onto the host:** Place your retail Halo CE `.map` file(s) (e.g., `bloodgulch.map`) in `<repo-root>/maps/` (the loader in `server/src/game/bsp.ts` resolves both `./maps/<map>.map` and `../maps/<map>.map`).
2. **Build the server:**
   ```bash
   cd server
   npm install
   npm run build   # or: tsc --build
   ```
3. **Bind & forward UDP `2302`:** The server binds `0.0.0.0:2302` UDP (or `--port <port>`). Forward UDP `2302` (inbound/outbound) on your router/firewall to the host machine.
4. **Launch (optionally with `--public`):**
   ```bash
   cd server
   node . --name "My Halo CE Server" --port 2302 --public
   ```
   Clients can join via Direct IP (`<public-ip>:2302`) or the Halo CE 1.10 server browser when `--public` is enabled.
5. **Map checksums (`server/src/game/checksum.ts`):** Built-in stock map checksums are currently pre-populated for:
   - `bloodgulch` (`0x7B309554`)
   - `beavercreek` (`0x07B3876A`)
   - `boardingaction` (`0xF4DEEF94`)
   - `sidewinder` (`0xBD95CF55`)

   For other maps, pass `--checksum <hex|dec>` until dynamic `.map` CRC-32 calculation is wired into `server/src/game/checksum.ts`.

### Current Implementation Status & Known Gaps

- **Implemented & tested (`400` passing tests / `83` suites):**
  - GT2 transport with 15-bit serial wraparound, 32-frame receive reorder buffer, immutable-ciphertext retransmits (`500–2000 ms` backoff), paced initial snapshots (`10` packets/tick), always-on pre-ready polling, and same-port reconnect guards.
  - Pre-game join flow (`CH0 0x04` → `0x0e` → `CH1 0x21` → `CH0 0x0a` → `0x1a`) with pre-ready Channel 1 gating (omitting retail-disabled `CH1 0x22`).
  - GameSpy QR1, QR2, and opt-in Halo CE 1.10 master server heartbeats (`--public`), plus `0x35` ↔ `0x34` RTT ping tracking and F1 scoreboard ping broadcasts.
  - 30 Hz biped/vehicle physics, `sbsp`/`scen`/`coll` collision, weapons/reloads/grenades/melee, hit-confirms (`0x32`), announcer sounds (`0x19`), pickups/powerups, gametypes (Slayer/CTF/Oddball/KOTH/Race), and multi-client remote sync (`0x26`/`0x29`/`0x2a`).
- **Known remaining gaps:**
  - Dynamic `.map` CRC-32 calculation for non-stock maps (currently static lookup for 4 stock maps + `--checksum` override) and a `--map` CLI flag.
  - Dynamic `mach` device machines (elevators/doors) and server-side `0x26` input-queue lag compensation (deferred per [HALO_CE_PHYSICS_SPEC.md](docs/physics/HALO_CE_PHYSICS_SPEC.md) §9).

## Sample Halo CE Client (`tools/`)

- [`halo_client.py`](tools/halo_client.py) with [`halo_net`](tools/halo_net) package.
- Syntax check:
  ```bash
  python -m py_compile tools/halo_client.py tools/halo_net/*.py
  ```
