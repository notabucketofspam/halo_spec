#include "portable_hooks.h"

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace portable {
namespace {

constexpr const char* kMissingSentinel = "__HALO_PORTABLE_MISSING_VALUE__";

// Verified haloce.exe 1.0.10 VAs (image base 0x00400000)
constexpr uintptr_t kProfilePathCallSiteVA = 0x00544306; // CALL 0x00449d00
constexpr uintptr_t kProfilePathBufferVA = 0x00647830;   // char[260]
constexpr uint8_t kExpectedCallBytes[5] = {0xE8, 0xF5, 0x59, 0xF0, 0xFF};

using RegOpenKeyExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, DWORD, REGSAM, PHKEY);
using RegCreateKeyExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, DWORD, LPSTR, DWORD, REGSAM,
                                           const LPSECURITY_ATTRIBUTES, PHKEY, LPDWORD);
using RegQueryValueExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, LPDWORD, LPDWORD, LPBYTE, LPDWORD);
using RegSetValueExA_t = LSTATUS(WINAPI*)(HKEY, LPCSTR, DWORD, DWORD, const BYTE*, DWORD);
using RegCloseKey_t = LSTATUS(WINAPI*)(HKEY);

RegOpenKeyExA_t g_origRegOpenKeyExA = nullptr;
RegCreateKeyExA_t g_origRegCreateKeyExA = nullptr;
RegQueryValueExA_t g_origRegQueryValueExA = nullptr;
RegSetValueExA_t g_origRegSetValueExA = nullptr;
RegCloseKey_t g_origRegCloseKey = nullptr;

std::string g_exeDir;
std::string g_iniPath;

std::mutex g_keyMutex;
std::unordered_map<HKEY, std::string> g_virtualKeys;
uintptr_t g_nextVirtualHandle = 0x7A100001; // Odd values never collide with real kernel HKEYs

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

