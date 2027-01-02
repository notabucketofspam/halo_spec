#include "portable_hooks.h"
#include "bink_keygen.h"

#include <knownfolders.h>
#include <objbase.h>
#include <shlobj.h>

#include <atomic>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "MinHook.h"

namespace portable {
namespace {

constexpr const char* kMissingSentinel = "__HALO_PORTABLE_MISSING_VALUE__";

// Registry API function pointer types
using RegOpenKeyExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, DWORD, REGSAM, PHKEY);
using RegOpenKeyExW_t = LSTATUS(WINAPI*)(HKEY, LPCWSTR, DWORD, REGSAM, PHKEY);
using RegCreateKeyExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, DWORD, LPSTR, DWORD, REGSAM,
                                           const LPSECURITY_ATTRIBUTES, PHKEY, LPDWORD);
using RegCreateKeyExW_t = LSTATUS(WINAPI*)(HKEY, LPCWSTR, DWORD, LPWSTR, DWORD, REGSAM,
                                           const LPSECURITY_ATTRIBUTES, PHKEY, LPDWORD);
using RegQueryValueExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, LPDWORD, LPDWORD, LPBYTE, LPDWORD);
using RegQueryValueExW_t = LSTATUS(WINAPI*)(HKEY, LPCWSTR, LPDWORD, LPDWORD, LPBYTE, LPDWORD);
using RegSetValueExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, DWORD, DWORD, const BYTE*, DWORD);
using RegSetValueExW_t = LSTATUS(WINAPI*)(HKEY, LPCWSTR, DWORD, DWORD, const BYTE*, DWORD);
using RegCloseKey_t = LSTATUS(WINAPI*)(HKEY);

// Shell folder API function pointer types
using SHGetFolderPathA_t = HRESULT(WINAPI*)(HWND, int, HANDLE, DWORD, LPSTR);
using SHGetFolderPathW_t = HRESULT(WINAPI*)(HWND, int, HANDLE, DWORD, LPWSTR);
using SHGetSpecialFolderPathA_t = BOOL(WINAPI*)(HWND, LPSTR, int, BOOL);
using SHGetSpecialFolderPathW_t = BOOL(WINAPI*)(HWND, LPWSTR, int, BOOL);
using SHGetKnownFolderPath_t = HRESULT(WINAPI*)(REFKNOWNFOLDERID, DWORD, HANDLE, PWSTR*);

// Loader API function pointer type
using LoadLibraryExW_t = HMODULE(WINAPI*)(LPCWSTR, HANDLE, DWORD);

// Halo CE 1.0.10 (01.00.10.0621) legacy online update-check poll/launcher (FUN_0057a920)
// and "Checking for updates" UI widget update callback (FUN_004a7850)
using HaloCheckForUpdate_t = int(__cdecl*)();
using HaloUpdateCheckWidget_t = void(__cdecl*)(void*);

constexpr uintptr_t kHaloImageBase = 0x00400000;
constexpr uintptr_t kHaloCheckForUpdateVa = 0x0057A920;
constexpr uintptr_t kHaloUpdateCheckWidgetVa = 0x004A7850;
constexpr uintptr_t kHaloSingleInstanceMutexVa = 0x006BD1D0;

// Halo CE 1.0.10 (01.00.10.0621) main loop (FUN_004ca9c0) unfocused render-skip & sleep gates
// All 4 read DAT_006bd15c (window inactive/unfocused flag); patching only these keeps
// WndProc (0x00544f40) and DirectInput Acquire/Unacquire (FUN_004933e0 / FUN_004934a0) intact.
//
// 1) 0x004cae7d: Menu/SP unfocused tick+render skip
//    38 1D 5C D1 6B 00          cmp byte ptr [0x006bd15c], bl
//    74 0E                      jz  0x004cae93  -> EB 0E (jmp 0x004cae93)
constexpr uintptr_t kHaloBgRenderMenuSkipVa = 0x004CAE7D;
constexpr uint8_t kHaloBgRenderMenuSkipSig[] = {
    0x38, 0x1D, 0x5C, 0xD1, 0x6B, 0x00, 0x74, 0x0E,
    0x83, 0xFD, 0x01, 0x74, 0x09, 0x83, 0xFD, 0x02,
};
constexpr uint8_t kHaloBgRenderMenuSkipPatch[] = {0xEB};

// 2) 0x004cb314: In-game unfocused render-skip gate (bVar11 -> FUN_004cc5c0 + FUN_004cc8a0)
//    38 1D 5C D1 6B 00          cmp byte ptr [0x006bd15c], bl
//    A0 F9 47 6B 00             mov al, byte ptr [0x006b47f9]
//    88 5C 24 17                mov byte ptr [esp + 0x17], bl
//    75 11                      jnz 0x004cb336  -> 90 90 (nop; nop)
constexpr uintptr_t kHaloBgRenderGameSkipVa = 0x004CB314;
constexpr uint8_t kHaloBgRenderGameSkipSig[] = {
    0x38, 0x1D, 0x5C, 0xD1, 0x6B, 0x00,
    0xA0, 0xF9, 0x47, 0x6B, 0x00,
    0x88, 0x5C, 0x24, 0x17,
    0x75, 0x11,
};
constexpr uint8_t kHaloBgRenderGameSkipPatch[] = {0x90, 0x90};

// 3) 0x004cb4e8: Non-ticking / loading UI unfocused render-skip gate (FUN_004cc280)
//    38 1D 5C D1 6B 00          cmp byte ptr [0x006bd15c], bl
//    75 05                      jnz 0x004cb4f5  -> 90 90 (nop; nop)
//    E8 8B 0D 00 00             call 0x004cc280
constexpr uintptr_t kHaloBgRenderUiSkipVa = 0x004CB4E8;
constexpr uint8_t kHaloBgRenderUiSkipSig[] = {
    0x38, 0x1D, 0x5C, 0xD1, 0x6B, 0x00,
    0x75, 0x05,
    0xE8, 0x8B, 0x0D, 0x00, 0x00,
};
constexpr uint8_t kHaloBgRenderUiSkipPatch[] = {0x90, 0x90};

