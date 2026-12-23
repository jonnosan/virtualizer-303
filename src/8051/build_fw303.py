"""Build the DSP1000P firmware 3.03 image: the tables that fw303.asm includes, and the assembly. ../../build.py calls build().

Steps:
1. generate phinc.inc (tables.py, the phase-increment table), boot57.inc (boot57.asm, the TMS57002 boot program, assembled
   with tms57002asm.py), font303.inc (the seven-segment character table, from SEGS below), ui303.inc (the panel's page,
   button and light tables, from PAGES, BUTTONS, LED_BITS and LADDER_ENDS below) and voice303.inc (the five DSP programs,
   their start values, the parameter curves, the drum kits, the patterns, the tempo and LFO tables);
2. assemble fw303.asm with sdas8051 and sdld (from SDCC);
3. lay it into a 32 KB image, the unused rest 0xFF (an erased EPROM's value), refusing anything at or above 0x8000;
4. exchange data bits 3 and 4 of every byte for the chip image: the board crosses those two data lines, so the EPROM must
   hold the bytes that way round.

build() returns (the image as the CPU sees it, the image for the chip, the listing, the symbols).
"""
from __future__ import annotations

import functools
import math
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
from typing import NamedTuple

HERE = pathlib.Path(__file__).resolve().parent
DSP = HERE.parent / 'dsp'
sys.path.insert(0, str(DSP))
import gen_max606  # noqa: E402
import pans  # noqa: E402
import tables  # noqa: E402

# the board crosses the EPROM's data lines D3 and D4 (its own inverse)
SWAP = bytes((i & 0xE7) | ((i >> 1) & 0x08) | ((i << 1) & 0x10) for i in range(256))

SIZE = 0x8000
FILL = 0xFF
BOOTLEN = 258

# ---- the display font ------------------------------------------------------------------------------------------
# Common anode, a 0 bit lights a segment; bit 0-6 = segments a-g (a top, then clockwise, g the middle bar), bit 7 = the
# decimal point. The half digit (bank 0x44) is wired differently: its four codes are listed as bytes.
HALF = bytes([0xFF, 0xE0, 0xA6, 0xA0])  # the half digit: blank, 1, -, -1
# ASCII 0x20-0x7F -> lit segments: the usual seven-segment shapes.
# A character not listed is blank. Upper and lower case are the same shape unless both are listed.
SEGS = {
    ' ': '', '-': 'g', '_': 'd',
    '0': 'abcdef', '1': 'bc', '2': 'abdeg', '3': 'abcdg', '4': 'bcfg', '5': 'acdfg', '6': 'acdefg', '7': 'abc',
    '8': 'abcdefg', '9': 'abcfg',
    'A': 'abcefg', 'a': 'abcdeg', 'B': 'cdefg', 'C': 'adef', 'c': 'deg', 'D': 'bcdeg', 'E': 'adefg', 'F': 'aefg',
    'G': 'acdef', 'H': 'bcefg', 'h': 'cefg', 'I': 'ef', 'i': 'c', 'J': 'bcde', 'L': 'def', 'N': 'ceg', 'O': 'abcdef',
    'o': 'cdeg', 'P': 'abefg', 'R': 'eg', 'S': 'acdfg', 'T': 'defg', 'U': 'bcdef', 'u': 'cde',
}


def seg(segments: str, dp: bool = False) -> int:
    """The segment byte (0 = lit) for segment letters a-g, with the decimal point if dp."""
    v = 0xFF
    for c in segments:
        v &= ~(1 << 'abcdefg'.index(c))
    return v & 0x7F if dp else v


def char_seg(ch: str) -> int:
    """The segment byte for one ASCII character, as the CHARS table has it."""
    if ch in SEGS:
        return seg(SEGS[ch])
    other = ch.swapcase()
    return seg(SEGS[other]) if other in SEGS else 0xFF


def font_inc() -> str:
    chars = [char_seg(chr(c)) for c in range(0x20, 0x80)]
    lines = ['CHARS:                                  ; ASCII 0x20-0x7F -> segments (0 = lit), build_fw303.SEGS']
    for i in range(0, 96, 16):
        lines.append('        .db     ' + ','.join(f'0x{v:02X}' for v in chars[i:i + 16]) +
                     f'   ; 0x{0x20 + i:02X}')
    lines.append('HALF:                                   ; the half digit: blank, 1, -, -1')
    lines.append('        .db     ' + ','.join(f'0x{v:02X}' for v in HALF))
    return '\n'.join(lines) + '\n'


# ---- the panel UI: fixed in the EPROM, read by fw303.asm from these two ROM tables: change the UI here and rebuild ------
# The key codes: one row bit + one column bit of the key matrix, as the scan reads them.
KEYCODES = {'EFFECT': 0x28, 'VARIATION': 0x24, 'EDIT A': 0x18, 'EDIT B': 0x14, 'EQ LO': 0x12, 'EQ HI': 0x11,
            'ENGINE L': 0x42, 'ENGINE R': 0x41, 'IN/OUT': 0x22, 'STORE': 0x21}


class Page(NamedTuple):
    label: str          # two characters, shown on the two full digits (the half digit blank)
    slot: int           # the DSP coefficient (0x20-0x30, the CC 70-86 slots); with eeprom: the offset from 0x3E8
    max: int            # the range is 0..max
    eeprom: bool        # True: the page edits the EEPROM settings byte 0x3E8 + slot, not a coefficient
    name: str           # for people
    virtual: bool = False   # not a coefficient or settings byte: fw303.asm's virt_get / virt_set, slot = which
    signed: bool = False    # shown as value - max // 2 (with a minus sign)
    marks: bool = False     # 0..7, and bits 7 and 6 mark a random pattern or a setup slot's state (fw303.asm ui_drawv)


