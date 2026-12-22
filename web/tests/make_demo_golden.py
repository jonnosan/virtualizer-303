"""Write data/demo-*.json: what the demo unit's emulators must reproduce, computed by the Python emulators.

    python tests/make_demo_golden.py board [--fw DIR]
    python tests/make_demo_golden.py sound [--fw DIR] [--sim SIM.PY]

board: a long mixed script (MIDI of every kind, the SysEx monitor, keys, wheel, saved setups, power cycles) on the firmware
source's 8051 board emulator (DIR/tests/emu51.py; default: the folder above this app). After every step it keeps
checksums of all that came out: MIDI bytes, every write to the DSP port and to the display with its cycle, RAM, registers,
EEPROM.

sound: the firmware on that emulator driving a TMS57002 simulator: a module with a class Sim(words) whose run_sample() plays
one sample (attributes c, d, prog, macc, mr, mw, aacc, sfmo, aovm, xbusy, xrd, so); default: DIR/tests/tms57002sim.py. For
each of the five programs, and for one stored as program 5, checksums of every 256 samples; then random programs built from all the instructions, to reach the
corners (saturation, odd addressing) that music does not.

The browser tests read only the .json files. Needs Python 3.10+; nothing here talks to a device.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import pathlib
import random
import struct
import sys
import time
import zlib

sys.dont_write_bytecode = True
HERE = pathlib.Path(__file__).resolve().parent
DATA = HERE / 'data'
HEAD = bytes([0xF0, 0x00, 0x20, 0x32])
KEYS = [0x28, 0x24, 0x18, 0x14, 0x12, 0x11, 0x42, 0x41, 0x22, 0x21]
IMAGE = (HERE.parent / 'assets/firmware-3.03-plain.bin').read_bytes()


def load(path: pathlib.Path, name: str):
    sys.path.insert(0, str(path.parent))
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def fresh_eeprom(stored: bytes = b'') -> bytes:
    e = bytearray([0xFF]) * 1024
    e[0x3E8:0x3EC] = bytes([1, 0, 3, 3])
    e[0x180:0x180 + len(stored)] = stored
    return bytes(e)


def stored_program(fw: pathlib.Path) -> bytes:
    """A real program for number 5, by the firmware's own tests/user_program.py."""
    m = json.loads((fw / 'tests/mono101.json').read_text(encoding='utf-8'))
    coefs = {int(k, 16): int(v, 16) for k, v in m['presets']['bass'].items()}
    return load(fw / 'tests/user_program.py', 'user_program').build('MONO101', [int(w, 16) for w in m['program'][2:]], coefs)


def frame(op: int, args=b'') -> bytes:
    return HEAD + bytes([0x7F, 0x07, 0x48, op]) + bytes(args) + b'\xF7'


def addr(a: int) -> bytes:
    return bytes([a & 0x7F, (a >> 7) & 0x7F, a >> 14])


def peek(space, a, n):
    return frame(1, bytes([space]) + addr(a) + bytes([n]))


def poke(space, a, data):
    hi = sum((b >> 7) << i for i, b in enumerate(data))
    return frame(2, bytes([space]) + addr(a) + bytes([hi]) + bytes(b & 0x7F for b in data))