// 4) 0x004cb5a3: Unfocused MsgWaitForMultipleObjects sleep (100ms menu/SP, 20ms MP)
//    38 1D 5C D1 6B 00          cmp byte ptr [0x006bd15c], bl
//    74 29                      jz  0x004cb5d4  -> EB 29 (jmp 0x004cb5d4)
constexpr uintptr_t kHaloBgRenderSleepVa = 0x004CB5A3;
constexpr uint8_t kHaloBgRenderSleepSig[] = {
    0x38, 0x1D, 0x5C, 0xD1, 0x6B, 0x00,
    0x74, 0x29,
    0x0F, 0xBF, 0x05, 0xB0, 0x47, 0x6B, 0x00,
};
constexpr uint8_t kHaloBgRenderSleepPatch[] = {0xEB};
// Expected prologue at 0x0057A920:
//   55                         push ebp
//   8B EC                      mov  ebp, esp
//   83 E4 F8                   and  esp, -8
//   81 EC 14 01 00 00          sub  esp, 0x114
//   83 3D FC AC 63 00 FF       cmp  dword ptr [0x0063acfc], -1
constexpr uint8_t kHaloCheckForUpdateSig[] = {
    0x55, 0x8B, 0xEC, 0x83, 0xE4, 0xF8,
    0x81, 0xEC, 0x14, 0x01, 0x00, 0x00,
    0x83, 0x3D, 0xFC, 0xAC, 0x63, 0x00, 0xFF,
};
// Expected prologue at 0x004A7850:
//   55                         push ebp
//   8B 6C 24 08                mov  ebp, dword ptr [esp + 8]
//   56                         push esi
//   57                         push edi
//   8B 7D 34                   mov  edi, dword ptr [ebp + 0x34]
//   8B 47 2C                   mov  eax, dword ptr [edi + 0x2c]
//   8B 48 2C                   mov  ecx, dword ptr [eax + 0x2c]
//   A0 BD 42 6B 00             mov  al, byte ptr [0x006b42bd]
constexpr uint8_t kHaloUpdateCheckWidgetSig[] = {
    0x55, 0x8B, 0x6C, 0x24, 0x08, 0x56, 0x57,
    0x8B, 0x7D, 0x34, 0x8B, 0x47, 0x2C, 0x8B, 0x48, 0x2C,
    0xA0, 0xBD, 0x42, 0x6B, 0x00,
};

// Per-slot trampolines so distinct target addresses (if a DLL wraps rather than forwards)
// never overwrite each other's trampoline pointer.
template <int Slot>
struct RegTrampolines {
    static inline RegOpenKeyExA_t openA = nullptr;
    static inline RegOpenKeyExW_t openW = nullptr;
    static inline RegCreateKeyExA_t createA = nullptr;
    static inline RegCreateKeyExW_t createW = nullptr;
    static inline RegQueryValueExA_t queryA = nullptr;
    static inline RegQueryValueExW_t queryW = nullptr;
    static inline RegSetValueExA_t setA = nullptr;
    static inline RegSetValueExW_t setW = nullptr;
    static inline RegCloseKey_t closeKey = nullptr;
};

template <int Slot>
struct ShellTrampolines {
    static inline SHGetFolderPathA_t getFolderPathA = nullptr;
    static inline SHGetFolderPathW_t getFolderPathW = nullptr;
    static inline SHGetSpecialFolderPathA_t getSpecialFolderPathA = nullptr;
    static inline SHGetSpecialFolderPathW_t getSpecialFolderPathW = nullptr;
    static inline SHGetKnownFolderPath_t getKnownFolderPath = nullptr;
};

LoadLibraryExW_t g_origLoadLibraryExW = nullptr;
HaloCheckForUpdate_t g_origHaloCheckForUpdate = nullptr;
HaloUpdateCheckWidget_t g_origHaloUpdateCheckWidget = nullptr;

std::string g_exeDir;
std::string g_iniPath;
std::string g_userdataDirA;
std::wstring g_userdataDirW;

std::mutex g_keyMutex;
std::unordered_map<HKEY, std::string> g_virtualKeys;
uintptr_t g_nextVirtualHandle = 0x7A100001; // Odd values never collide with real kernel HKEYs

std::mutex g_hookMutex;
std::unordered_set<void*> g_hookedTargets;
bool g_minHookInitialized = false;
std::atomic<bool> g_shellHooksInstalled{false};

thread_local bool t_inRegistryHook = false;
thread_local bool t_inLoadLibraryHook = false;

struct ScopedBoolGuard {
    bool& flag;
    explicit ScopedBoolGuard(bool& f) : flag(f) { flag = true; }
    ~ScopedBoolGuard() { flag = false; }
    ScopedBoolGuard(const ScopedBoolGuard&) = delete;
    ScopedBoolGuard& operator=(const ScopedBoolGuard&) = delete;
};

std::string WideToAnsi(std::wstring_view wide) {
    if (wide.empty()) {
        return {};
    }
    int needed = WideCharToMultiByte(CP_ACP, 0, wide.data(), static_cast<int>(wide.size()),
                                     nullptr, 0, nullptr, nullptr);
    if (needed <= 0) {
        return {};
    }
    std::string out(static_cast<size_t>(needed), '\0');
    WideCharToMultiByte(CP_ACP, 0, wide.data(), static_cast<int>(wide.size()),
                        out.data(), needed, nullptr, nullptr);
    return out;
}

std::string WideToAnsi(LPCWSTR wide) {
    if (!wide || wide[0] == L'\0') {
        return {};
    }
    return WideToAnsi(std::wstring_view(wide));
}

std::wstring AnsiToWide(std::string_view ansi) {
    if (ansi.empty()) {
        return {};
    }
    int needed = MultiByteToWideChar(CP_ACP, 0, ansi.data(), static_cast<int>(ansi.size()),
                                     nullptr, 0);
    if (needed <= 0) {
        return {};
    }
    std::wstring out(static_cast<size_t>(needed), L'\0');
    MultiByteToWideChar(CP_ACP, 0, ansi.data(), static_cast<int>(ansi.size()),
                        out.data(), needed);
    return out;
}

std::string TrimSlashes(std::string_view s) {
    while (!s.empty() && (s.front() == '\\' || s.front() == '/')) {
        s.remove_prefix(1);
    }
    while (!s.empty() && (s.back() == '\\' || s.back() == '/')) {
        s.remove_suffix(1);
    }
    return std::string(s);
}

bool StartsWithInsensitive(std::string_view str, std::string_view prefix) {
    if (str.size() < prefix.size()) {
        return false;
    }
    for (size_t i = 0; i < prefix.size(); ++i) {
        if (std::tolower(static_cast<unsigned char>(str[i])) !=
            std::tolower(static_cast<unsigned char>(prefix[i]))) {
            return false;
        }
    }
    return true;
}

bool IsHaloOrGameSpySubkey(std::string_view subkey) {
    std::string clean = TrimSlashes(subkey);
    auto matchesPrefix = [&](std::string_view target) {
        if (!StartsWithInsensitive(clean, target)) {
            return false;
        }
        return clean.size() == target.size() || clean[target.size()] == '\\';
    };
    return matchesPrefix("Software\\Microsoft\\Microsoft Games\\Halo CE") ||
           matchesPrefix("Software\\GameSpy\\GameSpy 3D\\Registration");
}

bool TryGetRootHiveName(HKEY hKey, std::string& outHive) {
    if (hKey == HKEY_LOCAL_MACHINE) {
        outHive = "HKLM";
        return true;
    }
    if (hKey == HKEY_CURRENT_USER) {
        outHive = "HKCU";
        return true;
    }
    return false;
}

