#include <windows.h>
#include <unknwn.h>

#include <mutex>

#include "portable_hooks.h"

namespace {

using DirectInput8Create_t = HRESULT(WINAPI*)(HINSTANCE, DWORD, REFIID, LPVOID*, LPUNKNOWN);

std::once_flag g_dinputInitFlag;
HMODULE g_realDInput8 = nullptr;
DirectInput8Create_t g_realDirectInput8Create = nullptr;

void LoadRealDInput8() {
    char sysDir[MAX_PATH] = {};
    UINT len = GetSystemDirectoryA(sysDir, MAX_PATH);
    if (len == 0 || len >= MAX_PATH - 13) {
        return;
    }

    char dllPath[MAX_PATH] = {};
    lstrcpynA(dllPath, sysDir, MAX_PATH);
    if (dllPath[len - 1] != '\\') {
        lstrcatA(dllPath, "\\");
    }
    lstrcatA(dllPath, "dinput8.dll");

    g_realDInput8 = LoadLibraryA(dllPath);
    if (g_realDInput8) {
        g_realDirectInput8Create = reinterpret_cast<DirectInput8Create_t>(
            GetProcAddress(g_realDInput8, "DirectInput8Create"));
    }
}

} // namespace

extern "C" HRESULT WINAPI DirectInput8Create(HINSTANCE hinst, DWORD dwVersion, REFIID riidltf,
                                             LPVOID* ppvOut, LPUNKNOWN punkOuter) {
    std::call_once(g_dinputInitFlag, LoadRealDInput8);
    if (!g_realDirectInput8Create) {
        if (ppvOut) {
            *ppvOut = nullptr;
        }
        return E_FAIL;
    }
    return g_realDirectInput8Create(hinst, dwVersion, riidltf, ppvOut, punkOuter);
}

BOOL APIENTRY DllMain(HMODULE hModule, DWORD ul_reason_for_call, LPVOID lpReserved) {
    switch (ul_reason_for_call) {
    case DLL_PROCESS_ATTACH:
        DisableThreadLibraryCalls(hModule);
        portable::InstallHooks();
        break;
    case DLL_PROCESS_DETACH:
        portable::ShutdownHooks(lpReserved != nullptr);
        break;
    default:
        break;
    }
    return TRUE;
}