# ---- board -------------------------------------------------------------------------------------------------------------
def board_script(stored: bytes) -> list[list]:
    """Steps: ['midi', hex, ms] (send, then run), ['press', code, ms, ms after], ['wheel', steps], ['power']."""
    r = random.Random(303)
    s: list[list] = []

    def midi(data, ms=20):
        s.append(['midi', bytes(data).hex(), ms])

    midi(b'', 1800)                                                    # power-on, " 3." " 03" " --"
    midi(frame(0), 30)
    for space, a, n in ((0, 0, 64), (0, 0x79, 7), (0, 0xC0, 64), (1, 0x30, 24), (1, 0x7FC0, 64), (2, 0x3E0, 32), (3, 0x40, 64),
                        (3, 0xFC, 16), (0, 0, 0), (2, 0x3FF, 3)):
        midi(peek(space, a, n), 150)
    midi(poke(0, 0x4C, [3]), 60)
    midi(poke(2, 0x3F0, [1, 200, 3, 255]), 90)
    midi(peek(2, 0x3F0, 4), 60)
    midi(poke(3, 0x80, [0x12, 0x34, 0x56, 0x78]), 60)
    midi(frame(6, [0x10, 60, 1]), 40)
    midi(frame(3, addr(0x30) + bytes([0, 1, 2]))[:-2] + b'\xF7', 40)     # one argument short: refused
    midi(frame(0x33), 40)                                               # no such operation
    midi(HEAD + bytes(40) + b'\xF7', 40)                                # too long
    midi([0x90, 45, 100, 0xF0, 1, 2, 0x90, 47, 90], 60)                  # a SysEx cut short by a note
    midi([0x90, 45, 100, 0xF8, 48, 0xFE, 110, 45, 0, 48, 0], 120)       # running status, real-time bytes inside
    midi([0x90, 40], 30)
    midi([80, 0xF1, 5, 0xF2, 1, 2, 0xF6, 33, 90, 0x80, 40, 64], 100)     # system common ends running status
    for k in KEYS:
        s.append(['press', k, 120, 250])
        s.append(['wheel', r.choice([1, -1, 3, -4])])
        midi(b'', r.choice([30, 400]))
    for program in (0, 1, 2, 3, 4):
        midi([0xC0, program], 160)
        midi([0xB0, 104, 127], 30)                                      # sequencer on
        for ch in (0, 9):
            burst = []
            for num in range(16, 128):
                if num != 104:
                    burst += [0xB0 | ch, num, r.randrange(128)]
            for i in range(0, len(burst), 48):
                midi(burst[i:i + 48], 24)
        for _ in range(30):
            what = r.random()
            if what < 0.35:
                midi([0x90 | r.choice([0, 0, 9, 9, 3]), r.randrange(24, 90), r.randrange(128)], r.randrange(5, 60))
            elif what < 0.6:
                midi([0xB0 | r.choice([0, 9]), r.randrange(16, 124), r.randrange(128)], r.randrange(3, 40))
            elif what < 0.7:
                s.append(['press', r.choice(KEYS), r.choice([30, 90, 200]), r.randrange(10, 200)])
            elif what < 0.8:
                s.append(['wheel', r.randrange(-6, 7)])
            elif what < 0.9:
                midi(peek(r.randrange(4), r.randrange(0, 200), r.randrange(65)), r.randrange(20, 90))
            else:
                midi([0xF8] * r.randrange(1, 8) + r.choice([[0xFA], [0xFC], [0xFB], []]), 40)
        midi([0xFA], 10)
        for _ in range(48):                                            # MIDI clock, 125 BPM
            midi([0xF8], 20)
        midi([0xFC, 0xB0, 104, 0, 0xB0, 123, 0], 40)
    # setups: to the page (STORE), another slot, STORE again = save; change the sound; load it back; then power cycles
    midi([0xC0, 2, 0xB0, 70, 99], 200)
    s.append(['press', 0x21, 120, 300])
    s.append(['wheel', 1])
    midi(b'', 900)
    s.append(['press', 0x21, 120, 900])
    midi([0xC0, 0, 0xB0, 70, 11], 300)
    s.append(['press', 0x41, 120, 900])
    midi(peek(0, 0x24, 32), 120)
    s.append(['wheel', -1])
    midi(b'', 900)
    s.append(['press', 0x21, 120, 900])
    midi(peek(2, 0, 64), 150)
    s.append(['power'])
    midi([0x90, 50, 100], 1200)                                        # power-on with setup 0, a note during it
    midi(peek(0, 0x79, 7), 60)
    midi(frame(8), 200)                                                # the panel defaults again
    midi(frame(5, addr(0x40) + bytes([4, 0])), 80)                       # load DSP words from the EEPROM (nonsense ones)
    midi(frame(8), 200)
    s.append(['midi', poke(2, 0x3E8, [0]).hex(), 60])                   # MIDI off, the monitor still answers
    midi([0x90, 50, 100], 60)
    midi(frame(0), 40)
    midi(poke(2, 0x3E8, [1]), 60)
    s.append(['power'])
    midi(b'', 700)
    # the 808 beside the 303; then the digits when nobody touches the panel, and the page of the kit
    midi([0xC0, 1, 0xB0, 119, 127], 200)
    for num in range(20, 32):
        midi([0xB9, num, r.randrange(128), 0x99, r.choice([36, 38, 42, 46]), 100], 30)
    s.append(['press', 0x12, 120, 1000])
    midi([0xB0, 104, 127], 12500)
    s.append(['wheel', 1])
    midi([0xB0, 104, 0, 0xB0, 119, 0], 900)
    # program 5: none, a store that breaks off, a good one, notes and controllers, a setup with it, a power cycle, taken away again
    midi([0xC0, 5], 100)
    midi(poke(2, 0x180, [0]), 40)
    for n in range(0, 40, 4):
        midi(poke(2, 0x184 + n, stored[4 + n:8 + n]), 40)
    midi(poke(2, 0x180, stored[:4]), 300)
    midi([0xC0, 5], 300)
    for n in range(4, len(stored), 4):
        midi(poke(2, 0x180 + n, stored[n:n + 4]), 300 if n + 4 >= len(stored) else 40)
    midi(peek(0, 0x23, 1), 40)
    midi([0xC0, 5], 300)
    for num in [*range(70, 96), *range(102, 104), *range(105, 117)]:
        midi([0xB0, num, r.randrange(128), 0x90, r.randrange(24, 60), r.randrange(1, 128)], 12)
    midi(peek(3, 0x40, 64), 100)
    midi([0xB0, 117, 0], 800)
    s.append(['power'])
    midi(b'', 900)
    midi(peek(0, 0x79, 1), 40)
    midi(poke(2, 0x180, [0]), 60)
    s.append(['power'])
    midi(b'', 900)
    midi(peek(0, 0x79, 1), 40)
    return s


