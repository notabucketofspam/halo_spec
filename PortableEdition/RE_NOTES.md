# Halo Custom Edition 1.0.10 (`haloce.exe`) Reverse Engineering Notes

Target binary: `haloce.exe` (x86 PE, image base `0x00400000`, build `01.00.10.0621`, May 7 2014).

## 1. Registry Usage (`ADVAPI32.DLL`)

### IAT Slots in `haloce.exe`
| Import | IAT VA |
|---|---|
| `RegCreateKeyExA` | `0x005df008` |
| `RegSetValueExA` | `0x005df00c` |
| `RegCloseKey` | `0x005df010` |
| `RegOpenKeyExA` | `0x005df014` |
| `RegQueryValueExA` | `0x005df018` |

`RegOpenKeyA` is also imported, used exclusively by Direct3D helper routines (`FUN_00587163`, `FUN_00595278`) querying `HKLM\Software\Microsoft\Direct3D` (which must pass through untouched).

### Complete Halo CE / GameSpy Registry Audit
All Halo CE registry calls invoke the `ADVAPI32.DLL` IAT entries directly (there is no central internal registry wrapper). The shared key string `"Software\\Microsoft\\Microsoft Games\\Halo CE"` resides at `0x0060a33c`.

| Function VA | Hive | Subkey | Value Name | Type | Access | Purpose |
|---|---|---|---|---|---|---|
| `0x004ab7a0` | `HKLM` | `Software\Microsoft\Microsoft Games\Halo CE` | `PID` | `REG_SZ` | Read | Reads product ID (up to 32 bytes) into `DAT_006b43cc` |
| `0x00525860` | `HKCU` | `Software\Microsoft\Microsoft Games\Halo CE` | `gamma` | `REG_DWORD` | Read/Write | Checks/sets dirty gamma ramp flag (`0`/`1`) on startup |
| `0x00525a00` | `HKCU` | `Software\Microsoft\Microsoft Games\Halo CE` | `gamma` | `REG_DWORD` | Write | Resets gamma ramp flag to `0` on clean exit |
| `0x005445e0` (`WinMain`) | `HKCU` | `Software\Microsoft\Microsoft Games\Halo CE` | `FIRSTRUN` | `REG_DWORD` | Read | Checks EULA first-run flag; if `0`, invokes `eula.dll!EBUEula` *(note: executes before `LoadLibraryA("dinput8.dll")`)* |
| `0x0057adb0` | `HKLM` | `Software\Microsoft\Microsoft Games\Halo CE` | `Version` | `REG_SZ` | Read | Reads installed version string into `DAT_0068a928` (up to 63 bytes) |
| `0x0057ae40` | `HKLM` | `Software\Microsoft\Microsoft Games\Halo CE` | `DistID` | `REG_DWORD` | Read | Reads distribution ID (`DWORD`) |
| `0x00581e40` | `HKCU` | `Software\Microsoft\Microsoft Games\Halo CE` | `ExitFlag` | `REG_SZ` | Read/Write | Crash/safe-mode detector (`"bad 1"`, `"bad 2"`, `"clean"`) |
| `0x00582000` | `HKCU` | `Software\Microsoft\Microsoft Games\Halo CE` | `ExitFlag` | `REG_SZ` | Write | Writes `"clean"` on normal shutdown |
| `0x00582060` | `HKCU` | `Software\Microsoft\Microsoft Games\Halo CE` | `"%s %s (0x%04x):%d"` | `REG_SZ` | Read/Write | Per-GPU/error warning suppression (`"y0"` / `"y1"`, etc.) |
| `0x00582590` | `HKLM` | `Software\Microsoft\Microsoft Games\Halo CE` | `LangID` | `REG_DWORD` | Read | Reads UI language ID (default `0x0409`) *(note: executes before `LoadLibraryA("dinput8.dll")`)* |
| `0x005829e0` | `HKLM` | `Software\Microsoft\Microsoft Games\Halo CE` | `DigitalProductID` | `REG_BINARY` | Read | Reads binary `DigitalProductID` blob (164 bytes; header `0xa4`, version `3.0`) |
| `0x005c22a0` | `HKCU` | `Software\GameSpy\GameSpy 3D\Registration` | `Crypt` | `REG_SZ` | Read/Write | GameSpy client registration/machine ID string |

