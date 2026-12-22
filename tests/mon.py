"""Host side of the firmware's SysEx monitor: frame builders and reply parsers (no I/O). The frame format is in fw303.asm's
header. Ops that write (poke, call, eeload) can stop the firmware until the next power-on.
"""
from __future__ import annotations

HEAD = bytes([0xF0, 0x00, 0x20, 0x32])
IRAM, CODE, EEPROM, DSP = 0, 1, 2, 3


def _addr(a: int) -> bytes:
    if not 0 <= a <= 0xFFFF:
        raise ValueError(a)
    return bytes([a & 0x7F, (a >> 7) & 0x7F, a >> 14])


def frame(op: int, args: bytes = b"", dev: int = 0x7F) -> bytes:
    return HEAD + bytes([dev, 0x07, 0x48, op]) + args + b"\xF7"


def ping() -> bytes:
    return frame(0x00)


def peek(space: int, addr: int, n: int) -> bytes:
    if not 0 <= n <= 64:
        raise ValueError(n)
    return frame(0x01, bytes([space]) + _addr(addr) + bytes([n]))


def poke(space: int, addr: int, data: bytes) -> bytes:
    if not 1 <= len(data) <= 4:
        raise ValueError("1 to 4 bytes per poke")
    hi = sum(((b >> 7) & 1) << i for i, b in enumerate(data))
    return frame(0x02, bytes([space]) + _addr(addr) + bytes([hi]) + bytes(b & 0x7F for b in data))


def call(addr: int, a: int = 0, b: int = 0) -> bytes:
    hi = (a >> 7) | ((b >> 7) << 1)
    return frame(0x03, _addr(addr) + bytes([hi, a & 0x7F, b & 0x7F]))


def eeload(addr: int, words: int) -> bytes:
    """Stream `words` 3-byte words from EEPROM[addr..] to the TMS57002 as a program load."""
    if not 0 <= words < 1 << 14:
        raise ValueError(words)
    return frame(0x05, _addr(addr) + bytes([words & 0x7F, words >> 7]))


def note(k: int, n: int, gate: bool) -> bytes:
    """MIDI note n -> phase-increment coefficient k, gate -> coefficient k + 1."""
    if not (0 <= k < 127 and 0 <= n < 128):
        raise ValueError((k, n))
    return frame(0x06, bytes([k, n, int(bool(gate))]))


class Refused(Exception):
    pass


def replies(stream: bytes) -> list[bytes]:
    """Split received MIDI into monitor reply bodies (after the 08, from op|40 to before F7)."""
    out = []
    i = 0
    while True:
        i = stream.find(HEAD, i)
        if i < 0:
            return out
        j = stream.find(b"\xF7", i)
        if j < 0:
            return out
        body = stream[i + 4 : j]
        if len(body) >= 3 and body[1] == 0x07 and body[2] == 0x08:
            out.append(body[3:])
        i = j + 1


def parse(body: bytes):
    op = body[0]
    if op == 0x7F:
        raise Refused(body[1] if len(body) > 1 else None)
    if op == 0x40:
        major, minor, build, flags = body[1:5]
        return {"version": f"{major}.{minor}" + (f".{build}" if build else ""), "flags": flags}
    if op == 0x41:
        space, a0, a1, a2, n = body[1:6]
        nib = body[6:]
        data = bytes((nib[2 * k] << 4) | nib[2 * k + 1] for k in range(n))
        return {"space": space, "addr": a0 | a1 << 7 | a2 << 14, "data": data}
    if op == 0x42:
        space, a0, a1, a2, s = body[1:6]
        return {"space": space, "addr": a0 | a1 << 7 | a2 << 14, "sum7": s}
    if op == 0x43:
        hi, a, b = body[1:4]
        return {"a": a | (hi & 1) << 7, "b": b | ((hi >> 1) & 1) << 7}
    raise ValueError(body.hex())


def sum7(data: bytes) -> int:
    return sum(data) & 0x7F


# ---- a DSP program straight from SysEx: begin, 129 data frames of two words, end ------------------------------------------
LOAD_WORDS, LOAD_FRAMES = 258, 129


def load_begin() -> bytes:
    return frame(0x09)


def load_data(i: int, two_words: bytes) -> bytes:
    """Data frame i (0-128; sent as its low 7 bits): six bytes, two words, most significant byte first."""
    if not (0 <= i < LOAD_FRAMES and len(two_words) == 6):
        raise ValueError((i, two_words))
    hi = sum(((b >> 7) & 1) << n for n, b in enumerate(two_words))
    return frame(0x0A, bytes([i & 0x7F, hi]) + bytes(b & 0x7F for b in two_words))


def load_end() -> bytes:
    return frame(0x0B)


def load_program(words: list[int]) -> list[bytes]:
    """All frames for a program (ST0, ST1, the instructions), filled up with zero words. Send one, wait for its answer: 49, then
    4A and the number of the next frame, then 4B. Within 2 s of one another, or the unit loads its own program again."""
    if not 3 <= len(words) <= LOAD_WORDS:
        raise ValueError(len(words))
    data = b''.join(w.to_bytes(3, 'big') for w in words).ljust(3 * LOAD_WORDS, b'\0')
    return [load_begin(), *(load_data(i, data[6 * i:6 * i + 6]) for i in range(LOAD_FRAMES)), load_end()]
