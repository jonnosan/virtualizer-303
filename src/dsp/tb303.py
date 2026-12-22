"""tb303.asm (the full 303 voice) assembled, its coefficient slots and the constants the 8051 loads.

The reference numbers follow the usual descriptions of the TB-303's circuit and the Open303 project's figures. They were not
measured on a real TB-303 and the voice was not compared with one: feedback highpass 150 Hz, output tap 18 dB/oct (stage 3), slide about 60 ms, gate attack about 2 ms
and release about 8 ms (a clickless VCA), cutoff exponential in the control voltage over 4 octaves.
"""
import math
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import tms57002asm as H
from tables import RATE
from coefs import *  # noqa: F401,F403  the slots and q31 / g_coef / kneg_coef / decay_coef / glide_coef
from coefs import FULL, q31, g_coef, decay_coef

SOURCE = HERE / 'tb303.asm'
K_WAVE, K_TAP, K_FBHP, K_GS, K_ATT, K_REL = 0x36, 0x37, 0x38, 0x39, 0x3A, 0x3B
K_P0, K_P1, K_P2, K_P3, K_SQOFS, K_ONE = 0x40, 0x41, 0x42, 0x43, 0x44, 0x45
K_ACCLEV, K_ACCDEC = 0x3F, 0x46
K_DT, K_DFB, K_DMIX = 0x48, 0x49, 0x4A
# oscillator 2 (OUT R): none of these is a slot the 303-lite + 606 program reads (the loader writes constants() by slot)
K_O2RATIO, K_O2SHAPE, K_O2LEV, K_O2MIX, K_O2LP = 0x4D, 0x4E, 0x4F, 0x51, 0x52
K_O2PHASE, K_O2LPST = 0x53, 0x54                                  # state, written by the program
O2_SAW, O2_SQUARE = 0x08000000, 0x7FFFFFFF
# the pole gain's ceiling (tb303.asm): the ladder is stable at half the sample rate up to 0.78 at k = 6
K_GOFF, K_GNEG, GMAX = 0x0A, 0x0B, 0.72
POLY = [0.4999483455141025, 0.3481952733276883, 0.112258172022812, 0.0395428506239374]    # 2^y / 2 on y = 0..1, error 4e-4 over 4 octaves


def words():
    return H.words(SOURCE.read_text())


def program_bytes():
    from tms57002asm import to_bytes
    return to_bytes(words())


def rate(seconds):
    return q31(1 - math.exp(-1 / (seconds * RATE)))


def o2_ratio(semitones=0.0, cents=0.0):
    """c(4D): oscillator 2's frequency over oscillator 1's, / 16."""
    return q31(2 ** ((semitones + cents / 100) / 12) / 16)


def constants(sqofs=0.0, tap=1.0, fbhp_hz=150.0, attack=0.002, release=0.008, accent_decay=0.2):
    """{slot: Q31} for everything the program expects the loader to have written: part of the 8051's start-value list (build_fw303.vinit)."""
    k = {K_P0 + i: q31(p) for i, p in enumerate(POLY)}
    k[K_SQOFS] = q31(sqofs) if sqofs >= 0 else (1 << 32) + int(round(sqofs * 2 ** 31))
    k[K_ONE] = FULL
    k[K_GOFF] = q31(1 - GMAX)
    k[K_GNEG] = (-q31(1 - GMAX)) & 0xFFFFFFFF
    k[0x4C] = FULL                                              # the oscillator's level (c(4B), the input's, is 0)
    k[K_TAP] = q31(tap)
    k[K_FBHP] = g_coef(fbhp_hz)
    k[K_ATT] = rate(attack)
    k[K_REL] = rate(release)
    k[K_ACCDEC] = decay_coef(accent_decay)
    k[K_O2RATIO], k[K_O2SHAPE], k[K_O2LP] = o2_ratio(-12), O2_SQUARE, FULL    # an octave-down square, off:
    k[K_O2LEV] = k[K_O2MIX] = 0
    return k