Non-Halo registry calls in `haloce.exe` (must pass through to real `ADVAPI32.DLL`):
- `0x00587163`, `0x00595278`: `HKLM\Software\Microsoft\Direct3D` (e.g., `DisableMMX`).

### Load Timing Note (`WinMain` at `0x005445e0`)
`haloce.exe` does **not** statically import `dinput8.dll`; it loads it dynamically via `LoadLibraryA("dinput8.dll")` inside `WinMain` (`0x005445e0`) right before loading `shfolder.dll`, checking `ExitFlag` (`0x00581e40`), reading `DigitalProductID` (`0x005829e0`), and initializing the profile path (`0x005442e0` -> `0x00449d00`). Only `LangID` (`0x00582590`) and `FIRSTRUN` (`eula.dll`) occur earlier in `WinMain`.

---

## 2. Profile / Save Directory Resolution (`My Games\Halo CE` & `-path`)

- Global profile path buffer: `DAT_00647830` (`char[260]`).
- `shfolder.dll!SHGetFolderPathA` function pointer: `DAT_006e152c` (populated via `LoadLibraryA("shfolder.dll")` + `GetProcAddress("SHGetFolderPathA")` in `WinMain` and `FUN_005442e0`).
- Resolver function: `FUN_00449d00` (`void __cdecl FUN_00449d00(void)`), called from a single call site at `0x00544306` inside `FUN_005442e0`:
  1. Checks CLI for `"-path"` (`0x005fe6e8`) via `FUN_00545b70`. If supplied, copies the argument into `DAT_00647830` (`MAX_PATH`) and returns.
  2. Otherwise, calls `(*DAT_006e152c)(NULL, CSIDL_PERSONAL /* 0x5 */, NULL, 0, docs_path)` and formats `"%s\\My Games\\Halo CE"` (`0x005fe6bc`) into `DAT_00647830`.
- Immediately afterward in `FUN_005442e0` (`0x0054439f`), `FUN_00449bc0(DAT_00647830)` recursively creates the target directory if it does not exist.

---

## 3. Chosen Hooking Strategy (Process-Wide via MinHook)

1. **`dinput8.dll` Proxy**:
   - Export undecorated `DirectInput8Create` via `dinput8.def`.
   - Lazily load the real `%SystemRoot%\SysWOW64\dinput8.dll` (via `GetSystemDirectoryA`) inside `DirectInput8Create`, never inside `DllMain`.
   - Pass `lpReserved != nullptr` from `DLL_PROCESS_DETACH` to `portable::ShutdownHooks(bool processTerminating)` and skip `MH_Uninitialize()` during process termination so exit cannot hang or crash.