bool ResolveVirtualSection(HKEY hKey, std::string_view subKey, std::string& outSection) {
    std::string sub = TrimSlashes(subKey);

    bool found = false;
    {
        std::lock_guard<std::mutex> lock(g_keyMutex);
        auto it = g_virtualKeys.find(hKey);
        if (it != g_virtualKeys.end()) {
            outSection = sub.empty() ? it->second : (it->second + "\\" + sub);
            found = true;
        }
    }
    if (found) {
      return true;
    }

    std::string hive;
    if (!TryGetRootHiveName(hKey, hive)) {
        return false;
    }
    if (!IsHaloOrGameSpySubkey(sub)) {
        return false;
    }
    outSection = hive + "\\" + sub;
    return true;
}

HKEY AllocateVirtualKey(const std::string& section) {
    std::lock_guard<std::mutex> lock(g_keyMutex);
    HKEY handle = reinterpret_cast<HKEY>(g_nextVirtualHandle);
    g_nextVirtualHandle += 2; // Keep bit 0 set
    g_virtualKeys.emplace(handle, section);
    return handle;
}

bool LookupVirtualKey(HKEY hKey, std::string& outSection) {
    std::lock_guard<std::mutex> lock(g_keyMutex);
    auto it = g_virtualKeys.find(hKey);
    if (it == g_virtualKeys.end()) {
        return false;
    }
    outSection = it->second;
    return true;
}

void EnsureDefaultIniExists() {
    if (g_iniPath.empty()) {
        return;
    }
    if (GetFileAttributesA(g_iniPath.c_str()) != INVALID_FILE_ATTRIBUTES) {
        return;
    }

    std::string content;
    content += "; Halo Custom Edition Portable Configuration\r\n";
    content += "; Types: plain text = REG_SZ, dword:<hex> = REG_DWORD, hex:aa,bb,... = REG_BINARY\r\n\r\n";
    content += "[HKLM\\Software\\Microsoft\\Microsoft Games\\Halo CE]\r\n";
    content += "EXE Path=" + g_exeDir + "\r\n";
    content += "Version=01.00.10.0621\r\n";
    content += "LangID=dword:00000409\r\n";
    content += "DistID=dword:00000000\r\n\r\n";
    content += "[HKCU\\Software\\Microsoft\\Microsoft Games\\Halo CE]\r\n";
    content += "FIRSTRUN=dword:00000001\r\n";
    content += "gamma=dword:00000000\r\n";
    content += "ExitFlag=clean\r\n";

    HANDLE hFile = CreateFileA(g_iniPath.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                               CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (hFile != INVALID_HANDLE_VALUE) {
        DWORD written = 0;
        WriteFile(hFile, content.data(), static_cast<DWORD>(content.size()), &written, nullptr);
        CloseHandle(hFile);
    }
}


void EnsureUserdataDirExists() {
    if (!g_userdataDirW.empty()) {
        CreateDirectoryW(g_userdataDirW.c_str(), nullptr);
    }
}

int HexNibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

bool DecodeHexBytes(std::string_view hexStr, std::vector<BYTE>& outBytes) {
    outBytes.clear();
    int high = -1;
    for (char c : hexStr) {
        if (c == ',' || c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            continue;
        }
        int nibble = HexNibble(c);
        if (nibble < 0) {
            return false;
        }
        if (high < 0) {
            high = nibble;
        } else {
            outBytes.push_back(static_cast<BYTE>((high << 4) | nibble));
            high = -1;
        }
    }
    return high < 0;
}

std::string EncodeHexBytes(const BYTE* data, DWORD size) {
    static constexpr char kHex[] = "0123456789abcdef";
    std::string out = "hex:";
    out.reserve(4 + (size > 0 ? size * 3 - 1 : 0));
    for (DWORD i = 0; i < size; ++i) {
        if (i > 0) {
            out.push_back(',');
        }
        out.push_back(kHex[(data[i] >> 4) & 0x0F]);
        out.push_back(kHex[data[i] & 0x0F]);
    }
    return out;
}

void EnsureProductKeyInIni() {
  if (g_iniPath.empty()) return;

  constexpr const char* kHaloHklm = "HKLM\\Software\\Microsoft\\Microsoft Games\\Halo CE";
  char buf[64] = {};
  GetPrivateProfileStringA(kHaloHklm, "DigitalProductID", kMissingSentinel, buf, sizeof(buf),
    g_iniPath.c_str());
  if (std::strcmp(buf, kMissingSentinel) != 0) {
    return;
  }

  auto generated = bink::GenerateHaloKey();
  std::string hexDpid = EncodeHexBytes(generated.digitalProductId.data(),
    static_cast<DWORD>(generated.digitalProductId.size()));
  WritePrivateProfileStringA(kHaloHklm, "PID", generated.pid.c_str(), g_iniPath.c_str());
  WritePrivateProfileStringA(kHaloHklm, "DigitalProductID", hexDpid.c_str(), g_iniPath.c_str());
}

// Shared INI query helper used by both RegQueryValueExA and RegQueryValueExW.
// Caller must hold t_inRegistryHook = true and must NOT hold g_keyMutex.
LSTATUS QueryVirtualValue(const std::string& section, const std::string& valueName, bool isWide,
                          LPDWORD lpType, LPBYTE lpData, LPDWORD lpcbData) {
    if (lpData && !lpcbData) {
        return ERROR_INVALID_PARAMETER;
    }

    const char* keyName = !valueName.empty() ? valueName.c_str() : "(Default)";
    std::string raw(4096, '\0');
    DWORD len = GetPrivateProfileStringA(section.c_str(), keyName, kMissingSentinel, raw.data(),
                                         static_cast<DWORD>(raw.size()), g_iniPath.c_str());
    raw.resize(len);

    if (raw == kMissingSentinel) {
        return ERROR_FILE_NOT_FOUND;
    }

    if (StartsWithInsensitive(raw, "dword:")) {
        std::string_view numPart = std::string_view(raw).substr(6);
        while (!numPart.empty() && (numPart.front() == ' ' || numPart.front() == '\t')) {
            numPart.remove_prefix(1);
        }
        if (StartsWithInsensitive(numPart, "0x")) {
            numPart.remove_prefix(2);
        }
        std::string numStr(numPart);
        DWORD value = static_cast<DWORD>(std::strtoul(numStr.c_str(), nullptr, 16));
        if (lpType) {
            *lpType = REG_DWORD;
        }
        if (lpData) {
            if (*lpcbData < sizeof(DWORD)) {
                *lpcbData = sizeof(DWORD);
                return ERROR_MORE_DATA;
            }
            std::memcpy(lpData, &value, sizeof(DWORD));
        }
        if (lpcbData) {
            *lpcbData = sizeof(DWORD);
        }
        return ERROR_SUCCESS;
    }

    if (StartsWithInsensitive(raw, "hex:")) {
        std::vector<BYTE> bytes;
        if (!DecodeHexBytes(std::string_view(raw).substr(4), bytes)) {
            return ERROR_INVALID_DATA;
        }
        if (lpType) {
            *lpType = REG_BINARY;
        }
        DWORD needed = static_cast<DWORD>(bytes.size());
        if (lpData) {
            if (*lpcbData < needed) {
                *lpcbData = needed;
                return ERROR_MORE_DATA;
            }
            if (needed > 0) {
                std::memcpy(lpData, bytes.data(), needed);
            }
        }
        if (lpcbData) {
            *lpcbData = needed;
        }
        return ERROR_SUCCESS;
    }

    // Default: REG_SZ (null-terminated ANSI or UTF-16 string)
    if (lpType) {
        *lpType = REG_SZ;
    }
    if (isWide) {
        std::wstring wide = AnsiToWide(raw);
        DWORD needed = static_cast<DWORD>((wide.size() + 1) * sizeof(wchar_t));
        if (lpData) {
            if (*lpcbData < needed) {
                *lpcbData = needed;
                return ERROR_MORE_DATA;
            }
            std::memcpy(lpData, wide.c_str(), needed);
        }
        if (lpcbData) {
            *lpcbData = needed;
        }
        return ERROR_SUCCESS;
    }

    DWORD needed = static_cast<DWORD>(raw.size() + 1);
    if (lpData) {
        if (*lpcbData < needed) {
            *lpcbData = needed;
            return ERROR_MORE_DATA;
        }
        std::memcpy(lpData, raw.c_str(), needed);
    }
    if (lpcbData) {
        *lpcbData = needed;
    }
    return ERROR_SUCCESS;
}

// Shared INI write helper used by both RegSetValueExA and RegSetValueExW.
// Caller must hold t_inRegistryHook = true and must NOT hold g_keyMutex.
LSTATUS SetVirtualValue(const std::string& section, const std::string& valueName, bool isWide,
                        DWORD dwType, const BYTE* lpData, DWORD cbData) {
    const char* keyName = !valueName.empty() ? valueName.c_str() : "(Default)";
    std::string encoded;

    if (dwType == REG_DWORD) {
        DWORD value = 0;
        if (lpData && cbData >= sizeof(DWORD)) {
            std::memcpy(&value, lpData, sizeof(DWORD));
        }
        char buf[32];
        std::snprintf(buf, sizeof(buf), "dword:%08lx", static_cast<unsigned long>(value));
        encoded = buf;
    } else if (dwType == REG_BINARY) {
        encoded = (lpData && cbData > 0) ? EncodeHexBytes(lpData, cbData) : "hex:";
    } else {
        // REG_SZ / REG_EXPAND_SZ
        if (isWide) {
            if (lpData && cbData >= sizeof(wchar_t)) {
                size_t wcharCount = cbData / sizeof(wchar_t);
                std::wstring wide(wcharCount, L'\0');
                std::memcpy(wide.data(), lpData, wcharCount * sizeof(wchar_t));
                size_t nullPos = wide.find(L'\0');
                if (nullPos != std::wstring::npos) {
                    wide.resize(nullPos);
                }
                encoded = WideToAnsi(wide);
            }
        } else if (lpData && cbData > 0) {
            const char* str = reinterpret_cast<const char*>(lpData);
            size_t len = strnlen(str, cbData);
            encoded.assign(str, len);
        }
    }

    if (!WritePrivateProfileStringA(section.c_str(), keyName, encoded.c_str(), g_iniPath.c_str())) {
        return ERROR_WRITE_FAULT;
    }
    return ERROR_SUCCESS;
}

// ============================================================================
// Registry Detours (Slot 0 = KERNELBASE, Slot 1 = ADVAPI32 fallback if distinct)
// ============================================================================

template <int Slot>
LSTATUS WINAPI HookedRegOpenKeyExA(HKEY hKey, LPCSTR lpSubKey, DWORD ulOptions,
                                   REGSAM samDesired, PHKEY phkResult) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::openA(hKey, lpSubKey, ulOptions, samDesired, phkResult);
    }
    std::string section;
    if (ResolveVirtualSection(hKey, lpSubKey ? std::string_view(lpSubKey) : std::string_view{},
                              section)) {
        if (!phkResult) {
            return ERROR_INVALID_PARAMETER;
        }
        *phkResult = AllocateVirtualKey(section);
        return ERROR_SUCCESS;
    }
    return RegTrampolines<Slot>::openA(hKey, lpSubKey, ulOptions, samDesired, phkResult);
}