PAGES = [
    Page('CU', 0x20, 127, False, 'cutoff'),
    Page('rE', 0x21, 127, False, 'resonance'),
    Page('En', 0x22, 127, False, 'env mod'),
    Page('dE', 0x23, 127, False, 'decay'),
    Page('AC', 0x2D, 127, False, 'accent depth: how far an accent opens the filter (CC 83)'),
    Page('dt', 0x24, 127, False, 'delay time'),
    Page('Fb', 0x25, 127, False, 'delay feedback'),
    Page('dL', 0x30, 127, False, 'delay level (CC 86)'),
    Page('UA', 0x26, 1, False, 'waveform'),
    Page('SL', 0x27, 127, False, 'slide time'),
    Page('LE', 0x28, 127, False, 'level'),
    Page('dr', 0x2B, 127, False, 'drive'),
    Page('SU', 8, 1, False, 'second oscillator wave: 0 saw, 1 square (program 0)', True),
    Page('SE', 9, 48, False, 'second oscillator semitones, -24..+24', True, True),
    Page('Sd', 10, 100, False, 'second oscillator detune, -50..+50 cents', True, True),
    Page('So', 11, 127, False, 'second oscillator level on OUT R', True),
    Page('SF', 12, 127, False, 'second oscillator level into the filter', True),
    Page('Pr', 0, 10, False, 'program: 0 303, 1 303-lite saw + 606, 2 808, 3 303-lite square + 606, 4 max 606, 5 stored, 6 808 + 606, 7 = 1 and 8 = 3 with the 808, 9 = 0 in FX mode, 10 = 0 as a gate for the input', True),
    Page('bP', 1, 8, False, 'bass pattern', True, marks=True),
    Page('dP', 2, 8, False, 'drum pattern', True, marks=True),
    Page('bo', 13, 1, False, 'the drum box of programs 1 and 3: 0 606, 1 808', True),
    Page('dS', 3, 8, False, 'delay sync, 0 = free', True),
    Page('tE', 4, 199, False, 'tempo, BPM', True),
    Page('rc', 5, 7, False, 'saved setups: ENGINE R loads, STORE saves; 0 = the power-on sound', True, marks=True),
    Page('In', 6, 127, False, 'live input level', True),
    Page('Fh', 7, 1, False, 'FX mode: the VCA open, the oscillator off', True),
    Page('Ch', 0, 16, True, 'MIDI channel (0 = off)'),
    Page('dC', 1, 16, True, 'drum MIDI channel 1-16 (EEPROM 0x3F9)'),
]
# The other coefficients of 0x29-0x2F (CC 79, 80, 82, 84, 85) have no page: one line each here adds them. Of the accent's
# two amounts CC 83 (depth) has the page: at 0 / 127 an accented note's spectral centroid is 490 / 1350 Hz; CC 80 (level)
# moves the note's level by 2.6 dB and not its tone (simulator, default sound).

ACTIONS = {'down': 1, 'up': 2, 'jump': 3, 'toggle': 4, 'run': 5, 'bass': 6, 'drums': 7, 'store': 8}      # 0 = none (a key not in BUTTONS: wake only)
def _page(label: str) -> int:
    return [p.label for p in PAGES].index(label)


# (key, action, argument: a page index. jump, toggle and store go to it; for every key: in a program that does not use that
# page the key shows "no" and does nothing, so the keys that always work name Pr, which every program has)
BUTTONS = [
    ('EDIT A', 'down', _page('Pr')),        # previous page the program uses; down from the first goes to the last
    ('EDIT B', 'up', _page('Pr')),          # next page; up from the last goes to the first
    ('EQ LO', 'jump', 0),           # cutoff
    ('EQ HI', 'jump', 1),           # resonance
    ('ENGINE R', 'toggle', _page('UA')),    # waveform: 0 <-> its max, selected and shown; on the rc page: load
    ('IN/OUT', 'run', _page('Pr')),         # sequencer start / stop
    ('EFFECT', 'bass', _page('bP')),        # a new random bass pattern
    ('VARIATION', 'drums', _page('dP')),    # a new random drum pattern
    ('ENGINE L', 'jump', _page('Pr')),   # the program page
    ('STORE', 'store', _page('rc')),     # the setups page; pressed there, saves to the slot shown
]
# ---- the lights (fw303.asm led_poll) --------------------------------------------------------------------------------------
# Which bit lights what (a 0 bit lights), as found on a real unit. The other bits of 0x47-0x49 light nothing seen (0x47: none at all).
LED_BITS = {'EQ HI': (0x48, 0), 'EQ LO': (0x48, 1), 'EDIT B': (0x48, 2), 'EDIT A': (0x48, 3),
            'STORE': (0x49, 0), 'IN/OUT': (0x49, 1), 'VARIATION': (0x49, 2), 'EFFECT': (0x49, 3), 'ENGINE R': (0x49, 4),
            'ENGINE L': (0x49, 5)}
# The ladders: bank -> what its bits 0 and 7 are: L / R = the left / right one, B / T = its bottom / top (those between: in order)
LADDER_ENDS = {0x4A: ('RB', 'RT'), 0x4B: ('LB', 'LT')}
# led_poll's lights, in the order of its bits: the beat, a random bass pattern, a random drum pattern, a used slot on show, the
# program page, the cutoff page, the resonance page on show
LIGHTS = ('IN/OUT', 'EFFECT', 'VARIATION', 'STORE', 'ENGINE L', 'EQ LO', 'EQ HI')


def ladder_led(step: int) -> tuple[int, int]:
    """(bank, bit) of the LED for step 0-15: 1-8 up the left ladder, 9-16 up the right one."""
    side, n = 'LR'[step >> 3], step & 7
    bank, ends = next((b, e) for b, e in LADDER_ENDS.items() if e[0][0] == side)
    assert {e[1] for e in ends} == {'B', 'T'} and ends[1][0] == side, ends
    return bank, n if ends[0][1] == 'B' else 7 - n


def _masks(banks: tuple[int, int], bank: int, bit: int) -> str:
    assert bank in banks and 0 <= bit <= 7, (bank, bit)
    return ','.join(f'0x{0xFF & ~(1 << bit) if b == bank else 0xFF:02X}' for b in banks)


def led_inc() -> str:
    lines = [f'LEDTAB_N = {len(LIGHTS)}', 'LEDTAB:                                 ; masks for banks 0x48, 0x49 (LIGHTS, LED_BITS)']
    lines += [f'        .db     {_masks((0x48, 0x49), *LED_BITS[k])}               ; {k}' for k in LIGHTS]
    lines.append('LADTAB:                                 ; per step: banks 0x4A, 0x4B (LADDER_ENDS)')
    lines += [f'        .db     {_masks((0x4A, 0x4B), *ladder_led(s))}               ; step {s + 1}' for s in range(16)]
    return '\n'.join(lines) + '\n'


PAGE_SIZE = 6                       # bytes of a page entry: label 1, label 2, slot, max, programs, flags
BUTTON_SIZE = 3                     # key code, action, argument


def page_programs(p: Page) -> int:
    """Bit n: MIDI program n responds to the page. A coefficient page: the program reads the coefficient the 8051 writes
    for it. The others by what fw303.asm does with them. Program 5, the one in the EEPROM, has program 0's pages; 6 has no controls there."""
    n = _rom_page_programs(p)
    duo = p.eeprom or p.label in ('Pr', 'tE', 'rc', 'bP', 'dP')                 # program 6: bP is the 808's drum pattern
    return n | (n & 1) << USER_PROGRAM | duo << DUO_PROGRAM


