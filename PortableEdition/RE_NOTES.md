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
- **UI transition (`FUN_004a7850`)**:
  - When `FUN_0057a920()` returns `0` or `2`, `FUN_004a7850` immediately sets `DAT_006b42bc = 1` (queried by `FUN_004a7840` to allow entering the Internet server browser), sets `DAT_006b42bd = 1` (stops polling), and starts the short UI transition timer into the server list.

### Hook Implementation (`PortableEdition/portable_hooks.cpp`)
- **Target VA**: `0x0057A920` (`FUN_0057a920`), calling convention `int __cdecl (void)` (0 arguments, returns `int` in `EAX`, plain `RET`).
- **Safety guard**: Verifies `GetModuleHandleW(nullptr) == 0x00400000`, checks memory commit/readability via `VirtualQuery`, and validates the exact 19-byte prologue (`55 8B EC 83 E4 F8 81 EC 14 01 00 00 83 3D FC AC 63 00 FF`) before installing the MinHook inline detour.
- **Detour behavior**: `HookedHaloCheckForUpdate()` immediately returns `2` ("up to date / no update available"), bypassing thread creation, `currentupdate.cfg` cleanup, and the defunct `hpcup.bungie.net` HTTP request while leaving Winsock/WinINet untouched for HAC2 and the server browser.
