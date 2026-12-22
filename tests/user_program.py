"""Program 5, the DSP program stored in the unit's EEPROM: its bytes, and the SysEx messages that store it (no I/O).

EEPROM 0x180, at most 616 bytes (the limit is 0x3E7: the settings follow):

  0-1    50 35            "P5"
  2      01               the format's version
  3      n                instructions, 1-200
  4      m                coefficients, 0-119
  5      00               not used
  6-13   name             8 ASCII characters, spaces at the end; for the host, the firmware does not look at it
  14     n x 3 bytes      the instructions, high byte first, without the set-up words ST0 and ST1: the firmware sends the usual ones,
                          0288A2 and 000020
  ...    m x 5 bytes      slot, then its 32-bit value, high byte first. Every slot that is not listed is set to 0
  end    s1 s2            two sums over all bytes before them: from s1 = s2 = 0, for each byte s1 = (s1 + byte) & FF, then
                          s2 = (s2 + s1) & FF

3 n + 5 m is at most 600.

    data = build('mono101', words[2:], {slot: value})
    for message in store(data): send it, wait for the answer (42 ...)
"""
from __future__ import annotations

import mon

BASE, END, SIZE = 0x180, 0x3E8, 616
HEAD = 14
MAGIC, VERSION = b'P5', 1
SETUP_WORDS = [0x0288A2, 0x000020]


def sums(data: bytes) -> bytes:
    a = b = 0
    for x in data:
        a = (a + x) & 0xFF
        b = (b + a) & 0xFF
    return bytes([a, b])


def build(name: str, instructions: list[int], coefs: dict[int, int]) -> bytes:
    """The stored form. instructions: without ST0 and ST1. coefs: {slot: 32-bit value}; zeros are left out."""
    listed = {k: v & 0xFFFFFFFF for k, v in sorted(coefs.items()) if v & 0xFFFFFFFF}
    if 0xFF in listed:
        raise ValueError('slot FF is the host read\'s')
    if not (1 <= len(instructions) <= 255 and len(listed) <= 255 and all(0 <= k < 0xFF for k in listed)):
        raise ValueError((len(instructions), len(listed)))
    out = MAGIC + bytes([VERSION, len(instructions), len(listed), 0]) + name.encode('ascii')[:8].ljust(8)
    out += b''.join(w.to_bytes(3, 'big') for w in instructions)
    out += b''.join(bytes([k]) + v.to_bytes(4, 'big') for k, v in listed.items())
    out += sums(out)
    if len(out) > SIZE:
        raise ValueError(f'{len(out)} bytes: at most {SIZE}')
    return out


def parse(data: bytes) -> tuple[str, list[int], dict[int, int]] | None:
    """(name, instructions, coefficients) of EEPROM bytes from 0x180 on, or None when they are not a good program."""
    if data[:2] != MAGIC or data[2] != VERSION or not data[3]:
        return None
    n, m = data[3], data[4]
    at = HEAD + 3 * n
    end = at + 5 * m
    if end + 2 > SIZE or data[end:end + 2] != sums(data[:end]):
        return None
    return (data[6:HEAD].decode('ascii', 'replace').rstrip(),
            [int.from_bytes(data[i:i + 3], 'big') for i in range(HEAD, at, 3)],
            {data[i]: int.from_bytes(data[i + 1:i + 5], 'big') for i in range(at, end, 5)})


def store(data: bytes) -> list[bytes]:
    """The EEPROM pokes that store it, 4 bytes each: first a 0 over the "P", so that a transfer that breaks off leaves none, and the
    first four bytes last. The answer to the last one can take 0.2 s (the unit checks the whole)."""
    if parse(data) is None:
        raise ValueError('not a good program')
    out = [mon.poke(mon.EEPROM, BASE, b'\0')]
    out += [mon.poke(mon.EEPROM, BASE + i, data[i:i + 4]) for i in range(4, len(data), 4)]
    return out + [mon.poke(mon.EEPROM, BASE, data[:4])]


def remove() -> bytes:
    """The poke that takes it away."""
    return mon.poke(mon.EEPROM, BASE, b'\0')