def _rom_page_programs(p: Page) -> int:
    if p.eeprom or p.label in ('Pr', 'tE', 'rc'):
        return (1 << NPROG) - 1
    if p.label == 'bo':
        return sum((KIT_OF[n] == 1) << n for n in range(NPROG))
    if p.label == 'dP':
        return sum((KIT_OF[n] != 0) << n for n in range(NPROG))
    if p.label == 'bP' or not p.virtual:                                        # c(10): the note, so a 303 voice
        slot = 0x10 if p.virtual else VMAP.get(p.slot - 0x20, (0, 0))[0] or p.slot
        return sum((slot in program_reads(n)) << n for n in range(NPROG))
    slot = {'dS': 0x48, 'In': 0x4B, 'Fh': 0x4C}.get(p.label, 0x4D)              # 0x4D: the second oscillator's five pages
    assert slot in program_reads(0), p
    return 1                                                                    # program 0 only


def page_bytes(p: Page) -> bytes:
    flags = (0x80 if p.eeprom else 0x40 if p.virtual else 0) | (0x20 if p.signed else 0) | (0x10 if p.marks else 0)
    return bytes([ord(p.label[0]), ord(p.label[1]), p.slot, p.max, page_programs(p), flags])


def button_bytes(key: str, action: str, arg: int) -> bytes:
    return bytes([KEYCODES[key], ACTIONS[action], arg])


def check_ui() -> None:
    """The limits fw303.asm's UI code relies on. (A settings page's slot 1 is the drum channel: EEPROM 0x3F9, min 1.)"""
    if not 1 <= len(PAGES) <= 40:
        raise SystemExit(f'{len(PAGES)} pages: 1..40 (PAGE x 6 must fit a byte)')
    for p in PAGES:
        if len(p.label) != 2 or any(char_seg(c) == 0xFF for c in p.label):
            raise SystemExit(f'page {p}: the label needs two characters the font has')
        if not (0 <= p.slot <= 13 if p.virtual else 0 <= p.slot <= 3 if p.eeprom else 0x20 <= p.slot <= 0x30):
            raise SystemExit(f'page {p}: slot out of range')
        if not 1 <= p.max <= (199 if p.virtual else 127):
            raise SystemExit(f'page {p}: max 1..127 (value << 24 stays a positive fraction)')
    seen = set()
    for key, action, arg in BUTTONS:
        if key in seen or action not in ACTIONS or not 0 <= arg < len(PAGES):
            raise SystemExit(f'button {key}: bad entry')
        seen.add(key)


def ui_inc() -> str:
    check_ui()
    lines = [f'PAGES_N = {len(PAGES)}', *(f'PAGE_{k.upper()} = {_page(k)}' for k in ('rc', 'Pr', 'CU', 'rE', 'bP')),
             'PAGES:                                  ; label 1, label 2, slot, max, programs, flags (build_fw303.PAGES)']
    for i, p in enumerate(PAGES):
        lines.append('        .db     ' + ','.join(f'0x{v:02X}' for v in page_bytes(p)) + f'   ; P{i} {p.label} {p.name}')
    lines.append('BUTTONS:                                ; key code, action, argument; 0 ends (build_fw303.BUTTONS)')
    for key, action, arg in BUTTONS:
        lines.append('        .db     ' + ','.join(f'0x{v:02X}' for v in button_bytes(key, action, arg)) +
                     f'          ; {key}: {action} {arg}')
    lines.append('        .db     0x00')
    return '\n'.join(lines) + '\n' + led_inc()


def boot57_words() -> list[int]:
    """boot57.asm assembled: ST0, ST1 and the instructions (no padding; the 8051 sends zero words up to 258)."""
    import tms57002asm
    w = tms57002asm.assemble((DSP / 'boot57.asm').read_text())
    if not 3 <= len(w) <= 255:             # dsp_boot counts its words, and the zero words after them, in one register each
        raise SystemExit(f'boot57: {len(w)} words, expected 3..255')
    return w


def boot57_inc(words: list[int]) -> str:
    lines = [f'BOOT57_N = {len(words)}', 'BOOT57:                                 ; boot57.asm, 3 bytes a word, MSB first']
    for i, w in enumerate(words):
        b0, b1, b2 = w.to_bytes(3, 'big')
        lines.append(f'        .db     0x{b0:02X},0x{b1:02X},0x{b2:02X}                ; {i}')
    return '\n'.join(lines) + '\n'


# ---- the 303 voice: the parameter curves and the CC / page -> coefficient map ------------------------------------------
# VMAP: for panel slot 0x20 + i (CC 70 + i) the voice coefficient it drives and the curve (0 = none; the raw slot
# 0x20 + i is written too where the program reads it). The curves are 128 Q31 words, VTAB[curve][value]; the switch (STEP)
# is not in VTAB: fw303.asm voice_param makes its two values.
STEP = 6
VMAP = {0: (0x14, 0), 1: (0x15, 1), 2: (0x17, 2), 3: (0x1A, 3), 6: (0x36, 6), 10: (0x3F, 2), 7: (0x18, 4), 8: (0x13, 5), 9: (0x19, 3),
        4: (0x48, 7), 5: (0x49, 8), 13: (0x33, 2), 14: (0x32, 4), 15: (0x31, 4), 16: (0x4A, 2)}       # CC 83 accent depth, CC 84 discharge, CC 85 charge
# the panel's power-up values (0-127) for the slots 0x20 + i (CC 70 + i): cutoff, resonance, env mod, filter decay, delay time,
# delay feedback, wave, slide, level, amplitude decay, accent level, drive (8 = unity), output level, accent depth, discharge,
# charge; then CC 86, the delay level
UI_DEFAULTS = [50, 60, 70, 60, 70, 40, 0, 60, 100, 110, 50, 8, 127, 40, 105, 95,
               0]
O2_DEFAULTS = {89: 127, 90: 52, 92: 26, 94: 64, 95: 0}          # the second oscillator's, as CC values (fw303.asm o2_defaults)


def _exp(v: int, lo: float, hi: float) -> float:
    return lo * (hi / lo) ** (v / 127)


def voice_curves():
    """The curves as lists of 128 Q31 words (../dsp/coefs.py's coefficient maths)."""
    import tb303 as V
    cut = [V.g_coef(_exp(v, 40.0, 8000.0)) for v in range(128)]                  # cutoff 40 Hz .. 8 kHz
    res = [V.kneg_coef(6.0 * v / 127) for v in range(128)]                          # feedback k 0 .. 6 (rings from ~4.2)
    env = [V.q31(v / 127) for v in range(128)]                                      # envelope / accent depth 0 .. 1 = 4 octaves
    dec = [V.decay_coef(_exp(v, 0.03, 4.0)) for v in range(128)]                    # decay 30 ms .. 4 s (time constant)
    gl = [V.FULL] + [V.glide_coef(_exp(v, 0.005, 1.0)) for v in range(1, 128)]      # 0 = jump, then 5 ms .. 1 s
    lev = [V.q31(0.0625 * v / 127) for v in range(128)]                             # AMP 0 .. 1/16 (x16 into the clip)
    step = [0] + [V.FULL] * 127                                                      # a switch: 0 = off, 1.. = on
    dt = [1] + [round(_exp(v, 0.005, 1.5) * 46875) for v in range(1, 128)]          # delay time in samples, 5 ms .. 1.5 s
    fb = [V.q31(0.9 * v / 127) for v in range(128)]                                  # delay feedback 0 .. 0.9
    return [cut, res, env, dec, gl, lev, step, dt, fb]