bool ResolveVirtualSection(HKEY hKey, LPCSTR lpSubKey, std::string& outSection) {
    std::string sub = lpSubKey ? TrimSlashes(lpSubKey) : std::string();

    {
        std::lock_guard<std::mutex> lock(g_keyMutex);
        auto it = g_virtualKeys.find(hKey);
        if (it != g_virtualKeys.end()) {
            outSection = sub.empty() ? it->second : (it->second + "\\" + sub);
            return true;
        }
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

LSTATUS WINAPI HookedRegOpenKeyExA(HKEY hKey, LPCSTR lpSubKey, DWORD ulOptions,
                                   REGSAM samDesired, PHKEY phkResult) {
    std::string section;
    if (ResolveVirtualSection(hKey, lpSubKey, section)) {
        if (!phkResult) {
            return ERROR_INVALID_PARAMETER;
        }
        *phkResult = AllocateVirtualKey(section);
        return ERROR_SUCCESS;
    }
    return g_origRegOpenKeyExA(hKey, lpSubKey, ulOptions, samDesired, phkResult);
}

LSTATUS WINAPI HookedRegCreateKeyExA(HKEY hKey, LPCSTR lpSubKey, DWORD Reserved, LPSTR lpClass,
                                     DWORD dwOptions, REGSAM samDesired,
                                     const LPSECURITY_ATTRIBUTES lpSecurityAttributes,
                                     PHKEY phkResult, LPDWORD lpdwDisposition) {
    std::string section;
    if (ResolveVirtualSection(hKey, lpSubKey, section)) {
        if (!phkResult) {
            return ERROR_INVALID_PARAMETER;
        }
        *phkResult = AllocateVirtualKey(section);
        if (lpdwDisposition) {
            *lpdwDisposition = REG_OPENED_EXISTING_KEY;
        }
        return ERROR_SUCCESS;
    }
    return g_origRegCreateKeyExA(hKey, lpSubKey, Reserved, lpClass, dwOptions, samDesired,
                                 lpSecurityAttributes, phkResult, lpdwDisposition);
}

LSTATUS WINAPI HookedRegQueryValueExA(HKEY hKey, LPCSTR lpValueName, LPDWORD lpReserved,
                                      LPDWORD lpType, LPBYTE lpData, LPDWORD lpcbData) {
    std::string section;
    if (!LookupVirtualKey(hKey, section)) {
        return g_origRegQueryValueExA(hKey, lpValueName, lpReserved, lpType, lpData, lpcbData);
    }

    const char* keyName = (lpValueName && lpValueName[0] != '\0') ? lpValueName : "(Default)";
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
            if (!lpcbData || *lpcbData < sizeof(DWORD)) {
                if (lpcbData) *lpcbData = sizeof(DWORD);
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
            if (!lpcbData || *lpcbData < needed) {
                if (lpcbData) *lpcbData = needed;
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

    // Default: REG_SZ (null-terminated ASCII string)
    if (lpType) {
        *lpType = REG_SZ;
    }
    DWORD needed = static_cast<DWORD>(raw.size() + 1);
    if (lpData) {
        if (!lpcbData || *lpcbData < needed) {
            if (lpcbData) *lpcbData = needed;
            return ERROR_MORE_DATA;
        }
        std::memcpy(lpData, raw.c_str(), needed);
    }
    if (lpcbData) {
        *lpcbData = needed;
    }
    return ERROR_SUCCESS;
}

LSTATUS WINAPI HookedRegSetValueExA(HKEY hKey, LPCSTR lpValueName, DWORD Reserved, DWORD dwType,
                                    const BYTE* lpData, DWORD cbData) {
    std::string section;
    if (!LookupVirtualKey(hKey, section)) {
        return g_origRegSetValueExA(hKey, lpValueName, Reserved, dwType, lpData, cbData);
    }

    const char* keyName = (lpValueName && lpValueName[0] != '\0') ? lpValueName : "(Default)";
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
        if (lpData && cbData > 0) {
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

LSTATUS WINAPI HookedRegCloseKey(HKEY hKey) {
    {
        std::lock_guard<std::mutex> lock(g_keyMutex);
        auto it = g_virtualKeys.find(hKey);
        if (it != g_virtualKeys.end()) {
            g_virtualKeys.erase(it);
            return ERROR_SUCCESS;
        }
    }
    return g_origRegCloseKey(hKey);
}

bool PatchIatEntry(HMODULE module, const char* targetDll, const char* targetFunc,
                   void* hookFunc, void** outOriginal) {
    auto* base = reinterpret_cast<uint8_t*>(module);
    auto* dos = reinterpret_cast<IMAGE_DOS_HEADER*>(base);
    if (dos->e_magic != IMAGE_DOS_SIGNATURE) {
        return false;
    }
    auto* nt = reinterpret_cast<IMAGE_NT_HEADERS*>(base + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE) {
        return false;
    }

    auto& importDir = nt->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_IMPORT];
    if (importDir.VirtualAddress == 0 || importDir.Size == 0) {
        return false;
    }

    auto* desc = reinterpret_cast<IMAGE_IMPORT_DESCRIPTOR*>(base + importDir.VirtualAddress);
    for (; desc->Name != 0; ++desc) {
        const char* dllName = reinterpret_cast<const char*>(base + desc->Name);
        if (_stricmp(dllName, targetDll) != 0) {
            continue;
        }

        auto* origThunk = reinterpret_cast<IMAGE_THUNK_DATA*>(
            base + (desc->OriginalFirstThunk ? desc->OriginalFirstThunk : desc->FirstThunk));
        auto* iatThunk = reinterpret_cast<IMAGE_THUNK_DATA*>(base + desc->FirstThunk);

        for (; origThunk->u1.AddressOfData != 0; ++origThunk, ++iatThunk) {
            if (IMAGE_SNAP_BY_ORDINAL(origThunk->u1.Ordinal)) {
                continue;
            }
            auto* importByName =
                reinterpret_cast<IMAGE_IMPORT_BY_NAME*>(base + origThunk->u1.AddressOfData);
            if (std::strcmp(reinterpret_cast<const char*>(importByName->Name), targetFunc) != 0) {
                continue;
            }

            DWORD oldProtect = 0;
            if (!VirtualProtect(&iatThunk->u1.Function, sizeof(uintptr_t), PAGE_READWRITE,
                                &oldProtect)) {
                return false;
            }
            if (outOriginal && !*outOriginal) {
                *outOriginal = reinterpret_cast<void*>(iatThunk->u1.Function);
            }
            iatThunk->u1.Function = reinterpret_cast<uintptr_t>(hookFunc);
            DWORD dummy = 0;
            VirtualProtect(&iatThunk->u1.Function, sizeof(uintptr_t), oldProtect, &dummy);
            return true;
        }
    }
    return false;
}

bool TryGetCliPathArg(std::string& outPath) {
    const char* cmdLine = GetCommandLineA();
    if (!cmdLine) {
        return false;
    }

    std::vector<std::string> args;
    const char* p = cmdLine;
    while (*p) {
        while (*p == ' ' || *p == '\t') {
            ++p;
        }
        if (!*p) {
            break;
        }
        std::string token;
        bool inQuotes = false;
        while (*p) {
            if (*p == '"') {
                inQuotes = !inQuotes;
                ++p;
            } else if (!inQuotes && (*p == ' ' || *p == '\t')) {
                break;
            } else {
                token.push_back(*p++);
            }
        }
        args.push_back(std::move(token));
    }

    for (size_t i = 1; i + 1 < args.size(); ++i) {
        if (_stricmp(args[i].c_str(), "-path") == 0 && !args[i + 1].empty()) {
            outPath = args[i + 1];
            return true;
        }
    }
    return false;
}

void __cdecl ResolvePortableProfilePath() {
    auto* haloProfileBuf = reinterpret_cast<char*>(kProfilePathBufferVA);
    std::string targetPath;
    if (!TryGetCliPathArg(targetPath)) {
        targetPath = g_exeDir + "\\userdata";
        CreateDirectoryA(targetPath.c_str(), nullptr);
    }

    std::memset(haloProfileBuf, 0, MAX_PATH);
    lstrcpynA(haloProfileBuf, targetPath.c_str(), MAX_PATH);
}

void InstallProfilePathHook() {
    auto* callSite = reinterpret_cast<uint8_t*>(kProfilePathCallSiteVA);
    if (std::memcmp(callSite, kExpectedCallBytes, sizeof(kExpectedCallBytes)) != 0) {
        return;
    }

    DWORD oldProtect = 0;
    if (!VirtualProtect(callSite, 5, PAGE_EXECUTE_READWRITE, &oldProtect)) {
        return;
    }

    intptr_t relOffset = reinterpret_cast<intptr_t>(&ResolvePortableProfilePath) -
                         static_cast<intptr_t>(kProfilePathCallSiteVA + 5);
    callSite[0] = 0xE8; // CALL rel32
    std::memcpy(callSite + 1, &relOffset, 4);

    DWORD dummy = 0;
    VirtualProtect(callSite, 5, oldProtect, &dummy);
    FlushInstructionCache(GetCurrentProcess(), callSite, 5);
}

void InitPaths() {
    char exePath[MAX_PATH] = {};
    DWORD len = GetModuleFileNameA(nullptr, exePath, MAX_PATH);
    if (len == 0 || len >= MAX_PATH) {
        g_exeDir = ".";
    } else {
        std::string full(exePath, len);
        size_t slash = full.find_last_of("\\/");
        g_exeDir = (slash != std::string::npos) ? full.substr(0, slash) : ".";
    }
    g_iniPath = g_exeDir + "\\halo_portable.ini";
}

} // namespace

void InstallHooks() {
    InitPaths();
    EnsureDefaultIniExists();

    HMODULE mainMod = GetModuleHandleA(nullptr);
    if (!mainMod) {
        return;
    }

    PatchIatEntry(mainMod, "ADVAPI32.dll", "RegOpenKeyExA",
                  reinterpret_cast<void*>(&HookedRegOpenKeyExA),
                  reinterpret_cast<void**>(&g_origRegOpenKeyExA));
    PatchIatEntry(mainMod, "ADVAPI32.dll", "RegCreateKeyExA",
                  reinterpret_cast<void*>(&HookedRegCreateKeyExA),
                  reinterpret_cast<void**>(&g_origRegCreateKeyExA));
    PatchIatEntry(mainMod, "ADVAPI32.dll", "RegQueryValueExA",
                  reinterpret_cast<void*>(&HookedRegQueryValueExA),
                  reinterpret_cast<void**>(&g_origRegQueryValueExA));
    PatchIatEntry(mainMod, "ADVAPI32.dll", "RegSetValueExA",
                  reinterpret_cast<void*>(&HookedRegSetValueExA),
                  reinterpret_cast<void**>(&g_origRegSetValueExA));
    PatchIatEntry(mainMod, "ADVAPI32.dll", "RegCloseKey",
                  reinterpret_cast<void*>(&HookedRegCloseKey),
                  reinterpret_cast<void**>(&g_origRegCloseKey));

    InstallProfilePathHook();
}

void ShutdownHooks() {
    std::lock_guard<std::mutex> lock(g_keyMutex);
    g_virtualKeys.clear();
}

} // namespace portable