template <int Slot>
LSTATUS WINAPI HookedRegOpenKeyExW(HKEY hKey, LPCWSTR lpSubKey, DWORD ulOptions,
                                   REGSAM samDesired, PHKEY phkResult) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::openW(hKey, lpSubKey, ulOptions, samDesired, phkResult);
    }
    std::string subAnsi = WideToAnsi(lpSubKey);
    std::string section;
    if (ResolveVirtualSection(hKey, subAnsi, section)) {
        if (!phkResult) {
            return ERROR_INVALID_PARAMETER;
        }
        *phkResult = AllocateVirtualKey(section);
        return ERROR_SUCCESS;
    }
    return RegTrampolines<Slot>::openW(hKey, lpSubKey, ulOptions, samDesired, phkResult);
}

template <int Slot>
LSTATUS WINAPI HookedRegCreateKeyExA(HKEY hKey, LPCSTR lpSubKey, DWORD Reserved, LPSTR lpClass,
                                     DWORD dwOptions, REGSAM samDesired,
                                     const LPSECURITY_ATTRIBUTES lpSecurityAttributes,
                                     PHKEY phkResult, LPDWORD lpdwDisposition) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::createA(hKey, lpSubKey, Reserved, lpClass, dwOptions,
                                             samDesired, lpSecurityAttributes, phkResult,
                                             lpdwDisposition);
    }
    std::string section;
    if (ResolveVirtualSection(hKey, lpSubKey ? std::string_view(lpSubKey) : std::string_view{},
                              section)) {
        if (!phkResult) {
            return ERROR_INVALID_PARAMETER;
        }
        *phkResult = AllocateVirtualKey(section);
        if (lpdwDisposition) {
            *lpdwDisposition = REG_OPENED_EXISTING_KEY;
        }
        return ERROR_SUCCESS;
    }
    return RegTrampolines<Slot>::createA(hKey, lpSubKey, Reserved, lpClass, dwOptions, samDesired,
                                         lpSecurityAttributes, phkResult, lpdwDisposition);
}