def curve_code(c: int) -> int:
    """VMAP's byte for voice_curves()[c]: its place in VTAB, 0x80 for the switch."""
    return 0x80 if c == STEP else c - (c > STEP)


# ---- a saved setup (fw303.asm slot_poll): (IRAM address, largest value) in the order saved --------------------------------
# STEPMS is saved less 50; of SEQSP and SEQF only the pattern (bits 4-6), of SEQF also bit 7, the kit of programs 1 and 3 (0 = 606,
# as in setups from before there was a choice). Not saved: MIDI channels (settings of their own),
# drum knobs and pans (most live in the DSP only), FX mode, running, held notes.
SOUND = [(0x79, 6), (0x7A, 1), (0x7B, 48), (0x7C, 100), (0x7D, 127), (0x7E, 127),      # PROG, the second oscillator
         (0x7F, 127), *((0x24 + i, 127) for i in range(17)),                           # INLEV; VALS, DLVL
         (0xC4, 128), (0xC5, 128), (0xC6, 8), (0x12, 200), (0x0A, 0x70), (0x0B, 0xF0),  # BSEED DSEED DSYNC STEPMS SEQSP SEQF
         (0xD1, 0xD4), (0xD2, 127), (0xD3, 127), (0xD7, 127),                          # LFO 1: target and shape, rate, depth, base
         (0xD8, 0xD4), (0xD9, 127), (0xDA, 127), (0xDE, 127)]                          # LFO 2
SLOT_SIZE, SLOT_MARK, SLOT_SUM0 = 48, 0xD5, 0x5A


def slot_bytes(values: list[int], mark: int = SLOT_MARK) -> bytes:
    """A setup slot's bytes for SOUND's values, as fw303.asm writes them."""
    assert len(values) == len(SOUND)
    s = SLOT_SUM0
    for v in values:
        s = ((s << 1 | s >> 7) + v) & 0xFF
    return bytes([mark, *values, s])


def V303_CONST(slot: int) -> int:
    import tb303
    return tb303.constants()[slot]


# 16 steps each: a note name (C1 = 24, "-" = rest), then ! = accent and ~ = slide into the next note
PATTERNS = [
    'A1 - A1 A2! - C2~ D2 - A1 - E2! - G1 - A1~ A2',
    'A1 A1 A2 A1! C2 A1 A2! A1 A1 G1~ A1 E2! A1 A2~ G2 E2',
    'A1! - - A1 - - A2~ A1 - A1! - - C2~ D2 - E2',
    'A1~ A2~ A1 - A1! - G1~ A1 - C2 - A1! - E2~ D2 C2',
    'A1 - A2 - A1 - A2 - G1 - G2 - E1! - E2~ G2',
    'A1! A1 A1 A2~ A1 A1 C3! A1 A1 A2 A1! A1 G2~ E2 D2 C2',
    'E2~ E2 - A1! - A1 A2! - D2~ C2 - A1 - G1! A1~ A2',
    'A1 - - - A1! - - - C2 - - - G1~ A1 E2! -',
]
_NOTES = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}


def parse_pattern(text: str) -> list[tuple[int, int]]:
    out = []
    for tok in text.split():
        if tok == '-':
            out.append((0, 0))
            continue
        flags = ('!' in tok) | (('~' in tok) << 1)
        name = tok.rstrip('!~')
        semi = _NOTES[name[0]] + ('#' in name)
        out.append((12 * (int(name[-1]) + 1) + semi, int(flags)))
    assert len(out) == 16, text
    return out


def step_ms(v: int) -> int:
    """CC 105: 0 = 60 BPM, 127 = 240 BPM, linear in BPM; ms per 16th."""
    return round(15000 / (60 + 180 * v / 127))


PROGRAMS = ('303 (tb303.asm)', '303-lite saw + 606 (tb303x606.asm)', '808 (tb808.asm)',
            '303-lite square + 606 (tbsq606.asm)', 'max 606 (tbmax606.asm)')   # by MIDI program number
NPROG = len(PROGRAMS)
USER_PROGRAM = 5                            # the one in the EEPROM (fw303.asm p5_load, tests/user_program.py)
DUO_PROGRAM = 6                             # 808 kit on OUT L, 606 kit on OUT R: made from program 1's words (fw303.asm duo_load)
# program -> drum kit: 0 none, 1 the 606 (programs 1 and 3), 2 the 808, 3 max 606. fw303.asm get_kit.
KIT_OF = (0, 1, 2, 1, 3, 0, 1)


def source(mode: int) -> str:
    """The .asm text of MIDI program `mode`."""
    import gen_808
    import gen_duo606
    import gen_lite606
    import gen_sq606
    import tb303
    if mode == DUO_PROGRAM:
        return gen_duo606.build()
    return [tb303.SOURCE.read_text, gen_lite606.build, lambda: gen_808.build()[0], gen_sq606.build,
            lambda: gen_max606.build()[0]][mode]()


def program_words(mode: int, swapped: bool = False) -> list[int]:
    """The words of MIDI program `mode`, trailing zero words trimmed (the 8051 sends those). swapped: OUT L and OUT R
    exchanged, for listening tests on one output; never in the image."""
    import tms57002asm as H
    src = source(mode)
    if swapped:
        src = src.replace('so0_l', 'so0_x').replace('so0_r', 'so0_l').replace('so0_x', 'so0_r')
    w = H.words(src)
    while w and w[-1] == 0:
        w.pop()
    if not 3 <= len(w) <= 258:
        raise SystemExit(f'program {mode}: {len(w)} words')
    return w


