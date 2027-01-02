#include "bink_keygen.h"

#include <cstdio>
#include <cstring>
#include <random>

namespace bink {
namespace {

constexpr const char* kAlphabet = "BCDFGHJKMPQRTVWXY2346789";

constexpr const char* kPHex =
    "df1b4644f563c002588afe318f34fd09ac8a818c357e2cc4750f64db9fb7fbef"
    "6d842c22579139f761235b4708bd8a316a466592381d84f010b28cf39f68b969";
constexpr const char* kGxHex =
    "4356d7355bd9b393bd36f0b9cddb23efa5d7eb732c689e544e61097b251c72a0"
    "9472497b891705611a7e75bdafa72628267150e9b1da5d5a055cc4752a1cc733";
constexpr const char* kGyHex =
    "8040e062c3abf489a3054661d23bfcc29aabc349b2853290235554553d3ec11f"
    "1e5438309527f4842aecc46c034a83a9a6fb1dcae968200f54400a492840b2a2";

constexpr uint64_t kN = 0x42b64debcb0c2395ULL;
constexpr uint64_t kD = 0x3811d9ce0a3066e1ULL;

// --- Minimal RFC 3174 SHA-1 ---
std::array<uint8_t, 20> Sha1(const uint8_t* data, size_t len) {
    uint32_t h0 = 0x67452301u;
    uint32_t h1 = 0xEFCDAB89u;
    uint32_t h2 = 0x98BADCFEu;
    uint32_t h3 = 0x10325476u;
    uint32_t h4 = 0xC3D2E1F0u;

    auto rol = [](uint32_t v, unsigned bits) -> uint32_t {
        return (v << bits) | (v >> (32u - bits));
    };

    size_t paddedLen = ((len + 9u + 63u) / 64u) * 64u;
    uint8_t buf[256] = {}; // Max input here is 131 bytes -> padded <= 192 bytes
    std::memcpy(buf, data, len);
    buf[len] = 0x80u;
    uint64_t bitLen = static_cast<uint64_t>(len) * 8ULL;
    for (int i = 0; i < 8; ++i) {
        buf[paddedLen - 1 - i] = static_cast<uint8_t>((bitLen >> (i * 8)) & 0xFFu);
    }

    for (size_t offset = 0; offset < paddedLen; offset += 64) {
        uint32_t w[80];
        for (int i = 0; i < 16; ++i) {
            w[i] = (static_cast<uint32_t>(buf[offset + i * 4 + 0]) << 24) |
                   (static_cast<uint32_t>(buf[offset + i * 4 + 1]) << 16) |
                   (static_cast<uint32_t>(buf[offset + i * 4 + 2]) << 8) |
                   (static_cast<uint32_t>(buf[offset + i * 4 + 3]));
        }
        for (int i = 16; i < 80; ++i) {
            w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        }

        uint32_t a = h0, b = h1, c = h2, d = h3, e = h4;
        for (int i = 0; i < 80; ++i) {
            uint32_t f = 0, k = 0;
            if (i < 20) {
                f = (b & c) | ((~b) & d);
                k = 0x5A827999u;
            } else if (i < 40) {
                f = b ^ c ^ d;
                k = 0x6ED9EBA1u;
            } else if (i < 60) {
                f = (b & c) | (b & d) | (c & d);
                k = 0x8F1BBCDCu;
            } else {
                f = b ^ c ^ d;
                k = 0xCA62C1D6u;
            }
            uint32_t temp = rol(a, 5) + f + e + k + w[i];
            e = d;
            d = c;
            c = rol(b, 30);
            b = a;
            a = temp;
        }
        h0 += a; h1 += b; h2 += c; h3 += d; h4 += e;
    }

    std::array<uint8_t, 20> out{};
    const uint32_t hs[5] = {h0, h1, h2, h3, h4};
    for (int i = 0; i < 5; ++i) {
        out[i * 4 + 0] = static_cast<uint8_t>((hs[i] >> 24) & 0xFFu);
        out[i * 4 + 1] = static_cast<uint8_t>((hs[i] >> 16) & 0xFFu);
        out[i * 4 + 2] = static_cast<uint8_t>((hs[i] >> 8) & 0xFFu);
        out[i * 4 + 3] = static_cast<uint8_t>(hs[i] & 0xFFu);
    }
    return out;
}

uint32_t ReadLe32(const uint8_t* p) {
    return static_cast<uint32_t>(p[0]) |
           (static_cast<uint32_t>(p[1]) << 8) |
           (static_cast<uint32_t>(p[2]) << 16) |
           (static_cast<uint32_t>(p[3]) << 24);
}

uint32_t Crc32(const uint8_t* data, size_t len) {
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= data[i];
        for (int b = 0; b < 8; ++b) {
            crc = (crc & 1u) ? ((crc >> 1) ^ 0xEDB88320u) : (crc >> 1);
        }
    }
    return ~crc;
}

// --- 512-bit Modular Arithmetic (mod p) ---
struct U512 {
    uint32_t w[16] = {};
};

U512 FromHex(const char* hex) {
    U512 r{};
    auto hexVal = [](char c) -> uint32_t {
        if (c >= '0' && c <= '9') return static_cast<uint32_t>(c - '0');
        if (c >= 'a' && c <= 'f') return static_cast<uint32_t>(c - 'a' + 10);
        if (c >= 'A' && c <= 'F') return static_cast<uint32_t>(c - 'A' + 10);
        return 0;
    };
    for (int limb = 0; limb < 16; ++limb) {
        const char* chunk = hex + (15 - limb) * 8;
        uint32_t v = 0;
        for (int i = 0; i < 8; ++i) {
            v = (v << 4) | hexVal(chunk[i]);
        }
        r.w[limb] = v;
    }
    return r;
}

const U512& ModP() {
    static const U512 p = FromHex(kPHex);
    return p;
}

bool IsZero(const U512& a) {
    uint32_t acc = 0;
    for (uint32_t limb : a.w) acc |= limb;
    return acc == 0;
}

int Cmp(const U512& a, const U512& b) {
    for (int i = 15; i >= 0; --i) {
        if (a.w[i] != b.w[i]) return (a.w[i] < b.w[i]) ? -1 : 1;
    }
    return 0;
}

U512 AddModP(const U512& a, const U512& b) {
    U512 r{};
    uint64_t carry = 0;
    for (int i = 0; i < 16; ++i) {
        uint64_t s = static_cast<uint64_t>(a.w[i]) + b.w[i] + carry;
        r.w[i] = static_cast<uint32_t>(s);
        carry = s >> 32;
    }
    const U512& p = ModP();
    if (carry || Cmp(r, p) >= 0) {
        uint64_t borrow = 0;
        for (int i = 0; i < 16; ++i) {
            uint64_t diff = static_cast<uint64_t>(r.w[i]) - p.w[i] - borrow;
            r.w[i] = static_cast<uint32_t>(diff);
            borrow = (diff >> 63) & 1ULL;
        }
    }
    return r;
}

U512 SubModP(const U512& a, const U512& b) {
    U512 r{};
    uint64_t borrow = 0;
    for (int i = 0; i < 16; ++i) {
        uint64_t diff = static_cast<uint64_t>(a.w[i]) - b.w[i] - borrow;
        r.w[i] = static_cast<uint32_t>(diff);
        borrow = (diff >> 63) & 1ULL;
    }
    if (borrow) {
        const U512& p = ModP();
        uint64_t carry = 0;
        for (int i = 0; i < 16; ++i) {
            uint64_t s = static_cast<uint64_t>(r.w[i]) + p.w[i] + carry;
            r.w[i] = static_cast<uint32_t>(s);
            carry = s >> 32;
        }
    }
    return r;
}

U512 MulModP(const U512& a, const U512& b) {
    U512 res{};
    U512 cur = a;
    for (int i = 0; i < 16; ++i) {
        uint32_t limb = b.w[i];
        for (int bit = 0; bit < 32; ++bit) {
            if ((limb >> bit) & 1u) {
                res = AddModP(res, cur);
            }
            cur = AddModP(cur, cur);
        }
    }
    return res;
}

U512 InvModP(const U512& a) {
    // Fermat's Little Theorem: a^(p - 2) mod p
    U512 exp = ModP();
    exp.w[0] -= 2u; // Safe: p.w[0] == 0x9f68b969 >= 2

    U512 res{};
    res.w[0] = 1u;
    U512 base = a;
    for (int i = 0; i < 16; ++i) {
        uint32_t limb = exp.w[i];
        for (int bit = 0; bit < 32; ++bit) {
            if ((limb >> bit) & 1u) {
                res = MulModP(res, base);
            }
            base = MulModP(base, base);
        }
    }
    return res;
}

void ToLeBytes64(const U512& a, uint8_t out[64]) {
    for (int i = 0; i < 16; ++i) {
        out[i * 4 + 0] = static_cast<uint8_t>(a.w[i] & 0xFFu);
        out[i * 4 + 1] = static_cast<uint8_t>((a.w[i] >> 8) & 0xFFu);
        out[i * 4 + 2] = static_cast<uint8_t>((a.w[i] >> 16) & 0xFFu);
        out[i * 4 + 3] = static_cast<uint8_t>((a.w[i] >> 24) & 0xFFu);
    }
}

// --- Elliptic Curve (y^2 = x^3 + x mod p) in Jacobian Coordinates ---
struct JacPoint {
    U512 x, y, z;
    bool inf = true;
};

JacPoint JacDouble(const JacPoint& P) {
    if (P.inf || IsZero(P.y)) return JacPoint{};

    U512 y2 = MulModP(P.y, P.y);
    U512 xy2 = MulModP(P.x, y2);
    U512 s = AddModP(xy2, xy2);
    s = AddModP(s, s); // 4 * X * Y^2

    U512 x2 = MulModP(P.x, P.x);
    U512 m = AddModP(AddModP(x2, x2), x2); // 3 * X^2
    U512 z2 = MulModP(P.z, P.z);
    U512 z4 = MulModP(z2, z2);
    m = AddModP(m, z4); // + a * Z^4 (a = 1)

    U512 x3 = SubModP(MulModP(m, m), AddModP(s, s));

    U512 y4 = MulModP(y2, y2);
    U512 eightY4 = AddModP(y4, y4);
    eightY4 = AddModP(eightY4, eightY4);
    eightY4 = AddModP(eightY4, eightY4);

    U512 y3 = SubModP(MulModP(m, SubModP(s, x3)), eightY4);
    U512 z3 = MulModP(AddModP(P.y, P.y), P.z);

    return JacPoint{x3, y3, z3, false};
}

JacPoint JacAdd(const JacPoint& P, const JacPoint& Q) {
    if (P.inf) return Q;
    if (Q.inf) return P;

    U512 z1z1 = MulModP(P.z, P.z);
    U512 z2z2 = MulModP(Q.z, Q.z);
    U512 u1 = MulModP(P.x, z2z2);
    U512 u2 = MulModP(Q.x, z1z1);
    U512 s1 = MulModP(P.y, MulModP(Q.z, z2z2));
    U512 s2 = MulModP(Q.y, MulModP(P.z, z1z1));

    if (Cmp(u1, u2) == 0) {
        if (Cmp(s1, s2) != 0) return JacPoint{};
        return JacDouble(P);
    }

    U512 h = SubModP(u2, u1);
    U512 r = SubModP(s2, s1);
    U512 hh = MulModP(h, h);
    U512 hhh = MulModP(h, hh);
    U512 u1hh = MulModP(u1, hh);

    U512 x3 = SubModP(SubModP(MulModP(r, r), hhh), AddModP(u1hh, u1hh));
    U512 y3 = SubModP(MulModP(r, SubModP(u1hh, x3)), MulModP(s1, hhh));
    U512 z3 = MulModP(h, MulModP(P.z, Q.z));

    return JacPoint{x3, y3, z3, false};
}

void EcMulAffine(uint64_t k, U512& outX, U512& outY) {
    JacPoint base;
    base.x = FromHex(kGxHex);
    base.y = FromHex(kGyHex);
    base.z.w[0] = 1u;
    base.inf = false;

    JacPoint acc;
    while (k > 0) {
        if (k & 1ULL) acc = JacAdd(acc, base);
        base = JacDouble(base);
        k >>= 1;
    }

    U512 zInv = InvModP(acc.z);
    U512 zInv2 = MulModP(zInv, zInv);
    U512 zInv3 = MulModP(zInv2, zInv);
    outX = MulModP(acc.x, zInv2);
    outY = MulModP(acc.y, zInv3);
}

// --- 64-bit Modular Arithmetic (mod n, n < 2^63) ---
uint64_t AddModN(uint64_t a, uint64_t b) {
    uint64_t s = a + b;
    return (s >= kN) ? (s - kN) : s;
}

uint64_t SubModN(uint64_t a, uint64_t b) {
    return (a >= b) ? (a - b) : (a + kN - b);
}

uint64_t MulModN(uint64_t a, uint64_t b) {
    uint64_t res = 0;
    a %= kN;
    while (b > 0) {
        if (b & 1ULL) res = AddModN(res, a);
        a = AddModN(a, a);
        b >>= 1;
    }
    return res;
}

uint64_t PowModN(uint64_t base, uint64_t exp) {
    uint64_t res = 1;
    base %= kN;
    while (exp > 0) {
        if (exp & 1ULL) res = MulModN(res, base);
        base = MulModN(base, base);
        exp >>= 1;
    }
    return res;
}

uint64_t TonelliShanks(uint64_t val) {
    uint64_t q = kN - 1;
    uint32_t s = 0;
    while ((q & 1ULL) == 0) {
        q >>= 1;
        ++s;
    }
    uint64_t z = 2;
    while (PowModN(z, (kN - 1) >> 1) != kN - 1) {
        ++z;
    }
    uint32_t m = s;
    uint64_t c = PowModN(z, q);
    uint64_t t = PowModN(val, q);
    uint64_t r = PowModN(val, (q + 1) >> 1);

    while (t != 1) {
        uint32_t i = 1;
        uint64_t temp = MulModN(t, t);
        while (temp != 1) {
            temp = MulModN(temp, temp);
            ++i;
        }
        uint64_t b = PowModN(c, 1ULL << (m - i - 1));
        uint64_t b2 = MulModN(b, b);
        m = i;
        c = b2;
        t = MulModN(t, b2);
        r = MulModN(r, b);
    }
    return r;
}

std::string EncodeBase24(uint64_t lo, uint64_t hi) {
    uint32_t v[4] = {
        static_cast<uint32_t>(lo),
        static_cast<uint32_t>(lo >> 32),
        static_cast<uint32_t>(hi),
        static_cast<uint32_t>(hi >> 32),
    };

    char rawChars[25];
    for (int pos = 24; pos >= 0; --pos) {
        uint64_t rem = 0;
        for (int i = 3; i >= 0; --i) {
            uint64_t cur = (rem << 32) | v[i];
            v[i] = static_cast<uint32_t>(cur / 24ULL);
            rem = cur % 24ULL;
        }
        rawChars[pos] = kAlphabet[rem];
    }

    std::string out;
    out.reserve(29);
    for (int i = 0; i < 25; ++i) {
        if (i > 0 && (i % 5) == 0) out.push_back('-');
        out.push_back(rawChars[i]);
    }
    return out;
}

uint64_t RandomU64() {
    std::random_device rd;
    return (static_cast<uint64_t>(rd()) << 32) | static_cast<uint64_t>(rd());
}

} // namespace