template <int Slot>
LSTATUS WINAPI HookedRegCreateKeyExW(HKEY hKey, LPCWSTR lpSubKey, DWORD Reserved, LPWSTR lpClass,
                                     DWORD dwOptions, REGSAM samDesired,
                                     const LPSECURITY_ATTRIBUTES lpSecurityAttributes,
                                     PHKEY phkResult, LPDWORD lpdwDisposition) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::createW(hKey, lpSubKey, Reserved, lpClass, dwOptions,
                                             samDesired, lpSecurityAttributes, phkResult,
                                             lpdwDisposition);
    }
    std::string subAnsi = WideToAnsi(lpSubKey);
    std::string section;
    if (ResolveVirtualSection(hKey, subAnsi, section)) {
        if (!phkResult) {
            return ERROR_INVALID_PARAMETER;
        }
        *phkResult = AllocateVirtualKey(section);
        if (lpdwDisposition) {
            *lpdwDisposition = REG_OPENED_EXISTING_KEY;
        }
        return ERROR_SUCCESS;
    }
    return RegTrampolines<Slot>::createW(hKey, lpSubKey, Reserved, lpClass, dwOptions, samDesired,
                                         lpSecurityAttributes, phkResult, lpdwDisposition);
}

template <int Slot>
LSTATUS WINAPI HookedRegQueryValueExA(HKEY hKey, LPCSTR lpValueName, LPDWORD lpReserved,
                                      LPDWORD lpType, LPBYTE lpData, LPDWORD lpcbData) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::queryA(hKey, lpValueName, lpReserved, lpType, lpData,
                                            lpcbData);
    }
    std::string section;
    if (!LookupVirtualKey(hKey, section)) {
        return RegTrampolines<Slot>::queryA(hKey, lpValueName, lpReserved, lpType, lpData,
                                            lpcbData);
    }

    ScopedBoolGuard guard(t_inRegistryHook);
    std::string valueName = lpValueName ? std::string(lpValueName) : std::string();
    return QueryVirtualValue(section, valueName, false, lpType, lpData, lpcbData);
}

template <int Slot>
LSTATUS WINAPI HookedRegQueryValueExW(HKEY hKey, LPCWSTR lpValueName, LPDWORD lpReserved,
                                      LPDWORD lpType, LPBYTE lpData, LPDWORD lpcbData) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::queryW(hKey, lpValueName, lpReserved, lpType, lpData,
                                            lpcbData);
    }
    std::string section;
    if (!LookupVirtualKey(hKey, section)) {
        return RegTrampolines<Slot>::queryW(hKey, lpValueName, lpReserved, lpType, lpData,
                                            lpcbData);
    }

    ScopedBoolGuard guard(t_inRegistryHook);
    std::string valueName = WideToAnsi(lpValueName);
    return QueryVirtualValue(section, valueName, true, lpType, lpData, lpcbData);
}

template <int Slot>
LSTATUS WINAPI HookedRegSetValueExA(HKEY hKey, LPCSTR lpValueName, DWORD Reserved, DWORD dwType,
                                    const BYTE* lpData, DWORD cbData) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::setA(hKey, lpValueName, Reserved, dwType, lpData, cbData);
    }
    std::string section;
    if (!LookupVirtualKey(hKey, section)) {
        return RegTrampolines<Slot>::setA(hKey, lpValueName, Reserved, dwType, lpData, cbData);
    }

    ScopedBoolGuard guard(t_inRegistryHook);
    std::string valueName = lpValueName ? std::string(lpValueName) : std::string();
    return SetVirtualValue(section, valueName, false, dwType, lpData, cbData);
}

template <int Slot>
LSTATUS WINAPI HookedRegSetValueExW(HKEY hKey, LPCWSTR lpValueName, DWORD Reserved, DWORD dwType,
                                    const BYTE* lpData, DWORD cbData) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::setW(hKey, lpValueName, Reserved, dwType, lpData, cbData);
    }
    std::string section;
    if (!LookupVirtualKey(hKey, section)) {
        return RegTrampolines<Slot>::setW(hKey, lpValueName, Reserved, dwType, lpData, cbData);
    }

    ScopedBoolGuard guard(t_inRegistryHook);
    std::string valueName = WideToAnsi(lpValueName);
    return SetVirtualValue(section, valueName, true, dwType, lpData, cbData);
}

template <int Slot>
LSTATUS WINAPI HookedRegCloseKey(HKEY hKey) {
    if (t_inRegistryHook) {
        return RegTrampolines<Slot>::closeKey(hKey);
    }
    {
        std::lock_guard<std::mutex> lock(g_keyMutex);
        auto it = g_virtualKeys.find(hKey);
        if (it != g_virtualKeys.end()) {
            g_virtualKeys.erase(it);
            return ERROR_SUCCESS;
        }
    }
    return RegTrampolines<Slot>::closeKey(hKey);
}

// ============================================================================
// Shell Folder Detours (Slot 0 = SHELL32, Slot 1 = SHFOLDER fallback if distinct)
// ============================================================================

template <int Slot>
HRESULT WINAPI HookedSHGetFolderPathA(HWND hwnd, int csidl, HANDLE hToken, DWORD dwFlags,
                                      LPSTR pszPath) {
    if ((csidl & 0xFF) == CSIDL_PERSONAL) {
        if (!pszPath) {
            return E_INVALIDARG;
        }
        EnsureUserdataDirExists();
        lstrcpynA(pszPath, g_userdataDirA.c_str(), MAX_PATH);
        return S_OK;
    }
    return ShellTrampolines<Slot>::getFolderPathA(hwnd, csidl, hToken, dwFlags, pszPath);
}

template <int Slot>
HRESULT WINAPI HookedSHGetFolderPathW(HWND hwnd, int csidl, HANDLE hToken, DWORD dwFlags,
                                      LPWSTR pszPath) {
    if ((csidl & 0xFF) == CSIDL_PERSONAL) {
        if (!pszPath) {
            return E_INVALIDARG;
        }
        EnsureUserdataDirExists();
        lstrcpynW(pszPath, g_userdataDirW.c_str(), MAX_PATH);
        return S_OK;
    }
    return ShellTrampolines<Slot>::getFolderPathW(hwnd, csidl, hToken, dwFlags, pszPath);
}

template <int Slot>
BOOL WINAPI HookedSHGetSpecialFolderPathA(HWND hwnd, LPSTR pszPath, int csidl, BOOL fCreate) {
    if ((csidl & 0xFF) == CSIDL_PERSONAL) {
        if (!pszPath) {
            return FALSE;
        }
        EnsureUserdataDirExists();
        lstrcpynA(pszPath, g_userdataDirA.c_str(), MAX_PATH);
        return TRUE;
    }
    return ShellTrampolines<Slot>::getSpecialFolderPathA(hwnd, pszPath, csidl, fCreate);
}