def duo_inc(one: list[int]) -> list[str]:
    """What duo_load and duo_init need to make program 6 (gen_duo606.py) from program 1's words `one` and start values. Checked here."""
    import gen_duo606 as D
    import tms57002asm as H
    want = H.assemble(D.build())
    kit = len(H.assemble('st0 diri plri diro plro sel m=2\nst1 movm\n' + D.G.kit())) - 2
    at = len(one) - 5 - kit
    pad = len(want) - 2 - 1 - 2 * kit - 5
    saom, last = want[2 + pad], want[2 + pad + kit]
    moved = [w + D.KIT_UP if w & 0xFF >= D.KIT_LOW else w for w in one[at:at + kit - 1]]
    assert one[:2] + [0] * pad + [saom] + moved + [last] + one[at:] == want and 0 < pad and kit < 256
    start = sorted(vinit(1))
    first = next(i for i, s in enumerate(start) if s >= D.KIT_LOW)
    reads_ = reads(D.build())
    assert {s for s in reads_ if s < D.KIT_LOW} == {0x16, 0x45}, 'duo_init writes these two'
    assert reads_ - {0x16, 0x45} == {s + up for s in start[first:] for up in (0, D.KIT_UP)}
    lines = [f'DUO_PAD = {pad}', f'DUO_N = {kit - 1}', f'DUO_KIT = VOICE2 + {3 * at}', f'DUO_REST = {len(one) - at}', f'KIT_UP = 0x{D.KIT_UP:02X}',
             f'KIT_LOW = 0x{D.KIT_LOW:02X}', f'DUO_INIT = VINIT2 + {5 * first}', f'DUO_INIT_N = {len(start) - first}']
    for name, w in (('SAOM', saom), ('OUTL', last)):
        lines += [f'DUO_{name}{i} = 0x{b:02X}' for i, b in enumerate(w.to_bytes(3, 'big'))]
    return lines


def voice_words() -> list[int]:
    """Program 0."""
    return program_words(0)


# 16 drum steps each: bit 0 kick, 1 snare, 2 closed hat, 3 open hat, 4 clap (played by the max 606 only); a 16-character row for each
def _drums(kick: str, snare: str, closed: str, opened: str, clap: str = '.' * 16) -> list[int]:
    rows = (kick, snare, closed, opened, clap)
    assert all(len(r) == 16 for r in rows), rows
    return [sum((r[i] == 'x') << bit for bit, r in enumerate(rows)) for i in range(16)]


DRUMS = [
    _drums('x...x...x...x...', '....x.......x...', 'x.x.x.x.x.x.x.x.', '......x.......x.'),
    _drums('x...x...x...x...', '....x.......x...', 'xx.xxx.xxx.xxx.x', '..x...x...x...x.', '....x.......x...'),
    _drums('x.....x.x.......', '....x.......x...', 'x.x.x.x.x.x.x.x.', '................'),
    _drums('x...x...x...x...', '................', '..x...x...x...x.', '................', '....x.......x...'),
    _drums('x.........x.....', '....x.......x..x', 'x.xxx.xxx.xxx.xx', '................'),
    _drums('x..x..x...x..x..', '....x.......x...', 'xxxxxxxxxxxxxx.x', '..............x.'),
    _drums('x.x.......xx....', '....x.......x...', 'x.x.x.x.x.x.x.x.', '................'),
    _drums('x...x...x...x.x.', '....x..x.x..x.xx', '................', 'x.x.x.x.x.x.x.x.'),
]


def reads(source: str) -> set[int]:
    """The coefficient slots a program's code reads in every sample (tms57002asm.reads)."""
    import tms57002asm
    return tms57002asm.reads(tms57002asm.words(source)[2:])


# HITTAB numbers: 606 0-3, the hats of the small kit as an 808 4-5, the 808's 6-16, then max 606's voices normal (17-24) and accented
# (25-32)
HIT_808 = ('kick', 'snare', 'clap', 'closed', 'open', 'cowbell', 'lt', 'mt', 'ht', 'claves', 'rim')
HIT_NAMES = [('606', v) for v in ('kick', 'snare', 'closed', 'open')] + [('small808', v) for v in ('closed', 'open')] + \
    [('808', v) for v in HIT_808] + \
    [(k, v) for k in ('max', 'maxacc') for v in gen_max606.VOICES]
MAX_ACC_STEP = len(gen_max606.VOICES)       # accented record = normal record + this
MAX_ACC_VEL = 112                           # max 606: a velocity of this or more plays the accented hit
DRUM_NOTES = [36, 38, 39, 42, 46, 56, 41, 45, 48, 75, 37, 43, 49, 51]
_NOTE_VOICE = {36: 'kick', 38: 'snare', 39: 'clap', 42: 'closed', 46: 'open', 56: 'cowbell', 41: 'lt', 45: 'mt',
               48: 'ht', 75: 'claves', 37: 'rim'}


def drum_map() -> list[tuple[int, int, int, int]]:
    """(note, 606 voice, 808 voice, max 606 voice (normal)); 0xFF = that kit has none."""
    num = {nv: i for i, nv in enumerate(HIT_NAMES)}
    return [(n, num.get(('606', _NOTE_VOICE.get(n)), 0xFF), num.get(('808', _NOTE_VOICE.get(n)), 0xFF),
             num.get(('max', gen_max606.NOTES.get(n)), 0xFF)) for n in DRUM_NOTES]


def drum_ccs() -> list[tuple[int, int, int, str, int]]:
    """(kit (KIT_OF), CC, slot, law, value at 64): the drum channel's controls. Laws: 'level' x 4^((v-64)/64),
    'tune' x 2^((v-64)/64), 'decay' time x 4^((v-64)/64)."""
    import gen_808 as G8
    import gen_lite606 as G6
    import tb606 as K6
    import tb808 as K8
    k6 = {s + (0 if s in G6.SHARED else G6.KIT_BASE): v for s, v in K6.settings().items()}
    k8 = K8.settings()
    out = []
    for cc, slot, law in ((20, 0x19, 'level'), (21, 0x10, 'tune'), (22, 0x18, 'decay'), (24, 0x31, 'level'),
                          (25, 0x1E, 'tune'), (26, 0x1F, 'decay'), (26, 0x30, 'decay'), (27, 0x32, 'level'),
                          (28, 0x39, 'level'), (29, 0x37, 'decay'), (31, 0x38, 'decay')):
        out.append((1, cc, slot + G6.KIT_BASE, law, k6[slot + G6.KIT_BASE]))
    for cc, name, law in ((20, 'KLV', 'level'), (21, 'KB', 'tune'), (22, 'KAD', 'decay'), (23, 'KD', 'level'),
                          (24, 'SLV', 'level'), (25, 'SK', 'tune'), (26, 'STD', 'decay'), (26, 'SND', 'decay'),
                          (27, 'SMX', 'level'), (28, 'HLV', 'level'), (29, 'HCD', 'decay'), (31, 'HOD', 'decay'),
                          (46, 'CLV', 'level'), (47, 'CLP', 'tune'), (48, 'CAD', 'decay'), (49, 'BLV', 'level'),
                          (50, 'BI1', 'tune'), (50, 'BI2', 'tune'), (51, 'BAD', 'decay')):
        out.append((2, cc, G8.SLOTS[name], law, k8[G8.SLOTS[name]]))
    km = gen_max606.settings()
    for cc, name, law in gen_max606.CCS:
        if name != 'SLV':                                       # the snare's level x pan: fw303.asm snare_wr
            out.append((3, cc, gen_max606.SLOTS[name], law, km[gen_max606.SLOTS[name]]))
    return out