GeneratedKey GenerateHaloKey(uint16_t channel, uint8_t upgrade) {
    const uint16_t m = static_cast<uint16_t>((channel << 1) | (upgrade & 1u));
    const uint64_t inv2 = (kN + 1) >> 1;

    for (;;) {
        const uint64_t k = (RandomU64() % (kN - 1)) + 1;
        U512 rx, ry;
        EcMulAffine(k, rx, ry);

        uint8_t d2In[131];
        d2In[0] = 0x79u;
        d2In[1] = static_cast<uint8_t>(m & 0xFFu);
        d2In[2] = static_cast<uint8_t>((m >> 8) & 0xFFu);
        ToLeBytes64(rx, d2In + 3);
        ToLeBytes64(ry, d2In + 67);

        auto d2 = Sha1(d2In, sizeof(d2In));
        const uint32_t d2Lo = ReadLe32(d2.data());
        const uint32_t d2Hi = ReadLe32(d2.data() + 4);
        const uint32_t h = d2Lo & 0x7FFFFFFFu;

        const uint16_t startAuth = static_cast<uint16_t>(RandomU64() & 0x3FFu);
        for (uint16_t offset = 0; offset < 1024; ++offset) {
            const uint16_t auth = static_cast<uint16_t>((startAuth + offset) & 0x3FFu);

            uint8_t d1In[11] = {
                0x5Du,
                static_cast<uint8_t>(m & 0xFFu),
                static_cast<uint8_t>((m >> 8) & 0xFFu),
                static_cast<uint8_t>(h & 0xFFu),
                static_cast<uint8_t>((h >> 8) & 0xFFu),
                static_cast<uint8_t>((h >> 16) & 0xFFu),
                static_cast<uint8_t>((h >> 24) & 0xFFu),
                static_cast<uint8_t>(auth & 0xFFu),
                static_cast<uint8_t>((auth >> 8) & 0xFFu),
                0x00u,
                0x00u,
            };

            auto d1 = Sha1(d1In, sizeof(d1In));
            const uint64_t e =
                (static_cast<uint64_t>(ReadLe32(d1.data() + 4) >> 2) << 32) |
                static_cast<uint64_t>(ReadLe32(d1.data()));

            const uint64_t B = MulModN(e, kD);
            const uint64_t disc = AddModN(MulModN(B, B), MulModN(4ULL, k));
            if (PowModN(disc, (kN - 1) >> 1) != 1ULL) {
                continue;
            }

            const uint64_t root = TonelliShanks(disc);
            const uint64_t negB = SubModN(0, B);
            const uint64_t candidates[2] = {
                MulModN(AddModN(negB, root), inv2),
                MulModN(SubModN(negB, root), inv2),
            };

            for (uint64_t s : candidates) {
                if (s >= (1ULL << 62)) continue;

                GeneratedKey out{};

                // Pack 114-bit raw key: m (0..10) | h (11..41) | s (42..103) | auth (104..113)
                const uint64_t lo = static_cast<uint64_t>(m) |
                                    (static_cast<uint64_t>(h) << 11) |
                                    (s << 42);
                const uint64_t hi = (s >> 22) | (static_cast<uint64_t>(auth) << 40);

                for (int i = 0; i < 8; ++i) {
                    out.rawKey[i] = static_cast<uint8_t>((lo >> (i * 8)) & 0xFFu);
                }
                for (int i = 0; i < 7; ++i) {
                    out.rawKey[8 + i] = static_cast<uint8_t>((hi >> (i * 8)) & 0xFFu);
                }

                out.cdKey = EncodeBase24(lo, hi);

                // Derive 6-digit serial + mod-7 check digit for standard PID2 string
                const uint32_t serial = (((d2Hi >> 13) << 1) | (d2Lo >> 31)) & 0xFFFFFu;
                uint32_t digitSum = 0;
                for (uint32_t tmp = serial; tmp > 0; tmp /= 10) {
                    digitSum += tmp % 10;
                }
                const uint32_t checkDigit = (7u - (digitSum % 7u)) % 7u;

                char pidBuf[32];
                std::snprintf(pidBuf, sizeof(pidBuf), "75043-%03u-%06u%u-00000",
                              static_cast<unsigned>(channel), serial, checkDigit);
                out.pid = pidBuf;

                // Pack 164-byte (0xA4) Microsoft DIGITALPRODUCTID v3.0 struct
                auto& dpid = out.digitalProductId;
                dpid.fill(0);
                dpid[0] = 0xA4u; // uiSize = 164
                dpid[4] = 0x03u; // uiMajorVersion = 3
                std::memcpy(dpid.data() + 0x08, out.pid.c_str(), out.pid.size() + 1);
                std::memcpy(dpid.data() + 0x34, out.rawKey.data(), out.rawKey.size());
                const uint32_t crc = Crc32(dpid.data(), 0xA0);
                dpid[0xA0] = static_cast<uint8_t>(crc & 0xFFu);
                dpid[0xA1] = static_cast<uint8_t>((crc >> 8) & 0xFFu);
                dpid[0xA2] = static_cast<uint8_t>((crc >> 16) & 0xFFu);
                dpid[0xA3] = static_cast<uint8_t>((crc >> 24) & 0xFFu);

                return out;
            }
        }
    }
}

} // namespace bink