class Log:
    """Checksums of the I/O writes: (cycle, port, value) as 6 bytes each, the DSP's and the display's apart."""

    def __init__(self, module):
        log = self
        self.reset()

        class Logged(module.Board):
            def xwr(self, a, v):
                super().xwr(a, v)
                e = struct.pack('<IBB', self.cycles, a & 0xFF, v)
                if a & 0xFF < 0x30:
                    log.dsp = zlib.crc32(e, log.dsp)
                    log.ndsp += 1
                else:
                    log.disp = zlib.crc32(e, log.disp)
                    log.ndisp += 1
        self.Board = Logged

    def reset(self):
        self.dsp = self.disp = self.ndsp = self.ndisp = 0


def make_board(emu, stored: bytes) -> None:
    log = Log(emu)
    b = log.Board(IMAGE, fresh_eeprom())
    out, total, t0 = [], 0, time.time()
    script = board_script(stored)
    for n, step in enumerate(script):
        log.reset()
        if step[0] == 'midi':
            b.midi_in(bytes.fromhex(step[1]))
            b.run_ms(step[2])
        elif step[0] == 'press':
            b.press(*step[1:])
        elif step[0] == 'wheel':
            b.wheel(step[1])
        else:
            total += b.cycles
            b = log.Board(IMAGE, bytes(b.ee.mem))
        out.append([b.cycles, b.pc, b.take_tx().hex(), log.ndsp, log.dsp, log.ndisp, log.disp,
                    zlib.crc32(b.iram), zlib.crc32(b.sfr), zlib.crc32(b.ee.mem), bytes(b.digits).hex(), b.max_sp])
        if n % 50 == 0:
            print(f'{n}/{len(script)} {(total + b.cycles) / 1e6:.1f} s of unit time in {time.time() - t0:.0f} s', flush=True)
    total += b.cycles
    lines = ',\n'.join(json.dumps([a, r], separators=(',', ':')) for a, r in zip(script, out))
    (DATA / 'demo-board.json').write_text(f'{{"seconds":{total / 1e6:.1f},"steps":[\n{lines}\n]}}\n', newline='\n')
    print(f'{len(script)} steps, {total / 1e6:.1f} s of unit time, {sum(len(r[2]) // 2 for r in out)} bytes sent, '
          f'{sum(r[3] for r in out)} DSP and {sum(r[5] for r in out)} display writes')


