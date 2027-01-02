#!/usr/bin/env python3
print("Content-Type: text/plain; charset=utf-8")
print()

import hashlib
import random

ALPHABET = "BCDFGHJKMPQRTVWXY2346789"

p = 0xdf1b4644f563c002588afe318f34fd09ac8a818c357e2cc4750f64db9fb7fbef6d842c22579139f761235b4708bd8a316a466592381d84f010b28cf39f68b969
a = 0x1
G = (0x4356d7355bd9b393bd36f0b9cddb23efa5d7eb732c689e544e61097b251c72a09472497b891705611a7e75bdafa72628267150e9b1da5d5a055cc4752a1cc733,
     0x8040e062c3abf489a3054661d23bfcc29aabc349b2853290235554553d3ec11f1e5438309527f4842aecc46c034a83a9a6fb1dcae968200f54400a492840b2a2)
n = 0x42b64debcb0c2395
d = 0x3811d9ce0a3066e1

def ec_add(P, Q):
    if P is None: return Q
    if Q is None: return P
    x1, y1 = P
    x2, y2 = Q
    if x1 == x2:
        if (y1 + y2) % p == 0: return None
        lam = (3 * x1 * x1 + a) * pow(2 * y1, -1, p) % p
    else:
        lam = (y2 - y1) * pow(x2 - x1, -1, p) % p
    x3 = (lam * lam - x1 - x2) % p
    y3 = (lam * (x1 - x3) - y1) % p
    return (x3, y3)

def ec_mul(k, P):
    R, addend = None, P
    while k > 0:
        if k & 1: R = ec_add(R, addend)
        addend = ec_add(addend, addend)
        k >>= 1
    return R

def tonelli_shanks(val, mod):
    q, s = mod - 1, 0
    while q % 2 == 0:
        q //= 2
        s += 1
    z = 2
    while pow(z, (mod - 1) // 2, mod) != mod - 1:
        z += 1
    m, c, t, r = s, pow(z, q, mod), pow(val, q, mod), pow(val, (q + 1) // 2, mod)
    while t != 1:
        i, temp = 1, (t * t) % mod
        while temp != 1:
            temp = (temp * temp) % mod
            i += 1
        b = pow(c, 1 << (m - i - 1), mod)
        m, c, t, r = i, (b * b) % mod, (t * b * b) % mod, (r * b) % mod
    return r

def encode_base24(val: int) -> str:
    chars = []
    for _ in range(25):
        val, rem = divmod(val, 24)
        chars.append(ALPHABET[rem])
    s = "".join(reversed(chars))
    return "-".join(s[i:i+5] for i in range(0, 25, 5))

# --- The ~20-line BINK2002 Signing Core ---
def generate_key(channel: int = 35, upgrade: int = 0) -> str:
    m = (channel << 1) | (upgrade & 1)
    k = random.randrange(1, n)
    R = ec_mul(k, G)

    d2 = hashlib.sha1(b"\x79" + m.to_bytes(2, "little") + R[0].to_bytes(64, "little") + R[1].to_bytes(64, "little")).digest()
    h = int.from_bytes(d2[0:4], "little") & 0x7FFFFFFF

    inv2 = (n + 1) // 2
    start_auth = random.randrange(1024)
    for offset in range(1024):
        auth = (start_auth + offset) & 0x3FF
        d1 = hashlib.sha1(b"\x5d" + m.to_bytes(2, "little") + h.to_bytes(4, "little") + auth.to_bytes(2, "little") + b"\x00\x00").digest()
        e = ((int.from_bytes(d1[4:8], "little") >> 2) << 32) | int.from_bytes(d1[0:4], "little")

        B = (e * d) % n
        disc = (B * B + 4 * k) % n
        if pow(disc, (n - 1) // 2, n) != 1:
            continue

        root = tonelli_shanks(disc, n)
        for s in (((-B + root) * inv2) % n, ((-B - root) * inv2) % n):
            if s < (1 << 62):
                raw = m | (h << 11) | (s << 42) | (auth << 104)
                return encode_base24(raw)

for _ in range(5):
    print(generate_key())

