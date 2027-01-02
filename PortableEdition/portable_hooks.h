#pragma once

#include <windows.h>

namespace portable {

void InstallHooks();
void ShutdownHooks(bool processTerminating);

} // namespace portable