# ---- sound -------------------------------------------------------------------------------------------------------------
def make_chip(sim):
    class Chip(sim.Sim):
        """The simulator with the program changed under it, as the firmware does: the memories keep what they hold."""

        def __init__(self):
            super().__init__([0x0288A2, 0x20] + [0x3F << 18 | 0x08 << 11] * 256)
            self.peak = 0

        def load(self, words):
            assert words[1] == 0x20
            self.prog = (list(words[2:]) + [0] * 256)[:256]
            self.macc = self.mr = self.mw = self.aacc = self.sfmo = self.xrd = 0
            self.aovm, self.xbusy, self.so = False, None, [0, 0]

        def rc(self, ca, pc):
            return self.c[self.cadr(ca)]                               # without the simulator's read log

        def exec_word(self, pc, w):
            r = super().exec_word(pc, w)
            self.peak = max(self.peak, abs(self.macc))
            return r

        def sample(self):
            self.run_sample(0, 0)
            assert self.peak < 2 ** 53, 'M left the range the comparison is about'
            return self.so
    return Chip


def u24(v):
    return (v & 0xFFFFFF).to_bytes(3, 'little')


def sound_script(program: int) -> list[list]:
    """[ms, hex]: MIDI sent at that time after the program is loaded."""
    r = random.Random(1000 + program)
    s = []
    if program != 2:
        s += [[0, bytes([0xB0, 71, 120, 0xB0, 72, 100, 0xB0, 74, 40, 0xB0, 75, 110, 0xB0, 86, 100]).hex()],
              [30, bytes([0x90, 33, 127]).hex()], [180, bytes([0x90, 45, 90, 0x80, 33, 0]).hex()],
              [260, bytes([0xB0, 81, 127, 0xB0, 82, 127, 0xB0, 71, 127, 0xB0, 70, 100]).hex()],
              [420, bytes([0x80, 45, 0, 0x90, 28, 120]).hex()], [600, bytes([0xB0, 76, 1, 0xB0, 70, 20]).hex()]]
    if program == 0:
        s += [[20, bytes([0xB0, 89, 0, 0xB0, 92, 110, 0xB0, 95, 90]).hex()]]
    if 1 <= program <= 4:
        notes = [36, 38, 39, 42, 46, 56, 41, 45, 48, 75, 37, 43, 49, 51]
        s += [[10 + 45 * i, bytes([0x99, n, r.choice([70, 127])]).hex()] for i, n in enumerate(notes)]
        s += [[300, bytes([0xB9, 20, 127, 0xB9, 24, 127, 0xB9, 28, 127]).hex()],
              [650, bytes([0xB0, 105, 127, 0xB0, 104, 127]).hex()]]
    return sorted(s)


def random_word(r: random.Random, sim_ops: tuple) -> int:
    f1 = r.choice(sim_ops[0]) if r.random() < 0.8 else 0
    f2 = r.choice(sim_ops[1]) if r.random() < 0.45 else 0
    mem = r.randrange(0x800)
    if r.random() < 0.7:
        mem |= 0x100
    return f1 << 18 | f2 << 11 | mem


OPS1 = [0x01, 0x03, 0x04, 0x05, 0x06, 0x07, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x11, 0x12, 0x15, 0x16, 0x21, 0x22, 0x24, 0x25, 0x26,
        0x30, 0x31, 0x33, 0x38, 0x39]
OPS2 = [0x01, 0x02, 0x03, 0x04, 0x05, 0x08, 0x0F, 0x10, 0x11, 0x20, 0x21, 0x31, 0x3C, 0x3D, 0x60, 0x61, 0x62, 0x63]


def random_program(r: random.Random) -> list[int]:
    """256 words: any instruction with any operands, the accumulator cleared now and then, forward branches, idle at the end."""
    out = []
    end = r.randrange(120, 256)
    for pc in range(end):
        if pc % 24 == 0:
            out.append(0x30 << 18)
        elif r.random() < 0.06:
            op = r.choice([0x50, 0x58, 0x60, 0x70, 0x18, 0x20])
            imm = r.randrange(pc + 1, min(end, pc + 30) + 1) if op in (0x50, 0x58, 0x60) else r.randrange(256)
            out.append(0x3F << 18 | op << 11 | imm)
        else:
            out.append(random_word(r, (OPS1, OPS2)))
    out += [0x3F << 18 | 0x08 << 11] + [0] * (255 - end)
    return out


