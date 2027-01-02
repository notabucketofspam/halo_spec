#!/usr/bin/env python3
import hashlib
import json
import os
import struct
import sys

ALPHABET = "BCDFGHJKMPQRTVWXY2346789"
BINK_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "bink_1.bin")


def send_json(status: str, payload: dict):
    print(f"Status: {status}")
    print("Content-Type: application/json")
    print()  # Blank line separates HTTP headers from body
    print(json.dumps(payload))
    sys.exit(0)


def decode_base24(key: str) -> int:
    clean = key.replace("-", "").strip().upper()
    if len(clean) != 25:
        raise ValueError("Key must be 25 characters (excluding hyphens).")
    val = 0
    for ch in clean:
        val = val * 24 + ALPHABET.index(ch)
    return val


def load_bink(path: str) -> dict:
    with open(path, "rb") as f:
        data = f.read()
    hdr = struct.unpack_from("<10I", data, 0)
    dw_id, _, hdr_len, _, _, key_dwords, *_ = hdr
    offset = (hdr_len + 1) * 4
    elem_bytes = key_dwords * 4
    params = {"id": dw_id, "elem_bytes": elem_bytes}
    for i, name in enumerate(["p", "a", "b", "Gx", "Gy", "Kx", "Ky"]):
        chunk = data[offset + i * elem_bytes : offset + (i + 1) * elem_bytes]
        params[name] = int.from_bytes(chunk, "little")
    return params


def ec_add(P, Q, a, p):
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


def ec_mul(k, P, a, p):
    R, addend = None, P
    while k > 0:
        if k & 1: R = ec_add(R, addend, a, p)
        addend = ec_add(addend, addend, a, p)
        k >>= 1
    return R


def verify_key(key: str) -> dict:
    raw = decode_base24(key)
    m    = raw & 0x7FF
    h    = (raw >> 11) & 0x7FFFFFFF
    s    = (raw >> 42) & 0x3FFFFFFFFFFFFFFF
    auth = (raw >> 104) & 0x3FF

    d1 = hashlib.sha1(
        b"\x5d" + m.to_bytes(2, "little") + h.to_bytes(4, "little") + auth.to_bytes(2, "little") + b"\x00\x00"
    ).digest()
    lo = int.from_bytes(d1[0:4], "little")
    hi = int.from_bytes(d1[4:8], "little")
    e  = ((hi >> 2) << 32) | lo

    b = load_bink(BINK_PATH)
    p, a_coef = b["p"], b["a"]
    G, K = (b["Gx"], b["Gy"]), (b["Kx"], b["Ky"])
    eb = b["elem_bytes"]

    sG = ec_mul(s, G, a_coef, p)
    eK = ec_mul(e, K, a_coef, p)
    R  = ec_mul(s, ec_add(sG, eK, a_coef, p), a_coef, p)
    if R is None:
        return {"valid": False}

    d2 = hashlib.sha1(
        b"\x79" + m.to_bytes(2, "little") + R[0].to_bytes(eb, "little") + R[1].to_bytes(eb, "little")
    ).digest()
    d2_lo = int.from_bytes(d2[0:4], "little")
    d2_hi = int.from_bytes(d2[4:8], "little")
    h_calc = d2_lo & 0x7FFFFFFF
    serial = (((d2_hi >> 13) << 1) | (d2_lo >> 31)) & 0xFFFFF

    valid = (h_calc == h)
    result = {
        "valid": valid,
        "bink_id": f"0x{b['id']:x}",
        "channel": m >> 1,
        "upgrade": bool(m & 1),
    }
    if valid:
        result["serial"] = serial
        result["full_pid"] = ((m >> 1) * 1_000_000) + serial
    return result


def main():
    if os.environ.get("REQUEST_METHOD") != "POST":
        send_json("405 Method Not Allowed", {"error": "POST required"})

    try:
        length = int(os.environ.get("CONTENT_LENGTH", "0"))
    except ValueError:
        send_json("400 Bad Request", {"error": "Invalid Content-Length"})

    if length <= 0 or length > 4096:
        send_json("400 Bad Request", {"error": "Invalid request body size"})

    try:
        body = sys.stdin.read(length)
        data = json.loads(body)
        key = data.get("key", "")
        if not isinstance(key, str) or not key.strip():
            send_json("400 Bad Request", {"error": "Missing 'key' field"})
    except json.JSONDecodeError:
        send_json("400 Bad Request", {"error": "Invalid JSON"})

    try:
        result = verify_key(key)
        send_json("200 OK", result)
    except ValueError as exc:
        send_json("400 Bad Request", {"valid": False, "error": str(exc)})
    except Exception as exc:
        send_json("500 Internal Server Error", {"error": str(exc)})


if __name__ == "__main__":
    main()

