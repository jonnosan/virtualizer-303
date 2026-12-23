"""Write vectors.json: what the firmware itself says about its controls, frames, curves, setups and patterns.

    python tests/core/make_vectors.py [--fw DIR]

DIR is the firmware's source repository (src/8051, src/dsp, tests, firmware); default: the folder above this app. Needs only
Python 3.10+, no packages. The browser tests compare js/*.js with this file, so they run without the firmware sources; run this
again after a change to the firmware. Nothing here talks to a device: the measurements come from the firmware image running on
the repository's 8051 emulator.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import math
import pathlib
import random
import sys

sys.dont_write_bytecode = True
HERE = pathlib.Path(__file__).resolve().parent
ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument('--fw', type=pathlib.Path, default=HERE.parents[2])
FW = ap.parse_args().fw
sys.path[:0] = [str(FW / 'tests'), str(FW / 'src/8051')]
import build_fw303 as B  # noqa: E402  (puts src/dsp on the path)
import mon  # noqa: E402
import pans  # noqa: E402
import tables  # noqa: E402
import tms57002asm  # noqa: E402
import user_program  # noqa: E402
from emu51 import Board  # noqa: E402

RATE = tables.RATE
CH303, CHDRUM = 0, 9                                  # the emulated unit's channels - 1
ID = b'DSP1000P fw 3.03 b'                           # and the build


def load_image() -> bytes:
    """The image as the CPU sees it, from the file for the chip (data bits 3 and 4 exchanged)."""
    raw = next((FW / 'firmware').glob('*27c256.bin')).read_bytes()
    img = bytes((v & 0xE7) | (v & 8) << 1 | (v & 16) >> 1 for v in raw)
    assert img[0x30:0x30 + len(ID)] == ID, img[0x30:0x48]
    return img


IMAGE = load_image()


def in_image(name: str, data) -> None:
    """The build script's table really is in the image we ship."""
    if IMAGE.find(bytes(data)) < 0:
        raise SystemExit(f'{name}: not in the image; the sources and the image do not belong together')


def reads_all() -> bytes:
    """A program for number 5 that reads every slot the firmware writes, so that nothing is held back. It makes no sound."""
    slots = [*range(0x10, 0x30), *range(0x31, 0x40), *range(0x48, 0x50), 0x51]
    source = ['st0 diri plri diro plro sel m=2', 'st1 movm', *(f'lacc c({k:02x})' for k in slots)]
    source += [f'bioz {len(slots) + 4:02x}', 'lacc c(ff)', 'lcaa', 'lpc c*', 'idle']
    return user_program.build('READ ALL', tms57002asm.assemble('\n'.join(source))[2:], {})


def board(ms: int = 2000, stored: bytes = b'') -> Board:
    ee = bytearray([0xFF]) * 1024
    ee[0x3E8:0x3EC] = bytes([CH303 + 1, 0, 3, 3])
    ee[0x3F9] = CHDRUM + 1
    ee[user_program.BASE:user_program.BASE + len(stored)] = stored
    b = Board(IMAGE, bytes(ee))
    b.run_ms(ms)
    b.take_tx()
    return b


def cc(b: Board, ch: int, num: int, v: int, ms: float = 12) -> None:
    b.midi_in(bytes([0xB0 | ch, num, v]))
    b.run_ms(ms)


def in_program(n: int) -> Board:
    b = board(stored=reads_all() if n == B.USER_PROGRAM else b'')
    if n:
        b.midi_in(bytes([0xC0 | CH303, n]))
        b.run_ms(60 if n != B.USER_PROGRAM else 300)
    assert b.iram[0x79] == n
    return b


# ---- frames and replies ----------------------------------------------------------------------------------------------
def frames() -> list[dict]:
    r = random.Random(303)
    out = [{'fn': 'ping', 'args': [], 'hex': mon.ping().hex()}]
    for _ in range(40):
        sp, a, n = r.randrange(4), r.randrange(0x10000), r.randrange(65)
        out.append({'fn': 'peek', 'args': [sp, a, n], 'hex': mon.peek(sp, a, n).hex()})
        d = [r.randrange(256) for _ in range(r.randint(1, 4))]
        out.append({'fn': 'poke', 'args': [sp, a, d], 'hex': mon.poke(sp, a, bytes(d)).hex()})
        x, y = r.randrange(256), r.randrange(256)
        out.append({'fn': 'call', 'args': [a, x, y], 'hex': mon.call(a, x, y).hex()})
    out.append({'fn': 'romload', 'args': [], 'hex': mon.frame(0x08).hex()})
    for a, n in ((0, 258), (0x155, 1), (0x3FF, 300)):
        out.append({'fn': 'eeload', 'args': [a, n],
                    'hex': mon.frame(0x05, bytes([a & 127, a >> 7 & 127, a >> 14, n & 127, n >> 7])).hex()})
    return out