SNARE_CC = 24                              # max 606: this CC is the snare level, scaled by its pan in the 8051
PANT = 0x5D                                # fw303.asm: the tuned voices' pans, 0x5D-0x61, after SNLVL and SNPAN
TUNED_PANS = ('lt', 'mt', 'ht', 'claves', 'rim')                # HIT_808's order, from HIT_TOM on


def pan_ccs() -> list[tuple[int, int, int, int]]:
    """Per pan CC (pans.PANS): (808 left slot, 808 right, max 606 left, right). Left 0: right is the IRAM byte that keeps
    the pan for the next hit (0 = that kit has no such voice). Max 606 left 1: the snare (snare_wr)."""
    import gen_808 as G8
    import tb808 as K8
    out = []
    for name, _ in pans.PANS:
        a = b = c = d = 0
        if name in K8.PAN_SLOTS:
            a, b = (G8.SLOTS[K8.PAN_SLOTS[name] + side] for side in 'LR')
        elif name in TUNED_PANS:
            b = PANT + TUNED_PANS.index(name)
        prefix = {v: k for k, v in gen_max606.PAN.items()}.get(name)
        if prefix:
            c, d = (gen_max606.SLOTS[prefix + side] for side in 'LR')
        elif name == 'snare':
            c = 1
        out.append((a, b, c, d))
    return out


def drum_table(law: str, mid: int) -> list[int]:
    """64 values for CC values 0, 2 .. 126; entry 32 is `mid`, the setting matched to the recordings."""
    import tb606 as K6
    out = []
    for i in range(64):
        x = (2 * i - 64) / 64
        if law == 'level':
            v = min(0x7FFFFFFF, round(mid * 4 ** x))
        elif law == 'tune':
            v = min(0x7FFFFFFF, round(mid * 2 ** x))
        else:                                                   # decay: the factor's time constant scales
            tau = -1 / math.log(mid / 2 ** 31)
            v = min(0x7FFFFFFF, round(math.exp(-1 / (tau * 4 ** x)) * 2 ** 31))
        out.append(v & 0xFFFFFF00)          # DRUMTAB keeps the top 3 bytes (the low byte is far below audibility)
    return out


def hit_ccs() -> list[tuple[int, int, int, str, int]]:
    """(HITTAB voice, knob 0-3, slot, law, value at 64): the controls of values a hit writes. Knobs: CC 30, 52, 53, 54."""
    import gen_808 as G8
    import tb808 as K8
    num = {nv: i for i, nv in enumerate(HIT_NAMES)}
    out = [(num[('606', 'open')], 0, hits('open')[0][0], 'level', hits('open')[0][1]),
           (num[('small808', 'open')], 0, hits808('open')[0][0], 'level', hits808('open')[0][1]),
           (num[('808', 'open')], 0, G8.SLOTS['HOE'], 'level', dict(K8.hit('open'))[G8.SLOTS['HOE']])]
    for voice in K8.TUNED:
        w = dict(K8.hit(voice))
        for knob, name, law in ((1, 'TLV', 'level'), (2, 'TK', 'tune'), (3, 'TAD', 'decay')):
            out.append((num[('808', voice)], knob, G8.SLOTS[name], law, w[G8.SLOTS[name]]))
    return out


@functools.lru_cache
def program_reads(mode: int) -> frozenset[int]:
    return frozenset(reads(source(mode)))


def vinit(mode: int) -> dict[int, int]:
    """slot -> start value for every slot the program reads: 0, then the 303's constants (programs 0, 1, 3), then the
    kit's settings."""
    import gen_lite606 as G
    import tb303 as V303
    import tb606 as K
    import tb808 as K8
    slots = reads(source(mode))
    out = {k: 0 for k in slots}
    if mode in (0, 1, 3):
        out.update({k: v for k, v in V303.constants().items() if k in slots})
    if mode in (1, 3):
        kit = {(k if k in G.SHARED else k + G.KIT_BASE): v for k, v in K.settings().items()}
        out.update({k: v for k, v in kit.items() if k in slots})
    if mode == 2:
        out.update({k: v for k, v in K8.settings().items() if k in slots})
    if mode == 4:
        out.update({k: v for k, v in gen_max606.settings().items() if k in slots})
    return out


def hits(voice: str) -> list[tuple[int, int]]:
    import gen_lite606 as G
    import tb606 as K
    return [(k + G.KIT_BASE, v) for k, v in K.HIT[voice]]


# ---- the small kit (programs 1 and 3) as an 808 ----------------------------------------------------------------------------------
# The DSP programs stay as they are. Its kick, snare and hats are built like the 808 kit's, whose values fit: every setting with a control
# takes the DRUMTAB table that the 808 program has under the same CC (drum_cc). Its own are only
# - the kick's tune: the 808's kick slides from 52 to 44.5 Hz, this one cannot. 47.5 Hz fits best, 3 entries up in the 808's table;
# - the hats' highpass, steeper since it does the work of the 808 program's two (kit_sync in fw303.asm has the value);
# - the hats' hits, with the 808's trigger values. The 606's kick and snare hits serve both.
KIT8_KK = 6                                 # CC steps, two an entry
SLOT_KK, SLOT_HHP = 0x50, 0x7A


def hits808(voice: str) -> list[tuple[int, int]]:
    import gen_808 as G8
    import tb808 as K8
    v = dict(K8.hit(voice))
    return [(0x7B, v[G8.SLOTS['HCE']]), (0x7C, 0)] if voice == 'closed' else [(0x7C, v[G8.SLOTS['HOE']])]


def check_kit8() -> None:
    """What drum_cc relies on: the 808's list has the CCs of the 606's in the same order, but for one more, 23, and those behind."""
    a, b = ([cc for k, cc, *_ in drum_ccs() if k == kit] for kit in (1, 2))
    if b[:len(a) + 1] != [x for x in a if x < 23] + [23] + [x for x in a if x > 23]:
        raise SystemExit(f'DRUMCC1 and DRUMCC2 do not run side by side: {a} {b}')


def _records(label: str, items) -> list[str]:
    out = [f'{label}_N = {len(items)}', f'{label}:']
    for k, v in items:
        out.append(f'        .db     0x{k:02X},' + ','.join(f'0x{x:02X}' for x in (v & 0xFFFFFFFF).to_bytes(4, 'big')))
    return out