2. **Process-Wide Registry Virtualization (MinHook Inline Hooks)**:
   - Vendored x86 **MinHook** (compiled statically with `/MT`) inline-hooks both ANSI and Unicode registry APIs across the entire process—covering `haloce.exe` as well as runtime-loaded mod DLLs such as `controls\loader.dll` and `hac.dll` (HAC2):
     - `RegOpenKeyExA`, `RegOpenKeyExW`
     - `RegCreateKeyExA`, `RegCreateKeyExW`
     - `RegQueryValueExA`, `RegQueryValueExW`
     - `RegSetValueExA`, `RegSetValueExW`
     - `RegCloseKey`
   - Forwarded exports (e.g., `ADVAPI32.dll` -> `KERNELBASE.dll`) are resolved via `GetProcAddress` and deduplicated by target address so no function is hooked twice.
   - Intercept only `HKLM`/`HKCU` keys under `Software\Microsoft\Microsoft Games\Halo CE` and `Software\GameSpy\GameSpy 3D\Registration` (case-insensitive), issuing synthetic odd-numbered `HKEY` handles tracked in a mutex-protected table. All other keys/handles pass directly to the original trampolines.
   - A `thread_local bool` re-entrancy guard wraps INI queries/writes (with `g_keyMutex` unlocked across Win32 calls) so `GetPrivateProfileStringA` / `WritePrivateProfileStringA`'s internal `IniFileMapping` registry lookups pass straight through to the trampolines without recursion or deadlock.
   - Virtual keys are backed by `<exe_dir>\halo_portable.ini`, supporting `REG_SZ` (plain text, with proper UTF-16 `cbData` byte lengths and null terminators for `W` APIs), `REG_DWORD` (`dword:0xXXXXXXXX`), and `REG_BINARY` (`hex:aa,bb,...`), auto-creating `halo_portable.ini` with non-DRM defaults if missing.
3. **Process-Wide `Documents` (`CSIDL_PERSONAL`) Redirection & Delayed Shell Hook Installation**:
   - Instead of patching hardcoded `haloce.exe` VAs, inline-hook the Windows Shell folder APIs process-wide:
     - `SHGetFolderPathA`, `SHGetFolderPathW`
     - `SHGetSpecialFolderPathA`, `SHGetSpecialFolderPathW`
     - `SHGetKnownFolderPath` (matching `IsEqualGUID(rfid, FOLDERID_Documents)`, allocating the result with `CoTaskMemAlloc`)
   - Mask CSIDL flags so **only** `(csidl & 0xFF) == CSIDL_PERSONAL` (`0x0005`) is intercepted; all other CSIDLs and KNOWNFOLDERIDs pass through untouched.
   - When intercepted, ensure `<exe_dir>\userdata` exists and return it in the caller's buffer. Both `haloce.exe` (when `-path` is not supplied) and mod DLLs such as `hac.dll` append `\My Games\Halo CE`, so they naturally share `<exe_dir>\userdata\My Games\Halo CE\` while explicit `-path <dir>` arguments continue to work natively.
   - Because `haloce.exe` loads `dinput8.dll` *before* `shfolder.dll`/`shell32.dll`, `InstallHooks()` hooks any already-loaded `SHELL32`/`SHFOLDER` exports and—if `SHELL32.dll` is not yet mapped—hooks `KERNELBASE!LoadLibraryExW` to install the Shell hooks *after* the original `LoadLibraryExW` call returns (outside the OS loader lock), avoiding `LoadLibrary` inside `DllMain` and `MH_EnableHook` inside loader notifications.

---

## 4. Legacy Online Auto-Update Check (`Multiplayer -> Internet`)

When clicking **Multiplayer -> Internet**, Halo CE's UI enters an update-check transition screen whose per-frame update callback (`FUN_004a7850`, registered in the UI widget callback table at `0x0062e1e8`) polls `FUN_0057a920` to check for game patches via the defunct Bungie/GameSpy server (`http://hpcup.bungie.net/motd/vercheck.asp?productid=%d&versionuniqueid=%s&distid=%d` at `0x005ecb00`).

### Verified Call Chain & State Machine
- **Global update state**: `DAT_0063acfc` (`int`, initialized to `-1` in `.data`):
  - `-1`: Not started
  - `0`: Failed / could not start
  - `1`: Check in progress (worker thread running)
  - `2`: Up-to-date (no patch available)
  - `3`: Patch available (URL stored in `DAT_006bdba8`, version in `DAT_006bdca8`)
  - `4`: Failed to launch `haloupdate.exe`
- **Entry / poll function**: `FUN_0057a920` (`int __cdecl FUN_0057a920(void)`, VA `0x0057a920`, single caller `FUN_004a7850` at `0x004a7870`):
  - On first call (`DAT_0063acfc == -1`), cleans up any leftover `currentupdate.cfg` (`0x00611864`) if `FUN_00545c50()` returns nonzero, then calls `CreateThread(..., FUN_0057a8c0, ...)` and sets `DAT_0063acfc = 1` (or `0` if `CreateThread` fails).
  - Subsequent calls simply return `DAT_0063acfc`.