def replies() -> list[dict]:
    """Requests put to the firmware on the emulator, and its raw answers."""
    b = board()
    out = []

    def ask(req: bytes, ms: float = 250):
        b.midi_in(req)
        b.run_ms(ms)
        raw = b.take_tx()
        body = mon.replies(raw)
        assert len(body) == 1, (req.hex(), raw.hex())
        e = {'request': req.hex(), 'reply': raw.hex()}
        if body[0][0] == 0x7F:
            e['refused'] = body[0][1]
        else:
            try:
                p = mon.parse(body[0])
                e['parsed'] = {k: list(v) if isinstance(v, bytes) else v for k, v in p.items()}
            except ValueError:
                e['parsed'] = {}
        out.append(e)
    ask(mon.ping())
    ask(mon.peek(1, 0x30, 20))
    ask(mon.peek(1, 0x7FC0, 64))
    ask(mon.peek(0, 0x24, 17))
    ask(mon.peek(0, 0, 0))
    ask(mon.peek(2, 0x3E8, 18))
    ask(mon.poke(2, 0x100, bytes([0x80, 0x7F, 0xFF, 1])))
    ask(mon.peek(2, 0x100, 4))
    ask(mon.poke(3, 4 * 0x2A, bytes([0x12, 0x9A, 0xF0, 0x81])))
    ask(mon.peek(3, 4 * 0x2A, 4))
    ask(mon.poke(1, 0, b'\x01'))                       # refused: read only
    ask(mon.frame(0x55))                               # refused: no such op
    ask(mon.frame(0x08))
    return out


# ---- curves: the physical value of every table entry, worked back from the words in the image --------------------------
def curves() -> dict:
    c = B.voice_curves()
    in_image('VTAB', b''.join(x.to_bytes(4, 'big') for i, t in enumerate(c) if i != B.STEP for x in t))
    in_image('STEPTAB', [B.step_ms(v) for v in range(128)])
    in_image('LFORATE', b''.join(B.lfo_rate(v).to_bytes(2, 'big') for v in range(96)))
    q = 2.0 ** 31
    tau = lambda w: -1 / (math.log(w / q) * RATE) * 1000                                       # noqa: E731
    rise = lambda w: 0.0 if w == 0x7FFFFFFF else -1 / (math.log(1 - w / q) * RATE) * 1000      # noqa: E731
    return {
        'cutoffHz': [-math.log(1 - w / q) * RATE / (2 * math.pi) for w in c[0]],
        'feedback': [((1 << 32) - w) % (1 << 32) / q * 16 for w in c[1]],
        'depth': [w / q for w in c[2]],
        'decayMs': [tau(w) for w in c[3]],
        'glideMs': [rise(w) for w in c[4]],
        'level': [w / q * 16 for w in c[5]],
        'delayMs': [w / RATE * 1000 for w in c[7]],
        'delayFeedback': [w / q for w in c[8]],
        'stepMs': [B.step_ms(v) for v in range(128)],
        'lfoHz': [B.lfo_rate(v) / 65536 / 0.008 for v in range(96)],
    }