template <int Slot>
BOOL WINAPI HookedSHGetSpecialFolderPathW(HWND hwnd, LPWSTR pszPath, int csidl, BOOL fCreate) {
    if ((csidl & 0xFF) == CSIDL_PERSONAL) {
        if (!pszPath) {
            return FALSE;
        }
        EnsureUserdataDirExists();
        lstrcpynW(pszPath, g_userdataDirW.c_str(), MAX_PATH);
        return TRUE;
    }
    return ShellTrampolines<Slot>::getSpecialFolderPathW(hwnd, pszPath, csidl, fCreate);
}

template <int Slot>
HRESULT WINAPI HookedSHGetKnownFolderPath(REFKNOWNFOLDERID rfid, DWORD dwFlags, HANDLE hToken,
                                          PWSTR* ppszPath) {
    if (IsEqualGUID(rfid, FOLDERID_Documents)) {
        if (!ppszPath) {
            return E_INVALIDARG;
        }
        EnsureUserdataDirExists();
        const size_t bytes = (g_userdataDirW.size() + 1) * sizeof(wchar_t);
        auto* out = static_cast<PWSTR>(CoTaskMemAlloc(bytes));
        if (!out) {
            *ppszPath = nullptr;
            return E_OUTOFMEMORY;
        }
        std::memcpy(out, g_userdataDirW.c_str(), bytes);
        *ppszPath = out;
        return S_OK;
    }
    return ShellTrampolines<Slot>::getKnownFolderPath(rfid, dwFlags, hToken, ppszPath);
}

// ============================================================================
// Halo CE Legacy Online Update Check Detours (FUN_0057a920 & FUN_004a7850)
// ============================================================================

// Short-circuits haloce.exe's defunct GameSpy/Bungie update check
// (http://hpcup.bungie.net/motd/vercheck.asp) triggered on Multiplayer -> Internet.
// Returning 2 ("no update available / up to date") causes FUN_004a7850 to set
// DAT_006b42bc = 1 and DAT_006b42bd = 1 without spawning the background HTTP
// thread (FUN_0057a8c0) or touching currentupdate.cfg.
int __cdecl HookedHaloCheckForUpdate() {
    return 2;
}

// Skips the stock ui.map "Checking for updates" dialog popup completely.
// FUN_0049d850 invokes FUN_004a7850(widget) before rendering the widget, then
// returns immediately if widget[0x10] (visible) == 0. Normally FUN_004a7850 sets
// a 750ms+500ms (first visit) or 300ms+300ms (subsequent) auto-close/fade timer.
// Letting the original callback run sets DAT_006b42bc = 1 and DAT_006b42bd = 1
// (via our FUN_0057a920 hook returning 2); we then hide the widget and expire
// its auto-close timer (ms_to_auto_close = 1, ms_to_fade_out = 0) so FUN_0049cc90
// immediately closes it via FUN_0049ab90 -> FUN_004a7840() == 1 -> FUN_0049f450
// (Internet server browser) without rendering a single frame of the popup.
void __cdecl HookedHaloUpdateCheckWidget(void* widget) {
    if (g_origHaloUpdateCheckWidget) {
        g_origHaloUpdateCheckWidget(widget);
    }
    if (!widget) {
        return;
    }

    auto* w = static_cast<uint8_t*>(widget);
    w[0x10] = 0; // Hide widget before FUN_0049d850 draws it or its children

    auto* msToAutoClose = reinterpret_cast<uint32_t*>(w + 0x1C);
    if (*msToAutoClose != 1) {
        *reinterpret_cast<uint32_t*>(w + 0x18) -= 1000; // Backdate creation_time
        *msToAutoClose = 1;                             // Nonzero auto-close + hide sentinel
        *reinterpret_cast<uint32_t*>(w + 0x20) = 0;     // Zero fade-out duration
    }
}

// Must be called with g_hookMutex held.
template <typename FnPtr>
bool InstallHaloVaHookLocked(uintptr_t targetVa, const uint8_t* expectedSig, size_t sigLen,
                             FnPtr detour, FnPtr* outOrig) {
    auto* target = reinterpret_cast<const uint8_t*>(targetVa);
    MEMORY_BASIC_INFORMATION mbi = {};
    if (VirtualQuery(target, &mbi, sizeof(mbi)) != sizeof(mbi)) {
        return false;
    }
    if (mbi.State != MEM_COMMIT) {
        return false;
    }
    constexpr DWORD kReadableMask =
        PAGE_READONLY | PAGE_READWRITE | PAGE_WRITECOPY |
        PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY;
    if ((mbi.Protect & kReadableMask) == 0 || (mbi.Protect & PAGE_GUARD) != 0) {
        return false;
    }
    uintptr_t regionEnd = reinterpret_cast<uintptr_t>(mbi.BaseAddress) + mbi.RegionSize;
    if (targetVa + sigLen > regionEnd) {
        return false;
    }

    if (std::memcmp(target, expectedSig, sigLen) != 0) {
        return false;
    }

    void* targetPtr = reinterpret_cast<void*>(targetVa);
    if (!g_hookedTargets.insert(targetPtr).second) {
        return false;
    }

    if (MH_CreateHook(targetPtr, reinterpret_cast<void*>(detour),
                      reinterpret_cast<void**>(outOrig)) != MH_OK) {
        g_hookedTargets.erase(targetPtr);
        return false;
    }
    if (MH_EnableHook(targetPtr) != MH_OK) {
        MH_RemoveHook(targetPtr);
        g_hookedTargets.erase(targetPtr);
        *outOrig = nullptr;
        return false;
    }
    return true;
}

void ReleaseSingleInstanceMutex() {
  auto* mutexSlot = reinterpret_cast<HANDLE*>(kHaloSingleInstanceMutexVa);
  HANDLE hMutex = *mutexSlot;
  if (hMutex != nullptr && hMutex != INVALID_HANDLE_VALUE) {
    ReleaseMutex(hMutex);
    CloseHandle(hMutex);
    *mutexSlot = nullptr;
  }
}

bool EqualsInsensitiveW(std::wstring_view a, std::wstring_view b) {
    if (a.size() != b.size()) {
        return false;
    }
    for (size_t i = 0; i < a.size(); ++i) {
        wchar_t ca = a[i];
        wchar_t cb = b[i];
        if (ca >= L'A' && ca <= L'Z') ca = static_cast<wchar_t>(ca + (L'a' - L'A'));
        if (cb >= L'A' && cb <= L'Z') cb = static_cast<wchar_t>(cb + (L'a' - L'A'));
        if (ca != cb) {
            return false;
        }
    }
    return true;
}