- **Background worker thread**: `FUN_0057a8c0` (`DWORD WINAPI FUN_0057a8c0(LPVOID)`):
  - Reads `Version` (`FUN_0057adb0`) and `DistID` (`FUN_0057ae40`), waits for proxy detection (`DAT_006bdba0 == 1`), and calls `FUN_005c0f70(0x28b5, version, distId, 0x57aeb0, 1, 0)` (GameSpy `ptCheckForPatch`).
  - Callback `0x0057aeb0` sets `DAT_0063acfc = 2` (no update) or `3` (update available).
  - If an update is accepted, `FUN_004a7830 -> FUN_0057a9f0` writes `currentupdate.cfg` and spawns `haloupdate.exe` (`0x00611810`).
- **UI transition (`FUN_004a7780`, `FUN_004a7850`, `FUN_004a7840`, `FUN_0049d850`, `FUN_0049cc90`, `FUN_0049ab90`)**:
  - Selecting **Internet** invokes `FUN_004a7780` (event handler table `0x0062ddc0`), which resets `DAT_006b42bc = 0` and `DAT_006b42bd = 0`, and opens stock `ui.map`'s "Checking for updates" widget unconditionally.
  - Each render frame, `FUN_0049d850` runs the widget's `game_data_inputs` callbacks from table `0x0062e108` — invoking `FUN_004a7850(widget)` (`void __cdecl`, table entry `0x0062e1e8`, index `0x38`) **before** checking `if (*(uint8_t*)(widget + 0x10) == 0) return;` (the widget's visibility flag).
  - When `FUN_0057a920()` returns `0` or `2`, `FUN_004a7850` sets `DAT_006b42bc = 1`, `DAT_006b42bd = 1` (stops polling), `*(uint32_t*)(widget + 0x18) = FUN_00449b80()` (`creation_time` in ms), and schedules a visible fade-out timer before closing:
    - First visit (`DAT_0062e101 != 0`, initialized to `1` in `.data`): `ms_to_auto_close` (`widget + 0x1C`) = `750` (`0x2ee`), `ms_to_fade_out` (`widget + 0x20`) = `500` (**1.25 s total**), then clears `DAT_0062e101 = 0`.
    - Subsequent visits (`DAT_0062e101 == 0`): `ms_to_auto_close` = `300`, `ms_to_fade_out` = `300` (**600 ms total**).
  - During the UI tick (`FUN_0049ae10` -> `FUN_0049cc90`), once `ms_to_auto_close + ms_to_fade_out <= DAT_006b4024 - creation_time` (with `ms_to_auto_close == 1` also clearing `widget[0x10] = 0`), `FUN_0049cc90` closes the root widget via `FUN_0049ab90(root)`.
  - `FUN_0049ab90` fires event `0x19` (on-close), calling `FUN_004a7840()` (`uint8_t __cdecl (void)`, table `0x0062ddc0` entry `0x0062e098`, index `0xb6`), which simply returns `DAT_006b42bc`. When it returns `1`, `FUN_0049ab90` calls `FUN_0049f450` to open the Internet server browser widget.

### Hook Implementation (`PortableEdition/portable_hooks.cpp`)
- **Update-check poll detour (`0x0057A920`, `FUN_0057a920`)**:
  - Calling convention: `int __cdecl (void)` (0 arguments, returns `int` in `EAX`, plain `RET`).
  - Guarded by `GetModuleHandleW(nullptr) == 0x00400000`, `VirtualQuery` commit/readability check, and exact 19-byte prologue match (`55 8B EC 83 E4 F8 81 EC 14 01 00 00 83 3D FC AC 63 00 FF`).
  - `HookedHaloCheckForUpdate()` immediately returns `2` ("up to date / no update available"), bypassing thread creation (`FUN_0057a8c0`), `currentupdate.cfg` cleanup, and the defunct `hpcup.bungie.net` HTTP request while leaving Winsock/WinINet untouched for HAC2 and the server browser.