# ---- the drums --------------------------------------------------------------------------------------------------------
def small_808() -> list[dict]:
    """The controls of programs 1 and 3 with the 808 chosen (kit 4 here): the tables of the full 808 for the same CCs, the kick's tune
    KIT8_KK steps on (fw303.asm drum_cc)."""
    mine = {num for kit, num, *_ in B.drum_ccs() if kit == 1}
    out = []
    for kit, num, slot, law, mid in B.drum_ccs():
        if kit == 2 and num in mine:
            table = B.drum_table(law, mid)
            if num == 21:
                table = [table[min(63, i + B.KIT8_KK // 2)] for i in range(64)]
            out.append({'kit': 4, 'cc': num, 'law': law, 'mid': table[32], 'table': table, 'image': B.drum_table(law, mid)})
    return out


def drums() -> dict:
    ccs = small_808()
    for kit, num, _slot, law, mid in [*B.drum_ccs(), (3, B.SNARE_CC, None, 'level', snare_mid())]:
        ccs.append({'kit': kit, 'cc': num, 'law': law, 'mid': mid, 'table': B.drum_table(law, mid)})
    knob_cc = (30, 52, 53, 54)
    for voice, knob, _slot, law, mid in B.hit_ccs():
        kit, name = B.HIT_NAMES[voice]
        ccs.append({'kit': {'606': 1, '808': 2, 'small808': 4}[kit], 'cc': knob_cc[knob], 'law': law, 'mid': mid, 'voice': name,
                    'table': B.drum_table(law, mid)})
    for e in ccs:
        in_image(f'DRUMTAB CC {e["cc"]}', b''.join(w.to_bytes(4, 'big')[:3] for w in e.pop('image', e['table'])))
    names = [v for _, v in B.HIT_NAMES]
    rows = B.drum_map()
    in_image('DRUMMAP', [x for r in rows for x in r] + [0xFF])
    pan = B.pan_ccs()
    in_image('PANCC', [x for r in pan for x in r])
    return {
        'kitOf': list(B.KIT_OF), 'ccs': ccs, 'accentVelocity': B.MAX_ACC_VEL,
        'map': [[n, *(None if x == 0xFF else names[x] for x in xs)] for n, *xs in rows],
        'pans': [{'cc': pans.CC_PAN + i, 'voice': v, 'default': d, 'p808': bool(p[0] or p[1]), 'pmax': bool(p[2] or p[3])}
                 for i, ((v, d), p) in enumerate(zip(pans.PANS, pan))],
        'panGain': [pans.word(x) / pans.FULL for x in range(128)],
    }


def snare_mid() -> int:
    """The max 606's snare level before its pan (its own table in the image: SNTAB)."""
    return B.gen_max606.settings()[B.gen_max606.SLOTS['SLV']]


# ---- patterns ---------------------------------------------------------------------------------------------------------
def call(b: Board, pc: int, a: int) -> None:
    """Run the firmware's subroutine at pc with A = a, interrupts off."""
    b.sfr[0xA8] = 0
    b.sfr[0xE0] = a
    b.sfr[0xD0] = 0
    b.push(0xF0)
    b.push(0xFF)
    b.pc = pc
    assert b.run_until(0xFFF0, 50), hex(pc)


def patterns() -> dict:
    bass = [B.parse_pattern(p) for p in B.PATTERNS]
    in_image('PATTERNS', [x for p in bass for s in p for x in s])
    in_image('DRUMS', [x for p in B.DRUMS for x in p])
    table = bytes([0, 0, 0, 33, 33, 33, 33, 45, 45, 36, 38, 40, 43, 48, 31, 28])
    at = IMAGE.find(table)
    assert at > 0
    gen_bass = at + len(table)
    gen_seed = IMAGE[gen_bass + 1:gen_bass + 3]        # both start with LCALL gen_seed
    assert IMAGE[gen_bass] == 0x12
    gen_drums = IMAGE.find(b'\x12' + gen_seed, gen_bass + 3)
    b = board()
    rb, rd = [], []
    for n in range(1, 128):
        x, y = [], []
        for step in range(16):
            b.iram[0x0A] = step
            call(b, gen_bass, n)
            x.append([b.iram[4], b.iram[5]])
            call(b, gen_drums, n)
            y.append(b.sfr[0xE0])
        rb.append(x)
        rd.append(y)
    return {'bass': bass, 'drums': B.DRUMS, 'randomBass': rb, 'randomDrums': rd}


# ---- which control changes the running firmware acts on, and which RAM bytes hold them -----------------------------------
KEPT = [*range(0x0A, 0x0C), 0x12, *range(0x24, 0x35), 0x4E, 0x4D, *range(0x5B, 0x62), *range(0x79, 0x80),
        *range(0xC4, 0xC8), *range(0xC8, 0xCC), 0xD1, 0xD2, 0xD3, 0xD7, 0xD8, 0xD9, 0xDA, 0xDE]


def responds() -> list[dict]:
    """Per program and channel: the CCs that change a kept RAM byte or write a DSP coefficient (the raw copies of the panel's
    values, slots 20-2F, count only for 2B and 2C: the drive and the output level, which have no other slot)."""
    out = []
    for prog in [*range(B.NPROG), B.USER_PROGRAM, B.DUO_PROGRAM]:
        base = in_program(prog)
        base.dsp.writes.clear()
        for ch in (CH303, CHDRUM):
            ram, dsp = {}, {}
            for num in range(128):
                b = copy.deepcopy(base)
                addrs, slots = set(), set()
                for v in (127, 0, 70, 1):
                    before = bytes(b.iram)
                    cc(b, ch, num, v, 4)
                    addrs |= {a for a in KEPT if b.iram[a] != before[a]}
                slots = {a for a, _ in b.dsp.writes if not 0x20 <= a <= 0x2F or a in (0x2B, 0x2C)}
                if addrs:
                    ram[num] = sorted(addrs)
                if slots:
                    dsp[num] = sorted(slots)
            out.append({'program': prog, 'channel': '303' if ch == CH303 else 'drum', 'ram': ram, 'dsp': dsp})
    return out


def ram_sweep() -> dict:
    """{CC: [the kept RAM bytes it changed, {address: [the byte after value 0, 1 .. 127]}]}: program 0, the 303's channel."""
    out = {}
    base = board()
    for num in [*range(70, 91), 92, 94, 95, 102, 103, *range(105, 117), 119]:
        b = copy.deepcopy(base)
        seen = []
        for v in range(128):
            cc(b, CH303, num, v, 3)
            seen.append(bytes(b.iram[a] for a in KEPT))
        out[num] = {str(a): [s[i] for s in seen] for i, a in enumerate(KEPT) if len({s[i] for s in seen} | {base.iram[a]}) > 1}
    return out


def pan_ram() -> dict:
    """The RAM bytes that keep the drum channel's hit knobs and pans: {program: {address: byte after 70 to every drum CC}}."""
    out = {}
    for prog in (1, 2, 3, 4):
        b = in_program(prog)
        start = {a: b.iram[a] for a in KEPT}
        for num in range(20, 81):
            cc(b, CHDRUM, num, 70, 4)
        out[prog] = {'start': {str(a): start[a] for a in KEPT if a >= 0x5B},
                     'after': {str(a): b.iram[a] for a in KEPT if b.iram[a] != start[a]}}
    return out


# ---- setups ------------------------------------------------------------------------------------------------------------
def setups() -> dict:
    in_image('SNDTAB', [x for r in B.SOUND for x in r])
    b = board(stored=reads_all())
    r = random.Random(3)
    slots = []
    for n in range(5):                                 # 3: the 808 in program 1; 4: the program in the EEPROM
        for num in [*range(70, 88), 89, 90, 92, 94, 95, 102, 103, *range(105, 115)]:
            cc(b, CH303, num, r.randrange(128), 5)
        if n:
            cc(b, CH303, 115, r.randrange(1, 128), 5)
        cc(b, CH303, 119, 127 if n == 3 else 0, 30)
        b.midi_in(bytes([0xC0 | CH303, (0, 2, 4, 7, 5)[n]]))
        b.run_ms(300)
        cc(b, CH303, 117, n, 1000)
        slots.append({'slot': n, 'bytes': b.ee.mem[48 * n:48 * n + len(B.SOUND) + 2].hex(),
                      'ram': bytes(b.iram).hex()})
        assert B.slot_bytes(list(b.ee.mem[48 * n + 1:48 * n + 1 + len(B.SOUND)])).hex() == slots[-1]['bytes']
    return {'sound': B.SOUND, 'size': B.SLOT_SIZE, 'mark': B.SLOT_MARK, 'sum0': B.SLOT_SUM0, 'slots': slots}


def display() -> list[dict]:
    """The display's RAM (0x44-0x52) with something known on it, and who has the digits (0x3F)."""
    out = []
    b = board()

    def shot(what):
        out.append({'what': what, 'ram': bytes(b.iram[0x44:0x53]).hex(), 'mode': b.iram[0x3F]})
    shot('idle')
    b.midi_in(bytes([0x90, 45, 100]))
    b.run_ms(30)
    shot('note 45')
    b.midi_in(bytes([0x80, 45, 0]))
    b.run_ms(30)
    b.press(B.KEYCODES['EQ LO'], 80, 20)
    shot('CU label')
    b.run_ms(1000)
    cc(b, 0, 70, 105, 30)
    shot('CU 105')
    for _ in range(5):
        b.press(B.KEYCODES['EDIT A'], 80, 80)
    b.run_ms(3000)
    shot('a value stays')
    b.press(B.KEYCODES['ENGINE L'], 80, 20)
    shot('Pr label')
    b.press(B.KEYCODES['IN/OUT'], 80, 20)
    b.midi_in(bytes([0xB0, 115, 77]))
    b.run_ms(40)
    shot('running, random bass')
    b.run_ms(11000)
    for n in range(24):                                # nobody touches it: the steps, whatever they show
        b.run_ms(73)
        shot(f'steps {n}')
    b.press(B.KEYCODES['IN/OUT'], 80, 1300)
    shot('stopped: the page')
    b.midi_in(bytes([0xC0, 1]))
    b.run_ms(100)
    while B.PAGES[b.iram[0x4C]].label != 'bo':
        b.press(B.KEYCODES['EDIT B'], 80, 80)
    shot('bo label')
    return out


def stored_program() -> dict:
    """Program 5: the bytes and messages of tests/user_program.py for a real program, and what the firmware makes of them."""
    m = json.loads((FW / 'tests/mono101.json').read_text(encoding='utf-8'))
    words = [int(w, 16) for w in m['program']]
    coefs = {int(k, 16): int(v, 16) for k, v in m['presets']['bass'].items()}
    data = user_program.build('MONO101', words[2:], coefs)
    messages = user_program.store(data)
    b = board()
    good = lambda: bool(b.iram[0x23] & 2)                                                      # noqa: E731
    states = [good()]
    for x in messages:
        b.midi_in(x)
        b.run_ms(250 if x is messages[-1] else 60)
        b.take_tx()
        if x in (messages[0], messages[-2], messages[-1]):
            states.append(good())
    assert states == [False, False, False, True], states
    return {'base': user_program.BASE, 'size': user_program.SIZE, 'name': 'MONO101', 'words': m['program'],
            'coefs': {f'{k:02x}': f'{v:08x}' for k, v in coefs.items()}, 'data': data.hex(), 'messages': [x.hex() for x in messages],
            'remove': user_program.remove().hex()}


def main() -> None:
    boot = board()
    v = {
        'files': {name: digest for digest, name in (x.split() for x in (FW / 'firmware/SHA256SUMS').read_text().splitlines())},
        'image': hashlib.sha256(IMAGE).hexdigest(), 'id': IMAGE[0x30:IMAGE.index(b' ', 0x30 + len(ID))].decode(),
        'frames': frames(), 'replies': replies(), 'curves': curves(), 'drums': drums(), 'patterns': patterns(),
        'pages': [dict(label=p.label, slot=p.slot, max=p.max, eeprom=p.eeprom, virtual=p.virtual, signed=p.signed,
                       programs=[n for n in range(B.NPROG + 2) if B.page_programs(p) >> n & 1]) for p in B.PAGES],
        'keycodes': B.KEYCODES, 'ledBits': B.LED_BITS, 'ladder': [B.ladder_led(s) for s in range(16)],
        'ladderEnds': B.LADDER_ENDS, 'font': {c: B.char_seg(c) for c in map(chr, range(0x20, 0x80))}, 'half': list(B.HALF),
        'defaults': {'ram': bytes(boot.iram).hex(), 'ui': B.UI_DEFAULTS[:17], 'osc2': B.O2_DEFAULTS},
        'stored': stored_program(),
        'vmap': {70 + k: s for k, (s, _) in B.VMAP.items()},
        'setups': setups(), 'display': display(), 'ramSweep': ram_sweep(), 'drumRam': pan_ram(), 'responds': responds(),
    }
    text = json.dumps(v, separators=(',', ':'))
    (HERE / 'vectors.json').write_text(text + '\n', encoding='utf-8', newline='\n')
    print(f'vectors.json: {len(text)} bytes, image {v["image"][:16]}')


if __name__ == '__main__':
    main()
