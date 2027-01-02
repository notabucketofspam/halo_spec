#pragma once

#include <array>
#include <cstdint>
#include <string>

namespace bink {

struct GeneratedKey {
    std::string cdKey;                          // "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
    std::string pid;                            // "75043-035-XXXXXXX-00000"
    std::array<uint8_t, 15> rawKey{};           // 114-bit little-endian key
    std::array<uint8_t, 164> digitalProductId{}; // 0xA4-byte DIGITALPRODUCTID struct
};

// Generates a unique BINK2002 Channel-35 Halo CE key and packs DigitalProductID.
GeneratedKey GenerateHaloKey(uint16_t channel = 35, uint8_t upgrade = 0);

} // namespace bink