def _program(label: str, w: list[int], title: str) -> list[str]:
    n = len(w)
    lines = [f'{label}_LO = {n & 0xFF}', f'{label}_HI = {((n - 1) >> 8) + 1}', f'{label}_FILL = {258 - n}',
             f'{label}:                                  ; {title}, 3 bytes a word, MSB first']
    for x in w:
        lines.append('        .db     ' + ','.join(f'0x{b:02X}' for b in x.to_bytes(3, 'big')))
    return lines


def lfo_hz(v: int) -> float:
    return _exp(v * 127 / 95, 0.05, 20.0)                       # CC 0-95 -> 0.05 .. 20 Hz


def lfo_rate(v: int) -> int:
    return round(lfo_hz(v) * 0.008 * 65536)


def lfo_sync(stepms: int) -> int:
    """STEPMS (50-250) -> phase step per tick for a cycle of one 16th (fw303.asm computes it: lfo_step, udiv)."""
    return round(8 * 65536 / stepms)


def bpm_ms(bpm: int) -> int:
    """BPM 60-199 -> ms per 16th (fw303.asm d15000)."""
    return round(15000 / bpm)


def ms_bpm(ms: int) -> int:
    """STEPMS (50-250) -> the BPM shown, held to 60-199 (fw303.asm bpm)."""
    return min(199, max(60, round(15000 / ms)))


def voice_inc() -> str:
    lines = []
    progs = [program_words(i) for i in range(NPROG)]
    for i, w in enumerate(progs):
        lines += _program(f'VOICE{i + 1}', w, f'MIDI program {i}: {PROGRAMS[i]}')
    lines += duo_inc(progs[1])
    lines.append('STEPTAB:                                ; CC 105 value -> ms per 16th step')
    for i in range(0, 128, 16):
        lines.append('        .db     ' + ','.join(str(step_ms(v)) for v in range(i, i + 16)))
    lines.append('LFORATE:                                ; CC value 0-95 -> phase step per 8 ms tick, hi lo')
    for i in range(0, 96, 8):
        lines.append('        .db     ' + ','.join(f'{x >> 8},{x & 255}' for x in (lfo_rate(v) for v in range(i, i + 8))))
    lines.append('PATTERNS:                               ; 8 bass patterns x 16 steps x (note, flags: 1 accent, 2 slide)')
    for p in PATTERNS:
        data = [x for step in parse_pattern(p) for x in step]
        lines.append('        .db     ' + ','.join(str(x) for x in data))
    one, three = vinit(1), vinit(3)                             # program 3's start values are program 1's and one more: one list
    more = sorted(three.items() - one.items())
    assert not one.items() - three.items()
    for i in (0, 1, 2, 4):
        if i == 1:
            lines += _records('VINIT4', more)[1:] + [f'VINIT4_N = {len(three)}']
        lines += _records(f'VINIT{i + 1}', sorted(vinit(i).items()))
    lines.append('PROGTAB:                                ; per program: words hi lo, count lo hi, zero fill, VINIT hi lo, n')
    for i, w in enumerate(progs, 1):
        n = len(w)
        lines.append(f'        .db     >VOICE{i},<VOICE{i},{n & 0xFF},{((n - 1) >> 8) + 1},{258 - n},>VINIT{i},<VINIT{i},VINIT{i}_N')
    import tb606 as K6
    import tb808 as K8
    for kit, voice in HIT_NAMES:
        items = hits(voice) if kit == '606' else hits808(voice) if kit == 'small808' else K8.hit(voice) if kit == '808' else gen_max606.hit(voice, kit == 'maxacc')
        for n in range(NPROG):                                  # (wr_list writes them unchecked)
            assert KIT_OF[n] != {'606': 1, 'small808': 1, '808': 2}.get(kit, 3) or {k for k, _ in items} <= program_reads(n), (kit, voice, n)
        lines += _records(f'HIT{kit}_{voice.upper()}', items)
    lines.append('HITTAB:                                 ; per voice: writes hi lo, count')
    for kit, voice in HIT_NAMES:
        label = f'HIT{kit}_{voice.upper()}'
        lines.append(f'        .db     >{label},<{label},{label}_N')
    lines.append(f'ACC_STEP = {MAX_ACC_STEP}                            ; max 606: accented hit = normal hit + this')
    lines.append('DRUMMAP:                                ; note, 606, 808, max 606 voice (0xFF = none); 0xFF ends')
    for n, a6, a8, am in drum_map():
        lines.append(f'        .db     {n},{a6},{a8},{am}')
    lines.append('        .db     0xFF')
    num = {nv: i for i, nv in enumerate(HIT_NAMES)}
    lines.append('STEPVOICES:                             ; a pattern step\'s bits 0-3 in the 606, the 808, max 606; its bit 4 there')
    lines.append('        .db     ' + ','.join([str(num[(k, v)]) for k in ('606', '808', 'max')
                                              for v in ('kick', 'snare', 'closed', 'open')] + [str(num[('max', 'clap')])]))
    check_kit8()
    lines.append(f'HITS808 = {num[("small808", "closed")]}')
    lines.append(f'KIT8_KK = {KIT8_KK}')
    lines.append(f'SLOT_KK = 0x{SLOT_KK:02X}')
    lines.append(f'SLOT_HHP = 0x{SLOT_HHP:02X}')
    lines.append('SLOT_NOISE = 0x7E')
    tables_ = []

    def table(law, mid):
        t = drum_table(law, mid)
        if t not in tables_:
            tables_.append(t)
        return tables_.index(t)

    lines.append('DRUMCC:                                 ; per kit 1-3 its list, hi lo; a list, by rising CC: CC, slot, table; 0 ends')
    lines.append('        .db     ' + ','.join(f'>DRUMCC{k},<DRUMCC{k}' for k in (1, 2, 3)))
    for k in (1, 2, 3):
        lines.append(f'DRUMCC{k}:')
        for _, cc, slot, law, mid in sorted((c for c in drum_ccs() if c[0] == k), key=lambda c: c[1]):
            lines.append(f'        .db     {cc},0x{slot:02X},{table(law, mid)}')
        lines.append('        .db     0')
    knobs = hit_ccs()
    assert [k[0] for k in knobs] == sorted(k[0] for k in knobs), 'HITCC: hit_voice stops at the first larger voice'
    lines.append(f'HITCC_TOP = {knobs[-1][0]}')
    lines.append('HITCC:                                  ; voice, knob, slot, table, by rising voice; 0xFF ends')
    for voice, knob, slot, law, mid in knobs:
        lines.append(f'        .db     {voice},{knob},0x{slot:02X},{table(law, mid)}')
    lines.append('        .db     0xFF')
    import gen_808 as G8
    snare = gen_max606.settings()[gen_max606.SLOTS['SLV']]
    lines.append(f'SNTAB = {table("level", snare)}                          ; max 606 snare level: its DRUMTAB table')
    lines.append(f'SLOT_SDL = 0x{gen_max606.SLOTS["SLV"]:02X}')
    lines.append(f'SLOT_SDR = 0x{gen_max606.SLOTS["SDR"]:02X}')
    lines.append(f'SLOT_PTL = 0x{G8.SLOTS["PTL"]:02X}                         ; the 808\'s tuned voice')
    lines.append(f'SLOT_PTR = 0x{G8.SLOTS["PTR"]:02X}')
    lines.append(f'HIT_TOM = {HIT_NAMES.index(("808", TUNED_PANS[0]))}')
    lines.append(f'CC_PAN = {pans.CC_PAN}')
    lines.append(f'N_PAN = {len(pans.PANS)}')
    lines.append('PANCC:                                  ; per pan CC: 808 left, right, max 606 left, right (pan_ccs)')
    for row in pan_ccs():
        lines.append('        .db     ' + ','.join(f'0x{x:02X}' for x in row))
    lines.append('PANDEF:                                 ; IRAM 0x5B-0x61 at a program load: snare level, snare pan, tuned voices')
    lines.append('        .db     ' + ','.join(str(x) for x in [64, pans.DEFAULT['snare']] +
                                             [pans.DEFAULT[n] for n in TUNED_PANS]))
    lines.append('DRUMTAB:                                ; 64 words each, the top 3 bytes, MSB first')
    for t in tables_:
        for v in range(0, 64, 4):
            lines.append('        .db     ' + ','.join(f'0x{x:02X}' for w in t[v:v + 4] for x in w.to_bytes(4, 'big')[:3]))
    lines.append('READS:                                  ; bit n of byte s: the program reads slot 8 s + n (programs 1-4)')
    for r in (reads(source(i)) for i in range(1, NPROG)):
        lines.append('        .db     ' + ','.join(str(sum(((8 * i + n) in r) << n for n in range(8))) for i in range(32)))
    lines.append('O2TAB:                                  ; 2^(k/12) / 4 (Q31), k = 0..11: the second oscillator\'s ratio')
    for k in range(12):
        lines.append('        .db     ' + ','.join(f'0x{x:02X}' for x in round(2 ** (k / 12) / 4 * 2 ** 31).to_bytes(4, 'big')))
    lines.append('DRUMS:                                  ; 8 drum patterns x 16 steps, bit 0 kick 1 snare 2 closed 3 open 4 clap')
    for p in DRUMS:
        lines.append('        .db     ' + ','.join(str(x) for x in p))
    lines.append('VMAP:                                   ; per slot 0x20 + i: voice coefficient (0 = none), curve')
    for i in range(len(UI_DEFAULTS)):
        t, c = VMAP.get(i, (0, 0))
        lines.append(f'        .db     0x{t:02X},0x{curve_code(c):02X}')
    lines.append('UI_DEFAULTS:                            ; the panel values at power-up, slots 0x20-0x30')
    lines.append('        .db     ' + ','.join(str(v) for v in UI_DEFAULTS))
    lines.append(f'SND_N = {len(SOUND)}')
    lines.append('SNDTAB:                                 ; a saved setup: IRAM address, largest value (build_fw303.SOUND)')
    for a, top in SOUND:
        lines.append(f'        .db     0x{a:02X},{top}')
    lines.append('VTAB:                                   ; the curves x 128 Q31 words, MSB first (not the switch, STEP)')
    for curve in [c for i, c in enumerate(voice_curves()) if i != STEP]:
        for v in range(0, 128, 4):
            lines.append('        .db     ' + ','.join(f'0x{b:02X}' for x in curve[v:v + 4] for b in x.to_bytes(4, 'big')))
    return '\n'.join(lines) + '\n'