// Lightweight case-insensitive token check on GetCommandLineW() without importing shell32.dll.
bool HasCommandLineFlag(std::wstring_view flag) {
    LPCWSTR cmdLine = GetCommandLineW();
    if (!cmdLine) {
        return false;
    }

    const wchar_t* p = cmdLine;
    while (*p != L'\0') {
        while (*p == L' ' || *p == L'\t' || *p == L'\r' || *p == L'\n') {
            ++p;
        }
        if (*p == L'\0') {
            break;
        }

        std::wstring token;
        bool inQuotes = false;
        while (*p != L'\0') {
            if (*p == L'"') {
                inQuotes = !inQuotes;
                ++p;
                continue;
            }
            if (!inQuotes && (*p == L' ' || *p == L'\t' || *p == L'\r' || *p == L'\n')) {
                break;
            }
            token.push_back(*p);
            ++p;
        }

        if (EqualsInsensitiveW(token, flag)) {
            return true;
        }
    }
    return false;
}

bool VerifyReadableSignature(uintptr_t targetVa, const uint8_t* expectedSig, size_t sigLen) {
    auto* target = reinterpret_cast<const uint8_t*>(targetVa);
    MEMORY_BASIC_INFORMATION mbi = {};
    if (VirtualQuery(target, &mbi, sizeof(mbi)) != sizeof(mbi)) {
        return false;
    }
    if (mbi.State != MEM_COMMIT) {
        return false;
    }
    constexpr DWORD kReadableMask =
        PAGE_READONLY | PAGE_READWRITE | PAGE_WRITECOPY |
        PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY;
    if ((mbi.Protect & kReadableMask) == 0 || (mbi.Protect & PAGE_GUARD) != 0) {
        return false;
    }
    uintptr_t regionEnd = reinterpret_cast<uintptr_t>(mbi.BaseAddress) + mbi.RegionSize;
    if (targetVa + sigLen > regionEnd) {
        return false;
    }

    return std::memcmp(target, expectedSig, sigLen) == 0;
}

struct HaloBytePatch {
    uintptr_t checkVa;
    const uint8_t* expectedSig;
    size_t sigLen;
    size_t patchOffset;
    const uint8_t* patchBytes;
    size_t patchLen;
};

// Must be called with g_hookMutex held.
void InstallHaloBackgroundRenderPatchLocked() {
    if (!HasCommandLineFlag(L"-bgrender")) {
        return;
    }

    HMODULE exeMod = GetModuleHandleW(nullptr);
    if (reinterpret_cast<uintptr_t>(exeMod) != kHaloImageBase) {
        return;
    }

    constexpr HaloBytePatch kPatches[] = {
        {kHaloBgRenderMenuSkipVa, kHaloBgRenderMenuSkipSig, sizeof(kHaloBgRenderMenuSkipSig), 6,
         kHaloBgRenderMenuSkipPatch, sizeof(kHaloBgRenderMenuSkipPatch)},
        {kHaloBgRenderGameSkipVa, kHaloBgRenderGameSkipSig, sizeof(kHaloBgRenderGameSkipSig), 15,
         kHaloBgRenderGameSkipPatch, sizeof(kHaloBgRenderGameSkipPatch)},
        {kHaloBgRenderUiSkipVa, kHaloBgRenderUiSkipSig, sizeof(kHaloBgRenderUiSkipSig), 6,
         kHaloBgRenderUiSkipPatch, sizeof(kHaloBgRenderUiSkipPatch)},
        {kHaloBgRenderSleepVa, kHaloBgRenderSleepSig, sizeof(kHaloBgRenderSleepSig), 6,
         kHaloBgRenderSleepPatch, sizeof(kHaloBgRenderSleepPatch)},
    };

    // Verify all 4 target signatures before modifying any bytes.
    for (const auto& patch : kPatches) {
        if (!VerifyReadableSignature(patch.checkVa, patch.expectedSig, patch.sigLen)) {
            return;
        }
    }

    for (const auto& patch : kPatches) {
        auto* dst = reinterpret_cast<uint8_t*>(patch.checkVa + patch.patchOffset);
        DWORD oldProtect = 0;
        if (VirtualProtect(dst, patch.patchLen, PAGE_EXECUTE_READWRITE, &oldProtect)) {
            std::memcpy(dst, patch.patchBytes, patch.patchLen);
            FlushInstructionCache(GetCurrentProcess(), dst, patch.patchLen);
            DWORD ignored = 0;
            VirtualProtect(dst, patch.patchLen, oldProtect, &ignored);
        }
    }
}

// Must be called with g_hookMutex held.
void InstallHaloUpdateCheckSkipHookLocked() {
    HMODULE exeMod = GetModuleHandleW(nullptr);
    if (reinterpret_cast<uintptr_t>(exeMod) != kHaloImageBase) {
        return;
    }

    if (!InstallHaloVaHookLocked(kHaloCheckForUpdateVa, kHaloCheckForUpdateSig,
                                 sizeof(kHaloCheckForUpdateSig), &HookedHaloCheckForUpdate,
                                 &g_origHaloCheckForUpdate)) {
        return;
    }

    InstallHaloVaHookLocked(kHaloUpdateCheckWidgetVa, kHaloUpdateCheckWidgetSig,
                            sizeof(kHaloUpdateCheckWidgetSig), &HookedHaloUpdateCheckWidget,
                            &g_origHaloUpdateCheckWidget);
    ReleaseSingleInstanceMutex();
}

// ============================================================================
// Hook Installation & Deduplication Helpers
// ============================================================================

// Must be called with g_hookMutex held.
template <typename FnPtr>
bool HookExportLocked(HMODULE module, const char* exportName, FnPtr detour, FnPtr* outOrig) {
    if (!module) {
        return false;
    }
    void* target = reinterpret_cast<void*>(GetProcAddress(module, exportName));
    if (!target) {
        return false;
    }
    if (!g_hookedTargets.insert(target).second) {
        return false; // Already hooked (e.g., forwarded export resolved to same address)
    }

    if (MH_CreateHook(target, reinterpret_cast<void*>(detour),
                      reinterpret_cast<void**>(outOrig)) != MH_OK) {
        g_hookedTargets.erase(target);
        return false;
    }
    if (MH_EnableHook(target) != MH_OK) {
        MH_RemoveHook(target);
        g_hookedTargets.erase(target);
        *outOrig = nullptr;
        return false;
    }
    return true;
}

template <int Slot>
void InstallRegistryHooksForModuleLocked(HMODULE mod) {
    if (!mod) {
        return;
    }
    HookExportLocked(mod, "RegOpenKeyExA", &HookedRegOpenKeyExA<Slot>, &RegTrampolines<Slot>::openA);
    HookExportLocked(mod, "RegOpenKeyExW", &HookedRegOpenKeyExW<Slot>, &RegTrampolines<Slot>::openW);
    HookExportLocked(mod, "RegCreateKeyExA", &HookedRegCreateKeyExA<Slot>,
                     &RegTrampolines<Slot>::createA);
    HookExportLocked(mod, "RegCreateKeyExW", &HookedRegCreateKeyExW<Slot>,
                     &RegTrampolines<Slot>::createW);
    HookExportLocked(mod, "RegQueryValueExA", &HookedRegQueryValueExA<Slot>,
                     &RegTrampolines<Slot>::queryA);
    HookExportLocked(mod, "RegQueryValueExW", &HookedRegQueryValueExW<Slot>,
                     &RegTrampolines<Slot>::queryW);
    HookExportLocked(mod, "RegSetValueExA", &HookedRegSetValueExA<Slot>, &RegTrampolines<Slot>::setA);
    HookExportLocked(mod, "RegSetValueExW", &HookedRegSetValueExW<Slot>, &RegTrampolines<Slot>::setW);
    HookExportLocked(mod, "RegCloseKey", &HookedRegCloseKey<Slot>, &RegTrampolines<Slot>::closeKey);
}

