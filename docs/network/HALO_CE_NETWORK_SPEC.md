# Halo CE Network Protocol Specification

**Status:** Clean-Room Reference Specification  
**Target:** Halo: Combat Evolved PC Retail / Dedicated Server (`haloceded.exe`, build 1.0.10 / protocol version `0x261` map format)  
**Scope:** End-to-end wire protocol covering UDP transport demultiplexing, GameSpy discovery and CD-key authentication, session lifecycle, bitstream codecs, all 57 bitstream messages (`0x00`–`0x38`), and minimum viable client/server checklists.

> **Convention:** All normative text uses neutral specification terminology. Binary virtual addresses and reverse-engineering trace references are consolidated in [Appendix A: Cross-References & Source Documents](#appendix-a-cross-references--source-documents).  
> **Companion Specs (3-Pillar Architecture):**  
> - [HALO_CE_PHYSICS_SPEC.md](../physics/HALO_CE_PHYSICS_SPEC.md) — Biped/vehicle movement, physics integration, `0x23` reconciliation details, tag constants, and world collision geometry.  
> - [HALO_CE_GAMEPLAY_SPEC.md](../gameplay/HALO_CE_GAMEPLAY_SPEC.md) — Vitality/shields/damage, weapons/headshots/melee/grenades, pickups/powerups, `game_variant` complete layout, gametypes, multikills/sprees/betrayals, and match lifecycle.

---

## 1. Transport & UDP Demultiplexing

### 1.1 Default Port & Demultiplexing Rules

The game server listens on a single UDP socket (default port `2302`, configurable via `-port`). Incoming datagrams are demultiplexed strictly by leading byte signatures before being routed to the GT2 transport layer:

| Condition | Protocol / Subsystem | Handling |
| --- | --- | --- |
| `buf[0] == ';'` (`0x3B`) | GameSpy CD-Key Auth (`gcd`) | Routed to the `gcd` callback (`0x3B` is `'\\' ^ 'g'`, the first byte of a `"gamespy"`-XORed packet). |
| `buf[0] == '\\'` (`0x5C`) | Legacy GameSpy QR1 | Handled as a plaintext backslash-delimited query (e.g., `\status\`, `\basic\\info\`) and replied to directly via UDP. |
| `len >= 7 && buf[0..1] == 0xFE 0xFD` | GameSpy QR2 | Binary server query / master heartbeat / challenge protocol (`buf[2]` = type, `buf[3..6]` = 4-byte `instance_key`). |
| `len >= 3 && buf[0..1] == 0xFE 0xFE` | GT2 Control / Escape | If `len >= 4 && buf[2..3] == 0xFE 0xFE`, strip the 2-byte escape prefix and pass to the encrypted game payload handler. Otherwise `buf[2] == 0x01` is an unconnected GT2 connect request, `buf[2] == 0x68` (`'h'`) is ignored, `< 8` is GT2 reliable/control, and `>= 8` is extended GT2 control. |
| All other datagrams (connected peer) | Encrypted Game Payload | Decrypted, CRC32-verified, and dispatched to the GT2 channel handler. |

### 1.2 GT2 UDP Encryption, Handshake & Reliability

1. **Receive Buffer:** Implementations should allocate a 65,535-byte (`0xFFFF`) UDP receive buffer. `WSAECONNRESET` triggers connection teardown handling; `WSAEMSGSIZE` is ignored.
2. **GT2 Outer Headers (Byte-Aligned):**
   - **Reliable Header (`msg_type` `0x00`–`0x06`, 7 bytes):**

     | Offset | Size | Endianness | Field | Notes |
     | --- | --- | --- | --- | --- |
     | `+0x00` | `2` B | raw | `magic` | Always `0xFE 0xFE`. |
     | `+0x02` | `1` B | uint8 | `msg_type` | `0x00`–`0x06` (`0x00` = reliable game data). |
     | `+0x03` | `2` B | BE `int16` | `serial_number` | Monotonic per-direction reliable sequence number. |
     | `+0x05` | `2` B | BE `int16` | `expected_serial_number` | Cumulative ACK of peer's next expected serial. |

   - **Unreliable / Control Header (`msg_type` `0x64`–`0x68`, 3 bytes):** `0xFE 0xFE` + 1-byte `msg_type`.
3. **GT2 Connection Handshake (`0x01`–`0x06`, reliable payloads start at offset `+0x07`):**

   | Type | Name | State Transition | Payload Layout |
   | --- | --- | --- | --- |
   | `0x01` | Client Challenge | S: `2 -> 3` | `client_challenge[32]` (ASCII `0x21`–`0x7D`, `>= 32` B). |
   | `0x02` | Server Challenge | C: `0 -> 1` | `client_challenge_response[32]` + `server_challenge[32]` (`>= 64` B). |
   | `0x03` | Client Response | S: `3 -> 4` | `server_challenge_response[32]` + `client_key_seed[16]` (BE DH pubkey) + `app_connect_data` (`>= 48` B; Halo CE sends LE `uint32` client build `0x00096A27`). |
   | `0x04` | Connect Accept | C: `1 -> 5` | `server_key_seed[16]` (BE DH pubkey). |
   | `0x05` | Connect Reject | C: `1 -> closed` | Application-defined `reject_reason` bytes. |
   | `0x06` | Connect Close | Both: closed | Empty (`0` bytes). |

   **Challenge Parity Check (`gt2_is_valid_challenge`):** Before running `gt2_challenge_transform`, Halo CE validates a 32-byte parity chain over the incoming challenge (`FUN_00539650`). If any byte fails, the transform returns 32 bytes of random printable ASCII `(rand() % 0x5D) + '!'` instead of the computed response:

   ```python
   def gt2_is_valid_challenge(buf: bytes) -> bool:
       if len(buf) < 32:
           return False
       b0 = buf[0]
       state = 0
       for i in range(1, 32):
           state ^= ((buf[i - 1] ^ b0 ^ i) & 1) ^ (1 if buf[i - 1] < b0 else 0) ^ (1 if b0 < 0x4F else 0)
           if (buf[i] & 1) != state:
               return False
       return True
   ```

   **Challenge Transform (`gt2_challenge_transform`):** Uses hardcoded 32-byte ASCII key `"3b8dd8995f7c40a9a5c5b7dd5b481341"`. Validator skips indices `0` and `0x0D` (`13`), which senders fill with random printable ASCII `(rand() % 0x5D) + '!'`:

   ```python
   GT2_CHALLENGE_KEY = b"3b8dd8995f7c40a9a5c5b7dd5b481341"

   def gt2_challenge_transform(src: bytes, key: bytes = GT2_CHALLENGE_KEY) -> bytes:
       klen = len(key)
       out = bytearray(32)
       for i in range(32):
           if i in (0, 0x0D):
               out[i] = ord("!")  # sender uses (rand() % 0x5D) + '!'
           else:
               d = src[i] if i in (1, 0x0E) else src[i - 1]
               if d >= 128:
                   d -= 256
               k1 = key[(src[i] + i) % klen]
               if k1 >= 128:
                   k1 -= 256
               u5 = (k1 + src[i] * i) & 0x1F
               k2 = key[(d * i * 0x4647) % klen]
               if k2 >= 128:
                   k2 -= 256
               out[i] = (abs(src[u5] ^ k2) % 0x5D) + ord("!")
       return bytes(out)
   ```

4. **DH Key Derivation & TEA Wire Cipher:**
   - **DH Parameters:** Generator `g = 3`, prime modulus `p = 65537` (`0x10001`). Each peer generates a random 64-bit private exponent `priv_exp` (16 uppercase hex chars) and transmits `pub_key = pow(3, priv_exp, 65537)` as a 16-byte **big-endian** buffer (`client_key_seed` / `server_key_seed`).
   - **Session Key:** `session_key = pow(peer_pub, priv_exp, 65537)` stored as a 16-byte big-endian buffer and unpacked as 4 × **little-endian `uint32`** TEA key words `k[0..3]` (`struct.unpack("<4I", shared)`).
   - **Packet Cipher (32-round TEA, in-place on 8-byte blocks):**
     - **Endianness:** Both `k[0..3]` and each 8-byte block pair `(v0, v1)` are interpreted as **little-endian `uint32`** (`struct.unpack_from("<2I", data, off)`).
     - **Encryption Boundary & `0xFE 0xFE` Escape:** For **reliable `0x00` packets**, the 7-byte GT2 header (`0xFE 0xFE 0x00 <serial> <expected_serial>`) remains plaintext and only the payload starting at offset `+0x07` (game body + 4-byte LE CRC-32) is TEA-encrypted. For **unreliable game datagrams**, there is no GT2 header and the entire datagram (game body + 4-byte LE CRC-32) is TEA-encrypted; if the resulting ciphertext begins with `0xFE 0xFE`, the sender prepends a 2-byte `0xFE 0xFE` escape prefix so the receiver demultiplexer (§1.1) strips it before decryption rather than treating it as a GT2 control/handshake packet.
     - If `length < 8`, buffer is left unmodified.
     - **Encrypt:** Encrypt aligned 8-byte blocks from `0` to `(length // 8) * 8`, then if `length % 8 != 0`, encrypt the trailing 8 bytes `buf[length - 8 : length]`.
     - **Decrypt:** Exact **reverse** order — if `length % 8 != 0`, decrypt `buf[length - 8 : length]` first, then decrypt aligned blocks `0` to `(length // 8) * 8`.

     ```python
     def tea_encrypt_block(v0: int, v1: int, k: tuple[int, int, int, int]) -> tuple[int, int]:
         s, delta = 0, 0x9E3779B9
         for _ in range(32):
             s = (s + delta) & 0xFFFFFFFF
             v0 = (v0 + (((v1 << 4) + k[0]) ^ ((v1 >> 5) + k[1]) ^ (s + v1))) & 0xFFFFFFFF
             v1 = (v1 + (((v0 >> 5) + k[3]) ^ ((v0 << 4) + k[2]) ^ (s + v0))) & 0xFFFFFFFF
         return v0, v1

     def tea_decrypt_block(v0: int, v1: int, k: tuple[int, int, int, int]) -> tuple[int, int]:
         s, delta = 0xC6EF3720, 0x61C88647
         for _ in range(32):
             v1 = (v1 - (((v0 >> 5) + k[3]) ^ ((v0 << 4) + k[2]) ^ (s + v0))) & 0xFFFFFFFF
             v0 = (v0 - (((v1 << 4) + k[0]) ^ ((v1 >> 5) + k[1]) ^ (s + v1))) & 0xFFFFFFFF
             s = (s + delta) & 0xFFFFFFFF
         return v0, v1
     ```

5. **Trailing CRC-32 Integrity Check:**
   - Standard IEEE 802.3 reflected polynomial `0xEDB88320`, initial value `0xFFFFFFFF`, **no final XOR** (`crc = zlib.crc32(payload) ^ 0xFFFFFFFF`).
   - Appended as a **4-byte little-endian `uint32_t`** to the decrypted game payload before TEA encryption.
6. **GT2 Control & Keepalive Messages (`0x64`–`0x68`, payload at offset `+0x03`):**

   | Type | Name | Payload Layout | Behavior |
   | --- | --- | --- | --- |
   | `0x64` | Standalone ACK | `expected_serial_number` (2B BE `int16`) | Drops acknowledged reliable packets from send queue. |
   | `0x65` | Range ACK | `range_start` (2B BE `int16`), optional `range_end` (2B BE `int16`) | Acknowledges inclusive serial range `[start, end]`, preserving unacknowledged gaps outside `[start, end]`. |
   | `0x66` | Ping Request | arbitrary payload | Rewrites byte `+0x02` to `0x67` and echoes datagram verbatim. |
   | `0x67` | Pong Response | `magic` (4B LE `"time"` / `0x656D6974`), `timestamp` (4B LE `uint32`) | Computes RTT against `GetTickCount()`. |
   | `0x68` | Control / Disconnect | empty (`0` B) | Signals connection close. |

7. **GT2 Reliable Transport & WAN Hardening (`server/src/net/gt2.ts`):**
   - **15-bit Serial Arithmetic:** `serial_number` and `expected_serial_number` are 15-bit unsigned counters (`0..0x7FFF`, mask `0x7FFF`) compared using modular half-window arithmetic (`0x4000`).
   - **Out-of-Order Receive Reorder Buffer:** Incoming reliable `0x00` frames with future serials within a bounded `32`-frame window (`GT2_RECV_REORDER_WINDOW = 32`) are decrypted, CRC32-verified, buffered, and delivered in strict serial order once the missing gap arrives; duplicate or already-delivered serials are ACKed (`0x64`) and suppressed without re-dispatch.
   - **Immutable Ciphertext Retransmits & Backoff:** Unacknowledged outgoing reliable `0x00` frames are retransmitted with exponential backoff (`500 ms` base → `1000 ms` → `2000 ms` cap, up to `8` retransmits per tick per peer). Each retransmit rebuilds a fresh 7-byte plaintext GT2 header (with refreshed `expected_serial_number`) around the original immutable TEA-encrypted payload (whose inner CRC-32 covers only the plaintext game body).
   - **Paced Initial Snapshot Queue:** Large reliable bursts (such as the post-`0x1a` initial world snapshot) are enqueued and drained at up to `10` reliable packets per 30 Hz simulation tick (`GT2_PACED_SEND_MAX_PER_TICK = 10`), preserving strict FIFO serial order with subsequent reliable sends and gating per-client live sync until the snapshot queue drains.
   - **Always-On Pre-Ready Transport Polling:** `pollGt2TransportPeers()` runs inactivity timeouts (`15,000 ms`), paced reliable queue draining, and reliable retransmit timers whenever any peer is present, independent of world simulation readiness (0 ready players).
   - **Same-Port Reconnect & Stale-Close Guards:** A fresh `0x01` Client Challenge with a new client challenge cleanly disposes any superseded session's timers/queues before starting a new handshake (while duplicate `0x01` retransmits in `awaiting_response` reuse the existing `server_challenge`). Incoming `0x68` closes are ignored outside the `connected` state, and disconnect telemetry records true pre-packet `idleMs` and elapsed `connectedMs`.

8. **Channels:**
   - **Channel 0 (Pre-Game / Reliable Control):** Carries 12-bit-framed `network_game_messages_group` packets (challenge `0x04`, rejection `0x06`, begin game `0x0a`, join request `0x0e`, client loaded `0x1a`, and reconnect `0x21` `message_server_reconnect_packet`).
   - **Channel 1 (Reliable In-Game Bitstream):** Carries bitstream messages (`0x00`–`0x38`) for world snapshots, player lifecycle, chat, scoreboards, RCON, MOTD, and game-engine state transitions.
   - **Channel 2 (In-Game State Updates):** Carries high-frequency bitstream state updates (e.g., `0x0d` client inputs, `0x23`/`0x26`/`0x29`/`0x2a` player updates).
9. **Priority & Reliability:** Control and lifecycle messages are sent reliably at priority `3` (RCON `0x38` uses priority `9`).

### 1.3 Channel 0 Outer Framing (12-Bit Frame Prefix & 16-Bit Sub-Packet Header)

Every decrypted Channel 0 game packet body (with the trailing 4-byte CRC-32 already stripped) uses the same **12-bit outer frame prefix** as bitstream messages ([§4.1](#41-bit-ordering--framing-header)), with `outer_mode = 0`:

- **Outer 12-bit prefix (`bits 0..11` of `body[0..1]`):** `body_length = len(sub_packet) + 2` (11-bit byte length in bits `0..10`, plus bit `11` `outer_mode = 0` for byte-aligned Channel 0 framing).
- **Inner 16-bit sub-packet header (`((len(sub_packet) << 4) | 0x0c)`, LE):** Begins immediately at bit `12` (the high nibble of `body[1]`), so the entire sub-packet is shifted right by 4 bits (one nibble) relative to byte boundaries:
  - **Low 4 bits (`hdr & 0x0F`):** 4-bit framing flags/channel nibble (`0xC` = `0b1100` for reliable pre-game control frames).
  - **Upper 12 bits (`hdr >> 4`):** `sub_packet_length` in bytes (including the 2-byte sub-packet header, version byte, payload, and trailing `packet_type` byte).

Realign LSB-first before parsing the sub-packet:

```python
def realign_nibble_shift(body: bytes) -> bytes:
    """Shift body[1:] right by 4 bits LSB-first to byte-align the inner packet."""
    data = body[1:]
    return bytes(
        (data[i] >> 4) | ((data[i + 1] & 0x0F) << 4)
        for i in range(len(data) - 1)
    )
```

Inner packet dispatch:
1. Verify `(inner[0] & 0x03) == 0` and `((inner[0] >> 2) & 0x03) == 3`.
2. Read `packet_type` from the **last byte** of the inner buffer (`inner[-1]`). Valid range: `0 <= packet_type < 39`.
3. If the descriptor defines `max_version != 0`, read the 1-byte version number from the start of the inner buffer.
4. Deserialize fields sequentially using the byte-aligned descriptor types:
   - `0`: Struct padding (0 wire bytes)
   - `1` / `8`: Raw byte array (`count` bytes)
   - `2`: Big-endian `uint16_t` / `wchar_t` array (`count × 2` bytes)
   - `3`: Big-endian `uint32_t` array (`count × 4` bytes)
   - `4`: Big-endian `uint64_t` array (`count × 8` bytes)
   - `5`: Null-terminated C string
   - `6`: `int16_t` length-prefixed byte blob
   - `7`: `int16_t` count-prefixed array of nested sub-structs (up to `count` elements)
   - `9`: End-of-descriptor sentinel

### 1.4 Key Channel 0 Packet Schemas

In addition to `0x0e` (documented in [§3.1](#31-pre-game-join-request-0x0e-channel-0-class-3)), the core pre-game handshake uses these Channel 0 packets (`max_version = 1`, flags nibble `0xC`):

| `packet_type` | Class | Name | Wire Fields (after 1B version, before trailing 1B `packet_type`) |
| --- | --- | --- | --- |
| `0x01` (`1`) | `0` *(unreliable)* | `message_client_ping_packet` | `client_time` (`uint32` BE, `4` B). Sent post-`0x1a` every `3000` ms with `outer_mode = 0`, flags nibble `0xC` for client-side clock-offset estimation (`conn+0xad8`); does **not** update F1 scoreboard ping (which uses Channel 1 `0x35` ↔ `0x34`). |
| `0x03` (`3`) | `0` *(unreliable)* | `message_server_pong_packet` (`FUN_004ccac0`) | **14-byte decrypted body:** `2` B outer prefix (`frame_len = 14`, `outer_mode = 0`) + nibble-shifted `12` B sub-packet (`2` B header `flags = 0xC`, `1` B version, `client_time` `uint32` BE echoed from `0x01`, `server_time` `uint32` BE monotonic ms from `QueryPerformanceCounter`, `1` B `packet_type = 0x03`). |
| `0x04` (`4`) | `2` | `message_server_new_client_challenge_packet` | `challenge` (`bytes[8]`, null-padded), `sv_public` (`1` B: `DAT_0059a426` in `haloceded.exe` `FUN_004cb290`; `haloce.exe` `FUN_004df050` sets `DAT_00636a08 = (uint)(sv_public == 1)` — `0` = high-precision LAN/PC mode, `1` = compressed public Internet mode), `field_a` (`uint32` BE), `field_b` (`uint32` BE), `map_name` (null-terminated C string, up to 127 B). |
| `0x06` (`6`) | `2` | `message_server_machine_rejected_packet` | `reason_code` (`uint32` BE; see [§3.5](#35-kick-ban--rejection-reason-codes-0x000x07)). |
| `0x0a` (`10`) | `2` | `message_server_begin_game_packet` | `value` (`uint32` BE, `0` on join acceptance confirmation). |
| `0x1a` (`26`) | `5` | `message_client_loaded_packet` | `value` (`uint32` BE, `0` — signals map loaded & assets precached / ready). |
| `0x21` (`33`) | `6` | `message_server_reconnect_packet` (`0x005aa258`) | **Struct size `0x08` (`8` B), `max_version = 1`, flags nibble `0xC`:** `0x005aa244` descriptor `{type=3, count=2}` (`uint32[2]` BE, `8` B total) + `0x09` sentinel. *(Note: no `message_server_map_rotation_packet` string exists in `haloceded.exe`; mid-session map rotation in `FUN_004c9a90` sends **Channel 1 bitstream `0x21`** with `map_name`/`game_variant`, followed by **Channel 0 `0x0a`** `message_server_begin_game_packet` — see [§3.4](#34-pgcr-state-machine-0x16-sv_map_reset-0x17--map-rotation).)* |

#### GT2 / Client Inactivity Timeouts (`FUN_004cbb70`, `FUN_004c7950`, `FUN_004c98f0`)

| Constant | Value | Meaning |
| --- | --- | --- |
| Warning / idle flag | `5000` ms (`5.0 s`) | Sets `conn[0x2a3] |= 0x20` when `now_ms > last_rx_ms + 5000`. |
| Client inactivity timeout | **`15000` ms (`0x3a98`, `15.0 s`)** | Passed to `FUN_004c7950` by `FUN_004cbb70`; triggers disconnect if exceeded after startup grace. |
| Match startup grace | `90` ticks (`3.0 s`) | `DAT_005a8e60 = 3` (`3 * 30` ticks) before inactivity timeout activates. |
| Kick / ban / reject close delay | `1000` ms (`1.0 s`) | `FUN_004cb460` → `FUN_004c98f0(1000)` allows Ch0 rejection packet ACK before teardown. |
| Failed health check close | `0` ms *(immediate)* | `FUN_004cbb70` → `FUN_004c98f0(0)` on failed GT2 flags or `FUN_004cbc40 == 0`. |

---

## 2. Server Discovery & Authentication

### 2.1 Master Server Endpoints & Game Identifiers

| Purpose | Host | Protocol & Port | Value / Identifier |
| --- | --- | --- | --- |
| Master Heartbeat (QR2) | `s1.master.hosthpc.com` | UDP `27900` | Game name: `halom` |
| Master Server List (SB2) | `s1.ms01.hosthpc.com` | TCP `28910` | Secret key: `e4Rd9J` |
| CD-Key Auth (`gcd`) | `s1.master.hosthpc.com` | UDP `29910` | Product ID (`gameid`): `793` (`0x0319`) |
| NAT Negotiation | `natneg1.hosthpc.com`, `natneg2.hosthpc.com` | UDP | — |

### 2.2 GameSpy QR2 Direct Queries & Master Heartbeats

#### Direct Query Request (Client → Server, UDP `2302`)

```text
Offset  Size  Value / Meaning
0x00    2     0xFE 0xFD                  (QR2 magic header)
0x02    1     0x00                       (PACKET_QUERY)
0x03    4     <instance_key>             (client nonce, echoed in response)
0x07    1     server_key_count           (0x00 = none, 0xFF = all, 1..254 = list length)
...     N     server_key_ids[N]          (omitted if count is 0x00 or 0xFF)
...     1     player_key_count           (0x00 = none, 0xFF = all, 1..254 = list length)
...     M     player_key_ids[M]          (omitted if count is 0x00 or 0xFF)
...     1     team_key_count             (0x00 = none, 0xFF = all, 1..254 = list length)
...     K     team_key_ids[K]            (omitted if count is 0x00 or 0xFF)
```

Minimal "all info" query (10 bytes): `FE FD 00 01 02 03 04 FF FF FF`.

#### QR2 Packet Types (`buf[2]`)

| Type | Name | Behavior |
| --- | --- | --- |
| `0x00` | `PACKET_QUERY` | Responds with `0x00 <instance_key>` followed by null-terminated server key/value pairs (`\0`-terminated), player count + key names + rows, and team count + key names + rows. |
| `0x01` | `PACKET_CHALLENGE` | Master server challenge (`0xFE 0xFD 0x01 <instance_key> <challenge>\0`, `1 <= len <= 65`). Server responds with `0x01 <instance_key> <base64_response>\0`. |
| `0x02` | `PACKET_ECHO` | Echoes up to 32 bytes back with type `0x05` (`PACKET_ECHO_RESPONSE`). |
| `0x03` | `PACKET_HEARTBEAT` | Server → `s1.master.hosthpc.com:27900`: `0x03 <4-byte server_instance_key>` + null-terminated pairs (`localip0`..`localip4`, `localport`, `natneg`, optional `statechanged` in `{1, 2, 3}`, `gamename="halom"`). If `statechanged == 2` (shutdown), terminates immediately after `gamename\0halom\0\0`; otherwise appends all server, player (`uint16be` count + `player_`/`score_`/`ping_`/`team_`), and team (`uint16be` count + `team_t`/`score_t`) sections. Sent periodically every `60,000 ms`, on state change (throttled to `>= 10,000 ms`), and on challenge retry (`statechanged = 3` every `10,000 ms`, max `3` retries). |
| `0x04` | `PACKET_ADDERROR` | Validates 4-byte instance key and reports error code + message. |
| `0x06` | `PACKET_CLIENT_MESSAGE` | Validates 4-byte instance key and replies `0x07` (`PACKET_CLIENT_MESSAGE_ACK`). |
| `0x08` | `PACKET_KEEPALIVE` | Server → `s1.master.hosthpc.com:27900`: 5-byte datagram (`0x08 <4-byte server_instance_key>`) sent every `20,000 ms` (`FUN_0052ccf0`). |

#### Registered QR2 Server Keys (`haloceded.exe:0x005711b8`)

| Key ID | Name | Type | Description |
| --- | --- | --- | --- |
| `0x01` | `hostname` | string | Server name (default `"HALO SERVER"`). |
| `0x02` | `gamename` | string | Game identifier (`"halom"`). |
| `0x03` | `gamever` | string | Game version string (e.g., `"01.00.10.0621"`). |
| `0x04` | `hostport` | string | Game UDP port (e.g., `"2302"`). |
| `0x05` | `mapname` | string | Current map name. |
| `0x06` | `gametype` | string | `CTF`, `Slayer`, `Oddball`, `King`, or `Race`. |
| `0x07` | `gamevariant` | string | Active game variant name. |
| `0x08` | `numplayers` | int | Current connected player count. |
| `0x0A` | `maxplayers` | int | Maximum player slots (`>= 1`). |
| `0x0B` | `gamemode` | string | `"openplaying"` or `"exiting"`. |
| `0x0C` | `teamplay` | int | `0` (FFA) or `1` (team game). |
| `0x0D` | `fraglimit` | int | Score/frag limit. |
| `0x13` | `password` | int | `0` (open) or `1` (password required). |
| `0x33` | `dedicated` | int | `1` if dedicated server. |
| `0x34` | `player_flags` | string | Formatted player flags. |
| `0x35` | `game_flags` | int | Gametype-specific bitmask. |
| `0x36` | `game_classic` | int | `1` if classic mode enabled. |

Player keys include `0x15` (`player_` name) and `0x19` (`team_` index), plus gametype-specific keys (`score_`, `ping_`, etc.).

#### Legacy GameSpy QR1 / `\query` Direct IP Join (`buf[0] == 0x5C`)

Retail `haloce.exe` sends a 6-byte ASCII `\query` datagram (`5C 71 75 65 72 79`) on Direct IP join. In `haloceded.exe`, `FUN_0052ca70` checks `buf[0] == '\\'` (`0x5C`) and dispatches unconditionally to `FUN_0052c930` (the command text after `\` is not parsed; any datagram beginning with `0x5C` produces the same response):

- **Header:** None. Begins directly with `\` (`0x5C`).
- **Delimiter:** `\` (`0x5C`) between every key and value (`FUN_0052bfb0` copies each string + `\0`, and `FUN_0052c680` overwrites the trailing `\0` with `0x5C`).
- **Sections (in order):**
  1. Server keys (`keytype = 0`), in `haloceded.exe` wire order:
     `hostname`, `gamever`, `hostport`, `maxplayers`, `password`, `mapname`, `dedicated`, `gamemode`, `game_classic`, `numplayers`, `gametype`, `teamplay`, `gamevariant`, `fraglimit`, `player_flags`, `game_flags`.
  2. Player keys (`keytype = 1`), formatted as `<key><index>` (e.g. `player_0`, `score_0`, `ping_0`, `team_0`). Omitted when `numplayers == 0`.
  3. Team keys (`keytype = 2`), formatted as `<key><index>`.
- **Trailer:** `\final\\queryid\1.1` — `FUN_0052c930` appends `"final\\\\queryid\\1.1"` via `FUN_0052bfb0` and then decrements `outbuf->len` by `1` to strip the trailing `\0`. There is **no** trailing null byte on the wire.

Example response (0 players, captured verbatim from `haloceded.exe`; note `hostport` is populated with the bound UDP port, e.g. `2302`, in `server/src/net/qr1.ts`):
```text
\hostname\My Halo CE Server\gamever\01.00.10.0621\hostport\\maxplayers\16\password\0\mapname\bloodgulch\dedicated\1\gamemode\openplaying\game_classic\0\numplayers\0\gametype\Slayer\teamplay\0\gamevariant\Slayer\fraglimit\25\player_flags\1128271876,2\game_flags\26\final\\queryid\1.1
```

### 2.3 `gsseckey` Challenge-Response (Modified RC4 + GameSpy Base64)

When answering `PACKET_CHALLENGE` (`0x01`), the server encrypts the null-terminated challenge payload (excluding the trailing `\0`) with secret key `"e4Rd9J"` using **modified RC4**, where the PRGA adds the **plaintext byte** `b` to index `x`:

```python
def gsseckey_encrypt(secret_key: bytes, challenge: bytes) -> bytes:
    s = list(range(256))
    klen = len(secret_key)
    j = 0
    for i in range(256):
        j = (j + s[i] + secret_key[i % klen]) & 0xFF
        s[i], s[j] = s[j], s[i]

    out = bytearray(challenge)
    x = 0
    y = 0
    for i, b in enumerate(out):
        x = (x + b + 1) & 0xFF   # Modified RC4: includes plaintext byte b
        y = (y + s[x]) & 0xFF
        s[x], s[y] = s[y], s[x]
        out[i] = s[(s[x] + s[y]) & 0xFF] ^ b
    return bytes(out)
```

The ciphertext is then encoded with **GameSpy Base64**: standard alphabet (`A-Z`, `a-z`, `0-9`, `+`, `/`), except trailing incomplete 3-byte blocks are **zero-padded** (emitting `'A'`, never `'='`), and the result is null-terminated.

### 2.4 SB2 Server Browser List Protocol (TCP `28910`)

#### Request Framing (Client → `s1.ms01.hosthpc.com:28910`)

Generate an 8-byte printable ASCII `validate` key (`0x21`–`0x7D`). Send:

```text
Offset  Size  Field
0x00    2     total_len (uint16 BE)
0x02    1     0x00                    (list request type)
0x03    1     0x01                    (protocol version)
0x04    1     0x03                    (encoding version / enctype 2)
0x05    4     game_version (uint32)
0x09    var   gamename\0              ("halom\0")
...     8     validate[8]
...     var   filter\0                (SQL-like filter, e.g. "")
...     var   fields\0                (e.g. "\hostname\mapname\numplayers\...")
...     4     options (uint32 BE)     (flags bitmask)
...     0/4   srcip                   (present if options & 0x08)
...     0/4   maxservers              (present if options & 0x80)
```

#### Response Header & EnctypeX Stream Cipher

The server response begins with an obfuscated header whose length is:

```c
init_len  = (buf[0] ^ 0xEC) + 2;
key_len   = buf[(buf[0] ^ 0xEC) + 1] ^ 0xEA;
total_hdr = init_len + key_len;
```

Mix `server_key = buf[init_len : init_len + key_len]` into the 8-byte `validate` key with secret key `"e4Rd9J"`:

```python
def sb2_derive_key(secret_key: bytes, validate: bytearray, server_key: bytes) -> bytes:
    klen = len(secret_key)
    for i, sb in enumerate(server_key):
        idx = (secret_key[i % klen] * i) & 7
        validate[idx] ^= validate[i & 7] ^ sb
    return bytes(validate)
```

Initialize a 261-byte (`0x105`) stream cipher state `s`:
- `s[0..255]`: permutation initialized to `0..255`, then shuffled from `i = 255` down to `0` using the derived key:

```python
def sb2_init_state(key: bytes) -> bytearray:
    s = bytearray(261)
    for i in range(256):
        s[i] = i
    if not key:
        return s
    klen = len(key)
    kpos = 0
    acc = 0
    for i in range(255, -1, -1):
        if i == 0:
            swap_idx = 0
        else:
            mask = 1
            while mask < i:
                mask = (mask << 1) | 1
            tries = 0
            while True:
                acc = (acc + s[acc] + key[kpos]) & 0xFF
                kpos += 1
                if kpos >= klen:
                    kpos = 0
                    acc = (acc + klen) & 0xFF
                swap_idx = acc & mask
                tries += 1
                if tries > 11:
                    swap_idx %= i
                if swap_idx <= i:
                    break
        s[i], s[swap_idx] = s[swap_idx], s[i]
    s[0x100] = s[1]
    s[0x101] = s[3]
    s[0x102] = s[5]
    s[0x103] = s[7]
    s[0x104] = s[0]
    return s
```

Decrypt each subsequent byte `c` of the TCP stream:

```python
def sb2_decrypt_byte(s: bytearray, c: int) -> int:
    s[0x101] = (s[0x101] + s[s[0x100]]) & 0xFF
    s[0x100] = (s[0x100] + 1) & 0xFF
    t = s[s[0x104]]
    s[s[0x104]] = s[s[0x101]]
    s[s[0x101]] = s[s[0x103]]
    s[s[0x103]] = s[s[0x100]]
    s[s[0x100]] = t
    s[s[0x102]] = (s[s[0x102]] + s[t]) & 0xFF
    p1 = s[(s[s[0x103]] + s[s[0x101]] + s[s[0x104]]) & 0xFF]
    p2 = s[(s[s[0x102]] + s[s[0x100]]) & 0xFF]
    out = s[p1] ^ p2 ^ c
    s[0x103] = out
    s[0x104] = c
    return out
```

The decrypted stream consists of:
1. **Header:** 4-byte `public_ip` + 2-byte `default_port` (`-1` indicates an error string follows).
2. **Field Table:** 1-byte field count + `(type, name\0)` descriptors.
3. **Popular Values:** 1-byte count + null-terminated strings.
4. **Server Entries:** Repeated variable-length server records terminated by sentinel IP `0xFF 0xFF 0xFF 0xFF`:
   - `+0x00` (1 B): `flags` bitmask.
   - `+0x01` (4 B): `public_ip` (IPv4 bytes; `0xFF 0xFF 0xFF 0xFF` ends the list).
   - If `flags & 0x02`: `+4` B `private_ip` (IPv4).
   - If `flags & 0x08`: `+4` B extra IP/value.
   - If `flags & 0x10`: `+2` B `private_port` (`uint16` BE).
   - If `flags & 0x20`: `+2` B `public_port` (`uint16` BE).
   - If `flags & 0x40`: variable inline field values (decoded against the field table from step 2).
   - If `flags & 0x80`: variable popular-value indexed fields (indexed into the table from step 3).

### 2.5 GameSpy CD-Key Validation (`gcd`, UDP `29910`)

All `gcd` UDP datagrams exchanged between the dedicated server and `s1.master.hosthpc.com:29910` (reusing the game/QR2 UDP socket) are **XOR-obfuscated in place** with the repeating 7-byte ASCII key `"gamespy"`:

```python
def gcd_xor(data: bytes) -> bytes:
    key = b"gamespy"
    return bytes(b ^ key[i % 7] for i, b in enumerate(data))
```

Because every plaintext `gcd` message begins with `\` (`0x5C`), the first wire byte is always `0x5C ^ 0x67 = 0x3B` (`';'`).

#### Client 72-Byte Response Format (in Join Packet `0x0e`)

```text
response[0..31]  = lowercase hex MD5(normalized_cdkey)                                // 32 chars
response[32..39] = client_challenge (8-char random hex/alphanumeric nonce)            //  8 chars
response[40..71] = lowercase hex MD5(cdkey_hash + server_challenge + client_challenge)// 32 chars
```

The server verifies `strlen(response) >= 72` (`0x48`) and rejects duplicate active 32-byte `cdkey_hash` values locally (`"Bad CD Key"` / `"CD Key in use"`).

#### Master Auth Messages (XORed with `"gamespy"`)

| Direction | Plaintext Format | Behavior |
| --- | --- | --- |
| Server → Master | `\auth\\pid\%d\ch\%s\resp\%s\ip\%d\skey\%d` | Authenticate joining client (`pid = 793`). |
| Server → Master | `\disc\\pid\%d\cd\%s\ip\%d` | Notify master that client disconnected. |
| Server → Master | `\uon\\skey\%d` / `\uoff\\skey\%d` | Reply to `\ison\` query. |
| Server → Master | `\ucount\%d` | Reply to `\ucount\` query. |
| Master → Server | `\uok\` (`skey`, `cd`) | Marks client validated (`state = 1` → `3`). |
| Master → Server | `\unok\` (`skey`, `cd`, `errmsg`) | Marks client invalid (`state = 2`). |
| Master → Server | `\ison\` (`skey`, `cd`) | Queries whether client is currently active. |
| Master → Server | `\ucount\` (`pid`) | Queries active client count. |

Pending `\auth\` requests are retransmitted every **2000 ms**. After **3 attempts** without a reply, the server **fails open** (`"Validation Timeout"`).

---

## 3. Session Lifecycle

### 3.1 Pre-Game Join Request (`0x0e`, Channel 0, Class `3`)

`message_client_join_game_request_packet` (144-byte wire payload + version byte + type byte `0x0E`):

| Wire Offset | Field Type | Count | Purpose |
| --- | --- | --- | --- |
| `0x00` | `bytes` | `16` | Hardcoded 16-byte ASCII constant `"message in a bot"`. |
| `0x10` | `wchar_t` BE | `9` | Server password (`wchar_t[9]`, 18 bytes). |
| `0x22` | `bytes` | `73` | Null-terminated 72-byte GameSpy CD-key `response` string. |
| `0x6B` | `bytes` | `1` | Player flag / team byte. |
| `0x6C` | `wchar_t` BE | `12` | Player name (`wchar_t[12]`, 24 bytes). |
| `0x84` | `uint16` BE | `1` | `color0`: profile armor color index (`0..17`, or `0xffff` = unassigned; `haloceded.exe:0x004ca120`). |
| `0x86` | `uint16` BE | `1` | `color1`: profile icon index. |
| `0x88` | `bytes` | `4` | 4-byte metadata. |
| `0x8C` | `uint32` BE | `1` | Dynamic map checksum cyclically XORed with the challenge from Channel 0 `0x04`. |

Server validation order:
1. Server state must be `0` (loading) or `1` (active), and accepting clients.
2. If client slot already has bit `1` (`0x02`) set, ignore as duplicate join.
3. Dynamic `.map` checksum (see §3.2) cyclically XORed with the ASCII `challenge` string received in Channel 0 packet `0x04` must match payload offset `0x8C`; else reject with `0x00`.
4. 16-byte key at offset `0x00` must equal `"message in a bot"`; else reject with `0x01`.
5. Password must match (first 8 `wchar_t` chars) if password required; else reject with `0x02`.
6. Admission / slot-availability check; else reject with `0x03` (`GAME FULL`).
7. Ban / CD-key check; else reject with `0x06` (`BANNED`).

### 3.2 Dynamic `.map` Checksum

Each `.map` file (header `0x800` bytes, little-endian) is validated:
- Offset `0x000`: `head_magic == 0x68656164` (`"daeh"`)
- Offset `0x004`: `version == 0x261` (609, Halo CE)
- Offset `0x008`: `0 <= file_size <= 0x18000000`
- Offset `0x010`: `tag_data_offset`; Offset `0x014`: `tag_data_size`
- Offset `0x020`: `map_name` (32-byte null-terminated ASCII)
- Offset `0x7FC`: `foot_magic == 0x666F6F74` (`"toof"`)

Tag data is mapped at virtual base `0x40440000` (`file_offset = va - 0x40440000`). Read `tag_table_va` (`+0x00`), `scenario_tag_id` (`+0x04`, index = `& 0xFFFF`), `model_data_offset` (`+0x14`), and `model_data_size` (`+0x20`). Inside the scenario tag (`0x20`-byte table entries, `scenario_va` at `+0x14`), read `bsp_count` (`+0x5A4`) and `bsp_array_va` (`+0x5A8`). Each `0x20`-byte BSP entry holds `bsp_offset` (`+0x00`) and `bsp_size` (`+0x04`).

Compute the running standard reflected CRC-32 with initial `crc = 0xFFFFFFFF` and **no final XOR** outside each update:

```python
crc = zlib.crc32(chunk, crc ^ 0xFFFFFFFF) ^ 0xFFFFFFFF
```

Feed chunks in this strict order:
1. Every BSP section `0 .. bsp_count - 1`.
2. Model data (`[model_data_offset : model_data_offset + model_data_size]`).
3. Tag data (`[tag_data_offset : tag_data_offset + tag_data_size]`).

The resulting `uint32` (e.g., `bloodgulch.map` = `0x7B309554`, `beavercreek.map` = `0x07B3876A`, `boardingaction.map` = `0xF4DEEF94`, `sidewinder.map` = `0xBD95CF55`) is cyclically XORed in **little-endian byte order** with the ASCII `challenge` string received in Channel 0 packet `0x04` for `max(4, len(challenge))` iterations, and the resulting `uint32` is transmitted **big-endian** in `0x0e` offset `0x8C`:

```python
def xor_map_checksum(checksum: int, challenge: bytes) -> int:
    if not challenge:
        return checksum
    buf = bytearray(checksum.to_bytes(4, "little"))
    iters = max(4, len(challenge))
    c_idx = 0
    for i in range(iters):
        buf[i & 3] ^= challenge[c_idx]
        c_idx = (c_idx + 1) % len(challenge)
    return int.from_bytes(buf, "little")
```

### 3.3 Server Acceptance, Initial World Snapshot & First Spawn `[Verified: haloceded.exe:0x004cd230, 0x004ca570, 0x004d1b70, 0x004ca2f0, 0x004ca230, 0x004d4840, 0x004ca4f0, 0x004cc440]`

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    S->>C: Ch0 0x04 (server challenge & map_name)
    C->>S: Ch0 0x0e (join request, class 3)
    Note over S: Validate checksum, hash, password, slots, bans
    S->>C: Ch1 0x21 (server info & 16-slot initial roster)
    S->>C: Ch0 0x0a (begin game confirmation, class 2)
    Note over C: Load map & precache assets (sets DAT_006b47b0 = 1)
    C->>S: Ch0 0x1a (client loaded / ready, class 5)
    Note over S: Set slot bit 2 (0x04) ready; set server_state = 1 when all active slots ready
    S->>C: Ch1 0x36 (MOTD, unicast, reliable prio 3)
    S->>C: Ch1 0x20 (Pass 1, mask 0x04: all server-owned weapons FIRST)
    S->>C: Ch1 0x1d/0x1c/0x1f/0x1e (Pass 2, mask 0x2b: bipeds, vehicles, equipment, projectiles)
    S->>C: Ch1 0x07 + 0x25/0x27/0x28 (prio 1) + 0x15 (hf=0) + 0x08 (per existing ready player)
    S->>C: Ch1 0x10..0x14 (active gametype scoreboard, vtable +0x90)
    S->>C: Ch1 0x07 + 0x15 (hf=0) (broadcast new player to all ready clients incl. self)
    Note over S: No "snapshot complete" packet; periodic unreliable 0x26/0x23/0x24/0x05 begin next tick
    S->>C: Ch1 0x20 (weapons) + 0x1d (biped) + 0x08 (bind) (next respawn tick)
    C->>S: Ch1/2 0x0d (client input updates)
    S->>C: Ch1/2 0x23 / 0x24 / 0x26 / 0x29 (periodic state updates)
```

> **Pre-Game `CH1 0x22` (`parameters_protocol`) Is Compiled Off in Retail & Must NOT Be Sent:**
> - In retail `haloce.exe`, `FUN_004ef910` (the `CH1 0x22` handler) is gated on `DAT_006b8240 == 1`, which is permanently `0` (0 writes in the binary). Likewise, retail `haloceded.exe:FUN_004d89f0` is gated on `DAT_00620a10 == 0` and **never transmits `0x22`**.
> - If a custom server sends `CH1 0x22`, `FUN_004ef910` returns without calling `FUN_004efea0`/`FUN_004eff80`, leaving `local_97 == 0` so `FUN_004decc0` invokes `FUN_004dc740` and returns `0`. When `0x22` and `0x21` split across client frames in `FUN_004de5d0` (common over WAN jitter, often masked on localhost), the client intermittently disconnects with GT2 `0x68` ("Lost network connection.").
> - **Pre-ready Channel 1 Gate (`server/src/game/pregame.ts`):** Before `CH0 0x1a` (`ready`) is received, all outbound Channel 0 frames (`outer_mode == 0`) are permitted, while outbound Channel 1 frames (`outer_mode == 1`, reliable and unreliable) are strictly gated to **`CH1 0x21` (Server Info) only**.

Exact `haloceded.exe` post-`CH0 0x1a` sequence (`FUN_004cd230` → `FUN_004ca570`):
1. **Mark slot ready & send MOTD:** Sets client slot bit `2` (`*(uint16 *)(slot + 0xe) |= 0x04`), immediately enabling broadcasts via `FUN_004cc440` (which gates on `(flags & 0x06) == 0x06`), then sends **`0x36` (MOTD)** unicast (`FUN_004d1b70` → `FUN_004cc2f0`, Ch1 reliable, prio `3`).
2. **Server state & player registration:** If `server_state != 1` and all active client slots (`0..15`) have bit `2` (`0x04`) set, sets `server_state = 1`. Registers the joining machine's player(s), sets `*(uint8 *)(slot + 0x50) = 1`, and adds them to the `0x15` stats table (`DAT_005bd898`).
3. **Initial World Snapshot (`FUN_004ca2f0`, unicast to joining client):**
   - **Pass 1 (`FUN_004ca230`, `object_type_mask = 0x04`):** Iterates all server-owned (`obj+0x04 == 0`) **`weapon` (`0x20`)** objects first (Ch1 reliable, prio `3`), ensuring weapon `object_index` slots exist before vehicles (`0x1c`) and player binds (`0x08`).
   - **Pass 2 (`FUN_004ca230`, `object_type_mask = 0x2b`):** Iterates all server-owned (`obj+0x04 == 0`) **`biped` (`0x1d`), `vehicle` (`0x1c`), `equipment` (`0x1f`), and `projectile` (`0x1e`)** objects in object-table order (Ch1 reliable, prio `3`).
   - **Existing ready players:** For each other ready machine (`(other_slot+0xe & 0x04) != 0`), sends **`0x07`** (`FUN_00471f70`, prio `3`), **`0x25` + `0x27` + `0x28`** (`FUN_004d4840`, Ch1 reliable, prio `1` baseline sync), **`0x15`** (`FUN_00461540(0)`, `hf = 0` full stats, prio `3`), and—only if the player has a live, non-dead unit (`unit != -1 && (unit+0x106 & 0x04) == 0`)—**`0x08`** (`FUN_00472020`, prio `3`).
   - **Gametype scoreboard:** Calls `(*(code **)(DAT_005f5554 + 0x90))(0, client_machine)` to send **`0x10`–`0x14`** (Ch1 reliable).
4. **Broadcast new player (`FUN_004ca4f0`):** Broadcasts **`0x07`** (`FUN_00471f70` → `FUN_004cc440`) and **`0x15`** (`FUN_00461540(0)`, `hf = 0`) for the newly joined player to **all** ready clients (including the joining client itself).
5. **No "snapshot complete" sentinel:** Neither Channel 0 nor Channel 1 has a "snapshot complete" packet. Periodic unreliable updates (`0x26` via `FUN_004d4af0` → `FUN_004cc440`, `0x23`/`0x24` via `FUN_004d4290` → `FUN_004cc2f0`, `0x05`, etc.) begin on the next server tick once slot bit `2` (`0x04`) is set; the new player's own biped spawn (`0x20` + `0x1d` + `0x08` via `FUN_00472440`) occurs asynchronously on a subsequent tick.

> **Intentional Server Improvements vs. Retail (`server/`):**
> - **Immediate post-`CH0 0x1a` join snapshot spawn:** Immediately after sending the initial world snapshot and broadcasting the new player's `0x07` + `0x15`, `server/` spawns the joining player's weapons (`0x20`), biped (`0x1d`), and unit bind (`0x08`) within the same join flow rather than waiting for a subsequent respawn tick, reducing join-to-playable latency.
> - **Full-update (`hf = 0`) strategy:** For state updates where retail uses `hf = 1` delta compression (`0x03`, `0x04`, `0x05`, `0x15`, `0x26`, `0x29`, `0x2a`, etc.), `server/` intentionally emits full (`hf = 0`) packets to eliminate baseline-desync drops, avoid `0x03` `hf = 1` battery-age quirks, and guarantee stateless recovery after packet loss.
> - **30 Hz `0x29` / `0x2a` remote player updates:** Routes remote player updates (`0x29` on-foot at 30 Hz, and `0x2a` on vehicle sync ticks with `0x26` between them) only to other synced peers, using per-player sequence tracking and `update_tick_count = 1` for smooth remote movement and aim interpolation.

Client slot state flags:
- Bit `1` (`0x02`): Connected / joined (pre-game `0x0e` accepted).
- Bit `2` (`0x04`): Map loaded / in-game ready (set upon Channel 0 `0x1a` class `5` ready packet; cleared on map rotation; gates all `FUN_004cc440` broadcasts).
- Bit `4` (`0x10`): Alternate active/pending connection flag.

### 3.4 PGCR State Machine (`0x16`), `sv_map_reset` (`0x17`) & Map Rotation

Message **`0x16`** (`integer_large`, 32 bits, Channel 1, priority 3) broadcasts the 4-state `game_engine_state`:

| State | Duration | Network Signal | Meaning & Client Action |
| --- | --- | --- | --- |
| `0` | — | — | Active gameplay. `sv_map_reset` (`0x17`) is valid only in this state. |
| `1` | `7.0s` | Broadcast `0x16` (`1`) | **Game Over / Pre-PGCR.** Pause sending `0x0d` inputs. |
| `2` | `5.0s` | Broadcast `0x16` (`2`) + Ch0 packet | **PGCR Active.** Server state transitions `1 -> 2`. |
| `3` | Configurable | Broadcast `0x16` (`3`) | **Post-PGCR / Ready to Cycle.** Transitions to next map (or idle on `sv_end_game`). |

**`sv_map_reset` (`0x17`):** Broadcasts a 1-bit `boolean` hardcoded to `1` on Channel 1, priority 3. Clients stay on the current map, reset local scoreboard/entity state, and keep the GT2 session alive.

**Mid-Session Map Rotation (No GT2 Teardown):**
1. The server preserves all GT2 UDP connections, encryption keys, and client slot identities.
2. It clears each client's map-loaded flag (bit `2`), resets per-match buffers and player slot handles, loads the new map/variant, and sets `server_state = 1`.
3. It sends **Channel 1 bitstream `0x21`** (Server Info & Initial Roster, priority 3) unicast to every connected client with the new map name and game variant, followed by **Channel 0 `0x0a`** (`message_server_begin_game_packet`, flags nibble `0xC`, priority 3) (`FUN_004c9a90`).
4. Clients **must** reset all entity baselines, `0x29`/`0x2a` delta baselines, scoreboard baselines (`0x10`–`0x15`), roster baselines, and input tick counters, then complete the Channel 0 class `5` ready handshake **without** dropping GT2.

### 3.5 Kick, Ban & Rejection Reason Codes (`0x00`–`0x07`)

Numeric rejection codes are **not** placed inside GT2 close packets. Instead, the server sends `message_server_machine_rejected_packet` reliably on **Channel 0, priority 3** (12-bit outer header, flags `0xC`) and schedules a **1000 ms delayed GT2 disconnect** so the packet is acknowledged before teardown.

| Hex | Dec | UI Index (`+0x2b`) | Server Log Label | Meaning / Trigger |
| --- | --- | --- | --- | --- |
| `0x00` | `0` | `43` | `UNKNOWN` | Server not accepting clients / invalid state, **or** map checksum mismatch during `0x0e`. |
| `0x01` | `1` | `44` | `UNKNOWN` | 16-byte challenge/key hash mismatch. |
| `0x02` | `2` | `45` | `BAD PASSWORD` | Incorrect server password. |
| `0x03` | `3` | `46` | `GAME FULL` | Server full / admission check failed. |
| `0x04` | `4` | `47` | `BAD CDKEY` | Invalid / bad CD-key. |
| `0x05` | `5` | `48` | `BAD CDKEY` | Invalid / bad CD-key (grouped with `0x04`). |
| `0x06` | `6` | `49` | `BANNED` | Banned join attempt, `sv_ban`, betrayal auto-ban, or CD-key ban callback. |
| `0x07` | `7` | `50` | `UNKNOWN` | Kicked by server admin (`sv_kick`). |

---

## 4. Bitstream Wire Format & Field Codecs

### 4.1 Bit Ordering & Framing Header

- **Bit order:** **LSB-first** within each byte. Multi-byte integers are little-endian on the wire.
- **No automatic sign extension:** Multi-bit reads produce raw unsigned values.
- **Outer Bitstream Frame Prefix (12 bits):** `frame_len` (11 bits, exact byte length `Math.ceil((12 + msg.bitLength) / 8) & 0x07ff` — a mismatch causes `haloce.exe` to immediately disconnect with `0x68`) + `outer_mode` (`1` bit, always `1` for bitstream messages; `0` selects nibble-shifted Channel 0 framing as defined in [§1.3](#13-channel-0-outer-framing-12-bit-frame-prefix--16-bit-sub-packet-header)). **Routing rule:** always route by `outer_mode` (bit 11 = bit 3 of byte 1), **not** by GT2 reliability (for example, post-`0x1a` `CH0 0x01` keepalive pings are sent unreliable with `outer_mode = 0`, and servers must reply with unreliable 14-byte `CH0 0x03` pongs containing `clientTime` and `serverTime` to prevent timeout).
- **Exact Bitstream Message Order (`haloce.exe:0x004f0250` pack / `0x004efda0`–`0x004f0ba0` unpack, master table `haloce.exe:0x005fba40`, `haloceded.exe:0x005573c0`):**
  1. **Base Message Header (7 bits; 10 bits if debug `parameters.cfg` mode `DAT_006b8240 == 1`):** `header_flag` (1 bit: `0` = full sync / all fields present, `1` = delta sync / presence bitmask follows) + `message_type` (6 bits, `0x00`–`0x38`). Note: messages whose client/server handler only unpacks when `header_flag == 0` (`0x00, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0f, 0x18, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x22, 0x23, 0x24, 0x36, 0x37, 0x38`) **must** be sent with `header_flag = 0` (if received with `header_flag = 1`, the handler calls dummy unpacker `FUN_004eff80` and discards the message).
  2. **Optional `element_count`:** Present **only** when `max_count >= 2` (e.g., `0x26` and `0x35`, both `max_count = 16`). Encoded as `element_count - 1` (`1..max_count` → `0..max_count-1`) using `DAT_005fbb27[max_count]` = `ceil(log2(max_count))` bits (`4` bits for `max_count = 16`, `[Verified: haloce.exe:0x004f0250, 0x004f0780]`). When `element_count > 1`, steps 3–5 repeat per element inside the `FUN_004decc0` loop (`local_9c` `0..element_count-1`) with **no** repeated 7-bit base header or 4-bit count (`[Verified: haloce.exe:0x004decc0]`).
  3. **Optional `num_fields` Presence Bitmask:** Present **only** when `header_flag == 1`. 1 bit per body field (read before the header table for each element in `FUN_004f0980`).
  4. **Optional Header Table:** Present **only** when the descriptor defines a non-empty header table (`H_OBJ`, `H_UNIT`, `H_VEH`, `H_0D`, `H_CTF`, `H_PSTAT`, `H_ACT`, `H_RPOS`, `H_RP`). Header fields are **always** packed/unpacked with `param_2 == 0` (no baseline) in `FUN_004f0510` / `FUN_004f0ba0`.
  5. **Body Fields:** Every field (when `header_flag == 0`, unpacked with `param_2 == 0` via `FUN_004efea0`) or only fields whose presence bit is `1` (when `header_flag == 1`, unpacked with `param_2 != 0` baseline via `FUN_004eff10` / `FUN_004f0ae0`), in descriptor order.
- **`haloce.exe` `FUN_004dc740` & GT2 `0x68` Disconnect Triggers During Join `[Verified: haloce.exe:0x004dc740, 0x004de3d0, 0x004de5d0, 0x004dea80, 0x004decc0, 0x004dd760, 0x004f0780, 0x004f0980, 0x004f0ae0, 0x005b9430, 0x005c1ec0, 0x005bd860]`:**
  - `FUN_004dc740()` does **not** send GT2 `0x68` directly; it sets `*(byte *)(client + 0xf20) = 1` to flag the client connection for teardown. The actual GT2 `0x68` close packet is transmitted on the subsequent GT2 teardown path via `haloce.exe:0x005b9430` (`gt2CloseConnectionHard`) → `0x005c1ec0` (`gti2CloseConnection`) → `0x005bd860` (`gti2SendClosed`).
  - `FUN_004dc740()` has **only 5 callers** in `haloce.exe`: **`FUN_004decc0` (`0x004deddb`)** for Channel 1 bitstream frames, and 4 legacy Channel 0 class `4` handlers (`FUN_004dd160` @ `0x004dd1de`, `FUN_004df5e0` @ `0x004df671`, `FUN_004df690` @ `0x004df710`, `FUN_004df730` @ `0x004df7d3`).
  - **No Channel 1 message handler (`0x36`, `0x1d`, `0x20`, `0x08`, `0x23`, `0x26`, etc.) calls `FUN_004dc740()` directly.** A Channel 1 packet triggers `FUN_004dc740()` (and subsequent GT2 `0x68`) **only** when `FUN_004decc0` hits one of these exact failures:
    1. **Source address mismatch** (`local_cc[0] != *param_3`).
    2. **Base header failure (`FUN_004efda0` → `FUN_004f0780`):** Fewer than `10` bits remaining in the frame (`7`b header + `3`b lookahead, or `13`b if `DAT_006b8240 == 1`), `message_type > 0x38`, or `element_count` outside `1..max_count`.
    3. **Presence mask / header table failure (`FUN_004efe20` → `FUN_004f0980` / `FUN_004f0ba0`):** Bitstream EOF before the presence mask or header table completes.
    4. **Unhandled state/opcode or body-unpack failure (`local_98 != 1 || local_97 != 1` after `FUN_004dd760`):**
       - **Pre-load timing (`DAT_006b47b0 != 1`):** Before the client finishes map load (`DAT_006b47b0 == 1`), `FUN_004dd760` only dispatches `{0x06, 0x0b, 0x0f, 0x1a, 0x21, 0x22, 0x35}` — and `0x22` (`FUN_004ef910`) is compiled off in retail (`DAT_006b8240 == 0`), so sending `0x22` leaves `local_97 == 0` and causes `FUN_004decc0` to call `FUN_004dc740` and return `0` (intermittently triggering `0x68` over WAN when `0x22` and `0x21` split across frames in `FUN_004de5d0`). Sending any in-game snapshot packet (`0x36`, `0x1c`–`0x20`, `0x07`, `0x08`, `0x10`–`0x15`, `0x23`, `0x26`, etc.) before `CH0 0x1a` likewise leaves `local_97 == 0` and triggers teardown. Only `CH1 0x21` should be sent pre-ready.
       - **Server-only opcodes (`0x0d`, `0x34`, `0x37`):** Hit `default:` in `FUN_004dd760`, leaving `local_97 == 0` → `0x68`.
       - **Body codec returns `< 1` (`FUN_004f0ae0` → `FUN_004efea0`/`FUN_004eff10`):** Caused by bitstream EOF (`frame_len` too short or `DAT_00636a08` mode mismatch on Kind 21/22/26 codecs). Note: **`fixed_width_normal_8bit` (`0x004ee380`), `point3d` (`0x004ed930`), and `locality_reference_position` (`0x004ee7e0`) perform NO value-range rejection** and never trigger `0x68` on degenerate angles or coordinates (parallel `forward`/`up` in `0x1d`/`0x20` only degrades basis math in `FUN_004052c0`/`FUN_00401990`).
    5. **Trailing-bytes trap (`FUN_004de5d0`, `while (remaining_bits > 7)`):** If `frame_len` is even 1 byte larger than `ceil((12 + msg_bits) / 8)` (or a `DAT_00636a08` mode mismatch / oversized `Kind 5` string length in `0x004ec7b0` leaves unread bytes), `FUN_004de5d0` starts another loop iteration on the trailing bytes, failing in `FUN_004f0780` (`< 10` bits) or `FUN_004deb00` and triggering `0x68`.
- **`DAT_00636a08` (`haloce.exe`) / `DAT_005ac3e0` (`haloceded.exe`) Mode Switch Inventory (`[Verified: haloce.exe:0x00636a08, haloceded.exe:0x005ac3e0]`):**
  - **All Xrefs (`10` in `haloce.exe`, `11` in `haloceded.exe`):**
    - Writers (`2` each): client challenge `0x04` handler (`FUN_004df050` @ `0x004df0de` / `FUN_004c6460` @ `0x004c64ee`: `mode = (uint)(sv_public == 1)`) and host startup (`FUN_004e7730` @ `0x004e7799` / `FUN_004cf2e0` @ `0x004cf383`).
    - Readers (`8` in `haloce.exe`, `9` in `haloceded.exe` — Ghidra missed the disassembly xref at `haloce.exe:0x004ee1c0` corresponding to `haloceded.exe:0x004d7350`):
      1. **Kind 21 Spherical Normal (`fixed_width_normal_4bit` `0x00635d30`, `fixed_width_normal_8bit` `0x00630a68`, `fixed_width_normal_16bit` `0x00635da8`):** pack `0x004ee1c0` (`0x004d7350`), unpack `0x004ee380` (`0x004d7510`).
      2. **Kind 22 Locality Reference Position (`locality_reference_position` `0x006314b0`):** pack `FUN_004ee4f0` @ `0x004ee5a6, 0x004ee71a` (`FUN_004d7680` @ `0x004d7736, 0x004d78aa`), unpack `0x004ee7e0` → `0x004ee8d0` (`FUN_004d7970` @ `0x004d7a60`).
      3. **Kind 26 Quantized 3D Velocity (`translational_velocity` `0x00630e60`, `angular_velocity` `0x006311e8`):** pack `0x004eef90` @ `0x004eef9e` (`0x004d8120` @ `0x004d812e`), quantize helper `FUN_004eedb0` @ `0x004eedb0` (`FUN_004d7f40`), unpack `FUN_004ef1a0` @ `0x004ef1ac` (`FUN_004d8330` @ `0x004d833c`), dequantize helper `FUN_004eec80` @ `0x004eec84` (`FUN_004d7e10`).
  - **No other codec in `haloce.exe` or `haloceded.exe` branches on `DAT_00636a08` / `DAT_005ac3e0`.**
- **`param_2` (Baseline) Wire-Format Rules (`[Verified: haloce.exe:0x006359a8]` Kind `0..26` master table):**
  - On **pack (`+0x50`)**, scalar/fixed-width codecs (`Kind 0, 1, 2, 5, 6, 13, 17, 18, 19, 20, 21, 23, 24, 25`) return `0` bits when `param_2 != 0` and the value (or quantized value) matches `*param_2`, causing `FUN_004f06f0` to clear that field's bit in the message's `num_fields` presence mask; on **unpack (`+0x54`)**, once selected by a `1` presence bit, those codecs ignore `param_2` and read their fixed/length-prefixed width.
  - **Only 5 codec kinds change their internal wire bit layout when `param_2 != 0` vs `param_2 == 0`:**
    1. **Kind 8 (`FUN_004eca20` / `FUN_004ecc20` — fixed-size arrays):** `param_2 == 0` writes/reads all `N` elements (`param_2 = 0` per element) with **no** mask; `param_2 != 0` prefixes an `N`-bit presence mask followed only by changed elements (recursively passing `&baseline[i]`).
    2. **Kind 9 (`FUN_004eced0` / `0x004ed0d0` — composite structs `network_map`, `game_variant`, `universal_variant`, `network_player`):** `param_2 == 0` writes/reads all `M` subfields (`param_2 = 0` per subfield) with **no** mask; `param_2 != 0` prefixes an `M`-bit subfield presence mask followed only by changed subfields (recursively passing `baseline + sub_off`).
    3. **Kind 10 (`0x004ed320` / `0x004ed350` — pointer wrapper `hud_chat_message_ptr`):** dereferences `param_2 ? *(void **)param_2 : NULL` and forwards to target codec (`0x0062e388` Kind 6).
    4. **Kind 14 & 15 (`FUN_004ed6a0` / `FUN_004ed930` — `point3d`, `vector3d`, `vector2d`):** `param_2 == 0` writes/reads `dim × 32` raw float bits (`96`b or `64`b, no mask); `param_2 != 0` prefixes a **`dim`-bit axis presence mask** (`3` bits for `point3d`/`vector3d`, `2` bits for `vector2d`, `|delta| > 0.0001f` per axis) followed by `32` bits per changed axis (`0` bits total on pack if all axes unchanged).
    5. **Kind 22 (`FUN_004ee4f0` / `0x004ee7e0` — `locality_reference_position`) & Kind 26 (`0x004eef90` / `FUN_004ef1a0` — `translational_velocity`, `angular_velocity`):**
       - **`locality_reference_position`:** `param_2 == 0` has **no** flag bit (`93`b when `DAT_00636a08 == 0`, `75`b when `== 1`); `param_2 != 0` prefixes a **1-bit `is_absolute` flag** (`1` = `93`b/`75`b absolute → `94`b/`76`b total; `0` = `30`b 3-axis signed 9-bit delta → `31`b total, emitted by `FUN_004ee4f0` only when `DAT_00636a08 == 1` and all `|dx_i| <= 8.0f`; `0` bits if Euclidean 3D distance `<= 0.01f`).
       - **`translational_velocity` / `angular_velocity`:** `param_2 == 0` prefixes the **1-bit zero-preset flag** (`1` = `(0,0,0)` in `1` bit total; `0` = `3 × 31`b = `94`b total when `DAT_00636a08 == 0`, or `3 × 16`b = `49`b total when `== 1`); **`param_2 != 0` OMITS the 1-bit preset flag entirely** (`0x004eefcc` / `0x004ef1d5`), writing `0` bits on pack if all 3 quantized integers match baseline, or raw **`93` bits** (`DAT_00636a08 == 0`) / **`48` bits** (`DAT_00636a08 == 1`) with no preset bit!

### 4.2 Primitive & Packed Field Codecs `[Verified: haloce.exe:0x006359a8, haloceded.exe:0x005573c0]`

| Codec Name (`haloce.exe` VA) | Kind | Wire Width | Encoding / Bit Layout & `DAT_00636a08` / `param_2` Rules |
| --- | --- | --- | --- |
| `boolean` (`0x00622950`) | `2` | `1` bit | `0` or `1` (`0x004ec5c0` / `0x004ec600`). |
| `fixed_width_1bit` (`0x006336c0`) | `20` | `1` bit | Quantized normalized float in `[0.0, 1.0]` (`cfg 0x006336b8`: `bits=1, max_q=1`; `0x004ede10` / `0x004edec0`). |
| `remote_player_action_update_baseline_id` (`0x00634f28`) | `0` | **`1` bit** | **1-bit** rolling baseline ID (`0..1`). `[Verified: haloce.exe:0x00634f20, haloceded.exe:0x005aa8f8]` (`Kind 0 subType = 3` → jump table `0x004ec49b` reads `MOV EAX, 0x1` bit, **not** 3 bits). |
| `fixed_width_grenade_index` (`0x00633790`) | `25` | `2` bits | `((idx == -1 ? 1 : 0) << 1) \| (idx & 1)` (`0x004eebe0` / `0x004eec40`; unpacks `-1` if bit 1 is set). |
| `fixed_width_3bits` (`0x00635cb8`) | `20` | `3` bits | Quantized normalized float in `[0.0, 1.0]` (`cfg 0x00635cb0`: `bits=3, max_q=7`, `q = clamp(round(val * 7.0), 0, 7)`, unpacks `q / 7.0f`; `0x004ede10` / `0x004edec0`). |
| `fixed_width_weapon_index` (`0x00633728`) | `24` | `3` bits | `((idx == -1 ? 1 : 0) << 2) \| (idx & 3)` (`0x004eeb30` / `0x004eeb90`; unpacks `-1` if bit 2 is set). |
| `remote_player_update_sequence_number` (`0x00634f98`) | `0` | **`3` bits** | **3-bit** rolling sequence number (`0..7`). `[Verified: haloce.exe:0x00634f90, haloceded.exe:0x005aa968]` (`Kind 0 subType = 4` → jump table `0x004ec4b5` reads `MOV EAX, 0x3` bits, **not** 4 bits). |
| `digital_throttle` (`0x00633650`) | `23` | `4` bits | Delta-suppressed if quantized 4-bit nibble unchanged (`0x004eea70` / `0x004eeae0`). Bit 3 (`0x8`): fwd (`> +0.0001f`); Bit 2 (`0x4`): back (`< -0.0001f`); Bit 1 (`0x2`): left (`> +0.0001f`); Bit 0 (`0x1`): right (`< -0.0001f`). |
| `player_index` (`0x00622ac0`) | `13` | `5` bits | 1-based network player index (`1..16`; `0` = NONE). `[Verified: haloce.exe:0x00622a90, 0x004ed3e0]` (`cfg[0] = 17`, `DAT_005fbb28[17] = 5` bits). |
| `local_player_update_sequence_number` (`0x00634eb8`) | `0` | `5` bits | 5-bit local sequence number (`cfg 0x00634eb4`: `Kind 0 subType = 5` → `5` bits). |
| `update_tick_count` (`0x00633558`) | `0` | `5` bits | 5-bit tick delta (`cfg 0x00633550`: `Kind 0 subType = 5` → `5` bits). |
| `fixed_width_6bits` (`0x00631740`) | `20` | `6` bits | Quantized normalized float in `[0.0, 1.0]` (`cfg 0x00631734`: `bits=6, max_q=63`, `q = clamp(round(val * 63.0), 0, 63)`, unpacks `q / 63.0f`; `0x004ede10` / `0x004edec0`). |
| `update_id` (`0x006334e8`) | `0` | `6` bits | 6-bit update ID (`cfg 0x006334e0`: `Kind 0 subType = 6` → `6` bits). |
| `grenade_counts` (`0x00635c48`) | `19` | `6` bits | 2-byte `(int8 frag, int8 plasma)` struct packed as `((frag << 3) \| (plasma & 7))` (`0x004edf20` / `0x004edf70`). |
| `integer_small` (`0x006229b8`) | `0` | `8` bits | Raw 8-bit integer (`cfg 0x0068cd40`: `Kind 0 subType = 0` → `8` bits). |
| `damage_data_flags` (`0x00622810`) | `17` | `8` bits | 8 enabled flag bits (`cfg 0x006227e8`: `count = 8`, all 8 wire-enabled; `0x004edbd0` / `0x004edcd0`). |
| `object_index` (`0x00622698`) | `13` | `9` bits | 1-based network object index (`1..511`; `0` = NONE). `[Verified: haloce.exe:0x00622668, haloceded.exe:0x00598020]` (`cfg[0] = 511`, `DAT_005fbb28[511] = 9` bits). |
| `control_flags` (`0x006335e8`) | `17` | **`10` bits** | **10 wire-enabled bits** from a 15-bit unit control mask (`cfg 0x006335c0`, see table below). |
| `integer_medium` (`0x00622a28`) | `0` | `16` bits | Raw 16-bit integer (`cfg 0x00622a20`: `Kind 0 subType = 1` → `16` bits). |
| `fixed_width_normal_4bit` (`0x00635d30`) | `21` | `40`b (`DAT_00636a08==0`) / `8`b (`DAT_00636a08==1`) | `[Verified: haloce.exe:0x00635d20, haloceded.exe:0x005ab6f8]` Registered Kind 21 codec (unused by Channel 1 descriptors `0x00`–`0x38`). Uses `0x004ee1c0` / `0x004ee380`: `2 × 20` bits (`max_q = 0xfffff`) when `DAT_00636a08 == 0`, or `2 × 4` bits (`max_q = 15`) when `DAT_00636a08 == 1`. |
| `fixed_width_normal_8bit` (`0x00630a68`) | `21` | `40`b (`DAT_00636a08==0`) / `16`b (`DAT_00636a08==1`) | `[Verified: haloce.exe:0x00630a58, 0x004ee1c0, 0x004ee380]` **Negotiated together with `locality_reference_position` and velocity codecs by Channel 0 `0x04` `payload[8]` (`sv_public` → `FUN_004df050` `DAT_00636a08 = (sv_public == 1)`):** When `DAT_00636a08 == 0`, reads two **20-bit** angles `(q1, q2)` in `0..0xfffff` (`40` bits). When `DAT_00636a08 == 1`, reads two **8-bit** angles in `0..0xff` (`16` bits). Pack (`0x004ee1c0`): `q1 = clamp(round((ang1 / pi) * max_q), 0, max_q)`, `q2 = clamp(round(((ang2 + pi/2) / (2*pi)) * max_q), 0, max_q)`. Unpack (`0x004ee380`): `ang1 = (q1 / max_q) * pi`, `ang2 = (q2 / max_q) * 2*pi - pi/2`; unit vector `(cos(ang2)*sin(ang1), sin(ang2)*sin(ang1), cos(ang1))` (terms in `(-0.0001f, +0.0001f)` clamped to `0`). **All `DAT_00636a08`-switched codecs MUST use the same mode; `FUN_004de5d0` loops while `remaining_bits > 7`, triggering `FUN_004dc740` (`0x68` disconnect) on any byte-length mismatch.** |
| `fixed_width_normal_16bit` (`0x00635da8`) | `21` | `40`b (`DAT_00636a08==0`) / `32`b (`DAT_00636a08==1`) | `[Verified: haloce.exe:0x00635d98, haloceded.exe:0x005ab770]` Same Kind 21 spherical normal encoding (`0x004ee1c0` / `0x004ee380`). **PC LAN mode (`DAT_00636a08 == 0`):** two 20-bit angles (`0..0xfffff`, `40` bits). **Public mode (`== 1`):** two 16-bit angles (`0..65535`, `32` bits). |
| `integer_large` (`0x00622600`) / `definition_index` (`0x0062e4d0`) | `0` | `32` bits | Raw 32-bit integer / tag definition ID (`Kind 0 subType = 2` → `32` bits). |
| `real` (`0x00622770`) | `1` | `32` bits | IEEE-754 single-precision float (`0x004ec570` / `0x004edd80`; delta-suppressed on pack if `|delta| <= 0.0001f`). |
| `time` (`0x00635f58`) | `18` | `32` bits | Raw 32-bit tick/time value (`0x004edd50` / `0x004edd80`; delta-suppressed on pack if equal to baseline). |
| `translational_velocity` (`0x00630e60`) | `26` | `param_2==0`: `1`b preset or `1+93`b (`94`b, `mode 0`) / `1+48`b (`49`b, `mode 1`); `param_2!=0`: **`93`b (`mode 0`) / `48`b (`mode 1`), no preset bit** | `[Verified: haloce.exe:0x00630b40, 0x004eef90, 0x004ef1a0, haloceded.exe:0x005a64e0]` Config `0x00630b40`: `min=-100.0f`, `max=+100.0f`, `+0x08=16` bits (`mode 1`, `max_q=0xffff`), `+0x10=31` bits (`mode 0`, `max_q=0x7fffffff`), `+0x18=1` preset `(0,0,0)`. Quantization (`FUN_004edda0`): `q = clamp(round(((v - min) / (max - min)) * max_q), 0, max_q)` (note: `(0,0,0)` quantizes to `0x3fffffff` in 31b / `0x7fff` in 16b, which matches initialized preset `cfg+0x19c`). **When `param_2 == 0`:** writes/reads a **1-bit zero-preset flag** (`1` = `(0,0,0)` in `1` bit; `0` = 3 axes in `94`b or `49`b total). **When `param_2 != 0` (delta body unpack, e.g. `0x03`, `0x05`, `0x28`, `0x2a` with `hf=1`):** skips the preset flag completely (`0x004eefcc` / `0x004ef1d5`) and writes/reads **raw `93` bits (`3×31`b) or `48` bits (`3×16`b)** (`0` bits on pack if all 3 quantized axes equal baseline). |
| `angular_velocity` (`0x006311e8`) | `26` | `param_2==0`: `1`b preset or `1+93`b (`94`b, `mode 0`) / `1+48`b (`49`b, `mode 1`); `param_2!=0`: **`93`b (`mode 0`) / `48`b (`mode 1`), no preset bit** | `[Verified: haloce.exe:0x00630ec8, 0x004eef90, 0x004ef1a0, haloceded.exe:0x005a6868]` Identical Kind 26 pack/unpack to `translational_velocity`, with config `0x00630ec8`: `min=-8.0f`, `max=+8.0f`, `+0x08=16` bits (`mode 1`), `+0x10=31` bits (`mode 0`), `+0x18=1` preset `(0,0,0)`. **No 1-bit preset flag when `param_2 != 0`** (`93`b in `mode 0`, `48`b in `mode 1`). |
| `vector2d` (`0x00635ef0`) | `15` | `64`b full / `2+32×k`b delta | `[Verified: haloce.exe:0x00635ee8, 0x004ed6a0, 0x004ed930]` 2 × 32-bit IEEE-754 floats (`param_2 == 0`: `64`b; `param_2 != 0`: `2`-bit axis mask + `32`b per changed axis). |
| `locality_reference_position` (`0x006314b0`) | `22` | `param_2==0`: `93`b (`mode 0`) / `75`b (`mode 1`); `param_2!=0`: `1+93`b (`94`b, `mode 0`) or `1+75`b (`76`b) / `1+30`b (`31`b, `mode 1`) | `[Verified: haloce.exe:0x00635980, 0x004ee4f0, 0x004ee7e0, haloceded.exe:0x005ab358]` Config `0x00635980`: `+0x04=25`b, `+0x08=9`b, `+0x0c=8.0f`, `+0x10=0.01f`, `+0x14=31`b; global bounds `[-5000.0, +5000.0]`. **If `param_2 == 0`:** no flag; `3 × 31`-bit unsigned (`93`b, `max_q = 0x7fffffff`) when `DAT_00636a08 == 0`, or `3 × 25`-bit unsigned (`75`b, `max_q = 0x1ffffff`) when `== 1`. **If `param_2 != 0`:** pack returns `0` bits if 3D Euclidean distance `sqrt(dx²+dy²+dz²) <= 0.01f`; otherwise prefixes **1-bit `is_absolute`** (`1` = `93`b/`75`b abs; `0` = delta: `3 × [1b sign (1=neg) + 9b round((|d|/8.0)*511)]`, `delta = ±(q / 511.0) * 8.0`; note `FUN_004ee4f0` only emits `is_absolute = 0` when `DAT_00636a08 == 1` and all `|dx_i| <= 8.0f`, whereas unpacker `0x004ee7e0` accepts `is_absolute = 0` in either mode). |
| `point3d` (`0x00630ad8`) / `vector3d` (`0x00622708`) | `14`/`15` | `96`b full / `3+32×k`b delta | `[Verified: haloce.exe:0x004ed6a0, 0x004ed930]` 3 × 32-bit IEEE-754 floats (`param_2 == 0`: `96`b; `param_2 != 0`: `3`-bit axis mask + `32`b per changed axis with `|delta| > 0.0001f`). |
| `object_change_colors` (`0x00636520`) | `8` | `384`b full / `12+32×k`b delta | 12 × `real` (`cfg 0x00636510`: 4 color slots × 3 RGB floats). `param_2 == 0`: no mask (`384`b); `param_2 != 0`: 12-bit presence mask + `32`b per changed float. |
| `rcon_password` (`0x00634c10`, Kind 5 ASCII) | `5` | `4 + 8×len` bits | Length `0..8` (`DAT_005fbb28[8] = 4`-bit prefix), raw ASCII bytes, no wire NUL (`0x004ec6b0` / `0x004ec7b0`). |
| `rcon_command` (`0x00634c80`, Kind 5 ASCII) | `5` | `7 + 8×len` bits | Length `0..64` (`DAT_005fbb28[64] = 7`-bit prefix), raw ASCII bytes, no wire NUL. |
| `rcon_response` (`0x00634d48`, Kind 5 ASCII) | `5` | `7 + 8×len` bits | Length `0..80` (`DAT_005fbb28[80] = 7`-bit prefix), raw ASCII bytes, no wire NUL. |
| `motd_text` (`0x00634e00`, Kind 5 ASCII) | `5` | `8 + 8×len` bits | Length `0..255` (`DAT_005fbb28[255] = 8`-bit prefix), raw ASCII bytes, no wire NUL. |
| `hud_chat_message_ptr` (`0x0062e3f8`, Kind 10 → `0x0062e388` Kind 6) | `10`→`6` | `8 + 16×len` bits | No null-flag bit (`0x004ed320` / `0x004ed350`). Length `0..255` (`8`-bit prefix), raw UTF-16LE code units, no wire NUL. |
| `parameters_protocol_array` (`0x006367f8`) | `8` | `2048`b full / `64+32×k`b delta | 64 × `integer_large` (32-bit) entries (`cfg 0x006367e8`). |

#### `control_flags` 10-Bit Wire Mapping (from 15-Bit Unit Control Mask)

| Bit | Mask | Wire Order | Standard Flag |
| --- | --- | --- | --- |
| `0` | `0x0001` | 1st | `crouch` |
| `1` | `0x0002` | 2nd | `jump` |
| `4` | `0x0010` | 3rd | `flashlight` |
| `6` | `0x0040` | 4th | `action` |
| `7` | `0x0080` | 5th | `melee` |
| `10` | `0x0400` | 6th | `reload` |
| `11` | `0x0800` | 7th | `primary_trigger` (fire) |
| `12` | `0x1000` | 8th | `secondary_trigger` (maps to weapon control bit `0x0004` in `haloce.exe:0x00565a70`; **not** grenade throw) |
| `13` | `0x2000` | 9th | `throw_grenade` (drives `unit+0x28d` grenade throw state machine in `haloce.exe:0x00565a70`) |
| `14` | `0x4000` | 10th | `exchange_weapon` (switch weapon) |

*(Bits `2`=`user1`, `3`=`user2`, `5`=`exact_facing`, `8`=`look_dont_turn`, and `9`=`force_alert` are **disabled on the wire** and consume 0 bits.)*

##### Control Flag `0x0400` (`reload`) Preconditions & Channel 1 Reload State Sync `[Verified: haloce.exe:0x00476c30, 0x00565a70, 0x004c48f0, 0x004c6970, 0x004c6cc0, 0x004c7f10, haloceded.exe:0x0046e690, 0x00514540, 0x004ae320, 0x004b03a0, 0x004b06f0, 0x004b1940]`

1. **Client Input Sampling, Debounce & Action-Fallback Synthesis:**
   - Local input (`haloce.exe:0x00473c70` @ `0x004744ea`) sets `control_flags |= 0x0400` when the reload control is active.
   - Input dequeue (`haloce.exe:0x00475c90`, `0x00475e30`) applies rising-edge debounce mask **`0x04D0`** (`0x0010` flashlight | `0x0040` action | `0x0080` melee | `0x0400` reload): `effective_flags = ~prev_held & raw_flags`, `prev_held = raw_flags & 0x04d0`, so holding reload emits `0x0400` for a single tick.
   - **Action-to-Reload Fallback (`haloce.exe:0x00476c30` @ `0x00476ec8`, `haloceded.exe:0x0046e690`):** If `action` (`0x0040`) is set, the biped has no parent vehicle (`biped+0x11c == -1`), and no world interaction (`0x0a` enter/flip/use) succeeds (`FUN_0047bee0 == 0`), the client synthesizes `control_flags |= 0x0400` prior to unit simulation.
2. **Unit-to-Weapon Control Relay (`haloce.exe:0x00565a70`, `haloceded.exe:0x00514540`):**
   - Requires the unit to have an active drawn weapon (`biped+0x2f2 != -1`) matching desired weapon slot (`biped+0x2f2 == biped+0x2f4`); while switching weapons (`!=`), `weap+0x230` receives `0x0020` instead.
   - Maps unit `control_flags` (`biped+0x208`) bit `0x0400` to weapon control word `weap+0x230` bit **`0x0008`** (`FUN_004c5d50` / `FUN_004af780`). If the biped is busy in a blocking unit animation (`FUN_00569120 != 0` without burst-fire override) or throwing/meleeing (`biped+0x505 > 0`), `weap+0x230` also receives bit **`0x0010`** (inhibit).
3. **Weapon Reload Preconditions (`haloce.exe:0x004c48f0`, `0x004c6970`; `haloceded.exe:0x004ae320`, `0x004b03a0`):**
   - **Pending Latch (`FUN_004c48f0` @ `0x004c4c3f`):** On non-client-replicated weapons (`weap+0x04 != 1`, i.e., `0` on server/host or `3` on client-predicted local weapons), if `(weap+0x230 & 0x0008) != 0` and `weap_tag.magazines.count (+0x4f0) > 0`, sets `weap+0x22c |= 0x0008` and calls `FUN_004c6970(weap, mag_idx=0, network_sync=1)`. *(Note: manual `0x0400` reload only targets primary magazine `mag_idx = 0`.)*
   - **Client Replicated Guard (`weap+0x04 == 1`):** Pure client-replicated weapons (`created` via `0x20` with `obj+0x04 = 1`) **ignore** `weap+0x230 & 0x0008` locally! Even if the client receives remote `0x0400` via `0x26`/`0x25`/`0x29` or predicts `0x0400` locally, `weap+0x04 == 1` will **never** enter reload until it receives Channel 1 **`0x2b`** (which sets `weap+0x22c |= 0x0008` directly in `FUN_004c68f0`). (The sole local exception in `FUN_004c6970` when `weap+0x04 == 1` is canceling an overheated/venting trigger `trigger[0].state (+0x261) == 7` via `FUN_004c7200(0)`.)
   - **Start Preconditions (`FUN_004c6970` / `FUN_004b03a0`):**
     1. Magazine state `mag.state` (`weap + 0x2b0 + mag_idx*0x0c`) is `0` (idle) or `2` (chambering/post-reload).
     2. Primary and secondary triggers are idle (`weap+0x261 == 0` and `weap+0x289 == 0`) and weapon state byte `weap+0x238 == 0`.
     3. Reserve ammo `mag.rounds_unloaded` (`+0x2b6 + mag_idx*0x0c`) `> 0` AND loaded magazine ammo `mag.rounds_loaded` (`+0x2b8 + mag_idx*0x0c`) `< mag_tag.rounds_loaded_maximum` (`mag_tag+0x0a`). (On clients receiving `0x2b`, `weap+0x2b6` and `weap+0x2b8` are first overwritten from `weap+0x2d4` and `weap+0x2d8` before this check.)
     4. Regardless of whether step 3 passes, `weap+0x22c &= ~0x0008` clears the pending latch once steps 1–2 hold.
   - *(Auto-reload trigger: in `FUN_004c48f0` trigger `case 0`, attempting to fire an empty/insufficient magazine increments byte `weap+0x284 + trig*0x28`; after `> 10` ticks (`11` ticks), the server sets `bVar11 = true` and invokes `FUN_004c6970(weap, trig_mag_idx, 1)`, following the exact same network broadcast path.)*
4. **Dedicated Server Channel 1 Messages on Reload Start, Mid-Reload & Reload Completion:**
   - **Reload Start → Broadcasts Channel 1 `0x2b` (`haloceded.exe:0x004b03a0` → `0x004b0260`, reliable, priority `3`):** Sends `[object_index (weapon, 9b), magazine_index (int16, 16b), rounds_unloaded (int16, +0x2b6+mag*0x0c, 16b), rounds_loaded (int16, +0x2b8+mag*0x0c, 16b)]` (`57`b body / `76`b = `10`B framed, `hf=0`). Sets `mag.state = 1`, `mag.reload_ticks_total (+0x2b2)` and `mag.reload_ticks_remaining (+0x2b4)` from first-person reload animation ticks (`FUN_004afd70`). **Does NOT send `0x0a` or `0x03` on reload start.**
   - **Continuous Input Echo (`0x26` / `0x25` / `0x29` / `0x2a`):** The server echoes the player's `control_flags` (including `0x0400` on the tick it was pressed) in **Channel 2** `0x26` (`haloceded.exe:0x004d4af0`, priority `2` unreliable at 30 Hz because `DAT_0059a424 == 1` by default; `0x25` if `0`) or `0x29`/`0x2a` (`haloceded.exe:0x004d4f80`, `0x004d51a0`). Note `0x26` unblocks client local simulation (`DAT_00692ea0`), **not** weapon reload (`weap+0x04 == 1` ignores `0x0400` without `0x2b`).
   - **Mid-Reload Ammo Scavenge → Broadcasts Channel 1 `0x2c` (`haloceded.exe:0x004af400` → `0x004af300`, reliable, priority `3`):** If the unit walks over matching ammo while `mag.state == 1`, sends `[object_index (weapon, 9b), magazine_index (int16, 16b), rounds_added (int16, 16b)]` (`41`b body / `60`b = `8`B framed, `hf=0`), adding `rounds_added` to `weap+0x2b6 + mag*0x0c` (`haloce.exe:0x004c5960`).
   - **Reload Interrupt (Melee / Grenade / Switch / Drop) → Broadcasts Channel 1 `0x2e` (or `0x2d` if >50% elapsed):** `FUN_004b1940` (`haloce.exe:0x004c7f10`) checks if `mag.reload_ticks_total * 2 < anim_total_ticks` (past halfway, or single-round reload); if so, completes reload via `FUN_004b06f0` (sending `0x2d` + dirtying `0x03`), otherwise aborts via `FUN_004b17f0` sending Channel 1 **`0x2e`** (`[object_index, magazine_index, rounds_unloaded, rounds_loaded]`, `57`b body / `76`b = `10`B framed, reliable priority `3`).
   - **Reload Completion → Broadcasts Channel 1 `0x2d` AND Schedules Channel 1 `0x03` (`haloceded.exe:0x004b06f0` → `0x004b05a0` + `0x00458980` → `0x004b2d00`):**
     - Transfers `min(rounds_unloaded, mag_tag.rounds_reloaded (+0x18))` from `rounds_unloaded` (`+0x2b6`, unless infinite-ammo cheat `DAT_006e1c22 != 0`) into `rounds_loaded` (`+0x2b8`), clamped to `rounds_loaded_maximum` (`mag_tag+0x0a`), and sets `mag.state = 2` (chambering).
     - *(Single-round loop, e.g. shotgun:)* If `rounds_unloaded > 0`, `rounds_loaded < rounds_loaded_maximum`, `(mag_tag.flags & 1) == 0` (not every-round-must-chamber), and `(weap+0x230 & 0x0026) == 0` (not interrupted by fire/secondary/switch), immediately loops back to `FUN_004b03a0(..., param_3=0)` (`mag.state = 1`) **without** sending `0x2b`, `0x2d`, or `0x03` until the final shell finishes or is interrupted!
     - Once reload finishes (or loops end):
       1. Immediately broadcasts **Channel 1 `0x2d`** (`FUN_004b05a0`, reliable, priority `3`): `[object_index (weapon, 9b), magazine_index (int16, 16b), new_rounds_unloaded (int16, 16b), new_rounds_loaded (int16, 16b)]` (`57`b body / `76`b = `10`B framed, `hf=0`). Client `FUN_004c6c30` updates both `rounds_unloaded` (`+0x2b6`) and `rounds_loaded` (`+0x2b8`), sets `mag.state = 2`, `mag.reload_ticks_remaining (+0x2b2) = 0`, and clears `weap+0x22c &= ~0x0008`.
       2. Sets `weap->object_flags (+0x10) |= 0x04000000` (`network_baseline_dirty`). At the end of the server tick (`haloceded.exe:0x00458980`), once the weapon's 15-tick (`500 ms`, `DAT_0059a448 = 15`) rate limit expires (`0x004b3080`), `FUN_004deee0` consumes bit `0x04000000`, calls `0x004b2c70` (`weap` vtable `+0x68`) to advance `baseline_id` (`+0x2e1`), and broadcasts a **reliable full (`hf=0`) Channel 1 `0x03`** (`FUN_004b2d00`, priority `3`). **Never rely on `0x03` alone for reload:** `0x03` only carries `rounds_unloaded` (`+0x2b6`, `+0x2c2`) and **never** carries `rounds_loaded` (`+0x2b8`, `+0x2c4`), which is updated mid-game exclusively by **`0x2d`** (or **`0x2e`**)!

---

## 5. Complete Bitstream Message Reference (`0x00`–`0x38`)

### 5.1 Master Message Table `[Verified: haloce.exe:0x005fba40, haloceded.exe:0x005573c0]`

*(Empty header table sentinel is `haloce.exe:0x006225e0` / `haloceded.exe:0x00597f98` with `header_flag_count = 0`.)*

| ID | Dec | Descriptor VA (`haloce` / `haloceded`) | `max_count` | Header Table | Fields | Summary / Purpose |
| --- | --- | --- | --- | --- | --- | --- |
| `0x00` | `0` | `0x006366d0` / `0x005ac0a8` | `1` | *(empty, `0`)* | `1` | Object deletion / removal (`9`b body; `28`b / `4`B framed). |
| `0x01` | `1` | `0x006316d8` / `0x005a7078` | `1` | `H_OBJ` (`4` fields, `26`b) | `2` | Headered object update (pos + lin vel). |
| `0x02` | `2` | `0x006313a0` / `0x005a6d40` | `1` | `H_OBJ` (`4` fields, `26`b) | `3` | Headered object update (pos + lin/ang vel). |
| `0x03` | `3` | `0x00631ab8` / `0x005a7458` | `1` | `H_OBJ` (`4` fields, `26`b) | `5` | Headered weapon / item update. |
| `0x04` | `4` | `0x00636498` / `0x005abe70` | `1` | `H_UNIT` (`5` fields, `27`b) | `4` | Headered unit state update (`62`b / `8`B full framed). |
| `0x05` | `5` | `0x006360b8` / `0x005aba90` | `1` | `H_VEH` (`5` fields, `58`b) | `6` | Headered vehicle / physics update. |
| `0x06` | `6` | `0x0062e548` / `0x005a3ee8` | `1` | *(empty, `0`)* | `3` | HUD item / pickup notification (`56`b body; `75`b / `10`B framed, unicast). |
| `0x07` | `7` | `0x00623d88` / `0x00599748` | `1` | *(empty, `0`)* | `4` | Player add / sync (`77`b body; `96`b / `12`B framed). |
| `0x08` | `8` | `0x00623e00` / `0x005997c0` | `1` | *(empty, `0`)* | `12` | Player unit / vehicle / weapon bind (`155`b body; `174`b / `22`B framed). |
| `0x09` | `9` | `0x00636278` / `0x005abc50` | `1` | *(empty, `0`)* | `2` | Unit vehicle exit (`10`b body; `29`b / `4`B framed). |
| `0x0a` | `10` | `0x00623ef8` / `0x005998b8` | `1` | *(empty, `0`)* | `6` | Player / unit action event (`87`b body; `106`b / `14`B framed). |
| `0x0b` | `11` | `0x00622878` / `0x00598230` | `1` | *(empty, `0`)* | `6` | Local player damage feedback / HUD indicator, unicast (`209`b body; `228`b / `29`B framed). |
| `0x0c` | `12` | `0x006362d0` / `0x005abca8` | `1` | *(empty, `0`)* | `12` | Unit kill / death event, broadcast (`160`b body; `179`b / `23`B framed). |
| `0x0d` | `13` | `0x00633908` / `0x005a92a0` | `1` | `H_0D` (`1` field, `6`b) | `9` | Client input update (client → server; `130`b / `17`B full framed). |
| `0x0e` | `14` | `0x00623fb8` / `0x00599978` | `1` | *(empty, `0`)* | `3` | Player 2-slot `int16` counter delta (`37`b; **not** killfeed). |
| `0x0f` | `15` | `0x0062e460` / `0x005a3e00` | `1` | *(empty, `0`)* | `3` | HUD / chat text message. |
| `0x10` | `16` | `0x00623c30` / `0x005995f0` | `1` | *(empty, `0`)* | `2` | Slayer scoreboard (`1024`b body; `1043`b / `131`B full framed). |
| `0x11` | `17` | `0x00623430` / `0x00598df0` | `1` | `H_CTF` (`1` field, `32`b) | `2` | CTF scoreboard. |
| `0x12` | `18` | `0x00623a50` / `0x00599410` | `1` | *(empty, `0`)* | `3` | Oddball scoreboard. |
| `0x13` | `19` | `0x006235b0` / `0x00598f70` | `1` | *(empty, `0`)* | `2` | King of the Hill scoreboard. |
| `0x14` | `20` | `0x00623b30` / `0x005994f0` | `1` | *(empty, `0`)* | `5` | Race scoreboard. |
| `0x15` | `21` | `0x00623108` / `0x00598ac8` | `1` | `H_PSTAT` (`1` field, `5`b) | `17` | Player scoreboard / stats (`289`b body + `5`b `H_PSTAT`; `313`b / `40`B full framed). |
| `0x16` | `22` | `0x00623250` / `0x00598c10` | `1` | *(empty, `0`)* | `1` | Game-engine state transition (`1`=Game Over, `2`=PGCR, `3`=Post-PGCR; `32`b). |
| `0x17` | `23` | `0x00623298` / `0x00598c58` | `1` | *(empty, `0`)* | `1` | `sv_map_reset` trigger (`boolean`, hardcoded `1`; `1`b). |
| `0x18` | `24` | `0x00623048` / `0x00598a08` | `1` | *(empty, `0`)* | `3` | Multiplayer kill / death / betrayal / HUD event (`69`b, unicast, `hf == 0` only). |
| `0x19` | `25` | `0x00623918` / `0x005992d8` | `1` | *(empty, `0`)* | `1` | Multiplayer sound event (`integer_large`, `32`b `globals.globals` `multiplayer_information.sounds` index, `hf == 0` only). |
| `0x1a` | `26` | `0x00623d10` / `0x005996d0` | `1` | *(empty, `0`)* | `2` | Player team change (broadcast). |
| `0x1b` | `27` | `0x006363c8` / `0x005abda0` | `1` | *(empty, `0`)* | `3` | Unit drop weapon (`19`b body; `38`b / `5`B framed, `hf == 0` only). |
| `0x1c` | `28` | `0x00636150` / `0x005abb28` | `1` | *(empty, `0`)* | `15` | Vehicle / unit-with-weapons creation (`FUN_00575810`). |
| `0x1d` | `29` | `0x00636588` / `0x005abf60` | `1` | *(empty, `0`)* | `17` | Unit / biped creation (`FUN_0055e5d0`). |
| `0x1e` | `30` | `0x006315f0` / `0x005a6f90` | `1` | *(empty, `0`)* | `11` | Projectile / grenade creation (`FUN_004c4060`). |
| `0x1f` | `31` | `0x006312a8` / `0x005a6c48` | `1` | *(empty, `0`)* | `12` | Item / equipment creation (`FUN_004bf210`). |
| `0x20` | `32` | `0x00631980` / `0x005a7320` | `1` | *(empty, `0`)* | `16` | Weapon creation (`FUN_004c8fd0`). |
| `0x21` | `33` | `0x00633d08` / `0x005a96a0` | `1` | *(empty, `0`)* | `11` | Player roster / pregame join & map rotation state. |
| `0x22` | `34` | `0x00636860` / `0x005ac238` | `1` | *(empty, `0`)* | `2` | Protocol parameters array. |
| `0x23` | `35` | `0x00635000` / `0x005aa9d8` | `1` | *(empty, `0`)* | `3` | Local player position update (`107`b body; `126`b / `16`B framed). |
| `0x24` | `36` | `0x00635068` / `0x005aaa40` | `1` | *(empty, `0`)* | `8` | Local player vehicle/physics state update. |
| `0x25` | `37` | `0x00635168` / `0x005aab40` | `1` | `H_ACT` (`3` fields, **`12`b**) | `7` | Remote player action update. |
| `0x26` | `38` | `0x00635210` / `0x005aabe8` | `16` | `H_ACT` (`3` fields, **`12`b**) | `7` | Batched remote player action update (`max_count = 16`). |
| `0x27` | `39` | `0x00635300` / `0x005aacd8` | `1` | `H_RPOS` (`3` fields, **`14`b**) | `1` | Remote player position update (headered). |
| `0x28` | `40` | `0x00635348` / `0x005aad20` | `1` | `H_RPOS` (`3` fields, **`14`b**) | `6` | Vehicle position & physics update. |
| `0x29` | `41` | `0x00635438` / `0x005aae10` | `1` | `H_RP` (`4` fields, **`15`b**) | `8` | Bit-aligned remote player state update. |
| `0x2a` | `42` | `0x006354f0` / `0x005aaec8` | `1` | `H_RP` (`4` fields, **`15`b**) | `13` | Vehicle-seated remote player update. |
| `0x2b` | `43` | `0x00631818` / `0x005a71b8` | `1` | *(empty, `0`)* | `4` | Weapon reload start sync (`57`b body; `76`b / `10`B framed). |
| `0x2c` | `44` | `0x006317b0` / `0x005a7150` | `1` | *(empty, `0`)* | `3` | Weapon mid-reload reserve ammo pickup delta (`41`b body; `60`b / `8`B framed). |
| `0x2d` | `45` | `0x00631890` / `0x005a7230` | `1` | *(empty, `0`)* | `4` | Weapon reload complete sync (`57`b body; `76`b / `10`B framed). |
| `0x2e` | `46` | `0x00631908` / `0x005a72a8` | `1` | *(empty, `0`)* | `4` | Weapon reload interrupt / cancel sync (`57`b body; `76`b / `10`B framed). |
| `0x2f` | `47` | `0x00622fe0` / `0x00598998` | `1` | *(empty, `0`)* | `3` | Netgame equipment / scenario item spawn (`57`b body; `76`b / `10`B framed, `hf == 0` only). |
| `0x30` | `48` | `0x00631518` / `0x005a6eb8` | `1` | *(empty, `0`)* | `2` | Projectile / grenade detonation sync (`105`b body; `124`b / `16`B framed, `hf == 0` only, `FUN_004c0f00`). |
| `0x31` | `49` | `0x00636718` / `0x005ac0f0` | `1` | *(empty, `0`)* | `3` | Item / object velocity impulse (`81`b PC: `9 + 32 + 40` / `73`b public: `9 + 32 + 32`, `hf == 0` only). |
| `0x32` | `50` | `0x00636780` / `0x005ac158` | `1` | *(empty, `0`)* | `3` | Unit hit confirmation & shield damage flash (`16`b body; `35`b / `5`B framed, `hf == 0` only). |
| `0x33` | `51` | `0x00631588` / `0x005a6f28` | `1` | *(empty, `0`)* | `3` | Projectile attach to object node (`34`b body; `53`b / `7`B framed, `hf == 0` only). |
| `0x34` | `52` | `0x00633480` / `0x005a8e18` | `1` | *(empty, `0`)* | `1` | Player ping / latency update. |
| `0x35` | `53` | `0x00634b10` / `0x005aa4a8` | `16` | *(empty, `0`)* | `2` | Batch player ping / latency sync (`max_count = 16`). |
| `0x36` | `54` | `0x00634e68` / `0x005aa840` | `1` | *(empty, `0`)* | `1` | MOTD text (`8 + 8×len`b body; `27 + 8×len`b / `4..259`B framed). |
| `0x37` | `55` | `0x00634ce8` / `0x005aa680` | `1` | *(empty, `0`)* | `2` | RCON command request (client → server). |
| `0x38` | `56` | `0x00634db0` / `0x005aa748` | `1` | *(empty, `0`)* | `1` | RCON command response (server → client). |

### 5.2 Shared Header Tables & Audited Active Gameplay Opcodes `[Verified: haloce.exe:0x005fba40, haloceded.exe:0x005573c0]`

*(Header tables are unpacked via `FUN_004f0ba0` with `param_2 == 0` unconditionally.)*

| Alias | Header Table VA (`haloce` / `haloceded`) | `header_flag_count` | Used By | Exact Wire Fields (in descriptor order) |
| --- | --- | --- | --- | --- |
| *(empty)* | `0x006225e0` / `0x00597f98` | `0` (`0`b) | `0x00`, `0x06`–`0x0c`, `0x0e`–`0x10`, `0x12`–`0x14`, `0x16`–`0x24`, `0x2b`–`0x38` | *(none)* |
| `H_OBJ` | `0x00631250` / `0x005a6bf0` | `4` (`26`b) | `0x01`, `0x02`, `0x03` | `object_index` (`9`b, `+0x00`), `integer_small` (`8`b, `+0x04` baseline_id), `integer_small` (`8`b, `+0x05` seq), `boolean` (`1`b, `+0x06` update_baseline) |
| `H_UNIT` | `0x00636430` / `0x005abe08` | `5` (`27`b) | `0x04` | `object_index` (`9`b, `+0x00`), `integer_small` (`8`b, `+0x04` baseline_id), `integer_small` (`8`b, `+0x05` seq), `boolean` (`1`b, `+0x06` update_baseline), `boolean` (`1`b, `+0x07` apply_shield) |
| `H_VEH` | `0x00636050` / `0x005aba28` | `5` (`58`b) | `0x05` | `integer_small` (`8`b, `+0x05` seq), `integer_small` (`8`b, `+0x04` baseline_id), `object_index` (`9`b, `+0x00`), `time` (`32`b, `+0x08`), `boolean` (`1`b, `+0x06` update_baseline) |
| `H_0D` | `0x006338dc` / `0x005a9274` | `1` (`6`b) | `0x0d` | `update_id` (`6`b, `+0x00`) |
| `H_CTF` | `0x00623408` / `0x00598dc8` | `1` (`32`b) | `0x11` | `integer_large` (`32`b, `+0x00`) |
| `H_PSTAT` | `0x006230dc` / `0x00598a9c` | `1` (`5`b) | `0x15` | `player_index` (`5`b, `+0x00`) |
| `H_ACT` | `0x00635120` / `0x005aaaf8` | `3` (**`12`b**) | `0x25`, `0x26` | `player_index` (`5`b, `+0x00`), `update_id` (`6`b, `+0x04`), `remote_player_action_update_baseline_id` (**`1`b**, `+0x05`) |
| `H_RPOS` | `0x006352b8` / `0x005aac90` | `3` (**`14`b**) | `0x27`, `0x28` | `player_index` (`5`b, `+0x00`), `update_id` (`6`b, `+0x04`), `remote_player_update_sequence_number` (**`3`b**, `+0x05`) |
| `H_RP` | `0x006353e0` / `0x005aadb8` | `4` (**`15`b**) | `0x29`, `0x2a` | `player_index` (`5`b, `+0x00`), `update_id` (`6`b, `+0x04`), `remote_player_action_update_baseline_id` (**`1`b**, `+0x05`), `remote_player_update_sequence_number` (**`3`b**, `+0x08`) |

#### Ground-Truth Audit Matrix for Active Gameplay Opcodes (`0x00`–`0x36`)

*(Framing adds `12`b outer prefix + `7`b base message header = `19` bits before optional `element_count`, optional `hf=1` presence mask, header table, and body fields; byte length is `ceil(total_bits / 8)`. Header fields always receive `param_2 == 0`.)*

| Opcode | Descriptor / Body Table VA (`haloce.exe`) | Header Table (`cnt`, bits) | `field_count` & Exact Body Field Order | Unpacker `param_2` (Baseline) Rule | Framed Bits / Bytes (`DAT_00636a08 == 0` LAN) | Framed Bits / Bytes (`DAT_00636a08 == 1` Public) |
| --- | --- | --- | --- | --- | --- | --- |
| `0x00` | `0x006366d0` / `0x006366f8` | `0x006225e0` (`0`, `0`b) | `1`: `[object_index (9b)]` | `hf==0` only (`param_2 == 0`, `FUN_004f9460`) | `28`b (`4` B) | `28`b (`4` B) |
| `0x03` | `0x00631ab8` / `0x00631ae0` | `0x00631250` `H_OBJ` (`4`, `26`b) | `5`: `[point3d, translational_velocity, integer_medium, integer_medium, fixed_width_6bits]` | `hf==0` → `param_2 == 0`; `hf==1` → `param_2 = weap+0x2e4` (`FUN_004c9430`; `point3d` uses 3b axis mask, `vel` uses **93b/48b no preset bit**) | `hf=0`: `180`b (`23` B) vel=0 / `273`b (`35` B) vel!=0; `hf=1`: `50..277`b (`7..35` B) | `hf=0`: `180`b (`23` B) vel=0 / `228`b (`29` B) vel!=0; `hf=1`: `50..232`b (`7..29` B) |
| `0x04` | `0x00636498` / `0x006364c0` | `0x00636430` `H_UNIT` (`5`, `27`b) | `4`: `[grenade_counts (6b), fixed_width_3bits (3b), fixed_width_6bits (6b), boolean (1b)]` | `hf==0` → `param_2 == 0`; `hf==1` → `param_2 = unit+0x52c` (`FUN_0055eab0`) | `hf=0`: `62`b (`8` B); `hf=1`: `50..66`b (`7..9` B) | `hf=0`: `62`b (`8` B); `hf=1`: `50..66`b (`7..9` B) |
| `0x05` | `0x006360b8` / `0x006360e0` | `0x00636050` `H_VEH` (`5`, `58`b) | `6`: `[boolean, locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2]` | `hf==0` → `param_2 == 0`; `hf==1` → **`param_2 = vehi+0x528`** (`0x00575e83` `FUN_004eff10`: `locality` reads `1+93`b/`1+75`b/`1+30`b, velocities read **93b/48b no preset bit**) | `hf=0`: `253`b (`32` B) 0-vel / `346`b (`44` B) 1-vel / `439`b (`55` B) 2-vel; `hf=1`: `83..444`b (`11..56` B) | `hf=0`: `187`b (`24` B) 0-vel / `235`b (`30` B) 1-vel / `283`b (`36` B) 2-vel; `hf=1`: `83..288`b (`11..36` B) |
| `0x06` | `0x0062e548` / `0x0062e570` | `0x006225e0` (`0`, `0`b) | `3`: `[definition_index (32b), integer_small (8b), integer_medium (16b)]` | `hf==0` only (`param_2 == 0`, `FUN_004b15f0`) | `75`b (`10` B) | `75`b (`10` B) |
| `0x07` | `0x00623d88` / `0x00623db0` | `0x006225e0` (`0`, `0`b) | `4`: `[integer_small (8b), integer_large (32b), player_index (5b), integer_large (32b)]` | `hf==0` only (`param_2 == 0`, `FUN_0047a400`) | `96`b (`12` B) | `96`b (`12` B) |
| `0x08` | `0x00623e00` / `0x00623e28` | `0x006225e0` (`0`, `0`b) | `12`: `[player_index (5b), object_index (9b), integer_large (32b), object_index (9b), integer_medium (16b), object_index × 4 (36b), integer_medium × 3 (48b)]` | `hf==0` only (`param_2 == 0`, `FUN_0047a7b0`) | `174`b (`22` B) | `174`b (`22` B) |
| `0x09` | `0x00636278` / `0x006362a0` | `0x006225e0` (`0`, `0`b) | `2`: `[object_index (9b), boolean (1b)]` | `hf==0` only (`param_2 == 0`, `FUN_0056fb00`) | `29`b (`4` B) | `29`b (`4` B) |
| `0x0a` | `0x00623ef8` / `0x00623f20` | `0x006225e0` (`0`, `0`b) | `6`: `[player_index (5b), integer_large (32b), object_index (9b), integer_medium (16b), integer_medium (16b), object_index (9b)]` | `hf==0` only (`param_2 == 0`, `FUN_0047ba50`) | `106`b (`14` B) | `106`b (`14` B) |
| `0x0b` | `0x00622878` / `0x006228a0` | `0x006225e0` (`0`, `0`b) | `6`: `[integer_large (32b, jpt! tag), object_index (9b, causer), damage_data_flags (8b), vector3d (96b, direction), real (32b, scale), real (32b, amount)]` | `hf==0` only (`param_2 == 0`, `FUN_00457440`, unicast feedback only) | `228`b (`29` B) | `228`b (`29` B) |
| `0x0c` | `0x006362d0` / `0x006362f8` | `0x006225e0` (`0`, `0`b) | `12`: `[object_index (9b, unit), boolean × 7 (7b, death/ping flags), integer_medium (16b, damage_region), real (32b, damage_yaw), vector2d (64b, damage_dir_2d), integer_large (32b, respawn_timer_ticks)]` | `hf==0` only (`param_2 == 0`, `FUN_0056a150`, broadcast unit kill) | `179`b (`23` B) | `179`b (`23` B) |
| `0x0d` | `0x00633908` / `0x00633930` | `0x006338dc` `H_0D` (`1`, `6`b) | `9`: `[update_tick_count (5b), control_flags (10b), real (32b), real (32b), digital_throttle (4b), fixed_width_1bit (1b), fixed_width_weapon_index (3b), fixed_width_grenade_index (2b), integer_medium (16b)]` | `hf==0` → `param_2 == 0`; `hf==1` → `param_2 = conn+0x1c` (`FUN_004e36f0`; all 9 body codecs are fixed-width once selected by 9b mask) | `hf=0`: `130`b (`17` B); `hf=1`: `34..139`b (`5..18` B) | `hf=0`: `130`b (`17` B); `hf=1`: `34..139`b (`5..18` B) |
| `0x10` | `0x00623c30` / `0x00623c58` | `0x006225e0` (`0`, `0`b) | `2`: `[slayer_score_array (+0x40: team scores, 16×u32), slayer_score_array (+0x00: player scores, 16×u32)]` | `hf==0` → `param_2 == 0`; `hf==1` → `param_2 = 0x0064c308` (`0x004726d0`; each present Kind 8 array prefixes a 16b element mask) | `hf=0`: `1043`b (`131` B); `hf=1`: `21..1077`b (`3..135` B) | `hf=0`: `1043`b (`131` B); `hf=1`: `21..1077`b (`3..135` B) |
| `0x15` | `0x00623108` / `0x00623130` | `0x006230dc` `H_PSTAT` (`1`, `5`b) | `17`: `[integer_medium × 14 (224b), integer_large (32b), boolean (1b), real (32b)]` | `hf==0` → `param_2 == 0`; `hf==1` → `param_2 = &DAT_0064bac0[slot*0x30]` (`FUN_00469840`) | `hf=0`: `313`b (`40` B); `hf=1`: `41..330`b (`6..42` B) | `hf=0`: `313`b (`40` B); `hf=1`: `41..330`b (`6..42` B) |
| `0x1b` | `0x006363c8` / `0x006363f0` | `0x006225e0` (`0`, `0`b) | `3`: `[object_index (9b), object_index (9b), boolean (1b)]` | `hf==0` only (`param_2 == 0`, `FUN_005714b0`) | `38`b (`5` B) | `38`b (`5` B) |
| `0x1c` | `0x00636150` / `0x00636178` | `0x006225e0` (`0`, `0`b) | `15`: `[definition_index (32b), object_index (9b), integer_medium (16b), player_index (5b), object_index × 5 (45b: parent + 4 weap), integer_small (8b), point3d (96b), fixed_width_normal_8bit × 2, translational_velocity, angular_velocity]` | `hf==0` only (`param_2 == 0`, `FUN_00575810`) | `312`b (`39` B) 0-vel / `405`b (`51` B) 1-vel / `498`b (`63` B) 2-vel | `264`b (`33` B) 0-vel / `312`b (`39` B) 1-vel / `360`b (`45` B) 2-vel |
| `0x1d` | `0x00636588` / `0x006365b0` | `0x006225e0` (`0`, `0`b) | `17`: `[definition_index, object_index, integer_medium, player_index, object_index, fixed_width_normal_8bit × 2, object_change_colors (384b), boolean, fixed_width_6bits, integer_small, point3d (96b), translational_velocity, grenade_counts, fixed_width_3bits, fixed_width_6bits, boolean]` | `hf==0` only (`param_2 == 0`, `FUN_0055e5d0`) | `682`b (`86` B) vel=0 / `775`b (`97` B) vel!=0 | `634`b (`80` B) vel=0 / `682`b (`86` B) vel!=0 |
| `0x1e` | `0x006315f0` / `0x00631618` | `0x006225e0` (`0`, `0`b) | `11`: `[definition_index, object_index, integer_medium, player_index, object_index, fixed_width_normal_8bit × 2, angular_velocity, integer_small, locality_reference_position, translational_velocity]` | `hf==0` only (`param_2 == 0`, `FUN_004c4060`) | `273`b (`35` B) 0-vel / `366`b (`46` B) 1-vel / `459`b (`58` B) 2-vel | `207`b (`26` B) 0-vel / `255`b (`32` B) 1-vel / `303`b (`38` B) 2-vel |
| `0x1f` | `0x006312a8` / `0x006312d0` | `0x006225e0` (`0`, `0`b) | `12`: `[definition_index, object_index, integer_medium, player_index, object_index, integer_large, fixed_width_normal_8bit × 2, integer_small, point3d, translational_velocity, angular_velocity]` | `hf==0` only (`param_2 == 0`, `FUN_004bf210`) | `308`b (`39` B) 0-vel / `401`b (`51` B) 1-vel / `494`b (`62` B) 2-vel | `260`b (`33` B) 0-vel / `308`b (`39` B) 1-vel / `356`b (`45` B) 2-vel |
| `0x20` | `0x00631980` / `0x006319a8` | `0x006225e0` (`0`, `0`b) | `16`: `[definition_index, object_index, integer_medium, player_index, object_index, integer_large, fixed_width_normal_8bit × 2, integer_small, point3d, translational_velocity, integer_medium × 2, fixed_width_6bits, integer_medium × 2]` | `hf==0` only (`param_2 == 0`, `FUN_004c8fd0`) | `377`b (`48` B) vel=0 / `470`b (`59` B) vel!=0 | `329`b (`42` B) vel=0 / `377`b (`48` B) vel!=0 |
| `0x23` | `0x00635000` / `0x00635028` | `0x006225e0` (`0`, `0`b) | `3`: `[local_player_update_sequence_number (5b), update_id (6b), point3d (96b)]` | **`hf==0` only** (`param_2 == 0`, `FUN_004e8ca0` rejects `hf==1` via `FUN_004eff80`) | `126`b (`16` B) | `126`b (`16` B) |
| `0x24` | `0x00635068` / `0x00635090` | `0x006225e0` (`0`, `0`b) | `8`: `[local_player_update_sequence_number (5b), update_id (6b), object_index (9b), locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2]` | `hf==0` only (`param_2 == 0`, `FUN_004e8da0`) | `214`b (`27` B) 0-vel / `307`b (`39` B) 1-vel / `400`b (`50` B) 2-vel | `148`b (`19` B) 0-vel / `196`b (`25` B) 1-vel / `244`b (`31` B) 2-vel |
| `0x26` | `0x00635210` / `0x00635238` | `0x00635120` `H_ACT` (`3`, **`12`b**) | `7` (per element, `N = 1..16` after `4`b `N-1`): `[update_tick_count (5b), control_flags (10b), fixed_width_normal_8bit, digital_throttle (4b), fixed_width_1bit (1b), fixed_width_weapon_index (3b), fixed_width_grenade_index (2b)]` (`65`b LAN / `41`b public body) | `hf==0` → `param_2 == 0`; `hf==1` → `param_2 = player+0xf0` (`FUN_004e9030`) | `hf=0`: `23 + 77×N` bits (`N=1`: **`100`b / `13` B**); `hf=1` (`N=1`): `42..107`b (`6..14` B) | `hf=0`: `23 + 53×N` bits (`N=1`: **`76`b / `10` B**); `hf=1` (`N=1`): `42..83`b (`6..11` B) |
| `0x34` | `0x00633480` / `0x006334a8` | `0x006225e0` (`0`, `0`b) | `1`: `[integer_small (8b, player_slot_index)]` | `hf==0` only (`param_2 == 0`, `haloceded.exe:0x004cca60`, client → server ping reply) | `27`b (`4` B) | `27`b (`4` B) |
| `0x35` | `0x00634b10` / `0x00634b38` | `0x006225e0` (`0`, `0`b) | `2` (per element, `N = 1..16` after `4`b `N-1`): `[integer_small (8b, player_slot_index), integer_large (32b, ping_ms)]` | `hf==0` only (`param_2 == 0`, `haloce.exe:0x004deef0`, server → client unreliable broadcast every `3000` ms) | `23 + 40×N` bits (`N=1`: `63`b / `8` B; `N=16`: `663`b / `83` B) | `23 + 40×N` bits (`N=1`: `63`b / `8` B; `N=16`: `663`b / `83` B) |
| `0x36` | `0x00634e68` / `0x00634e90` | `0x006225e0` (`0`, `0`b) | `1`: `[motd_text (8b len + 8×len ASCII, len 0..255)]` | `hf==0` only (`param_2 == 0`, `FUN_004e8a60`) | `27 + 8×len` bits (`4..259` B) | `27 + 8×len` bits (`4..259` B) |

### 5.3 World Object Creation & Updates (`0x00`–`0x05`, `0x1b`–`0x20`, `0x2b`–`0x33`)

- **`0x00` (Object Delete):** `[object_index]`
- **`0x01` (`H_OBJ`):** `[locality_reference_position, translational_velocity]`
- **`0x02` (`H_OBJ`):** `[point3d, translational_velocity, angular_velocity]`
- **`0x03` (`H_OBJ`, Weapon State Update, `[Verified: haloce.exe:0x00631ab8, 0x004c92d0, 0x004c9430, haloceded.exe:0x005a7458, 0x004b2d00, 0x004b2e60]`):**
  - **Header (`H_OBJ`, `26`b, `haloce.exe:0x00631250`, `haloceded.exe:0x005a6bf0`):** `[object_index (9b, +0x00: weapon), baseline_id (integer_small, 8b, +0x04 -> weap+0x2e1), sequence_number (integer_small, 8b, +0x05 -> weap+0x2e2, wraps 0..254 skipping 0xff in FUN_004c92d0), update_baseline (boolean, 1b, +0x06: 1 when hf==0, 0 when hf==1)]`.
    - *Delta validation (`FUN_004c9430`):* When `(obj_header.flags & 0x08000000) != 0` (at least one `0x03` received) and `header_flag == 1`, discards via `FUN_004eff80` if `baseline_id != weap+0x2e1` or if `seq <= weap+0x2e2` outside modular window `(uint8(seq) - uint8(weap+0x2e2) + 255) <= 0x1d` (`30`). When `update_baseline == 1`, copies `baseline_id -> weap+0x2e1` and stores the 44-byte (`11 × uint32`) unpacked body into baseline `weap+0x2e4..0x30f`.
  - **Body (`5` fields, struct size `0x2c`, baseline at `weap+0x2e4`):**
    1. `position` (`point3d`, `+0x00`: `96`b full / `3 + 32×k`b delta) → writes interpolation target `weap+0x1c..0x24` (`weap+0x18 = 1`) and `weap+0x314..0x31c`; if `(weap+0x10 & 0x800) != 0` (unattached / on ground) and `(distance(pos, weap+0x5c) > 0.5f [0x00631b40] || (weap+0x10 & 0x20) != 0 || update_baseline != 0)`, snaps `weap+0x5c..0x64` and spatial cluster via `FUN_004f8bd0`.
    2. `translational_velocity` (`translational_velocity`, `+0x0c`: `1`b/`94`b/`49`b when `hf==0`; **`93`b/`48`b with NO preset bit** when `hf==1`) → writes `weap+0x68..0x70` and `weap+0x48..0x50` (`weap+0x44 = 1`).
    3. `primary_rounds_unloaded` (`integer_medium`, `16`b, `+0x24` / baseline `weap+0x308`) → **primary magazine (`mag[0]`) reserve / unloaded rounds** (`int16` → `weap+0x2b6`), applied **only** when `mag[0].state` (`int16` at `weap+0x2b0`) `!= 1` (skipped while reloading).
    4. `secondary_rounds_unloaded` (`integer_medium`, `16`b, `+0x26` / baseline `weap+0x30a`) → **secondary magazine (`mag[1]`) reserve / unloaded rounds** (`int16` → `weap+0x2c2`), applied **only** when `mag[1].state` (`int16` at `weap+0x2bc` = `700`) `!= 1` (skipped while reloading).
    5. `age` (`fixed_width_6bits`, `6`b, `+0x28` / baseline `weap+0x30c`) → normalized `[0.0, 1.0]` energy battery depletion / age float (`float32` → `weap+0x240`, `0.0` = fresh / 100% battery, `1.0` = depleted / 0% battery). **Critical client quirk (`FUN_004c9430` @ `0x004c9586`, `haloceded.exe:0x004b2fb6`):** unpacked in both `hf == 0` and `hf == 1`, and saved to baseline `weap+0x30c` when `update_baseline != 0`, **but only copied to active `weap+0x240` when `header_flag == 0` (`*(int *)*param_2 == 0`)!** Delta (`hf == 1`) `0x03` packets do **not** update `weap+0x240` on `haloce.exe`.
  - **Sender Cadence & Reliability (`haloceded.exe:0x00458980`, `0x004b27e0`, `0x004b2c70`, `0x004b2d00`, `0x004b3080`):** Rate-limited per weapon to once every **15 ticks (`500 ms` = 2 Hz)** via `DAT_0059a448 = 15` (`haloce.exe:0x00624aa8 = 15`). Sends reliable full sync (`hf = 0`, `update_baseline = 1`, advancing `weap+0x2e1` in `0x004b2c70`) whenever `(weap+0x10 & 0x04000000) != 0` (set e.g. on reload completion in `FUN_004b06f0`) or on transition to at-rest on ground (`(weap+0x08 != 0) && (weap+0x10 & 0x20) != 0` with `weap+0x09 == 0` in `FUN_004deee0`); otherwise sends unreliable delta sync (`hf = 1`, `update_baseline = 0`, priority `3`). Note **`0x03` NEVER carries `rounds_loaded` (`+0x2b8` / `+0x2c4`)**.
  - **Held Weapons (`weap+0x11c != -1`) & Firing/Reload Sound Loss `[Verified: haloceded.exe:0x004b2c70, 0x004b2d00, haloce.exe:0x004c9430, 0x004f8bd0, 0x004f9540, 0x004f9d50, 0x004fbc20, 0x004c7b90, 0x00451110, 0x004f9990, 0x005470f0, 0x00547d10, 0x004c48f0, 0x004c6970, 0x004c72d0]`:**
    - **Server packing (`haloceded.exe:0x004b2c70`, `0x004b2d00`):** Packs `weap+0x5c..0x64` (`position`) and `weap+0x68..0x70` (`translational_velocity`) verbatim without converting to world space. When a weapon is carried (`weap+0x11c != -1`), `object_attach_to_node` (`haloce.exe:0x004f9d50`) stores **parent-node-local coordinates** (near `(0, 0, 0)` relative to the biped's hand node) in `weap+0x5c..0x64` — **not** the biped's world coordinates.
    - **Client snap & node-matrix corruption (`haloce.exe:0x004c9430` → `0x004f8bd0` → `0x004fbc20`):** `FUN_004c9430` unconditionally writes `weap+0x1c..0x24 = position` (`weap+0x18 = 1`) and `weap+0x48..0x50 = weap+0x68..0x70 = translational_velocity` (`weap+0x44 = 1`). Crucially, `FUN_004f9540` sets `obj+0x10 |= 0x800` (`connected_to_map`) on **both** unattached and carried weapons (`weap+0x11c != -1`). Consequently, whenever `0x03` arrives for a held weapon with `update_baseline == 1` (`hf == 0`, e.g., post-reload) OR `distance(position, weap+0x5c) > 0.5f`, `FUN_004c9430` calls `FUN_004f8bd0()`, overwriting `weap+0x5c..0x64` with the received `position` and rebuilding the weapon's node matrices (`weap + *(int16 *)(weap+0x1f2)`) via `FUN_004fbc20`, which multiplies `weap+0x5c..0x64` as a **hand-local translation** by the parent biped's hand node matrix.
    - **Why a wrong `position` silences BOTH firing and reload sounds (`haloce.exe:0x004c7b90`):** Both firing (`FUN_004c72d0` → `FUN_004c7b90`) and reload start (`FUN_004c6970` → `FUN_004c7b90`) emit `'effe'` (`FUN_00451110` → `FUN_004f9990`) and `'snd!'` (`FUN_005470f0` → `FUN_00547d10`) at the weapon's node matrices (`weap+0x1f2`) whenever the weapon is drawn (`(weap+0x10 & 1) == 0`; `FUN_004c7b90` only redirects to parent `weap+0x11c` when `(weap+0x10 & 1) != 0`). Sending a **world-space** `position` in `0x03` for a carried weapon displaces its node matrices by `|world_pos|` in hand-local space (far out of audible range / outside BSP), silencing **both** firing and subsequent reload sounds. Servers **must** pack node-local `(0, 0, 0)` (matching `weap+0x5c..0x64` while `weap+0x11c != -1`) in `0x03` for held weapons.
    - **Other `0x03` fields vs. sound:** `0x03` never modifies `weap+0x2b0` (`mag.state`), and skips `weap+0x2b6`/`weap+0x2c2` (`rounds_unloaded`) while `mag.state == 1` (setting `rounds_unloaded = 0` only blocks future reloads in `FUN_004c6970`, not firing while `rounds_loaded > 0`). Setting `weap+0x240` (`age`) `>= 1.0f` via `hf == 0` `0x03` only suppresses firing on battery weapons (`weap_tag+0x308 & 0x800` → empty-click in `FUN_004c72d0`), not reload sounds.
- **`0x04` (`H_UNIT` / Unit State Update, `[Verified: haloce.exe:0x00636498, 0x00636430, 0x0055e900, 0x0055eab0, haloceded.exe:0x005abe70, 0x005abe08]`):**
  - **Header (`H_UNIT`, `5` fields, `27`b):** `[object_index (9b, +0x00), baseline_id (integer_small, 8b, +0x04 -> unit+0x527), sequence_number (integer_small, 8b, +0x05 -> unit+0x528, wraps 0..254 skipping 0xff in 0x0055e900), update_baseline (boolean, 1b, +0x06: 1 when hf==0, 0 when hf==1), apply_shield (boolean, 1b, +0x07: packed from unit+0x122 and cleared in 0x0055e900)]`.
    - *Delta validation (`FUN_0055eab0`):* When `(unit+0x10 & 0x08000000) != 0` and `header_flag == 1`, discards via `FUN_004eff80` if `baseline_id != unit+0x527` or if `seq <= unit+0x528` and `(uint8(seq) - uint8(unit+0x528) + 255) > 0x1d` (`30`). Pre-loads `local_10..local_4` (`16` bytes) from baseline `unit+0x52c..0x53b`, unpacks via `FUN_004eff10(..., unit+0x52c, 0)` (`hf == 1`) or `FUN_004efea0(...)` (`hf == 0`), sets `unit+0x528 = seq` and `unit+0x10 |= 0x08000000`, and copies `baseline_id -> unit+0x527` + unpacked body into `unit+0x52c..0x53b` when `update_baseline != 0`.
  - **Body (`4` fields, `16`b full / `4..20`b delta, struct size `0x10`, baseline at `unit+0x52c`):**
    1. `[0]` `grenade_counts` (`0x00635c48`, `6`b, `+0x00`) — 2-byte `(int8 frag, int8 plasma)` written directly to `unit+0x31e` (`+0x31e` = frag, `+0x31f` = plasma; read directly by HUD) and shadow copy `unit+0x540`.
    2. `[1]` `body_vitality` (`fixed_width_3bits`, `0x00635cb8`, `3`b, `+0x04`) — normalized `[0.0, 1.0]` health (`0x7` = `1.0`) written to `unit+0xe0` and shadow copy `unit+0x544`.
    3. `[2]` `shield_vitality` (`fixed_width_6bits`, `0x00631740`, `6`b, `+0x08`) — normalized `[0.0, 1.0]` scaled by `3.0` (`[0.0, 3.0]`, `0x15` = `1.0` / 100%, `0x3f` = `3.0` / 300% overshield). Written to active `unit+0xe4` **only when `H_UNIT.apply_shield == 1`** (always written to shadow copy `unit+0x548`). In `0x0055e900` (`hf == 1`), when `apply_shield == 0`, the sender copies baseline `unit+0x534` so the delta bit stays `0`.
    4. `[3]` `shield_stunned` (`boolean`, `0x00622950`, `1`b, `+0x0c`) — packed in `0x0055e900` as `0 < *(int16 *)(unit + 0x104)` (`shield_recharge_delay_ticks > 0`: `1` = shield stunned / recharge paused, `0` = not stunned; **opposite polarity of `recharge_active`**). Written as `(uint16)(val == 1)` to `unit+0x104` and to shadow copy `unit+0x54c`.
  - **No `hf == 0` vs `hf == 1` write quirk (`haloce.exe:0x0055eab0`):** Unlike `0x03`'s `age` field, all 4 body fields (plus `unit+0x475 = 1`, `unit+0x53c = 1`) are applied identically in both `hf == 0` and `hf == 1`; the only conditional write is `unit+0xe4`, which depends solely on `H_UNIT.apply_shield == 1`.
- **`0x05` (`H_VEH`, `[Verified: haloce.exe:0x006360b8, 0x00636050, 0x004f7f90, 0x004f7f30, 0x00575bd0, 0x00575de0, 0x005743c0, 0x00570380, 0x00624a85, haloceded.exe:0x005aba90, 0x005aba28, 0x00524430, 0x0051ec10, 0x0051eca0, 0x0059a425]` at table `0x005fba40+0x14`, `H_VEH` field list `0x00636050` = 5 fields / 58b, handler `ApplyVehicleNetworkUpdate05` @ `0x00575de0`):** `[boolean (at_rest), locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2 (forward, up)]`.
  - **Header (`H_VEH`, `58`b, exact wire order `0x00636050` / `0x005aba28`):** `[sequence_number (8b, +0x05 -> vehi+0x527, wraps 0..254 skipping 0xff), baseline_id (8b, +0x04 -> vehi+0x526), object_index (9b, +0x00), timestamp_ms (32b, +0x08, QPC ms matching CH0 0x03 pong serverTime), update_baseline (1b, +0x06: 1 when hf==0, 0 when hf==1)]`.
  - **Drop / Accept Conditions (`haloce.exe:0x004f7f90` → `0x004f7f30` → `'vehi'` vtable `+0x70` @ `0x00575de0`):**
    1. `0x004f7f90` (`HandleNetworkObjectUpdateDispatch`) resolves `H_VEH+0x00` (`object_index`, 9b) via `PTR_DAT_006226f0+0x28` (`0` → `-1`); `0x004f7f30` (`DispatchObjectNetworkUpdateVtable`) drops via `FUN_004eff80` if `FUN_004fa7d0(datum, -1) == 0`.
    2. `0x00575de0` (`ApplyVehicleNetworkUpdate05`) drops via `FUN_004eff80` if `FUN_004fa7d0(datum, 2) == 0` (not a `'vehi'` object).
    3. **Delta (`hf == 1`) sequence/baseline gate (`0x00575e1e..0x00575e5d`):** Only when `(vehi+0x10 & 0x08000000) != 0` **and** `header_flag == 1`, drops via `FUN_004eff80` if `H_VEH.baseline_id (+0x04) != vehi+0x526`, **or** if `H_VEH.seq (+0x05) <= vehi+0x527` and `(uint8(seq) - uint8(vehi+0x527) + 255) >= 0x1e` (`30`). Full sync (`hf == 0`) bypasses this gate unconditionally.
    4. **Body unpack gate (`0x00575e63..0x00575e98`):** Calls `FUN_004efea0` (`hf == 0`, `param_2 == 0`) or `FUN_004eff10(..., vehi+0x528, 0)` (`hf == 1`); returns immediately without modifying the vehicle if unpack returns `0`.
  - **Wire & framing:** When `header_flag == 0`, unpacks with `param_2 == 0` (`FUN_004efea0`); when `header_flag == 1`, unpacks with `param_2 = vehi + 0x528` (`FUN_004eff10` @ `0x00575e83`, so `locality` prefixes 1b `is_absolute` and velocities omit the 1b zero-preset flag). In PC LAN mode (`DAT_00636a08 == 0`, `hf = 0`), total framed length is **253 bits (32 bytes)** stationary (`19b` frame/hdr + `58b` `H_VEH` + `1b` + `93b` + `1b` + `1b` + `80b`), **346 bits (44 bytes)** with one velocity non-zero, or **439 bits (55 bytes)** with both velocities non-zero. (In `DAT_00636a08 == 1` public mode with `hf = 0`: `187b/24B`, `235b/30B`, `283b/36B`.) Dispatched via `FUN_004decc0` → `FUN_004efe20` → `FUN_004f0980` → `FUN_004f0ba0` → `FUN_004dd760` `case 5` → `0x004f7f90` → `0x004f7f30` → `0x00575de0`.
  - **Client application & `at_rest` wake (`haloce.exe:0x00575de0`):** Stores `vehi+0x527 = H_VEH.seq`, sets `vehi+0x10 |= 0x08000000`, and if `H_VEH.update_baseline (+0x06) != 0` copies `H_VEH.baseline_id -> vehi+0x526` and the 64-byte unpacked body into `vehi+0x528..0x567`. Re-orthogonalizes `forward` & `up` (`FUN_004052c0`/`FUN_00401990`), writes interpolation targets (`vehi+0x1c..0x24` pos, `vehi+0x48..0x50` lin vel, `vehi+0x2c..0x40` forward/up; sets `vehi+0x18 = 0x28 = 0x44 = 1`), and applies directly to active physics fields: **clears `vehi+0x10 &= ~0x20` (`at_rest`) when `body.at_rest == 0` to wake a sleeping vehicle** (when `body.at_rest == 1`, does **not** set `vehi+0x10 |= 0x20` and never touches the 15-tick sleep counter `vehi+0x4ce` in `0x005745f0`), writes `vehi+0x68..0x70` (`translational_velocity`), `vehi+0x8c..0x94` (`angular_velocity`), `vehi+0x74..0x7c` (`forward`), `vehi+0x80..0x88` (`up`), and unconditionally snaps `vehi+0x5c..0x64` (**world-space center of mass**, see `0x24` Vehicle Origin & Ground Clearance below) via `0x005743c0` (`UpdateVehiclePositionAndPassengers`, which shifts child units' `0x34c..0x354` by `new_pos - old_pos` and updates spatial cluster via `FUN_004f8bd0`). If `distance(pos, vehi+0x5c) > 10.0f` or `(vehi+0x10 & 0x20) != 0` or `dot(up, vehi+0x80) < 0.707f`, performs an immediate second snap. **Clock-offset timestamp (`0x005760b0..0x005760ee`, `0x004dee70` → `0x004dc7b0` → `0x004f0c20` → `0x004f0ca0`, `0x004fb550`):** `CH0 0x03` pong computes `half_rtt = (now_client_ms - client_time) >> 1` and averages up to `30` samples of `offset = server_time - (now_client_ms - half_rtt)` into `conn+0xad8[0]` (`sample_count` at `+0x04`); when `sample_count >= 11` (`> 0xa`), `0x00575de0` sets `vehi+0x54 = 1` and `vehi+0x58 = H_VEH.timestamp_ms - clock_offset` (otherwise `vehi+0x54 = 0`). `H_VEH.timestamp_ms` (`0x00635f58`, 32b LE via `0x004edd50`/`0x004edd80`) **must** use the same monotonic QPC ms clock (`FUN_00449b80`) as `CH0 0x03` pong `serverTime` (BE `uint32`). *(Note: `0x004fb550`, which reads `obj+0x54`/`obj+0x58` to extrapolate `obj+0x1c..0x24` when `|vel| > 0.05`, is only called from `0x0055c370` ← `BipedUpdateWrapperB`, not vehicle updates.)* Finally sets `vehi+0x18 = vehi+0x44 = vehi+0x475 = 1` and copies the 64-byte body to `vehi+0x56c..0x5ab`.
  - **Server scheduling, reliability & driver suppression (`haloceded.exe:0x00458980`, `0x004deee0`, `0x00524990`, `0x00524430`, `0x0051ec10`, `0x0059a425`):** `0x00524990` (vtable `+0x74`) permits emission when `last_sync_tick (+0x0c) == -1`, `game_tick >= last_sync_tick + vehicle_incremental_rate` (`4` ticks = 7.5 Hz), or `force_immediate (+0x524) == 1`. `0x004deee0` upgrades the packet to **reliable full sync (`hf = 0`, `update_baseline = 1`)** when `(vehi+0x10 & 0x04000000) != 0` (`network_baseline_dirty`) or on the first tick `at_rest` (`+0x10 & 0x20`) becomes `1` (`+0x09 == 0`, setting `+0x09 = 1`); subsequent parked ticks pack `hf = 1` deltas that emit `0` bytes against the matching baseline. When `use_new_vehicle_update_scheme != 0` (`1` by default at `haloceded.exe:0x0059a425` / `haloce.exe:0x00624a85`) and `vehicle_has_driver` (`0x0051ec10` / `0x00570380`: any seat with `flags & 0x04` occupied) is true, **all delta (`hf == 1`, `param_4 != 0`) `0x05` emissions are suppressed globally** (for all clients, not just the driver); driven vehicles sync to the driver via `0x24` and to remote clients via `0x28`/`0x2a` (`remote_player_vehicle_update_rate = 15` ticks, `haloceded.exe:0x0059a41c`). Full/baseline `0x05` (`hf == 0`, `param_4 == 0`) is not suppressed by this check.
- **`0x1b` (Unit Drop Weapon, `[Verified: haloce.exe:0x006363c8, 0x006363f0, 0x005714b0, 0x00570de0, 0x005715c0, haloceded.exe:0x005abda0]`):** `[object_index (unit, 9b, +0x00), object_index (weapon, 9b, +0x04), boolean (force_drop, 1b, +0x08)]` (`19`b body / `38`b = `5`B framed, `hf == 0` only; `hf != 0` discarded via `FUN_004eff80`).
  - **Side effects (`FUN_005714b0`):** Validates `unit` (`FUN_004fa7d0(unit, 3)`). If the unit's currently active weapon (`unit+0x2f2`) does not match `weapon`, searches `unit+0x2f8[0..3]` for `weapon`, sets `unit+0x2f4 = slot`, and immediately equips it via `FUN_00570de0(unit)`. Once `unit+0x2f8[unit+0x2f2] == weapon`, calls `FUN_005715c0(unit, force_drop)` to **drop the weapon**: drops only if `force_drop != 0` OR another weapon slot exists (`FUN_005712a0(cur_slot, 1) != cur_slot`), `(weapon+0x10 & 1) == 0`, and `FUN_004c5cb0()` succeeds. On drop, triggers `FUN_004954f0(0xd)`, detaches the weapon into the world (`FUN_00572400`), clears `unit+0x2f8[slot] = -1` and `unit+0x2f2 = -1`, and sets `unit+0x2f4 = FUN_005712a0(-1, 0)`. (This is a weapon-drop opcode, **not** a passive active-weapon switch.)
- **`0x1c` (Vehicle / Unit-with-Weapons Create, `FUN_00575810`, `[Verified: haloce.exe:0x00636150, haloceded.exe:0x005abb28]`):** `[definition_index (32b), object_index (9b), integer_medium (16b), player_index (5b), object_index (9b, parent), object_index × 4 (36b, weapon slots -> unit+0x2f8), integer_small (8b), point3d (96b), fixed_width_normal_8bit × 2 (40b PC / 16b public each), translational_velocity (1b zero / 94b PC / 49b public), angular_velocity (1b zero / 94b PC / 49b public)]` — Verified in `haloce.exe`: initializes `vehi+0x525..0x564`, `vehi+0x475 = 1`, `vehi+0x68..0x94`, and 4 weapon slots at `unit+0x2f8`. In PC LAN mode (`DAT_00636a08 == 0`), total wire length is **312 bits (39 bytes)** stationary (`19b` frame/hdr + `293b` body), **405 bits (51 bytes)** with one velocity non-zero, or **498 bits (63 bytes)** with both velocities non-zero (in `DAT_00636a08 == 1` public mode: `264b/33B`, `312b/39B`, `360b/45B`). Use `0x1c` (NOT `0x1e`) for spawning vehicles.
- **`0x1d` (Unit/Biped Create, `FUN_0055e5d0`, `[Verified: haloce.exe:0x00636588, haloceded.exe:0x005abf60]`):** `[definition_index, object_index, integer_medium, player_index, object_index (parent), fixed_width_normal_8bit (forward, 40b PC / 16b public), fixed_width_normal_8bit (up, 40b PC / 16b public, orthogonal — 80b PC total placing point3d at +550b from definition_index), object_change_colors (384b), boolean, fixed_width_6bits, integer_small, point3d (96b raw IEEE-754 float32), translational_velocity (1b zero / 94b PC / 49b public), grenade_counts, fixed_width_3bits (health: 0x7 = 100%), fixed_width_6bits (shield: (val/63.0) * 3.0, 0x15 = 100%, 0x3f = 300% overshield), boolean]` — Framed length is `682b/86B` (`775b/97B` moving) when `DAT_00636a08 == 0`, or `634b/80B` (`682b/86B` moving) when `DAT_00636a08 == 1`.
  - **Armor `object_change_colors` RGB Palettes (`haloceded.exe:0x0045e910` → `FUN_004f8490` → `FUN_00471c10`):** The resolved `(r, g, b)` float triplet (`channel / 255.0f`) is copied into all 4 change-color slots (12 × `real` = `384`b):
    - **Team games (`haloceded.exe:0x0045e910`):** Team `0` (Red) = `(1.0, 0.0, 0.0)` (`0x0054f33c`); Team `1` (Blue) = `(0.0, 0.0, 1.0)` (`0x0054f35c`).
    - **FFA games (`haloceded.exe:0x005ad768`, 18-entry `0x00RRGGBB` palette indexed by `0x0e+0x84` `color0` `0..17`):** `0` White `0xffffff`, `1` Black `0x000000`, `2` Red `0xfe0000`, `3` Blue `0x0201e3`, `4` Gray `0x707e71`, `5` Yellow `0xffff01`, `6` Green `0x00ff01`, `7` Pink `0xff56b9`, `8` Purple `0xab10f4`, `9` Cyan `0x01ffff`, `10` Cobalt `0x6493ed`, `11` Orange `0xff7f00`, `12` Teal `0x1ecc91`, `13` Sage `0x006401`, `14` Brown `0x603814`, `15` Tan `0xc69c6c`, `16` Maroon `0x9d0b0e`, `17` Salmon `0xf5999e`.
- **`0x1e` (Projectile / Grenade Create, `[Verified: haloce.exe:0x006315f0, 0x004c3ed0, 0x004c4060, 0x004c4430, haloceded.exe:0x005a6f90, 0x004ad900, 0x00520380]`):**
  - **Requires `header_flag == 0`** (`hf != 0` discarded via `FUN_004eff80`; empty header table `0x006225e0`). Framed length: `273`b (`35`B) 0-vel / `366`b (`46`B) 1-vel / `459`b (`58`B) 2-vel in LAN mode (`DAT_00636a08 == 0`); `207`b (`26`B) / `255`b (`32`B) / `303`b (`38`B) in public mode (`== 1`).
  - **Exact 11 Body Fields (struct size `0x54`, `proj` size `0x2b0`):**
    1. `[0]` `definition_index` (`0x0062e4d0`, `32`b, `+0x00`) — `'proj'` tag datum ID (`proj+0x00`).
    2. `[1]` `object_index` (`0x00622698`, `9`b, `+0x04`) — 1-based network object index registered via `FUN_004ed5c0`.
    3. `[2]` `region_permutation` (`integer_medium`, `0x00622a28`, `16`b, `+0x08`) — `int16` model region/variant index (`proj+0xb8`, passed in placement data `local_78`).
    4. `[3]` `owner_player_index` (`player_index`, `0x00622ac0`, `5`b, `+0x0c`) — 1-based owning player index (`0` = NONE → `-1` at `proj+0xc0`, resolved via `PTR_DAT_00622b18+0x28` into placement `local_8c[2]`).
    5. `[4]` `owner_object_index` (`object_index`, `0x00622698`, `9`b, `+0x10`) — 1-based owning/parent unit object index (`0` = NONE → `-1` at `proj+0xc4`, resolved via `PTR_DAT_006226f0+0x28` into placement `local_8c[3]`).
    6. `[5]` `forward` (`fixed_width_normal_8bit`, `0x00630a68`, `40`b LAN / `16`b public, `+0x20` *out-of-offset-order before `position` at `+0x14`*) — unit forward vector (`proj+0x74..0x7c`).
    7. `[6]` `up` (`fixed_width_normal_8bit`, `0x00630a68`, `40`b LAN / `16`b public, `+0x2c`) — unit up vector (`proj+0x80..0x88`, re-orthogonalized in `0x004c4060` via `FUN_004052c0` + `FUN_00401990`).
    8. `[7]` `angular_velocity` (`angular_velocity`, `0x006311e8`, `1`b zero / `94`b LAN / `49`b public, `+0x44`) — initial angular velocity (`proj+0x8c..0x94`, passed in placement data `local_40..0x38`).
    9. `[8]` `baseline_id` (`integer_small`, `0x006229b8`, `8`b, `+0x50`) — initial `0x01` baseline ID (`uint8` → `proj+0x27a`; `0x004c4060` also sets `proj+0x279 = 1`, `proj+0x27b = 0`).
    10. `[9]` `position` (`locality_reference_position`, `0x006314b0`, `93`b LAN / `75`b public with `param_2 == 0`, `+0x14` — **not** `point3d`) — initial world position written to placement data (`local_74..0x6c`) and `0x01` baseline `proj+0x27c..0x284`.
    11. `[10]` `translational_velocity` (`translational_velocity`, `0x00630e60`, `1`b zero / `94`b LAN / `49`b public, `+0x38`) — initial linear velocity written to `0x01` baseline `proj+0x288..0x290` and copied to active `proj+0x68..0x70` after `FUN_004f8bd0()`.
    - Creates the client-replicated projectile via `FUN_004f8dc0(local_8c, 1)` (`local_8c[1] |= 2`, `proj+0x04 = 1`).
  - **Grenade Throw & Detonation Sync Lifecycle (`[Verified: haloce.exe:0x00565a70, 0x00571780, 0x00571980, 0x00571b40, 0x004c0fc0, 0x004c0e20, 0x004c0f00, 0x004c3a30, haloceded.exe:0x005201c0, 0x00520380, 0x004aa9f0, 0x004aa850, 0x004ad460]`):**
    1. **Throw Animation (no dedicated throw opcode):** Triggered in `unit_update` (`haloce.exe:0x00565a70`) by `control_flags` bit 13 (`0x2000`, `throw_grenade`) — locally from player input, or for remote units from echoed `0x25`/`0x26`/`0x29`/`0x2a` — calling `FUN_00571780` (requires `unit+0x31c != -1` and `unit->grenade_counts[slot] >= 1`; starts `unit+0x2a3 = 0x21` throw animation, FP anim `0x11`, throw sound/effect, `unit+0x28d = 1`).
    2. **In-Hand Spawn & Count Sync (`0x04`):** In `FUN_00571980` (`haloceded.exe:0x005201c0`), decrements `unit+0x31e + slot` (client decrements locally only on predicted biped `obj+0x04 == 3`; authoritative count syncs via `0x04` `H_UNIT`). Multiplayer clients (`DAT_006b47b0 == 1`) return early without spawning a local projectile; the server spawns the `'proj'` attached to `"left hand"` with `proj+0x278 = 1`.
    3. **Release (`0x1e`) & Flight (`0x01`):** At the `0x21` release keyframe (`haloce.exe:0x005688e0`), `haloceded.exe:0x00520380` detaches the grenade, applies throw velocity (`0x004abd70`), and broadcasts reliable **`0x1e`** (`0x004ad900` → `0x004cc440`, priority `3`). In-flight updates use **`0x01`** (`H_OBJ`, `haloce.exe:0x004c4430`) against baseline `proj+0x279..0x290`.
    4. **Detonation (`0x30`, NOT `0x00`):** Client-replicated projectiles (`proj+0x04 == 1`) skip local detonation in `haloce.exe:0x004c0fc0`. When the server detonates (`haloceded.exe:0x004aa9f0`, `proj+0x04 == 0 && proj+0x278 == 1`), `haloceded.exe:0x004aa850` broadcasts reliable **`0x30` (Projectile Detonate: `[object_index (9b, +0x00), point3d (96b, +0x04)]`, `105`b body / `124`b = `16`B framed, `hf == 0` only, priority `3`)**, sets `proj+0x04 = 3`, and unregisters its network index (`0x004d67f0`) so `0x00` Object Delete is **not** also sent. On receiving `0x30`, `haloce.exe:0x004c0f00` unregisters the index, snaps position (`FUN_004f8bd0`), runs `FUN_004c3a30(0, 0.0)` (`projectile_detonate` — explosion effect, sound, and attached detonation), sets `proj+0x230 = 2`, and deletes the projectile (`FUN_004f94e0`). Resulting damage/kills sync separately via **`0x0b`** / **`0x0c`** / **`0x04`**.
  - **Weapon Projectile Replication (`0x1e` + `0x30`) vs. Client-Side Prediction `[Verified: haloceded.exe:0x004b0d00, 0x004b1a30, 0x004dfce0, 0x004ad900, 0x00520380, 0x00458980, 0x004aa9f0, 0x0059a444, haloce.exe:0x004c72d0, 0x00624aa4]`:**
    - **Gate (`weap_tag.triggers[i].flags & 0x2000` + `DAT_0059a444` / `DAT_00624aa4`):** In `haloceded.exe:0x004b0d00` (and `haloce.exe:0x004c72d0`), weapon firing checks trigger flag bit 13 (`0x2000` at `weap_tag.triggers[i]+0x00`, client-predicted projectile flag) together with the global toggle `DAT_0059a444` (`haloce.exe:DAT_00624aa4`, default `1`):
      - **Server-replicated (`0x1e` + `0x01` + `0x30` / `0x33`):** When `(trigger.flags & 0x2000) == 0 || DAT_0059a444 != 1` (e.g., Rocket Launcher, Fuel Rod Gun, Tank Cannon, Plasma Pistol overcharge; plus all thrown grenades via `haloceded.exe:0x00520380` @ `0x0052070d` which bypass trigger flags): the server passes `role = 0` (`obj+0x04 = 0`) to `FUN_004b1a30` → `FUN_004dfce0`, which calls vtable `+0x68`/`+0x64` (`0x004ad900`) to broadcast reliable **`0x1e`** (and subsequently replicates `0x01` flight updates via `0x00458980` and `0x30` detonation via `0x004aa9f0`). On the client (`haloce.exe:0x004c72d0`, `DAT_006b47b0 == 1`), `FUN_004c8000` is **skipped** entirely — the client waits for the server's `0x1e`.
      - **Client-predicted only (NO `0x1e`, NO `0x01`, NO `0x30`):** When `(trigger.flags & 0x2000) != 0 && DAT_0059a444 == 1` (e.g., Plasma Rifle bolts, Needler, AR, Pistol, Shotgun, Sniper, Plasma Pistol primary, Warthog/Ghost/Banshee guns): both server (`0x004b0d00`) and client (`0x004c72d0`) pass `role = 3` (`obj+0x04 = 3`, local-only) to `FUN_004b1a30` / `FUN_004c8000` → `FUN_004dfce0`. Because `proj+0x04 == 3` (`!= 0`), `FUN_004dfce0` does **not** emit `0x1e`, `0x00458980` skips `0x01`, and `0x004aa9f0` skips `0x30`; clients spawn and simulate visual projectiles purely from local/remote weapon fire (`0x0d` / `0x25`–`0x2a`), while authoritative hits/damage sync via `0x04`/`0x0b`/`0x0c`/`0x32`.
- **`0x1f` (Item/Equipment Create, `FUN_004bf210`, descriptor `0x006312a8`):** `[definition_index, object_index, integer_medium, player_index, object_index, integer_large, fixed_width_normal_8bit × 2 (40b PC / 16b legacy each), integer_small, point3d, translational_velocity, angular_velocity]` — Writes item network state to `obj + 0x244..0x268` (`eqip` size `0x294`). Do **not** send `0x1f` for `'proj'` datums; use `0x1e` instead.
- **`0x20` (Weapon Create, `[Verified: haloce.exe:0x00631980, 0x004c8db0, 0x004c8e10, 0x004c8fd0, haloceded.exe:0x005a7320, 0x004b27e0, 0x004b2840, 0x004b2a00]`):**
  - **Requires `header_flag == 0`** (`377`b / `48`B stationary or `470`b / `59`B moving in LAN mode `DAT_00636a08 == 0`; `329`b / `42`B or `377`b / `48`B in public mode `== 1`). There is **no `H_WPN` header table** (`header_table = 0x006225e0` empty, `0` bits).
  - **Exact 16 Body Fields (struct size `0x58`):**
    1. `[0]` `definition_index` (`32`b, `+0x00`) — `'weap'` tag datum ID (`weap+0x00`).
    2. `[1]` `object_index` (`9`b, `+0x04`) — 1-based network object index registered via `FUN_004ed5c0`.
    3. `[2]` `region_permutation` (`integer_medium`, `16`b, `+0x08`) — model region/variant index (`weap+0xb8` via `local_78` → `param_1[5]`).
    4. `[3]` `owner_player_index` (`player_index`, `5`b, `+0x0c`) — 1-based owning player index (`0` = NONE → `-1` at `weap+0xc0`).
    5. `[4]` `owner_object_index` (`object_index`, `9`b, `+0x10`) — 1-based owning/parent unit object index (`0` = NONE → `-1` at `weap+0xc4`).
    6. `[5]` `object_flags_mask` (`integer_large`, `32`b, `+0x14`) — ORed into `weap+0x10` (`|= local_e0`). Weapon vtable `+0x64` wrapper `haloce.exe:0x004c8db0` / `haloceded.exe:0x004b27e0` passes **`0x00000020`** (at-rest / stationary on ground) when `((weap+0x10 & 0x20) != 0) && ((weap+0x1f4 & 0x08) == 0)`, and **`0x00000000`** otherwise (e.g. carried/attached or moving).
    7. `[6]` `forward` (`fixed_width_normal_8bit`, `40`b LAN / `16`b public, `+0x24` *out-of-offset-order before `point3d` at `+0x18`*) — unit forward orientation vector (`weap+0x74..0x7c`).
    8. `[7]` `up` (`fixed_width_normal_8bit`, `40`b LAN / `16`b public, `+0x30`) — unit up orientation vector (`weap+0x80..0x88`, re-orthogonalized in `FUN_004c8fd0` via `FUN_004052c0` cross products + `FUN_00401990` normalize).
    9. `[8]` `baseline_id` (`integer_small`, `8`b, `+0x48` *before `point3d`/`vel`*) — initial `0x03` baseline ID (`uint8` → `weap+0x2e1`; `FUN_004c8fd0` also sets `weap+0x2e0 = 1`, `weap+0x2e2 = 0`).
    10. `[9]` `position` (`point3d`, `96`b, `+0x18`) — world XYZ coordinates (`float32 × 3`, packed from baseline `weap+0x2e4..0x2ec`, written to both `weap+0x5c..0x64` via `FUN_004f8bd0` and `weap+0x2e4..0x2ec`).
    11. `[10]` `translational_velocity` (`translational_velocity`, `1`b zero / `94`b LAN / `49`b public, `+0x3c`) — world linear velocity (`packed` from `weap+0x2f0..0x2f8`, written to both `weap+0x68..0x70` and `weap+0x2f0..0x2f8`).
    12. `[11]` `primary_rounds_unloaded` (`integer_medium`, `16`b, `+0x4a`) — **primary magazine (`mag[0]`) reserve / unloaded rounds** (`int16`, packed from baseline `weap+0x308`, written to both `weap+0x308` and `weap+0x2b6`).
    13. `[12]` `secondary_rounds_unloaded` (`integer_medium`, `16`b, `+0x4c`) — **secondary magazine (`mag[1]`) reserve / unloaded rounds** (`int16`, packed from baseline `weap+0x30a`, written to both `weap+0x30a` and `weap+0x2c2`).
    14. `[13]` `age` (`fixed_width_6bits`, `6`b, `+0x50`) — **weapon age / energy battery depletion** in `[0.0, 1.0]` (`0.0` = fresh / 100% battery, `1.0` = depleted / 0% battery; packed from baseline `weap+0x30c`, written to both `weap+0x30c` and `weap+0x240`). *(Note: weapon heat is at `weap+0x23c` and is NOT transmitted in `0x20` or `0x03`.)*
    15. `[14]` `primary_rounds_loaded` (`integer_medium`, `16`b, `+0x54`) — **primary magazine (`mag[0]`) loaded / clip rounds** (`int16`, packed from `weap+0x2b8`, written directly to `weap+0x2b8`; has no `0x03` baseline slot).
    16. `[15]` `secondary_rounds_loaded` (`integer_medium`, `16`b, `+0x56`) — **secondary magazine (`mag[1]`) loaded / clip rounds** (`int16`, packed from `weap+0x2c4`, written directly to `weap+0x2c4`; has no `0x03` baseline slot).
- **`0x2b` (Weapon Reload Start, `[Verified: haloce.exe:0x00631818, 0x004c6830, 0x004c68f0, haloceded.exe:0x005a71b8, 0x004b0260, 0x004b0320]`):** `[object_index (weapon, 9b), magazine_index (integer_medium, 16b: 0=primary, 1=secondary), rounds_unloaded (integer_medium, 16b -> weap+0x2d4+mag*2), rounds_loaded (integer_medium, 16b -> weap+0x2d8+mag*2)]` (`57`b body / `76`b = `10`B framed, `hf=0` mandatory, Channel 1 reliable priority `3`). Sets `weap+0x22c |= 0x0008` on client (`weap+0x04 == 1`), triggering `FUN_004c6970` on the next weapon tick.
- **`0x2c` (Weapon Mid-Reload Reserve Ammo Pickup Delta, `[Verified: haloce.exe:0x006317b0, 0x004c58d0, 0x004c5960, haloceded.exe:0x005a7150, 0x004af300, 0x004af390]`):** `[object_index (weapon, 9b), magazine_index (integer_medium, 16b), rounds_added (integer_medium, 16b, added to weap+0x2b6+mag*0x0c)]` (`41`b body / `60`b = `8`B framed, `hf=0` mandatory, Channel 1 reliable priority `3`; sent by `FUN_004af400` only when scavenging ammo while `mag.state == 1`).
- **`0x2d` (Weapon Reload Complete, `[Verified: haloce.exe:0x00631890, 0x004c6b70, 0x004c6c30, haloceded.exe:0x005a7230, 0x004b05a0, 0x004b0660]`):** `[object_index (weapon, 9b), magazine_index (integer_medium, 16b), new_rounds_unloaded (integer_medium, 16b -> weap+0x2b6+mag*0x0c), new_rounds_loaded (integer_medium, 16b -> weap+0x2b8+mag*0x0c)]` (`57`b body / `76`b = `10`B framed, `hf=0` mandatory, Channel 1 reliable priority `3`).
  - **Client writes (`FUN_004c6c30`, only when `weap+0x04 == 1`, `[Verified: haloce.exe:0x004c6c30]`):** Writes `weap+0x2b6+mag*0x0c` (`rounds_unloaded`), `weap+0x2b8+mag*0x0c` (`rounds_loaded`), `weap+0x2b2+mag*0x0c = 0` (`mag.reload_ticks_remaining`), `weap+0x2b0+mag*0x0c = 2` (`mag.state` = post-reload / pending chamber), and clears `weap+0x22c &= ~0x0008` (pending reload latch). Does **not** touch `mag.reload_ticks_total (+0x2b4)`, trigger states (`weap+0x261` primary, `weap+0x289` secondary), or `weap+0x238`.
  - **Firing / firing-sound loss conditions after `0x2b` → `0x2d` → `0x03` (`[Verified: haloce.exe:0x004c48f0, 0x004c6ec0, 0x004c6640, 0x004c72d0, 0x004c6de0, 0x004c6970, 0x004c9430]`):**
    1. **Stuck `mag.state == 2` when trigger/weapon is non-idle:** On the next tick, `FUN_004c48f0` calls `FUN_004c6ec0` to advance `mag.state` `2 → 3` (chambering, which then decrements `+0x2b2` to `0` and resets `mag.state = 0`), **only if** `weap+0x261 == 0 && weap+0x289 == 0 && weap+0x238 == 0`. Unlike `FUN_004c6970` (reload start, which explicitly resets `weap+0x261 == 7` via `FUN_004c7200(0)` on `weap+0x04 == 1`), `FUN_004c6c30` leaves `weap+0x261` untouched. If the player is holding fire in `case 7` (empty-click latch, only cleared on trigger release) or any non-zero trigger/weapon state when `0x2d` arrives, `mag.state` stays `2` and `FUN_004c6640` (`mag.state != 0` → `bVar3 = false`) suppresses `FUN_004c72d0` and its firing sound (`FUN_004c7b90`) until all three state bytes reach `0`.
    2. **Insufficient `new_rounds_loaded` in `0x2d` or `age >= 1.0f` in full `0x03`:** In `FUN_004c72d0`, firing sound (`sVar15 = 0`) requires `rounds_loaded (+0x2b8) >= trig_tag+0x22` (`rounds_per_shot`, unless `trig_tag.flags & 4`), `>= trig_tag+0x24` (`minimum_rounds_loaded`), and (if `weap_tag+0x308 & 0x800`) `age (+0x240) < 1.0f`. Because `0x03` (`FUN_004c9430`) never updates `rounds_loaded` (and updates `age` only when `hf == 0`), a `0x2d` carrying `new_rounds_loaded == 0` / `< rounds_per_shot` (or a `hf == 0` `0x03` setting `age >= 1.0f`) forces `bVar6 = false` (empty-click `sVar15 = 2`, latching `weap+0x261 = 7` instead of firing).
    3. **Missing/delayed `0x2d` after `0x2b` (`FUN_004c6de0`):** When `weap+0x04 == 1` finishes local reload countdown (`mag.state == 1`, `+0x2b2 - 1 < 1`), `FUN_004c48f0` calls `FUN_004c6de0`, which transfers ammo locally but leaves `mag.state == 1` (for non-looping magazines) waiting for `0x2d`, so `FUN_004c6640` continues blocking firing/sounds until `0x2d` arrives.
- **`0x2e` (Weapon Reload Interrupt / Cancel, `[Verified: haloce.exe:0x00631908, 0x004c7dc0, 0x004c7e80, haloceded.exe:0x005a72a8, 0x004b17f0, 0x004b18b0]`):** `[object_index (weapon, 9b), magazine_index (integer_medium, 16b), rounds_unloaded (integer_medium, 16b -> weap+0x2b6+mag*0x0c), rounds_loaded (integer_medium, 16b -> weap+0x2b8+mag*0x0c)]` (`57`b body / `76`b = `10`B framed, `hf=0` mandatory, Channel 1 reliable priority `3`). Clears `weap+0x22c &= ~0x0008` and calls `FUN_004c7f10` to reset trigger/magazine reload state to `0`.
- **`0x2f` (Netgame Equipment / Scenario Item Spawn, `[Verified: haloce.exe:0x00622fe0, 0x00460450]`):** `[object_index (9b, +0x00), tag_datum (integer_large, 32b, +0x04), netgame_equipment_index (integer_medium, 16b int16, +0x08)]` (`57`b body / `76`b = `10`B framed, `hf == 0` mandatory; `hf == 1` discarded via `FUN_004eff80`). Looks up `entry = scnr.netgame_equipment[netgame_equipment_index]` (`*(int *)(DAT_006e224c + 0x388)`, stride `0x90`), builds placement data from `entry+0x40..0x48` (position) and `entry+0x4c` (yaw → `(cos, sin, 0)`), spawns `tag_datum` via `FUN_004f8cb0`/`FUN_004f8dc0`, binds `object_index` via `FUN_004ed5c0`, sets `obj+0x10 |= 0x20` (levitate/no-physics) if `(entry.flags & 1) != 0`, and calls `FUN_004fad60`/`FUN_004f7e70`.
- **`0x30`:** `[object_index, point3d]`
- **`0x31` (Item / Object Velocity Impulse, `[Verified: haloce.exe:0x00636718, 0x004f3590, 0x004c0440]`):** `[object_index (9b, +0x00), impulse_magnitude (real, 32b f32, +0x04), impulse_direction (fixed_width_normal_16bit, 40b PC / 32b public, +0x08)]` (`81`b PC / `73`b public body, `hf == 0` mandatory). Computes `impulse_vec = impulse_direction * impulse_magnitude` and calls `FUN_004c0440(&impulse_vec, 0)`: if the object is unattached (`obj+0x11c == -1`) and `(obj+0x1f4 & 0x20) == 0`, clears stationary/rest flags (`obj+0x10 &= ~0x20`, `obj+0x1f4 &= ~8`), nudges off `"ground point"` if resting, adds `impulse_vec` to `obj+0x68..0x70` (translational velocity) and randomized torque to `obj+0x8c..0x94` (angular velocity), then calls `FUN_004c08c0`/`FUN_004fad60`.
- **`0x32` (Unit Hit Confirmation & Shield Damage Flash, `[Verified: haloce.exe:0x00636780, 0x004f1de0, 0x004f1420, 0x004f1c80]`):** `[object_index (victim unit, 9b, +0x00), shield_damage_fraction (fixed_width_6bits, 6b f32 in 0.0..1.0, +0x04), shield_depleted (boolean, 1b, +0x08)]` (`16`b body / `35`b = `5`B framed, `hf == 0` mandatory). On a valid victim unit (`FUN_004fa7d0(obj, 3)`): if `shield_damage_fraction > 0.0f`, clears shield stun (`unit+0xfc = 0`), sets `unit+0xe8 = 1.0f` if not depleted (`(unit+0x106 & 8) == 0`), and accumulates `unit+0xf4 = min(1.0f, unit+0xf4 + shield_damage_fraction)`; if `shield_depleted == 1`, `FUN_004f1420` plays the `model_collision_geometry+0x1a4` depletion effect, sets `unit+0x106 |= 8`, and zeroes `unit+0xe8 = 0.0f`; calls `FUN_0056a2a0` (hit-ping animation). Unconditionally calls `FUN_004f1c80`, playing multiplayer sound `0x2b` (hit-confirm beep) if `DAT_00624a64 != 0.0f` and `> 2` ticks since last play.
- **`0x33` (Projectile Attach to Object Node, `[Verified: haloce.exe:0x00631588, 0x004c2580, 0x004f9d50]`):** `[projectile_index (object_index, 9b, +0x00), target_object_index (object_index, 9b, +0x04), node_index (integer_medium, 16b int16, +0x08)]` (`34`b body / `53`b = `7`B framed, `hf == 0` mandatory). Validates `projectile_index` as a projectile (`FUN_004fa7d0(proj, 0x20)`) and `target_object_index` as any object (`0xffffffff`). If `proj_tag+0x17c & 8` (supercombine/needler), resets timers on same-tag projectiles attached to `target+0x118` and sets `proj+0x22c |= 0x80` if `> 5` are attached. Zeroes projectile velocities (`+0x68..0x70`, `+0x8c..0x94`), sets `proj+0x22c |= 8` and `proj+0x10 |= 0x20`, attaches to `target` node `node_index` via `FUN_004f9d50` (transforming into node-local space and writing `proj+0x11c = target`, `proj+0x120 = (uint8)node_index`), and initializes attached detonation rate `proj+0x244` from `proj_tag+0x1bc..0x1c0`.

### 5.4 Player, Roster & Vehicle Updates (`0x07`–`0x0a`, `0x0d`, `0x1a`, `0x21`–`0x2a`)

- **`0x07` (Player Add / Sync, `77`b):** `[integer_small (machine slot), integer_large (player datum), player_index, integer_large (player info)]`
- **`0x08` (Player Unit / Vehicle / Weapon Bind, `[Verified: haloce.exe:0x0047a7b0, 0x00623e00, haloceded.exe:0x00472020]`):** `[player_index (5b), object_index (biped, 9b), integer_large (32b), object_index (parent/vehicle, 9b), integer_medium (seat_index, 16b), object_index × 4 (weapon slots, 36b), integer_medium (active weapon idx, 16b), integer_medium × 2 (32b)]` — In `haloceded.exe`, `FUN_00472020` has **only two callers**: player spawn (`FUN_00472440`) and late-join initial snapshot (`FUN_004ca2f0`, which populates `parent` and `seat_index` if the existing player is seated in a vehicle).
  - **Preconditions (`haloce.exe:0x0047a7b0`):** Requires `header_flag == 0` (`hf == 1` is silently discarded via `FUN_004eff80`). Both `player_index` (must already exist via `0x07`) and `biped` `object_index` (must already exist via `0x1d`/`0x1c` and pass `FUN_004fa7d0(biped, 3)`) must resolve or `FUN_0047a7b0` silently no-ops (no `0x68` disconnect). For each of the 4 carried weapon slots (`unit+0x2f8[0..3]`), if `weapon_index == 0` or unresolved, `FUN_0047a7b0` sets `unit+0x2f8[i] = -1` instead of calling `FUN_00570b00`; similarly, if `parent != 0 && parent != -1` resolves, it calls `FUN_00569e30(biped, vehicle, (int16)seat_index)`. Therefore, **`0x20` (weapons), `0x1c` (vehicle, if seated), `0x1d` (biped), and `0x07` (player) must precede `0x08`**, though missing objects never trigger `0x68`.
  - **Never send `0x08` mid-life on vehicle enter or exit:** `FUN_0047a7b0` unconditionally writes `*(uint16 *)(biped + 0x2f2) = 0xffff` without calling `FUN_004f9f20` to detach an already-drawn weapon (`w0 + 0x11c == biped`), causing `FUN_0056fd40` -> `FUN_00570da0` -> `FUN_00570de0` -> `FUN_004f9540` on subsequent vehicle exit to set `w0->next_sibling (+0x114) = biped->first_child (+0x118) = w0` and hang/crash `haloce.exe` inside `FUN_004fbbc0`.
- **`0x09` (Unit Vehicle Exit, `[Verified: haloce.exe:0x0056fb00, 0x0056fb70, 0x0056fd40, 0x0055e290, 0x00636278, haloceded.exe:0x0051e300, 0x0051e400, 0x0051e5d0, 0x005173b0, 0x0050cdf0]`, `10`b body / `29`b framed = `4` bytes):** `[object_index (biped, 9b), boolean (immediate_exit, 1b)]` — **`0x09` is strictly vehicle EXIT and is NEVER sent on vehicle enter.** In `haloce.exe` `FUN_0056fb00`, looks up `pvVar1 = object_table[object_index]` and:
  - When `immediate_exit == 0` (`haloceded.exe` `FUN_0050b0c0` / `FUN_0051e400` voluntary exit): sets `AL = 1` (`0x0056fb39`) and calls `FUN_0056fb70()` to play the `0x1b` exit animation while **keeping `biped+0x11c` and `biped+0x2f0` attached on both client and server** until `FUN_005688e0` / `haloceded.exe:0x005173b0` `case 0x1b` finishes and calls `FUN_0056fd40(biped, 1, 1, 1)` / `FUN_0051e5d0(biped, 1, 1, 1)` (which detaches, runs the 2-pass 27-point safe-exit wall check `FUN_0055e290` / `FUN_0050cdf0`, and adds the exit anim velocity without sending a second `0x09`); falls back immediately to `FUN_0056fd40(pvVar1, 0, 1, 0)` only if `FUN_0056fb70()` returns `0`. See [11_vehicles_physics_and_sync.md](../physics/11_vehicles_physics_and_sync.md) §2.
  - When `immediate_exit == 1` (`haloceded.exe` `FUN_0051e5d0` / overturned ejection in `FUN_0050b0c0` / teleport `FUN_00470280` / death `FUN_00519430`): calls `FUN_0056fd40(pvVar1, 0, 1, 0)` directly, detaching `biped + 0x11c = 0xffffffff`, clearing `biped + 0x2f0 = 0xffff`, running the safe-exit wall check (`FUN_0055e290`), re-drawing the stowed weapon via `FUN_00570da0`, and flushing local prediction history via `FUN_004ea830`.
- **`0x0a` (Player / Unit Action Event, `[Verified: haloce.exe:0x00623ef8, 0x00623f20, 0x0047ba50, 0x0047bee0, 0x0047c228, 0x0047bd80, haloceded.exe:0x005998b8, 0x00473590]`, `87`b body / `106`b framed = `14` bytes, `hf == 0` only):** `[player_index (5b, +0x00), integer_large (sub_param, 32b, +0x04), object_index (target_object_index, 9b, +0x08), integer_medium (action_type, 16b, +0x0c), integer_medium (seat_index, 16b, +0x0e), object_index (secondary_object_index, 9b, +0x10)]`.
  - **Pre-dispatch (`FUN_0047ba50`):** Resolves `player_index`, `target_object_index` (aborts if `target_object_index != -1` and unresolved), and `secondary_object_index`. Writes `player+0x24 = target_datum`, `player+0x28 = action_type`, `player+0x2a = seat_index`. Dispatches on `sub_param`: `0` → `FUN_0047bee0(player)`, non-zero (`1`) → `FUN_0047bd80(EAX=player, secondary_datum)`.
  - **`sub_param == 0` (`FUN_0047bee0`, jump table `0x0047c228` for `action_type` `5..11`; values `< 5` or `> 11` no-op):**
    - `5` (**Equipment pickup**, `0x0047bf4e`): drops any carried equipment in `unit+0x318` (`FUN_005709c0`), attaches `target_object_index` to `unit+0x318` (`FUN_005708a0(unit, target, 0)`), and if successful notifies HUD (`FUN_004b1740(target->tag_id, 0)`). `seat_index` and `secondary_object_index` unused.
    - `6`, `7` (`0x0047c21b`): no-op in `FUN_0047bee0` (require `sub_param != 0`).
    - `8`, `9` (**Enter vehicle — NEVER vehicle exit**, shared handler `0x0047bfa6`): `target_object_index` = vehicle, `seat_index` = seat index (`secondary_object_index` unused). Both `8` and `9` jump to the exact same enter-vehicle path (vehicle exit is strictly message **`0x09`**, above). Checks seat availability (`FUN_00569d00`; on client if unit is in `0x1b` exit anim `unit+0x2a3 == 0x1b`, forces `FUN_0056fd40(unit, 1, 1, 0)` and re-checks; if still occupied, notifies occupant actor via `FUN_0042b810`). Calls `FUN_00569e30(unit, vehicle, seat_index)` and on client zeroes remote interpolation (`player+0x17c/0x180/0x1dc/0x1e0`) or flushes local prediction (`FUN_004ea830`). On vehicle enter (`haloceded.exe:0x00473940` → `0x00473590`), server sends ONLY `0x0a` with `sub_param = 0`, `action_type = 8`, `secondary_object_index = 0`.
    - `10` (**Activate `device_control`**, `0x0047bf3d`): calls `FUN_0044ca00(EAX=target_object_index, unit)` → if `*(int16 *)(target + 0xb4) == 8` (`device_control`; ignores `device_machine == 7`), invokes `FUN_0044b750()`. `seat_index` and `secondary_object_index` unused.
    - `11` (`0xb`, **Flip vehicle**, `0x0047c0f3`): sets `unit+0x32c = target_object_index`, `unit+0x330 = current_tick`, computes flip direction `1..4` from `vehi+0x74..0x7c` and unit-to-vehicle vector, sets `vehi+0x4cc |= 0x10`, `vehi+0x4d1 = dir`, `vehi+0x4d2 = 0`. `seat_index` and `secondary_object_index` unused.
  - **`sub_param != 0` (`FUN_0047bd80`, `action_type` `6..7`; all other values no-op):**
    - `6` (**Weapon swap**, `0x0047be17`): `target_object_index` = new weapon to pick up; `secondary_object_index` = carried weapon to replace (`seat_index` unused). If active weapon `!= secondary_object_index`, searches `unit+0x2f8[0..3]` for `secondary_object_index`, sets `unit+0x2f4 = slot`, and equips via `FUN_00570de0`. Forces drop of active weapon (`FUN_005715c0(unit, 1)`), picks up `target_object_index` (`FUN_00570b00(unit, 1)`), posts HUD pickup (`FUN_004b17f0(target->tag_id, 0)` with `BL = 0`), and calls `FUN_004752d0(unit)`.
    - `7` (**Weapon pickup**, `0x0047bdd0`): `target_object_index` = weapon to pick up (`seat_index` and `secondary_object_index` unused). Calls `FUN_00570b00(unit, 1)` and, if successful, posts HUD pickup (`FUN_004b17f0(target->tag_id, 0)` with `BL = 0`).
- **`0x0d` (Client Input Update, `H_0D`):** `[update_tick_count (5b), control_flags (10b), real (yaw), real (pitch), digital_throttle (4b), fixed_width_1bit (1b), fixed_width_weapon_index (3b), fixed_width_grenade_index (2b), integer_medium (16b)]`
- **`0x1a` (Player Team Change):** `[integer_small, integer_small]`
- **`0x21` (Server Info & Initial Roster, 11 fields):**
  - `[0]` `network_game_name` (Kind 6: 7-bit len + UTF-16LE, max 64 chars)
  - `[1]` `network_map` (Kind 9: `[integer_large (32b), map_name (8-bit len + ASCII, max 128)]`)
  - `[2]` `game_variant` (Kind 9: `[description (5-bit len + UTF-16LE, max 24), integer_large (32b), universal_variant (24 fields, 484b: bool, u8×3, 9b flags, u32, bool, u8×3, u32×4, real, u32×5, u8, u32, bool, u32), game_engine_variant (56 × u8 = 448b), game_variant_flags (1b)]`; see [HALO_CE_GAMEPLAY_SPEC.md](../gameplay/HALO_CE_GAMEPLAY_SPEC.md) §5.3 for the full field-by-field layout and union structs.
  - `[3..4]` `integer_small × 2` (server state, `max_players`)
  - `[5..6]` `integer_medium × 2` (flags/password word, `current_player_count`)
  - `[7]` `network_game_players` (Kind 8 array, 16 × `network_player`: `[name (4-bit len + UTF-16LE, max 12), integer_medium × 2, integer_small × 4 (machine_index, controller_index, team, player_list_index)]`)
  - `[8..10]` `integer_large × 3`
- **`0x22` (Protocol Params — Compiled Off in Retail):** `[integer_small, parameters_protocol_array]` — Gated on `haloce.exe:DAT_006b8240 == 1` / `haloceded.exe:DAT_00620a10 == 1` (both permanently `0` in retail). Never transmitted by retail `haloceded.exe`, and must **not** be sent during retail joins (see §3.3 & §4.1).
- **`0x23` (Local Player Position, `[Verified: haloce.exe:0x00635000, 0x004e8ca0, 0x004ea2c0, 0x004ea260, 0x004ea870, 0x004ea900, haloceded.exe:0x005aa9d8, 0x00470d80, 0x004d4290, 0x004d4c90, 0x0059a408]`):** `[local_player_update_sequence_number (5b), update_id (6b), point3d (96b abs)]`. **Requires `header_flag == 0` (`126`b / `16`B framed):** `FUN_004e8ca0` checks `*(int *)*in_EAX == 0` (`hf == 0`) and discards any `hf == 1` delta `0x23` via `FUN_004eff80()`. The 5-bit `local_player_update_sequence_number` uses a mod-32 half-range sliding window (`0x004ea2c0`: `delta` in `1..15` accepted, duplicates/out-of-window discarded). There is **no position-error threshold**: once accepted, `FUN_004ea260` invokes `FUN_004ea900(..., param_6 = 0)`, which looks up and prunes the prediction queue up to `update_id` (`0x004ea870`), skips rewind if seated in any vehicle (`biped+0x11c != -1`, since `0x00570410` fails for passengers and `param_6 == 0` fails for drivers) or in vehicle enter/exit animation (`biped+0x2a3 == 0x1a` or `0x1b`), otherwise restores recorded biped state, overwrites `biped+0x5c..0x64` with the server's `0x23` position, and replays all unacknowledged inputs forward (`FUN_00565a70` + `FUN_0055c560`).
  - **Server cadence, `update_id` & vehicle gating (`haloceded.exe:0x00458a80` → `0x00470ee0` → `0x00470d80` → `0x004d4290` → `0x004d4c90`):** Sent **unreliable** on Channel 1 (`hf == 0`) once every **`local_player_update_rate = 15` ticks (`500 ms` = 2 Hz, `haloceded.exe:0x0059a408`)** (or immediately on first ack when `player+0xec == -1`), gated on `0 <= player+0xf4 < 64` (populated by `0x00470d80` from `unit+0x4bc` when `unit+0x4b8 == 1`, set by `0x00515980` when draining `0x0d` inputs). **Suppressed only for vehicle drivers, NOT passengers:** `0x004d4290` routes to `0x24` (`0x004d4da0`) only when `FUN_004717b0` (`seat.flags & 0x04`, driver seat) is true and `use_new_vehicle_update_scheme != 0` (`0x0059a425`); passengers fall through to `0x004d4c90` (`0x23`, with `player+0xf8..0x100` holding the parent vehicle's `object+0x5c`), which `haloce.exe:0x004ea900` silently ignores while seated. Every captured on-foot `0x23` in `captures/halo_move.pcap` (38/38) carries `update_id = N - 1` (one tick behind the most recent `0x0d` `update_id = N`) and the authoritative position from tick `N - 1`.
  - **Ground movement integration (`FUN_00560490` / `FUN_00562490`, verified in `captures/halo_move.pcap`):** Horizontal velocity ramps toward desired velocity by `0.32 / 30` wu/tick (`GROUND_ACCEL_PER_TICK`), with max forward speed `0.075` wu/tick (`2.25` wu/s) and back/strafe speed `2.0 / 30` wu/tick (`2.0` wu/s), matching `haloceded.exe` (`0.44867` vs `0.44838` over 9 ticks, `0.075` steady-state).
- **`0x24` (Local Vehicle Physics, `[Verified: haloce.exe:0x00635068, 0x004e8da0, 0x004ea2c0, 0x004ea900, 0x005743c0, 0x00570410, haloceded.exe:0x005aaa40, 0x00470d80, 0x004d4290, 0x004d4da0, 0x004717b0, 0x0059a40c, 0x0059a425]`, `param_2 == 0` no baseline):** `[local_player_update_sequence_number (5b), update_id (6b), object_index (9b), locality_reference_position (93b abs when DAT_00636a08==0 / 75b when ==1), translational_velocity (1b zero / 94b when DAT_00636a08==0 / 49b when ==1), angular_velocity (1b zero / 94b when DAT_00636a08==0 / 49b when ==1), fixed_width_normal_8bit × 2 (forward, up; 40b each when DAT_00636a08==0 / 16b each when ==1)]` — **Requires `header_flag == 0`** (`hf != 0` discarded via `FUN_004eff80`). Both `translational_velocity` (config `0x00630b40`, `[-100, +100]`) and `angular_velocity` (config `0x00630ec8`, `[-8, +8]`) unpack via `FUN_004ef1a0` -> `FUN_004d2d50` -> `FUN_004eec80` with `preset_count == 1` (`0,0,0`). In standard PC LAN mode (`DAT_00636a08 == 0`, negotiated by `0x04` `payload[8] = 0`), total framed length is **214 bits (27 bytes)** stationary (`19b` frame/hdr + `20b` + `93b` + `1b` + `1b` + `40b` + `40b`, leaving `2 <= 7` padding bits), **307 bits (39 bytes)** when one velocity is non-zero (`5 <= 7` padding bits), or **400 bits (50 bytes)** when both velocities are non-zero (`0` padding bits). (In `DAT_00636a08 == 1` public mode with `0x04` `payload[8] = 1`, total framed length is `148b/19B`, `196b/25B`, or `244b/31B`.)
  - **Client application & rewind (`haloce.exe:0x004e8da0` → `0x004ea900`):** Re-orthogonalizes `forward` & `up` (`FUN_004052c0`/`FUN_00401990`) and checks `local_player_update_sequence_number` against the same mod-32 half-range window (`0x004ea2c0`) as `0x23`. In `0x004ea900`, requires `biped+0x11c != -1`, **driver seat** (`0x00570410`: `seat.flags & 0x04`), `piVar5[10] == 1` (prediction node recorded in vehicle mode), and `biped+0x2a3 != 0x1a/0x1b`; if `vehi+0x524 != 0`, clears `vehi+0x524 = 0` and skips one reconciliation. Otherwise restores recorded vehicle state from `piVar5`, snaps `vehi+0x5c..0x64` to `locality_reference_position` via `FUN_005743c0` (also shifting child units' `0x34c..0x354` by `new_pos - old_pos`), overwrites `vehi+0x68..0x70` (`translational_velocity`), `vehi+0x8c..0x94` (`angular_velocity`), `vehi+0x74..0x7c` (`forward`), and `vehi+0x80..0x88` (`up`), and replays unacknowledged ticks via `FUN_004fb800(vehicle_datum)`.
  - **Server cadence & driver-only gating (`haloceded.exe:0x004d4290` → `0x004d4da0`):** Sent **unreliable** on Channel 1 (`hf == 0`) once every **`local_player_vehicle_update_rate = 15` ticks (`500 ms` = 2 Hz, `haloceded.exe:0x0059a40c`)** (or immediately when `player+0xec == -1`), sharing `player+0xe8` (`local_player_update_sequence_number`) with `0x23`. **Driver-only:** gated on `FUN_004717b0` (`seat.flags & 0x04`) and `use_new_vehicle_update_scheme != 0` (`0x0059a425`); **never sent to passengers**. `locality_reference_position` is packed from `player+0xf8..0x100`, which `0x00470d80` copies directly from `vehicle+0x5c..0x64`.
  - **Vehicle Origin (`object+0x5c`) & Ground Clearance (`vehi` + `phys` tags, `[Verified: haloce.exe:0x0050b150, 0x0050adc0, 0x0050b3d0, 0x0050b5d0, 0x0050d0f0, 0x00578860, 0x00637be4]`):**
    - `object+0x5c..0x64` (transmitted as `locality_reference_position` in `0x05`/`0x24`/`0x28`/`0x2a` and `position` in `0x1c`) is the vehicle's **world-space center of mass**, NOT the chassis/model origin. In `FUN_0050adc0` and `FUN_0050d0f0`, the tag-local model origin is recovered as `world_model_origin = object+0x5c - R * phys.center_of_mass` (`phys+0x0c..0x14`).
    - Each `phys` mass point (`phys+0x74` count / `phys+0x78` array, stride `0x80`, local position `mp+0x38..0x40`, contact sphere radius `mp+0x68`) sits at `p_world = object+0x5c + R * (mp.position - phys.center_of_mass)` and tests against BSP geometry as a sphere of radius `mp.radius` (`FUN_0050b3d0`), giving flat-floor penetration `d = mp.radius - (p_world.z - floorZ)`.
    - For `d > 0`, `FUN_0050b5d0` applies upward spring-damper force `F_n = ((d / phys.ground_depth [+0x24]) * g - v_n * phys.ground_damp_fraction [+0x28]) * phys.mass [+0x08]` (with `g = _DAT_00637be4 = 0.003565177f` wu/tick²). At flat-ground equilibrium against `F_g = -phys.gravity_scale [+0x1c] * g * phys.mass` across `N` supporting points (`d_eq = (phys.gravity_scale / N) * phys.ground_depth`), `object+0x5c.z` rests at `floorZ + max_i(mp[i].radius - mp[i].position.z) + phys.center_of_mass.z - d_eq`. Clamping `object+0x5c.z` directly to `floorZ` places the center of mass on the floor plane, burying the wheels/chassis by `max_i(mp[i].radius - mp[i].position.z) + phys.center_of_mass.z`.
    - For hover/antigrav vehicles (`phys+0x68`/`0x6c` `powered_mass_points`, stride `0x80`, flag `0x40` at `pmp+0x20`, e.g. Ghost), `FUN_0050b5d0` casts a downward ray `(0, 0, -1)` of length `L = pmp.antigrav_height (+0x2c) + mp.radius (+0x68)` from `p_world`, computing clearance `h = hit_t * L - mp.radius` and applying upward force proportional to `((1 - h / antigrav_height)^2 * g - v_n * pmp.antigrav_damp_fraction (+0x30)) * pmp.antigrav_strength (+0x24) * phys.mass`, suspending `p_world.z` above `floorZ + mp.radius` by up to `pmp.antigrav_height`.
- **`0x25` / `0x26` (`H_ACT` = **12 bits** `[player_index (5b), update_id (6b), remote_player_action_update_baseline_id (1b)]`; `0x26` has `max_count = 16`, `[Verified: haloce.exe:0x00635120, 0x00635210, haloceded.exe:0x005aaaf8, 0x005aabe8]`):** `[update_tick_count (5b), control_flags (10b), fixed_width_normal_8bit (40b PC / 16b public), digital_throttle (4b), fixed_width_1bit (1b), fixed_width_weapon_index (3b), fixed_width_grenade_index (2b)]` (`65`b PC / `41`b public body per element). Note that after the `12`b outer frame prefix + `7`b base header + `4`b `(element_count - 1)` + `12`b `H_ACT` (`5`b `player_index` + `6`b `update_id` + `1`b `baseline_id`), `update_tick_count` naturally begins at **bit `35` (`byte[4] >> 3`)** with **zero padding bits** (`12 + 7 + 4 + 12 = 35`; `N = 1` full sync is `35 + 65 = 100` bits = `13` bytes in PC mode, or `35 + 41 = 76` bits = `10` bytes in public mode).
  - **Client handler (`haloce.exe:0x004e9030` → `0x004e99d0`, `[Verified: haloce.exe:0x004dd760]`):** `case 0x26` dispatches to `FUN_004e9030` (not `FUN_004dd160`, which is a legacy Channel 0 class `4` handler called by `FUN_004df5e0`). On `hf == 0`, unpacks via `FUN_004efea0`; on `hf == 1`, unpacks directly via `FUN_004f0ae0` against `player+0xf0` and unconditionally sets `local_97 = 1`. Silently ignores unknown/local players (`player+0x02 != -1`) and never calls `FUN_004dc740` directly. During live play, `0x26` is batched in `haloceded.exe:0x004d4aa0` and flushed via `FUN_004d4af0` → `FUN_004cc440` (reliable on baseline rollover, unreliable otherwise).
- **`0x27` (`H_RPOS` = **14 bits** `[player_index (5b), update_id (6b), remote_player_update_sequence_number (3b)]`, `[Verified: haloce.exe:0x006352b8, 0x00635300]`):** `[locality_reference_position]`
- **`0x28` (`H_RPOS` = **14 bits**, `[Verified: haloce.exe:0x00635348, haloceded.exe:0x005aad20]`):** `[object_index, locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2 (40b PC / 16b public each)]`
- **`0x29` (`H_RP` = **15 bits** `[player_index (5b), update_id (6b), remote_player_action_update_baseline_id (1b), remote_player_update_sequence_number (3b)]`, `[Verified: haloce.exe:0x006353e0, 0x00635438, haloceded.exe:0x005aadb8, 0x005aae10]`):** Same 7 leading action fields as `0x25` + `[locality_reference_position]` (`hf=0` framed: `192`b / `24`B in PC mode, `150`b / `19`B in public mode).
- **`0x2a` (`H_RP` = **15 bits**, `[Verified: haloce.exe:0x006354f0, haloceded.exe:0x005aaec8]`):** Same 7 leading action fields as `0x25` + `[object_index (vehicle), locality_reference_position, translational_velocity, angular_velocity, fixed_width_normal_8bit × 2 (40b PC / 16b public each)]` (`hf=0` stationary framed: `283`b / `36`B in PC mode, `193`b / `25`B in public mode).

#### Client-Prediction Parity (Biped `0x23`, Vehicle `0x24`, Shield `0x04`)

All simulation ticks run at **30 Hz** (`dt = 1/30 = 0.033333335 s`), with world gravity **`g = 0.0035651773 wu/tick²`** (`0x3b69a5c8` at `haloce.exe:0x00637be4`).

1. **Biped Movement, Jump & Crouch (`0x23` Rewind Parity, `[Verified: haloce.exe:0x0055c560, 0x0055d7a0, 0x00560490, 0x005621b0, 0x00562490, 0x00637be4]`):**
   - **Input Conditioning (`0x0055c560`):** `0x0d` throttle `(tx, ty)` at `unit+0x278..0x27c` is zeroed if `tx² + ty² < 0.010000001` (`|t| < 0.1`). Facing `(fx, fy)` is the XY-normalized `unit+0x224..0x22c` (`cos yaw, sin yaw`).
   - **Tag Sources (`matg.player_information` at `[DAT_006e2260+0x174]` & `bipd`):**
     - `matg.pi+0x2c` (`walking_speed`), `+0x34` (`run_forward`), `+0x38` (`run_backward`), `+0x3c` (`run_sideways`), `+0x40` (`run_acceleration`), `+0x44` (`sneak_forward`), `+0x48` (`sneak_backward`), `+0x4c` (`sneak_sideways`), `+0x50` (`sneak_acceleration`), `+0x54` (`airborne_acceleration`), `+0x80` (`stun_movement_penalty`), `+0x84` (`stun_jumping_penalty`).
     - **Multiplayer Overrides (`0x00560490`):** When multiplayer (`[DAT_0068c83c+9] != 0`) or `bipd.flags (+0x2f4) & 0x1000`, overrides `matg.pi+0x2c = 0.512`, `run_forward (+0x34) = 2.25`, `run_backward (+0x38) = 2.0`, `run_sideways (+0x3c) = 2.0`, and `run_acceleration (+0x40) = 0.32` (`0x3ea3d70a`).
     - Speed scalar `s = (1.0 - matg.pi+0x80 * unit+0x424 [stun]) * player+0x6c [speed_mult]`. Let `c = biped+0x50c` (`crouching` in `[0, 1]`).
   - **Desired Velocity & Accel per Tick (`0x00560490`):**
     - `v_fwd_max = lerp(run_forward, sneak_forward, c)` if `tx > 0`, else `lerp(run_backward, sneak_backward, c)`.
     - `v_side_max = lerp(run_sideways, sneak_sideways, c)`.
     - `v_des_local = (s * tx * v_fwd_max * dt, s * ty * v_side_max * dt)` (`wu/tick`).
     - `a_ground = lerp(run_acceleration, sneak_acceleration, c) * dt` (`0.32 / 30 = 0.01066667 wu/tick²` standing in MP).
     - `a_air = airborne_acceleration * dt`.
   - **Grounded Integration (`(biped+0x4cc & 1) == 0`, `0x00562490`):**
     - Horizontal desired velocity `(v_des_fwd * fx - v_des_side * fy, v_des_fwd * fy + v_des_side * fx)` is projected onto ground plane `n = (nx, ny, nz)` (`vz = -(vx*nx + vy*ny)/nz` when `nz > 0.0001`), re-normalized to `|v_des|` (scaled by slope multipliers `bipd+0x364`, `+0x370`, `+0x4d0..0x4e0` on inclines).
     - `dv = clamp_len(v_des - v_cur, a_ground)` (deceleration/friction when `t == 0` uses the exact same `a_ground` clamp toward `0`).
     - `v_new = v_cur + dv - 0.0078125 * n` (`-1/128` ground-stickiness bias along surface normal).
   - **Airborne Integration (`(biped+0x4cc & 1) != 0`, `0x00562490`):**
     - `dv_xy = clamp_len(v_des_world_xy - v_cur_xy, a_air)`.
     - `v_new = (v_cur.x + dv_xy.x, v_cur.y + dv_xy.y, v_cur.z - g)`.
   - **Jump Impulse (`0x005621b0`):**
     - Requires grounded (`(biped+0x4cc & 1) == 0`) and not on ladder (`*(int16 *)(biped+0x508) != 1`).
     - `v_jump = bipd+0x3b4 [jump_velocity, wu/tick] * (1.0 - matg.pi+0x84 * unit+0x424 [stun])` (`* 4.0` if `DAT_008160e4` super-jump).
     - If `dot(vel, up) < v_jump`: `vel += (v_jump - dot(vel, up)) * up`. Sets `biped+0x4cc |= 1`, clears `biped+0x4d8 = -1`.
   - **Crouch Transition & Pill Geometry (`0x00560490`, `0x0055d7a0`, `0x00562490`):**
     - Each tick, `c = biped+0x50c` steps by `+bipd+0x4cc` (when `unit+0x2a7 == 3`, crouching) or `-bipd+0x4cc` (otherwise), clamped to `[0, 1]`.
     - Collision pill (`0x0055d7a0`): `radius = bipd+0x42c`, `cyl_height = lerp(bipd+0x424 [standing_height], bipd+0x428 [crouching_height], c) - 2 * radius`.
     - **Airborne crouch-jump foot lift (`0x00560490`, `0x00562490`):** When airborne and `|dc| > 0.01`, adds `dz_crouch = (bipd+0x424 - bipd+0x428) * dc` to `v_new.z` during the sweep (`FUN_0050a8c0`) and subtracts it back afterward, lifting the feet while keeping the head fixed.

2. **Vehicle Drive / Hover / Flight (`0x24` Rewind Parity, `[Verified: haloce.exe:0x005745f0, 0x0050ed70, 0x0050ec80, 0x0050ec00, 0x00576250, 0x005763c0, 0x00576bc0, 0x005775d0, 0x00577650, 0x00577b50, 0x0050b5d0]`):**
   - **Common Control Smoothing (`0x005745f0`, `0x0050ed70`, `0x0050ec80`, `0x0050ec00`):**
     - `vehi` speed bounds at `+0x2f8..0x304` (`max_fwd`, `max_rev`, `accel`, `decel`, all in `wu/tick` and `wu/tick²`) and slide bounds at `+0x330..0x33c`. Driver yaw error `yaw_err = atan2(dot(up × forward, aim), dot(forward, aim))`.
     - Handbrake (`vehi+0x4cc & 8`): active when `control_flags & 0x02`, or when `vehi.flags (+0x2f0) & 0x10` and `throttle.x` opposes `vehi+0x4d4`.
     - `throttle` (`vehi+0x4d4`) ramps toward `0.0` (if handbrake) or `unit+0x278` (`throttle.x`) via `0x0050ed70`/`0x0050ec80` by `accel` (`+0x300`) when accelerating and `decel` (`+0x304`) when braking/reversing across zero, clamped to `[-max_rev, +max_fwd]`. `slide` (`vehi+0x4d8`) ramps identically toward `unit+0x27c` via `+0x330..0x33c`.
     - `steering` (`vehi+0x4dc`): for `human_tank` (`type == 0`), ramps toward `0` (if `vehi+0x4d4 == 0`) or `clamp(yaw_err * 2/π, -1, 1) * max_fwd` at `2×` accel/decel; for all other types, ramps toward `clamp((throttle < 0 ? -yaw_err : yaw_err), vehi+0x30c [max_right_turn] * π/180, vehi+0x308 [max_left_turn] * π/180)` by `vehi+0x314 [turn_rate] * (π/180) * dt` rad/tick (`0x0050ec00`).
   - **Wheeled (`human_jeep`, `vehi+0x2f4 == 1`, `0x005763c0`) & Tracked (`human_tank`, `type == 0`, `0x00576250`) via `0x0050b5d0`:**
     - Both drive 2 powered mass point groups (`phys+0x68 == 2`): `human_jeep` assigns `(v_drive = vehi+0x4d4, q_z(+steer/2))` to front group and `(vehi+0x4d4, q_z(-steer/2))` to rear group (4-wheel steering); `human_tank` assigns `vehi+0x4d4 - vehi+0x4dc` (left tread) and `vehi+0x4d4 + vehi+0x4dc` (right tread) with identity rotation.
     - Per ground-contact mass point (`0x0050b5d0`): friction/drag `F_f = -f_eff * mp.mass (+0x2c) * v_tangent` where `f_eff = phys.ground_friction (+0x20) * mat.friction_scale` (for `phys.mass < 7500`). Powered contact (`pmp.flags (+0x20) & 1`) adds drive force along projected wheel forward scaled by `f_eff * mp.mass * clamp(dot(up_mp, n), 0, 1)² * slope_factor² * v_drive`.
   - **Hover (`alien_scout`, `type == 4` Ghost, `0x00576bc0`):**
     - `hover_frac` (`vehi+0x4ec`) ramps by `±0.1/tick` toward `(antigrav_contacts / total_powered_mps) * max(up.z, 0.4)`.
     - Drive force (`hover_frac > 0`, `up.z > -0.2`, scaled by `power = unit+0x338`): `v_max = vehi+0x2f8 * (handbrake ? 0.8 : 1.0)`, `dv_local = clamp_len((v_max*tx, v_max*ty) - v_local_xy, a_eff)` (`a_eff = vehi+0x300`, damped by `1 - min(0.98, 0.05 * vehi+0x4d3)` when `|yaw_err| > π/4`), `F = R * dv_local * phys.mass (+0x08) * hover_frac * power`.
     - Yaw torque: `w_des = sign(yaw_err) * sqrt(|yaw_err| * 0.0069813174)` (clamped to `0.5 * yaw_err` if `yaw_err / w_des < 2`), `dw = clamp(w_des - dot(ang_vel, up), -0.0034906587, +0.0034906587)`, `T_yaw = dw * phys.I_zz (+0x58) * hover_frac * power * up`. Handbrake adds nose-up torque `-0.005817764 * phys.I_yy (+0x54) * hover_frac * speed_frac` and lift `+0.004 * phys.mass * hover_frac * speed_frac * +Z`.
   - **Flying (`alien_fighter`, `type == 5` Banshee, `0x005775d0`):**
     - If `phys.radius (+0x00) > 0` (`0x00577b50`): forward thrust `f_t = (vehi+0x4d4 - dot(vel, fwd)) * phys.mass * 0.05` along `fwd`, lift `f_l = |dot(vel, fwd) / vehi+0x2f8| * g * phys.mass * 1.05` along `up`, bank angle `((vel.y*aim.x - aim.y*vel.x) * π/2) / |vehi+0x2f8|`, and PD orientation torque `T = power * (axis_angle_err * 0.13333334 - ang_vel) * (phys.radius² * phys.mass * 0.05)`.
     - If `phys.radius (+0x00) <= 0` (`0x00577650`): velocity ramps toward `vehi+0x4d4 * fwd` via `speed_frac * vehi+0x300 / +0x304` (`F = dv * phys.mass * power`); banks around `aim` by `((aim.x*vel.y - aim.y*vel.x) / vehi+0x2f8) * vehi+0x308`; orientation torque `T = (-power * vehi+0x314 * (1/π) * axis_angle_err - ang_vel) * ((I_xx+I_yy+I_zz)/3) * power` (`phys+0x50..0x58`).
     - **Altitude Ceiling/Floor Soft Clamp (`0x005745f0`, `type` in `{3, 5}`):** Against BSP `vehicle_floor` (`[DAT_006e225c+0x10]`) and `vehicle_ceiling` (`+0x14`): if `pos.z < floor`, `vel.z += ((floor - pos.z) * 0.015625 - vel.z * 0.0625) * power`; if `pos.z > ceiling`, `vel.z -= ((pos.z - ceiling) * 0.015625 + vel.z * 0.0625) * power`.

3. **Shield Stun & Recharge Timing (`0x04` HUD Parity, `[Verified: haloce.exe:0x004f0e20, 0x004f1ef0, 0x004f3130, 0x0055e900, 0x0055eab0]`):**
   - **Damage & Stun Trigger (`0x004f3130` @ `0x004f34b2`, `0x004f1ef0`):** When shield damage `d >= coll+0x108` (`shield_stun_minimum`) or `unit+0xe4 == 0.0`, sets `*(int16 *)(unit+0x104) = (int16)(coll+0x10c [shield_stun_time, s] * 30.0f)` (`30.0f` at `0x00612190`). On any biped shield damage `> 0`, sets `unit+0x122 = 1` (`apply_shield` flag packed & cleared by `0x04` sender `0x0055e900`).
   - **Per-Tick Stun Countdown & Recharge (`0x004f0e20`):**
     - **Overshield charge (`unit+0x106 & 0x0010`):** `unit+0xe4 += 1/30` (`0.033333335`) per tick up to `3.0` (`0x40400000`), then clears `0x0010`.
     - **Overshield decay (`unit+0xe4 > 1.0`, MP `DAT_0068cd24 != 0`):** `unit+0xe4 = max(1.0, unit+0xe4 - 0.00074074074)` (`1/1350` per tick = `2.0 / 90 s`).
     - **Normal recharge (`unit+0xe4 < 1.0`, `unit+0xdc > 0`, `(unit+0x106 & 0x14) == 0`):**
       - If `unit+0x104 == 0`: `unit+0xe4 = min(1.0, unit+0xe4 + coll+0x1c0 [postprocessed shield_recharge_rate = 1 / (30 * coll+0x110)] * diff_scale)` (`diff_scale = 1.0` in MP via `FUN_00472a20(3)`). Sets `unit+0x106 |= 0x1000` while recharging; clears `0x1000` at `1.0`.
       - If `unit+0x104 > 0`: decrements `unit+0x104 -= 1` **only when `unit+0x04 == 0` (server/SP) or `unit+0x04 == 3` (local predicted biped)**; client-replicated remote units (`unit+0x04 == 1`) do **not** decrement `unit+0x104` locally.
   - **`0x04` Interaction (`0x0055e900`, `0x0055eab0`, `0x004f0e20`):**
     - Server packs `shield_stunned = (unit+0x104 > 0)` (1-bit boolean) and flags `unit+0x10 |= 0x04000000` (`network_baseline_dirty`) whenever `(unit+0x104 > 0)` flips relative to baseline `unit+0x538` (triggering an immediate `0x04` when stun begins or ends).
     - Client `0x0055eab0` writes `unit+0x104 = (uint16)(shield_stunned == 1)` (`1` or `0`, not the remaining tick count) and overwrites `unit+0xe4 = shield_vitality * 3.0` **only when `H_UNIT.apply_shield == 1`**. Because a local predicted biped (`unit+0x04 == 3`) decrements `unit+0x104` from `1 -> 0` on the very next tick, server-driven HUD recharge parity relies on sending `0x04` with `apply_shield = 1` + `shield_stunned = 1` on hit, and `shield_stunned = 0` when stun expires (so the client does not prematurely recharge during stun unless `unit+0x104` is refreshed or `apply_shield = 1` re-anchors `unit+0xe4`).

### 5.5 Combat, Killfeed & HUD Events (`0x06`, `0x0b`, `0x0c`, `0x0e`, `0x18`)

- **`0x06` (HUD Item / Pickup Notification, Unicast, `[Verified: haloce.exe:0x0062e548, 0x0062e570, 0x004b15f0, 0x004b1740, 0x004b17f0, 0x004b1870, 0x004b1940, haloceded.exe:0x005a3ee8]`, `56`b body / `75`b = `10`B framed, `hf == 0` only):** `[definition_index (32b, +0x00: item/weapon tag datum -> slot+0x84), integer_small (8b signed int8, +0x04: message_index_offset passed in BL -> slot+0x8a), integer_medium (16b signed int16, +0x06: count accumulated into slot+0x88)]`.
  - **Field semantics (`FUN_004b17f0` / `FUN_004b1870` / `FUN_004b1940`):**
    - `integer_small` (`+0x04`, `message_index_offset`, **not** an icon): selects the HUD string index offset added to `item_tag->message_index` (`+0x180`) in `FUN_004b1940` (`FUN_0055ad90(hud_globals+0xa0, item_tag+0x180 + offset)`) and acts as the slot-coalescing key alongside `definition_index` in `FUN_004b1870`: `0` = standard pickup, `1` = ammo pickup (`FUN_0047b3e0:0x0047b4b7`), `-1` (`0xff`) = grenade auto-pluralization (`0` if `count <= 1`, `1` if `count > 1`, `FUN_0047b3e0:0x0047b51d`).
    - `integer_medium` (`+0x06`, `count`): **drives `%d` interpolation** (`slot+0x88 += count` on coalesced slots, reset to `0` if slot inactive). `FUN_004b1940` skips `%d` formatting if `(raw_offset != -1 || resolved_offset == 0) && count == 0`; otherwise formats `count / max(1, item_tag+0x188)` via `FUN_0055ae00`. Putting the count in `integer_small` leaves `count == 0` and indexes the wrong HUD string.
  - **Additional side effects (`FUN_004b15f0` @ `0x004b1673..0x004b1725`):** For `'eqip'` (`*tag == 3`), dispatches powerup screen-flash effects on `tag+0x308` (`2` → `FUN_0047c250` + sets `unit+0x106 |= 0x10` on client; `3` → `FUN_0047c310`; `5` → `FUN_0047c3d0`) and plays pickup sound `*(uint *)(tag + 0x31c)` via `FUN_00547220(..., 1.0f)`. For `'weap'` (`*tag == 2`), plays pickup sound `*(uint *)(tag + 0x49c)` via `FUN_00547220(..., 1.0f)`.
- **`0x0b` (Local Player Damage Feedback / HUD Indicator, Unicast, `[Verified: haloce.exe:0x00622878, 0x00622810, 0x00457440, 0x00457660, 0x00458210, 0x00458320, 0x004586c0, haloceded.exe:0x00598230, 0x004557e0, 0x004db080, 0x004da850, 0x004d9fb0, 0x004dbd40, 0x004dc790]`, `209`b body / `228`b = `29`B framed, `hf == 0` only, reliable priority `3`):** `[integer_large (32b, +0x00), object_index (9b, +0x04), damage_data_flags (8b, +0x08), vector3d (96b, +0x0c), real (32b, +0x18), real (32b, +0x1c)]`.
  - **Scope & Death Role:** Sent **unicast** to the damaged player by `haloceded.exe:0x004557e0` (from `0x004db080` before health/shield reduction). On `haloce.exe:0x00457440` → `0x00457660`, `0x0b` **only** drives local player sensory feedback: screen flash (`0x00458210`), camera shake & look-kick (`0x00458320`), controller rumble (`0x004586c0`), `jpt!` damage sound (`jpt!+0x120` via `0x0054cf40`), and HUD directional damage arrows (`player_feedback+0xe4..0xe7`). It does **not** modify health/shields, does **not** kill the unit, and does **not** start the death animation or death camera (`0x0c` does all of those).
  - **Wire Fields (in order):**
    1. `damage_effect_tag` (`integer_large`, `32`b, `+0x00`): `jpt!` tag datum ID (`s_damage_data+0x00`).
    2. `causer_object_index` (`object_index`, `9`b, `+0x04`): Network object index of the attacker/causer (`s_damage_data+0x0c`, `0` = NONE). Resolved to object handle in `0x00457440`; used in `0x00457660` to orient HUD directional damage arrows (`+0xe4..0xe7`).
    3. `damage_data_flags` (`damage_data_flags`, `8`b, `+0x08`): `s_damage_data+0x04` bitmask (unpacked into `local_50` in `0x00457440`, **not read** by client `0x00457660`):
       - Bit 0 (`0x01`): `area_of_effect` (AOE splash damage; set in `0x004da850`, skips parent/passenger propagation in `0x004db080`, enables `coll+0x90` effect in `0x004dbd40`).
       - Bit 1 (`0x02`): `localized_impact` (triggers `coll+0x7c` localized impact effect via `0x004dcab0` in `0x004dbd40`).
       - Bit 2 (`0x04`): `kill_instantly` (set in `0x004d9fb0`; zeroes `unit+0xe0` and sets fatal result bit `0x41` in `0x004db080`).
       - Bit 3 (`0x08`): Unused / reserved in `haloceded.exe` & `haloce.exe`.
       - Bit 4 (`0x10`): `silent` (set in `0x004d9fb0` on `object_damage_flags & 0x40`; suppresses ping/death animation and damage dialogue in `0x00519430`).
       - Bit 5 (`0x20`): `skip_shields` (set in `0x004db080` for non-player vehicle driver damage; skips `0x004dc2c0` shield absorption).
       - Bit 6 (`0x40`): `aoe_hit_already_applied` (set in `0x004da850` for single-target AOE `jpt!+0x1c8 & 0x1000`).
       - Bit 7 (`0x80`): `no_kill_credit` (set in `0x004d9fb0` on `object_damage_flags & 0x2000`; skips `0x0046a4b0` kill/assist credit in `0x004dc790`).
    4. `damage_direction` (`vector3d`, `96`b = `3 × f32`, `+0x0c`): World-space 3D impact direction (`s_damage_data+0x34..0x3c`), used by `0x00458320` for camera shake/kick.
    5. `damage_scale` (`real`, `32`b `f32`, `+0x18`): Falloff/attenuation scale `0.0..1.0` (`s_damage_data+0x40`), passed to screen flash (`0x00458210`), camera shake (`0x00458320`), and rumble (`0x004586c0`).
    6. `damage_amount` (`real`, `32`b `f32`, `+0x1c`): Scaled damage magnitude (`local_8c` in `0x004db080`); client `0x00457660` checks `> 0.0f` to enable HUD directional damage arrows.
- **`0x0c` (Unit Kill / Death Event, Broadcast, `[Verified: haloce.exe:0x006362d0, 0x0056a150, 0x0056a2a0, 0x0056c170, 0x00573bd0, 0x004779d0, 0x004ed630, 0x00446720, 0x00445a40, 0x00445ce0, 0x004476c0, 0x004474d0, 0x00449270, haloceded.exe:0x005abca8, 0x00518b90, 0x00519430, 0x0051a0b0, 0x0051a5a0, 0x004db080, 0x004dc790, 0x0046a4b0, 0x0045bba0, 0x00461310, 0x00461540]`, `160`b body / `179`b = `23`B framed, `hf == 0` only, reliable priority `3`):** `[object_index (9b, +0x00), boolean × 7 (7b, +0x04..+0x0a), integer_medium (16b, +0x0c), real (32b, +0x10), vector2d (64b, +0x14), integer_large (32b, +0x1c)]`.
  - **Wire Fields (in order):**
    1. `unit_object_index` (`object_index`, `9`b, `+0x00`): Network object index of the dying unit (`0` = NONE).
    2. `play_death_animation` (`boolean`, `1`b, `+0x04`): `1` = invoke `haloce.exe:0x0056a2a0` (death animation & facing update); `0` = skip `0x0056a2a0` (e.g., silent kill `s_damage_data.flags & 0x10`, `unit+0x204 & 0x800000`, or `jpt!+0x1c8 & 0x10`).
    3. `is_dead` (`boolean`, `1`b, `+0x05`): `1` = fatal death animation (unit anim state `0x19` ground death or `0x18` airborne biped death); `0` = non-fatal ping (`0x17`). Always `1` when sent by `haloceded.exe` (`0x00519430` / `0x0051a0b0`).
    4. `is_feigning_death` (`boolean`, `1`b, `+0x06`): Flood/AI feign-death flag (`0` for normal player death). Passed to both `0x0056a2a0` and `0x0056c170`: when `0`, `0x0056c170` detaches the player (`0x004779d0`), detaches AI actor, and records death tick `unit+0x41c`.
    5. `drop_weapon_immediately` (`boolean`, `1`b, `+0x07`): Set in `0x00519430` when lethal and `jpt!+0x1f4 >= 2.0f`. In `0x0056a2a0`, forces `unit+0x28c = 0` (`drop_weapon_delay = 0`), causing `0x0056c170` to drop weapons immediately via `0x005715c0(unit, 1)` rather than mid-animation.
    6. `hard_ping_allowed` (`boolean`, `1`b, `+0x08`): Set in `0x00519430` when `(unit_tag+0x17c & 0x80 && !(jpt!+0x1c8 & 4))` or `unit+0x28b != 0`; only affects non-fatal ping selection in `0x0056a2a0`.
    7. `is_violent` (`boolean`, `1`b, `+0x09`): Set in `0x00519430` when `damage_result_flags & 0x8a != 0` (headshot / instant-kill / region-destroyed). In `0x0056a2a0`, forces `bVar4 = true` → selects violent death animation row `3` instead of soft death row `2` in `antr`.
    8. `ignore_facing_vector` (`boolean`, `1`b, `+0x0a`): **`1` = `damage_direction_2d` is invalid/omitted** (client passes `NULL` to `0x0056a2a0`, skipping `0x00573bd0`); **`0` = `damage_direction_2d` is valid** and `0x00573bd0` overwrites `unit.forward` (`+0x74..0x7c`, `z=0`) and `unit.up` (`+0x80..0x88 = (0,0,1)`).
    9. `damage_region_index` (`integer_medium`, `16`b `int16`, `+0x0c`): Hit damage region (`-1` / `0xffff` remapped to `0` in `0x0056a2a0`; valid `0..10` indexing `antr` damage table `(dir + type*4)*11 + region`).
    10. `damage_yaw_angle` (`real`, `32`b `f32`, `+0x10`): Signed angle in radians `[-π, +π]` between 2D damage direction and unit forward (`0x004b9790`). Selects directional quadrant in `0x0056a2a0`: `|yaw| < π/4` → `3` (back), `π/4 <= |yaw| <= 2.159845` → `1` (right, `yaw > 0`) / `2` (left, `yaw <= 0`), `|yaw| > 2.159845` → `0` (front).
    11. `damage_direction_2d` (`vector2d`, `64`b = `2 × f32`, `+0x14`): Normalized XY damage direction `(dx, dy)` when `ignore_facing_vector == 0` (uninitialized/unused when `== 1`). Rotated by quadrant and written to `unit+0x74..0x7c` via `0x00573bd0` (only for on-foot bipeds `unit+0x11c == -1 && unit+0xb4 == 0`).
    12. `respawn_timer_ticks` (`integer_large`, `32`b `int32`, `+0x1c`): Copied from server `player+0x2c` and written to client `player+0x2c` (`respawn_timer` ticks, clamped `[90, 9000]` by `haloceded.exe:0x0045bba0`).
  - **Client Side Effects (`haloce.exe:0x0056a150`):** Sets `unit+0x106 |= 0x04` (dead), zeroes `unit+0xe0` (health) & `unit+0xe4` (shield), optionally starts death animation (`0x0056a2a0`), updates `player+0x2c`, runs `0x0056c170` (detaches player via `0x004779d0`: sets `player+0x38 = dead_unit`, `player+0x34 = -1`, zeroes `player_control`; exits vehicle locally via `0x0056fd40`/`0x00570140`; drops weapons), sets `unit+0x04 = 3` (local-only corpse), and unregisters the unit's network index (`0x004ed630`).
  - **Invalid / Zero-Value Hazards:**
    - Sending `ignore_facing_vector = 0` with `damage_direction_2d = (0.0, 0.0)` causes `0x00573bd0` to overwrite `unit+0x74..0x7c` (`unit.forward`) with `(0, 0, 0)` (degenerate basis; can produce `NaN` in node transforms/bounding sphere `+0xa0..0xa8`, which `0x00449270` clamps to `(-5000, -5000, -5000)`). Always set `ignore_facing_vector = 1` if no valid non-zero unit 2D direction is supplied (as `haloceded.exe:0x0051a0b0` does).
    - `damage_region_index`: `-1` is safely remapped to `0`; out-of-range values are bounds-checked against `antr+0x3c` and fall back to `-1` (skips animation, sets `unit+0x298 |= 4`).
    - `respawn_timer_ticks`: `0` leaves HUD respawn countdown at `0`; does not crash or corrupt camera.
  - **Server Player-Death Sequence (`haloceded.exe:0x004db080` → `0x004dc790` → `0x00519430`):**
    1. **`0x0b` (Unicast to victim, reliable prio `3`):** Sent in `0x004db080` → `0x004557e0` before shield/body reduction.
    2. **`0x32` (Unicast to attacker, unreliable prio `9`):** Hit confirmation sent in `0x004db080` → `0x004dae60` (if attacker is a remote player and target is another biped).
    3. **`0x15` (Player Stats, reliable) & `0x18` (Killfeed/HUD Event, unicast reliable):** Sent in `0x004dc790` → `0x0046a4b0` → `0x0045bba0` (increments victim `player+0xae` deaths, computes `player+0x2c` respawn timer, calls `0x00461310` → `0x00461540` → `0x00461670` for `0x15` and `0x0045c6e0`/`0x0045c230` for `0x18`) **before** `0x0c`.
    4. **`0x09` (Unit Vehicle Exit, optional):** Only sent in `0x00519430` → `0x0051e300` on the non-biped seat-ejection branch; for normal player death in a vehicle, both server (`0x0051a5a0`) and client (`0x0056c170`) eject locally upon `0x0c`.
    5. **`0x0c` (Broadcast Unit Kill, reliable prio `3`):** Sent in `0x00519430` → `0x00518b90` (after `0x0051a5a0`). Server immediately unregisters the dead biped's network index (`0x004d67f0`) and sets `unit+0x04 = 3`.
    6. **No `0x04` and never `0x00` for the dead biped:** Because both server and client set `unit+0x04 = 3` and unregister the network index on `0x0c`, no further `0x04` updates and **no `0x00` Object Delete** are ever sent for a dead biped; the client owns and expires the corpse locally.
  - **Death Camera `(0, 0, 0)` / "Tan Void" Root Causes (`haloce.exe:0x00446720`, `0x00445a40`, `0x00445ce0`, `0x004476c0`, `0x004474d0`, `0x00449270`):**
    1. **`player+0xae` (`deaths`) `< 1` when `0x0c` arrives (primary cause):** `director_choose_camera` (`0x00446720`) only switches to `dead_camera_update` (`0x00445ce0`) when `player+0x34 == -1 && *(int16 *)(player+0xae) >= 1`. If `0x15` (incrementing `deaths >= 1`) was not processed **before** `0x0c`, the director stays in `first_person_camera_update` (`0x004476c0`) with `player_control.unit_index == -1`. `0x004474d0(-1)` skips writing camera position `param_3[1..3]` (leaving it `(0, 0, 0)`), and `0x004476c0` still sets `*param_3 |= 1`, snapping the observer camera to `(0, 0, 0)` (outside map / tan void).
    2. **Premature `0x00` Object Delete of the corpse or invalid `player+0x38`:** `dead_camera_update` (`0x00445ce0`) tracks `player+0x38` (`dead_unit` bounding sphere `+0xa0..0xa8`). If `0x00` deleted the biped before/with `0x0c`, it falls back to `dead_camera+0x00..0x08` (the observer position captured at `0x00445a40`, which is `(0, 0, 0)` if condition 1 occurred).
    3. **Corrupt `unit.forward = (0, 0, 0)` from `0x0c` (`ignore_facing_vector = 0`, `vector2d = (0, 0)`):** Can yield `NaN` in corpse transforms / `+0xa0..0xa8`, which `observer_update_command` (`0x00449270`) clamps to `(-5000, -5000, -5000)`.
- **`0x0e` (Player 2-Slot Counter Delta, `37`b):** `[player_index, integer_medium (slot 0..1), integer_medium (delta)]`
- **`0x18` (Multiplayer Kill / Death / Betrayal / HUD Event, `[Verified: haloce.exe:0x00623048, 0x00461530, 0x00461590, 0x0045f0b0, 0x004d3a80, 0x00461430]`, `69`b body, Unicast, `hf == 0` only):** `[player_index (5b, +0x00), event_id (integer_large, 32b, +0x04), target_handle (integer_large, 32b, +0x08)]`
  - **Field decoding (`haloce.exe:0x00461530` → `0x0045f0b0`):**
    1. `player_index` (`5`b): 1-based network player index translated via `PTR_DAT_00622b18 + 0x28` into a 32-bit player datum (`0` → `0xffffffff`).
    2. `event_id` (`32`b): Dispatched to gametype vtable `+0x6c` first, then base formatter `FUN_0045f0b0` (`0x00`–`0x1f`, with team-score remap `7→0x10, 8→0x13, 9→0x0f, 10→0x0e, 0xb→0x12, 0xc→0x11`).
    3. `target_handle` (`32`b): **Passed raw (NOT translated through the network player-index table).** Polymorphic by `event_id`:
       - **32-bit player datum (`salt << 16 | slot_index`)** for player-referencing events (`0x04`, `0x05`, `0x08`, `0x0d`, `0x13`, `0x1c`), resolved via `FUN_004d3a80` (accepts `high16 == 0` as a salt wildcard, so a 0-based slot `0..15` also resolves, whereas a 1-based network `player_index` is off-by-one).
       - **Raw 32-bit integer count/time** for `0x19` (`Rejoin in %d`, seconds) and `0x1e` (`<time> Remaining`, passed to `FUN_00469040`).
       - **Unused** for all other base `event_id`s.
  - **Client routing (`haloce.exe:0x00461590`):** `event_id` in `{0x00..0x06, 0x08, 0x0d, 0x13, 0x1b, 0x1c}` → `FUN_004ae8a0` (killfeed/chat scroll); all others → `FUN_004b1570` (HUD status line). Multikill/spree cases (`0x07`, `0x09`–`0x0c`, `0x0e`–`0x12`) also queue local announcer sounds (`0x0e`–`0x12`) via `FUN_0046ea60(0)`.

#### Default `0x18` `event_id` Table (`ui\multiplayer_game_text`)

| `event_id` | Verbatim String | Team Remap |
| --- | --- | --- |
| `0x00` | `Welcome %s` | — |
| `0x01` | `%s died` | — |
| `0x02` | `%s was killed by the guardians` | — |
| `0x03` | `%s was killed by a vehicle` | — |
| `0x04` | `%s was killed by %s` | — |
| `0x05` | `%s was betrayed by %s` | — |
| `0x06` | `%s committed suicide` | — |
| `0x07` | `Double Kill!` | `0x10` (`Double Kill! (%d)`) |
| `0x08` | `You killed %s` | `0x13` (`You killed %s (%d)`) |
| `0x09` | `Triple Kill!` | `0x0f` (`Triple Kill! (%d)`) |
| `0x0a` | `Killtacular!` | `0x0e` (`Killtacular! (%d)`) |
| `0x0b` | `You are on a killing spree!` | `0x12` (`You are on a killing spree! (%d)`) |
| `0x0c` | `Running Riot!` | `0x11` (`Running Riot! (%d)`) |
| `0x0d` | `You betrayed %s` | — |
| `0x17` | `You are the odd man out` | — |
| `0x18` | `You are out of lives` | — |
| `0x19` | `Rejoin in %d` | — |
| `0x1a` | `Waiting for space to clear` | — |
| `0x1b` | `You quit out of the game` | — |
| `0x1c` | `%s quit` | — |
| `0x1d` | `Hold "%s" for score` | — |
| `0x1e` | ` Remaining` | — |
| `0x1f` | `You were telefragged` | — |

Gametype overrides: **Race** uses `0x16` (lap/flag progress), `0x20`–`0x25` (lap/flag events), and `0x26` (`new best lap time %.2f.`). **CTF** uses `0x2d` on flag round reset/switch. **King/Oddball** uses `0x26` on objective timer/state changes.
- **`0x19` (Multiplayer Sound Event, `[Verified: haloce.exe:0x00623918, 0x0046e810, 0x0046e840, 0x0046ea60, 0x006238e8, 0x0046e740]`, `32`b body, `hf == 0` only):** `[sound_id (integer_large, 32b int32, +0x00)]`
  - **Lookup & Playback (`haloce.exe:0x0046e810` → `0x0046e840`):** Reads `mp_info = *(void **)(DAT_006e2260 + 0x168)` (`globals\globals.globals` `multiplayer_information`), bounds-checks `sound_id < *(int *)(mp_info + 0x5c)` (`sounds.count`, `44` entries `0x00..0x2b` in retail maps), reads tag datum `*(uint *)(*(int *)(mp_info + 0x60) + sound_id * 0x10 + 0x0c)`, and plays it directly via `FUN_005471e0(datum, 1.0f, gain)` (bypassing the 5-slot announcer queue in `FUN_0046ea60`). For `sound_id == 0x2b` (hit-confirm beep), playback is gated by `DAT_00624a64 != 0.0f` and uses `clamp(DAT_00624a64, 0.0f, 1.0f)` as `gain`; all other IDs use `gain = 1.0f`.
  - **Queue Classification (`haloce.exe:0x006238e8`, 44-byte table used by local/host caller `FUN_0046ea60`) & Verified Sound IDs:**
    - **Queued announcer voiceovers (`0x006238e8[id] == 1`: `0x00`–`0x19`, `0x20`–`0x29`):** e.g. `0x00` (`0x0046f3f0`, Oddball start), `0x02`/`0x03` (`0x0046d7ae`/`0x0046d779`, `0x0046ef25`/`0x0046eed8`, lead/game-over), `0x08`/`0x0b`–`0x0d` (`0x0046bd60`–`0x0046c47d`, CTF flag), `0x0e` Double Kill / `0x0f` Triple Kill / `0x10` Killtacular / `0x11` Running Riot / `0x12` Killing Spree (`0x0045f71d`–`0x0045f8e7`), `0x13`–`0x16` (`0x0046f3b2`, `0x00470fdf`, `0x00471ff4`, `0x0046b36c`, gametype start), `0x20`–`0x29` (`0x0046d1c8`, `0x0046b9b9`, `0x0046d8d0`–`0x0046da1c`, countdown/objective).
    - **Immediate non-queued SFX (`0x006238e8[id] == 0`: `0x1a`–`0x1f`, `0x2a`–`0x2b`):** `0x1a` (`0x00470c7b`, race checkpoint), `0x1b` (`0x00462469`, respawn/countdown beep), `0x1c` (`0x0046b538`), `0x1e` (`0x0046ee37`, `0x0046dab9`), `0x1f` (`0x00461b94`), `0x2a` (`0x0046d7e1`, `0x0046f1dd`, `0x004709d6`, score chime), `0x2b` (`0x004f1cb6`, hit-confirm beep).

### 5.6 Chat (`0x0f`), Scoreboards (`0x10`–`0x15`), Ping (`0x34`–`0x35`), MOTD (`0x36`) & RCON (`0x37`–`0x38`)

- **`0x0f` (HUD / Chat Text):** `[channel (8b), sender_player_index (8b, 0xff=server), hud_chat_message_ptr (UTF-16LE)]`. `header_flag` must be `0`. Channel values: `0` = All (broadcast), `1` = Team, `2` = Vehicle, `3` = Server chat (`"%S"`), `4` = System / HUD notification.
- **`0x10` (Slayer Scoreboard, `[Verified: haloce.exe:0x00623c30, haloceded.exe:0x005995f0]`):** `[slayer_score_array (+0x40: team scores, 16 × u32), slayer_score_array (+0x00: player scores, 16 × u32)]` — Note wire order: field `0` (`offset +0x40`) is **team scores** and field `1` (`offset +0x00`) is **player scores** (`FUN_004725f0` / `0x004726d0`).
- **`0x11` (CTF Scoreboard, `H_CTF`):** `[ctf_score_array (2 × u32), integer_small (8b)]`
- **`0x12` (Oddball Scoreboard):** `[oddball_score_array (16 × u32) × 3]`
- **`0x13` (King of the Hill Scoreboard):** `[king_score_array (16 × u32), integer_large (32b)]`
- **`0x14` (Race Scoreboard):** `[race_score_array (16 × u32) × 3, integer_large (32b), integer_large (32b)]`
  *(All 5 scoreboard arrays use Kind 8: full sync = `count × 32` bits; delta sync = `count`-bit presence mask + `32` bits per changed element.)*
- **`0x15` (Player Scoreboard / Stats, `H_PSTAT`, `[Verified: haloce.exe:0x00623130, 0x00469840, 0x00469a20, 0x00472ab0]`):** `[integer_medium × 14, integer_large, boolean, real]` (`289`b + optional `5`b `player_index` header).
  - **`stats14[0..13]` (`integer_medium × 14`, struct offsets `+0x00..+0x1a` → `player` `int16` offsets):**
    - `stats14[0..3]` (`+0x00..+0x06`) → `player + 0x9c, 0x9e, 0xa0, 0xa2` (`kills[0..3]`; **`stats14[0]` = `player + 0x9c` `kills`**, incremented on enemy kill in `FUN_00472ab0`).
    - `stats14[4..7]` (`+0x08..+0x0e`) → `player + 0xa4, 0xa6, 0xa8, 0xaa` (`assists[0..3]`; **`stats14[4]` = `player + 0xa4` `assists`**, incremented on enemy assist in `FUN_00472ab0`).
    - `stats14[8]` (`+0x10`) → **`player + 0xac`** (**`betrayals`** / friendly kills; incremented on same-team kill including self-kill in `FUN_00472ab0`).
    - `stats14[9]` (`+0x12`) → **`player + 0xae`** (**`deaths`**; incremented unconditionally on victim in `FUN_00472ab0`; must be `>= 1` before `0x0c` for death camera).
    - `stats14[10]` (`+0x14`) → **`player + 0xb0`** (**`suicides`**; incremented on victim when `killer == victim` in `FUN_00472ab0`).
    - `stats14[11..13]` (`+0x16..+0x1a`) → `player + 0xc4, 0xc6, 0xc8` (gametype `multiplayer_statistics[0..2]`; when `DAT_0068cc78 == 4` / Race, `stats14[11]` / `player + 0xc4` is divided by `30` on pack in `FUN_00469a20` and multiplied by `30` on unpack in `FUN_00469840`).
  - **Speed multiplier (`player + 0x6c`) & `field[14]` (`player + 0x88`):** `haloce.exe` initializes `player + 0x6c = 0x3f800000` (`1.0f`) on create/reset in `FUN_00476340`, `FUN_00476500`, and `FUN_0045cdd0`. When `0x15` is received, `FUN_00469840` unconditionally copies the unpacked 40-byte stats struct into the player slot: `field[14]` (`+0x1c` in struct) → `player + 0x88`, `field[15]` (`bool`, `+0x20`) → `player + 0x8c`, and **`field[16]` (`float32`, `+0x24`) → `player + 0x6c` (`psVar5 + 0x36`)**. Sending `field[16] = 0.0f` overwrites the initialized `1.0f` and causes `FUN_00560490` to multiply all horizontal velocity by `0.0f`. Verified in `captures/halo_normal_join.pcap` frame 10 (`bits 6182..6276`): immediately after the zero-initialized full `0x15` (`bit 5881`), `haloceded.exe` sends a delta `0x15` (`hf = 1`, 17-bit presence mask `0x14000` = fields `14` and `16`, `player_index = 1`) setting `field[14] = 0xffffffff` and `field[16] = 0x3f800000` (`1.0f`).
  - *(Other `player + 0x6c` writers in `haloce.exe`: `FUN_0046f010` Oddball carrier speed `1.0f`/`1.25f`/`0.75f`, `FUN_00470ec0` `1.0f`/`1.1f`/`1.2f`, and `FUN_00472000` clamped `0.9f..1.5f`.)*
- **`0x34` (Player Ping Reply, Client → Server, unreliable, `[Verified: haloce.exe:0x00633480, 0x004deef0, haloceded.exe:0x005a8e18, 0x004cca60]`):** `[player_slot_index (integer_small, 8b, +0x00)]` (`27`b / `4`B framed, `hf == 0` mandatory; server discards `hf != 0` via `FUN_004d9110`). Sent unreliably by `haloce.exe` (`FUN_004deef0`) immediately upon processing each element of `0x35`, carrying the local player's 0-based `g_players_table` slot index (`player + 0x67`). On receipt (`haloceded.exe:0x004cca60`), the server looks up `g_players_table[player_slot_index]` via `FUN_004bc900` and writes `now_ms - server+0x12c0` (elapsed monotonic QPC ms since the last `0x35` broadcast) to `player + 0xdc` (`uint32`). *(Note: because `haloce.exe` dispatches `FUN_004deef0` once per element in an `N`-entry `0x35` batch, a client emits `N` identical `0x34` replies per broadcast; servers should sample only the first reply per client per broadcast cycle and verify `player_slot_index` matches the sending peer.)*
- **`0x35` (Batch Player Ping Update, Server → Client, unreliable, `max_count = 16`, `[Verified: haloce.exe:0x00634b10, 0x004deef0, 0x004682b0, haloceded.exe:0x005aa4a8, 0x004c9710, 0x004c97d0, 0x004cc380]`):** `4`b `count - 1` (`0..15`, `N = 1..16` elements) followed by `N × [player_slot_index (integer_small, 8b, +0x00), ping_ms (integer_large, 32b, +0x04)]` (`23 + 40×N`b framed, `hf == 0` mandatory).
  - **Cadence & Gating (`haloceded.exe:0x004c97d0` → `0x004c9710` → `0x004cc380`):** Every **`3000` ms** (`server+0x12c0 + 3000 < now_ms`), the server iterates `g_players_table`, packs `(player+0x67, player+0xdc)` for each active player into `0x35`, broadcasts it **unreliably** on Channel 1 to ready clients (`param_3 = 0`, `param_5 = 0` in `FUN_004cc380`), and records `server+0x12c0 = now_ms`.
  - **F1 Scoreboard Display (`haloce.exe:0x004deef0`, `0x004682b0` @ `0x004689f5`):** `FUN_004deef0` writes each entry's `ping_ms` directly to `g_players_table[player_slot_index] + 0xdc` (`uint32`), which `FUN_004682b0` formats verbatim as the trailing `%d` Ping column on the F1 scoreboard. *(By contrast, `CH0 0x01`/`0x03` is client-initiated every `3000` ms solely for client-side clock-offset estimation `conn+0xad8`, and never updates `player + 0xdc`.)*
- **`0x36` (MOTD):** `[motd_text (max 255B ASCII)]`
- **`0x37` (RCON Request, Client → Server):** `header_flag = 0` (mandatory), `rcon_password` (4b len + ASCII, max 8), `rcon_command` (7b len + ASCII, max 64). Server checks `sv_rcon_password` non-empty, plain `strcmp` password match, and non-empty command.
- **`0x38` (RCON Response, Server → Client):** `header_flag = 0`, `rcon_response` (7b len + ASCII, max 80, single packet, truncated to 80 bytes).

---

## 6. Implementation Checklists

### 6.1 Minimum Viable Client Checklist

- [ ] Implement UDP demux (`;` `gcd`, `\` QR1, `0xFE 0xFD` QR2, `0xFE 0xFE` GT2 control/escape) and GT2 encryption + CRC-32.
- [ ] (Optional) Implement SB2 TCP `28910` server browser (`sb2_derive_key` + `sb2_decrypt_byte`) and direct QR2 UDP `2302` query (`FE FD 00 <nonce> FF FF FF`).
- [ ] Compute the dynamic `.map` checksum (§3.2) and cyclically XOR it with the join challenge.
- [ ] Build the 72-byte CD-key `response` string (§2.5) and send Channel 0 `0x0e` join request.
- [ ] Handle Channel 0 `message_server_machine_rejected_packet` codes `0x00`–`0x07` before the 1000 ms teardown.
- [ ] Process Channel 1 `0x21` and Channel 0 `0x0a`, load map, and send Channel 0 class `5` ready packet (`0x1a`). (Do not expect `CH1 0x22` from retail servers.)
- [ ] Track world objects from `0x1c`–`0x20` (delete on `0x00`), players from `0x07`/`0x08`, combat/HUD from `0x18`, chat from `0x0f`, and scoreboards from `0x10`–`0x15`.
- [ ] Stream `0x0d` input updates during `game_engine_state == 0`; pause `0x0d` on `0x16` (`1`/`2`/`3`).
- [ ] On mid-session Channel 1 `0x21` + Channel 0 `0x0a`, reset entity/delta/scoreboard/roster baselines and re-send ready **without** dropping GT2.
- [ ] On `0x17` (`sv_map_reset`), reset local scoreboard/entity state on the current map.

### 6.2 Minimum Viable Server Checklist

- [ ] Listen on UDP `2302` with full demultiplexer (`;`, `\`, `0xFE 0xFD`, `0xFE 0xFE`).
- [ ] Implement QR2 `PACKET_QUERY` (`0x00`), `PACKET_CHALLENGE` (`0x01` with `gsseckey` + GameSpy Base64), periodic `PACKET_HEARTBEAT` (`0x03`, 60 s) + `PACKET_KEEPALIVE` (`0x08`, 20 s) to `s1.master.hosthpc.com:27900`, and legacy QR1 (`\`) replies.
- [ ] (Optional) Implement `gcd` UDP `29910` `"gamespy"`-XORed auth (`\auth\`, `\disc\`, `\uon\`/`\uoff\`, `\ucount\`, 2000 ms retry, 3-attempt fail-open).
- [ ] After GT2 connect accept, send Channel 0 0x04 (message_server_new_client_challenge_packet, class 2) with the join challenge string and map_name.
- [ ] Validate Channel 0 `0x0e` (server state, `.map` checksum, 16-byte hash, password, slot availability, bans). Emit Channel 0 rejection `0x00`–`0x07` + 1000 ms delayed GT2 close on failure.
- [ ] Mark client slot connected (bit `1`), send Channel 1 `0x21` (server info + 16-slot roster) and Channel 0 `0x0a` confirmation (`message_server_begin_game_packet`, class 2). Do **not** send `CH1 0x22` (compiled off in retail) or any other Channel 1 opcodes before `CH0 0x1a`.
- [ ] Wait for Channel 0 class `5` ready packet, mark client ready (bit `2`), ensure `server_state = 1`.
- [ ] Send Channel 1 `0x36` (MOTD), `0x1c`–`0x20` (active world objects), `0x07`/`0x15`/`0x08` (existing players), and active scoreboard (`0x10`–`0x14`).
- [ ] Broadcast `0x07`/`0x15` for the new player to others, spawn their biped with `0x1d` + `0x08`.
- [ ] Process `0x0d` inputs and stream `0x23`/`0x26`/`0x29`/`0x2a` state updates.
- [ ] Implement `0x16` (`1` → `7.0s` → `2` → `5.0s` → `3`) and mid-session map rotation via Channel 1 `0x21` + Channel 0 `0x0a` without dropping GT2.

---

## Appendix A: Cross-References & Source Documents

| Area | Source Document(s) |
| --- | --- |
| UDP socket layer, demux, GT2 framing | [01_socket_layer.md](01_socket_layer.md), [08_pregame_join_packets.md](08_pregame_join_packets.md) |
| Bitstream read/write helpers (LSB-first) | [02_bitstream.md](02_bitstream.md) |
| Dynamic `.map` checksum (`0x7B309554` bloodgulch) | [29_map_checksum.md](29_map_checksum.md) |
| RCON `0x37` / `0x38` | [30_rcon_37_and_38.md](30_rcon_37_and_38.md) |
| HUD, chat `0x0f`, stats `0x15`, ping `0x34`/`0x35` | [34_hud_and_killfeed_events.md](34_hud_and_killfeed_events.md) |
| Master `0x00`–`0x38` index, `0x0e` vs `0x18` | [35_master_protocol_index_and_kill_events.md](35_master_protocol_index_and_kill_events.md) |
| Message `0x18` enum table & verbatim strings | [36_event_18_enum_table.md](36_event_18_enum_table.md), [37_hud_string_extraction.md](37_hud_string_extraction.md) |
| World objects, vehicles & remaining schemas | [38_world_objects_and_vehicles.md](38_world_objects_and_vehicles.md), [39_unknown_messages_batch1.md](39_unknown_messages_batch1.md), [40_unknown_messages_batch2.md](40_unknown_messages_batch2.md) |
| PGCR `0x16`, `sv_map_reset` `0x17`, map rotation | [41_map_rotation_and_postgame.md](41_map_rotation_and_postgame.md) |
| Codecs (`grenade_counts`, `object_change_colors`, `digital_throttle`), `0x0b`/`0x0c` | [42_codec_unpack_and_final_index.md](42_codec_unpack_and_final_index.md) |
| Kick/ban/reject reason codes `0x00`–`0x07` | [43_kick_ban_reject_reasons.md](43_kick_ban_reject_reasons.md) |
| QR2/SB2 server browser & master queries | [44_server_browser_and_master_queries.md](44_server_browser_and_master_queries.md) |
| `gcd` CD-key auth, `gsseckey`, SB2 EnctypeX | [45_cdkey_validation.md](45_cdkey_validation.md), [46_gamespy_crypto_and_cdkey_hash.md](46_gamespy_crypto_and_cdkey_hash.md) |
| Post-`0x0e` acceptance, world snapshot, first spawn | [47_server_join_and_initial_snapshot.md](47_server_join_and_initial_snapshot.md) |