def symbols(sym_text: str) -> dict[str, int]:
    """name -> address/value from the .sym file (sdas8051's `  name   hex  ...` lines)."""
    out = {}
    for m in re.finditer(r'([A-Za-z_]\w*)\s*=?\s+([0-9A-Fa-f]{6})\b', sym_text):
        out[m.group(1)] = int(m.group(2), 16)
    return out


def tool(name: str) -> str:
    """The path of an SDCC program: from SDCC_BIN (a folder), the PATH, or the usual Windows folder."""
    exe = shutil.which(name, path=os.environ.get('SDCC_BIN')) if os.environ.get('SDCC_BIN') else None
    exe = exe or shutil.which(name) or shutil.which(name, path=r'C:\Program Files\SDCC\bin')
    if not exe:
        raise SystemExit(f'{name} not found: install SDCC (https://sdcc.sourceforge.net) and put its bin folder on the PATH, '
                         'or set SDCC_BIN to it')
    return exe


def assemble(asm: pathlib.Path, folder: pathlib.Path) -> tuple[dict[int, int], str, str]:
    """asm assembled in folder (which holds its include files): ({address: byte}, symbols, listing)."""
    shutil.copy(asm, folder / asm.name)
    subprocess.run([tool('sdas8051'), '-plosgff', asm.name], cwd=folder, check=True)
    stem = asm.stem
    subprocess.run([tool('sdld'), '-i', stem + '.ihx', stem + '.rel'], cwd=folder, check=True, capture_output=True)
    out: dict[int, int] = {}
    for line in (folder / (stem + '.ihx')).read_text().split():
        b = bytes.fromhex(line[1:])
        n, addr, kind = b[0], b[1] << 8 | b[2], b[3]
        if kind == 0:
            for i in range(n):
                if addr + i in out:
                    raise SystemExit(f'assembled twice: {addr + i:04x}')
                out[addr + i] = b[4 + i]
    return out, (folder / (stem + '.sym')).read_text(), (folder / (stem + '.lst')).read_text()


def build() -> tuple[bytes, bytes, str, str]:
    """(plain image, chip image, listing, symbol text)."""
    with tempfile.TemporaryDirectory() as td:
        t = pathlib.Path(td)
        (t / 'phinc.inc').write_text(tables.phinc_inc(), newline='\n')
        (t / 'boot57.inc').write_text(boot57_inc(boot57_words()), newline='\n')
        (t / 'font303.inc').write_text(font_inc(), newline='\n')
        (t / 'ui303.inc').write_text(ui_inc(), newline='\n')
        (t / 'voice303.inc').write_text(voice_inc(), newline='\n')
        patch, sym, lst = assemble(HERE / 'fw303.asm', t)
    if max(patch) >= SIZE:
        raise SystemExit(f'code at {max(patch):04x}: past the 32 KB image')
    img = bytearray([FILL]) * SIZE
    for a, v in patch.items():
        img[a] = v
    plain = bytes(img)
    return plain, plain.translate(SWAP), lst, sym