- **UI popup skip detour (`0x004A7850`, `FUN_004a7850`)**:
  - Calling convention: `void __cdecl (void* widget)` (1 stack argument, plain `RET`).
  - Guarded by the same `InstallHaloVaHookLocked` checks and exact 21-byte prologue match (`55 8B 6C 24 08 56 57 8B 7D 34 8B 47 2C 8B 48 2C A0 BD 42 6B 00`), installed only after `FUN_0057a920` is hooked.
  - `HookedHaloUpdateCheckWidget(void* widget)` calls the original `FUN_004a7850(widget)` (so Halo CE itself sets `DAT_006b42bc = 1`, `DAT_006b42bd = 1`, and `DAT_0062e101 = 0` with no direct global writes), then sets `widget[0x10] = 0` (hiding the widget before `FUN_0049d850` draws a single frame), backdates `creation_time` (`widget + 0x18`) by `1000 ms`, and sets `ms_to_auto_close` (`widget + 0x1C`) = `1` and `ms_to_fade_out` (`widget + 0x20`) = `0`. On the very next `FUN_0049cc90` tick, `FUN_0049ab90` closes the hidden widget and `FUN_004a7840() == 1` immediately opens the Internet server browser.

---

## 5. Single-Instance Check (`FUN_00546180`)

Halo CE enforces its single-instance limit at the very beginning of `WinMain` (`0x005445e0`) via `FUN_00546180(0)` (`void __cdecl FUN_00546180(DWORD mode)`), its sole call site in `haloce.exe`.

### Verified Addresses, APIs & Identifiers
- **Call site in `WinMain`**: `0x00544618` (`XOR EBX, EBX; PUSH EBX; CALL 0x00546180` — bytes `33 DB 53 E8 63 1B 00 00`), immediately after `CALL 0x00582590` (`0x00544610`, which loads `strings.dll` and reads `LangID`).
- **Globals**:
  - `DAT_006bd1d0`: `HANDLE` for the created mutex. Only referenced inside `FUN_00546180` and at `WinMain` exit (`0x00544df9`: `if (DAT_006bd1d0 != NULL) { CloseHandle(DAT_006bd1d0); DAT_006bd1d0 = NULL; }`).
  - `DAT_006399ac`: stores `mode` (`0` = client, `1` = dedicated server, `-1` on failure/exit).
  - `DAT_006bd1d4`: acquired slot index (`0` for client, `0..7` for dedicated server, `-1` on failure).
- **Mutex name pointer table** (`0x006399b0`, 9 entries):
  - Index `0` (client, `mode == 0`, VA `0x0061090c`): `"Global\\{cff2f1a0-500e-4fae-a789-ceaa827d8c08}"` (skips the 7-byte `"Global\\"` prefix if `GetVersionExA` reports `dwMajorVersion < 5`).
  - Indices `1..8` (dedicated server, `mode == 1`, VAs `0x006108dc` down to `0x0061078c` in `-0x30` steps): `"Global\\{38642482-262e-4413-bd01-01b4ccd937ae}1"` .. `"...}8"`.
