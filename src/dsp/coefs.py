"""The 303 voice's coefficient slots and coefficient maths (tb303.asm lists what each slot does)."""
import math

from tables import RATE

K_INC, K_GATE, K_PHASE, K_AMP, K_G, K_KNEG, K_ZERO = 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16
K_ENVMOD, K_GLIDE, K_DECA, K_DECF, K_ENVA, K_ENVF, K_INCCUR, K_GEFF = 0x17, 0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E
K_DRV, K_OUT = 0x2B, 0x2C                    # drive (1/16 = unity) and output level
K_ACCG, K_ACC, K_CHG, K_DISCH, K_ACCMOD = 0x1F, 0x30, 0x31, 0x32, 0x33   # the accent capacitor
K_HOSTREAD = 0xFF
FULL = 0x7FFFFFFF


def q31(x):
    return int(round(x * 2 ** 31)) & 0xFFFFFFFF if x < 1 else FULL


def g_coef(fc):
    return q31(1 - math.exp(-2 * math.pi * fc / RATE))


def kneg_coef(k):
    """c(15) for a feedback gain k (up to 16: the loop reads M x16)."""
    return q31(-k / 16)


def decay_coef(seconds):
    """Per-sample factor of an envelope that falls to 1/e in `seconds`."""
    return q31(math.exp(-1 / (seconds * RATE)))


def glide_coef(seconds):
    return q31(1 - math.exp(-1 / (seconds * RATE))) if seconds > 0 else FULL