template <int Slot>
void InstallShellHooksForModuleLocked(HMODULE mod) {
    if (!mod) {
        return;
    }
    HookExportLocked(mod, "SHGetFolderPathA", &HookedSHGetFolderPathA<Slot>,
                     &ShellTrampolines<Slot>::getFolderPathA);
    HookExportLocked(mod, "SHGetFolderPathW", &HookedSHGetFolderPathW<Slot>,
                     &ShellTrampolines<Slot>::getFolderPathW);
    HookExportLocked(mod, "SHGetSpecialFolderPathA", &HookedSHGetSpecialFolderPathA<Slot>,
                     &ShellTrampolines<Slot>::getSpecialFolderPathA);
    HookExportLocked(mod, "SHGetSpecialFolderPathW", &HookedSHGetSpecialFolderPathW<Slot>,
                     &ShellTrampolines<Slot>::getSpecialFolderPathW);
    HookExportLocked(mod, "SHGetKnownFolderPath", &HookedSHGetKnownFolderPath<Slot>,
                     &ShellTrampolines<Slot>::getKnownFolderPath);
}

// Installs Shell hooks for any currently loaded SHELL32 / SHFOLDER modules.
// Returns true once SHELL32.dll is mapped and hooked.
bool TryInstallShellHooksLocked() {
    HMODULE shell32 = GetModuleHandleW(L"SHELL32.dll");
    HMODULE shfolder = GetModuleHandleW(L"SHFOLDER.dll");

    if (shell32) {
        InstallShellHooksForModuleLocked<0>(shell32);
    }
    if (shfolder) {
        InstallShellHooksForModuleLocked<1>(shfolder);
    }

    if (shell32) {
        g_shellHooksInstalled.store(true, std::memory_order_release);
        return true;
    }
    return false;
}

HMODULE WINAPI HookedLoadLibraryExW(LPCWSTR lpLibFileName, HANDLE hFile, DWORD dwFlags) {
    HMODULE result = g_origLoadLibraryExW(lpLibFileName, hFile, dwFlags);
    if (result && !t_inLoadLibraryHook && !g_shellHooksInstalled.load(std::memory_order_acquire)) {
        if (GetModuleHandleW(L"SHELL32.dll") || GetModuleHandleW(L"SHFOLDER.dll")) {
            ScopedBoolGuard guard(t_inLoadLibraryHook);
            std::lock_guard<std::mutex> lock(g_hookMutex);
            if (!g_shellHooksInstalled.load(std::memory_order_relaxed)) {
                TryInstallShellHooksLocked();
            }
        }
    }
    return result;
}

void InitPaths() {
    char exePathA[MAX_PATH] = {};
    DWORD lenA = GetModuleFileNameA(nullptr, exePathA, MAX_PATH);
    if (lenA == 0 || lenA >= MAX_PATH) {
        g_exeDir = ".";
    } else {
        std::string full(exePathA, lenA);
        size_t slash = full.find_last_of("\\/");
        g_exeDir = (slash != std::string::npos) ? full.substr(0, slash) : ".";
    }
    g_iniPath = g_exeDir + "\\halo_portable.ini";
    g_userdataDirA = g_exeDir + "\\userdata";

    wchar_t exePathW[MAX_PATH] = {};
    DWORD lenW = GetModuleFileNameW(nullptr, exePathW, MAX_PATH);
    if (lenW == 0 || lenW >= MAX_PATH) {
        g_userdataDirW = L".\\userdata";
    } else {
        std::wstring fullW(exePathW, lenW);
        size_t slash = fullW.find_last_of(L"\\/");
        std::wstring dirW = (slash != std::wstring::npos) ? fullW.substr(0, slash) : L".";
        g_userdataDirW = dirW + L"\\userdata";
    }
}

} // namespace

void InstallHooks() {
    InitPaths();
    EnsureDefaultIniExists();
    EnsureProductKeyInIni();

    std::lock_guard<std::mutex> lock(g_hookMutex);
    if (g_minHookInitialized) {
        return;
    }

    if (MH_Initialize() != MH_OK) {
        return;
    }
    g_minHookInitialized = true;

    // 1. Hook registry APIs process-wide (KERNELBASE first, then ADVAPI32 if distinct).
    HMODULE kernelBase = GetModuleHandleW(L"KERNELBASE.dll");
    HMODULE advapi32 = GetModuleHandleW(L"ADVAPI32.dll");
    InstallRegistryHooksForModuleLocked<0>(kernelBase);
    InstallRegistryHooksForModuleLocked<1>(advapi32);

    // 2. Hook Shell folder APIs if already loaded; otherwise install a loader-lock-safe
    //    delayed hook on KERNELBASE!LoadLibraryExW to catch SHELL32/SHFOLDER on load.
    if (!TryInstallShellHooksLocked()) {
        HMODULE loaderMod = kernelBase ? kernelBase : GetModuleHandleW(L"KERNEL32.dll");
        HookExportLocked(loaderMod, "LoadLibraryExW", &HookedLoadLibraryExW, &g_origLoadLibraryExW);
    }

    // 3. Skip Halo CE 1.0.10's defunct online auto-update check on Multiplayer -> Internet.
    InstallHaloUpdateCheckSkipHookLocked();

    // 4. Optional -bgrender: keep rendering while unfocused (leaves DirectInput unacquire intact).
    InstallHaloBackgroundRenderPatchLocked();
}

void ShutdownHooks(bool processTerminating) {
    if (processTerminating) {
        // Process is exiting: other threads may already be terminated by the OS.
        // Skip MH_Uninitialize() to avoid loader-lock / thread-suspension hangs or crashes.
        return;
    }

    {
        std::lock_guard<std::mutex> lock(g_hookMutex);
        if (g_minHookInitialized) {
            MH_DisableHook(MH_ALL_HOOKS);
            MH_Uninitialize();
            g_minHookInitialized = false;
        }
        g_hookedTargets.clear();
        g_shellHooksInstalled.store(false, std::memory_order_release);
    }

    {
        std::lock_guard<std::mutex> lock(g_keyMutex);
        g_virtualKeys.clear();
    }
}

} // namespace portable