def make_sound(emu, sim, stored: bytes) -> None:
    chip_class = make_chip(sim)
    programs = []
    for program in range(6):
        chip = chip_class()
        b = emu.Board(IMAGE, fresh_eeprom(stored))
        dsp = b.dsp
        write, command = dsp.write, dsp.command

        def write_(a, w, write=write, dsp=dsp, chip=chip):
            write(a, w)
            assert not dsp.stuck and not dsp.spoiled, (hex(a), dsp.stuck, dsp.spoiled)
            chip.poke(a, dsp.coef[a])

        def command_(v, command=command, dsp=dsp, chip=chip):
            if dsp.cmd == 0x66:
                chip.load(dsp.prog)
            command(v)
        dsp.write, dsp.command = write_, command_
        b.run_ms(400)
        b.midi_in(bytes([0xC0, program]))
        b.run_ms(400)
        script, crcs, peak, origin, t0 = sound_script(program), [], 0, b.cycles, time.time()
        todo = list(script)
        buf = bytearray()
        n = 256 * 160                                                  # 0.87 s
        for i in range(1, n + 1):
            end = origin + i * 64 / 3
            while todo and origin + todo[0][0] * 1000 <= b.cycles:
                b.midi_in(bytes.fromhex(todo.pop(0)[1]))
            b.run_cycles(end - b.cycles)
            so = chip.sample()
            peak = max(peak, abs(sim.s24(so[0])), abs(sim.s24(so[1])))
            buf += u24(so[0]) + u24(so[1])
            if i % 256 == 0:
                crcs.append(zlib.crc32(buf))
                buf.clear()
        assert not todo and peak > 2 ** 20, (program, todo, peak)
        programs.append({'program': program, 'script': script, 'peak': peak, 'blocks': crcs,
                         'c': zlib.crc32(b''.join(struct.pack('<I', v) for v in chip.c)),
                         'd': zlib.crc32(b''.join(u24(v) for v in chip.d))})
        print(f'program {program}: {n} samples in {time.time() - t0:.0f} s, peak {peak / 2 ** 23:.2f}', flush=True)
    r, fuzz, refused = random.Random(57002), [], 0
    while len(fuzz) < 150:
        seed = r.randrange(1 << 30)
        q = random.Random(seed)
        words = random_program(q)
        scale = q.choice([8, 20, 31, 32])
        coefs = [q.getrandbits(scale) & 0xFFFFFFFF if q.random() < 0.5 else -q.getrandbits(scale) & 0xFFFFFFFF for _ in range(256)]
        inputs = [q.getrandbits(24), q.getrandbits(24)]
        chip = chip_class()
        chip.load([0, 0x20] + words)
        for k, v in enumerate(coefs):
            chip.poke(k, v)
        buf = b''
        try:
            for _ in range(48):
                so = chip.run_sample(*inputs)
                buf += u24(so[0]) + u24(so[1])
        except RuntimeError:                                           # lcaa etc. never loop; kept for safety
            continue
        if chip.peak >= 2 ** 53:                                       # M beyond what the chip itself can hold
            refused += 1
            continue
        state = buf + b''.join(struct.pack('<I', v) for v in chip.c) + b''.join(u24(v) for v in chip.d)
        fuzz.append({'words': ''.join(f'{w:06x}' for w in words).rstrip('0'), 'c': ''.join(f'{v:08x}' for v in coefs),
                     'in': inputs, 'crc': zlib.crc32(state)})
    print(f'{len(fuzz)} random programs ({refused} left out: M past 2^53)')
    (DATA / 'demo-sound.json').write_text(json.dumps({'stored': stored.hex(), 'programs': programs, 'random': fuzz}, separators=(',', ':')) + '\n',
                                          newline='\n')


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('what', choices=['board', 'sound'])
    p.add_argument('--fw', type=pathlib.Path, default=HERE.parents[1], help='the firmware source')
    p.add_argument('--sim', type=pathlib.Path, help='the TMS57002 simulator (sound); default: DIR/tests/tms57002sim.py')
    a = p.parse_args()
    DATA.mkdir(exist_ok=True)
    emu = load(a.fw / 'tests/emu51.py', 'emu51')
    if a.what == 'board':
        make_board(emu, stored_program(a.fw))
    else:
        make_sound(emu, load(a.sim or a.fw / 'tests/tms57002sim.py', 'dspsim'), stored_program(a.fw))


if __name__ == '__main__':
    main()