- **Window name string**: `"Halo"` at `0x00610784` (passed as both `lpClassName` and `lpWindowName` to `FindWindowA`).
- **Win32 APIs called in `FUN_00546180`**:
  - `GetVersionExA` (`0x005461ac`, IAT `0x005df154`)
  - `CreateMutexA(NULL, TRUE, lpName)` (`0x00546206`, IAT `0x005df2f8`)
  - `GetLastError()` (`0x0054620d`, IAT `0x005df280`) — checked against `ERROR_ALREADY_EXISTS` (`0xb7`)
  - `CloseHandle` (`0x00546223`, `0x0054627d`, IAT `0x005df2f0`)
  - `FindWindowA("Halo", "Halo")` (`0x005462ad`, IAT `0x005df398`)
  - On duplicate with an existing window: `GetWindowPlacement` (`0x005462c7`), `SetForegroundWindow` (`0x005462ce`), `ShowWindow(hWnd, SW_RESTORE)` (`0x005462de`), then `_exit(1)` (`0x005462e6`, `CALL 0x005cabb4`).
  - On duplicate with no window found (or `mode == 1`): `FUN_00582060(0x92, (char *)0x7e, 1)` (`0x005462f4`, fatal error dialog).
- **Key conditional branches**:
  - `0x00546211`: `CMP ESI, 0xb7` -> `0x0054621c`: `JNZ 0x00546230` (`75 12`) — skips `CloseHandle` and records success if not `ERROR_ALREADY_EXISTS`.
  - `0x00546254`: `CMP ESI, 0xb7` -> `0x0054625c`: `JZ 0x00546275` (`74 17`) — post-loop branch into the cleanup + focus/exit path (`0x00546275` -> `0x00546299` -> `_exit(1)`).
- **Built-in CLI flag**: **None.** `FUN_00546180(0)` runs before `WinMain` copies `lpCmdLine` or calls `FUN_00545b70`, and takes a hardcoded `0`.

### Load Timing vs. `dinput8.dll` & Import Table Audit
- **Executes BEFORE `dinput8.dll` loads**: `FUN_00546180(0)` runs at `0x00544618`, whereas `LoadLibraryA("dinput8.dll")` (`0x0061048c`) does not run until `0x00544ade` (after `strings.dll`, `FIRSTRUN`/`eula.dll`, CLI parsing, `FUN_00445230`, `d3d9.dll`, and `dsound.dll`). A duplicate instance therefore cannot hook `CreateMutexA` from its own `dinput8.dll` in time.
- **Static Import Table (`RVA 0x213680`) — all Windows KnownDLLs**:
  - `KERNEL32.dll` (157), `USER32.dll` (67), `GDI32.dll` (10), `ADVAPI32.dll` (26), `ole32.dll` (5), `OLEAUT32.dll` (2).
  - Because every static import is a Windows KnownDLL, none can be shadowed from the game directory as a drop-in proxy before `WinMain`.
- **Delay-Load Import Table (`RVA 0x213218`)**:
  - `WS2_32.dll`, `DSOUND.dll`, `WINMM.dll`, `vorbisfile.dll`, `SHELL32.dll`, `binkw32.dll`, `WININET.dll`, `VERSION.dll`, `WSOCK32.dll` — all delay-loaded, so none load before `WinMain` or before `0x00544618`.
- **Only local DLL loaded before `FUN_00546180`**: `strings.dll` (`LoadLibraryA("strings.dll")` inside `FUN_00582590` at `0x00544610`), which is a ~1.46 MB resource DLL (0 exports, ~1.07 MB `.rsrc`) passed directly to `LoadStringA`/`FindResourceExA`, making it awkward to proxy cleanly.
- **Zero-patch bypass inside `dinput8.dll` (via Instance #1)**: Although Instance #2's `dinput8.dll` loads too late to intercept its own `CreateMutexA`, **Instance #1's** `dinput8.dll` can release the mutex right after loading (`0x00544ade`) by closing and nulling `*(HANDLE*)0x006bd1d0` (guarded by `GetModuleHandleW(nullptr) == 0x00400000`). Because `DAT_006bd1d0` is never used again until `WinMain`'s null-checked `CloseHandle` at `0x00544df9`, destroying the mutex in each running instance allows subsequent instances to pass `FUN_00546180(0)` cleanly with zero EXE patches and no extra proxy DLLs (only caveat: launching two instances simultaneously before Instance #1 reaches `0x00544ade`, or running alongside an un-shimmed stock instance).
