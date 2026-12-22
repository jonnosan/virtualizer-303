"""Shared by the drum kits' simulator tests: playing hits, levels, bands."""
import math

import numpy as np

import fastsim

RATE = 46875


def make(M, changes=None, settle=600):
    s = fastsim.Fast(M.build()[0], {**M.settings(), **{M.SLOTS[k]: v for k, v in (changes or {}).items()}})
    s.run(settle)
    return s


def hit(s, writes):
    for slot, value in writes:
        s.poke(slot, value)


def take(s, n):
    return np.array(s.run(n), dtype=float) / 2 ** 23


def loud(y):
    """The louder side."""
    return y[:, int(abs(y[:, 1]).max() > abs(y[:, 0]).max())]


def db(x):
    return 20 * math.log10(max(float(x), 1e-9))


def bands(y, seconds, edges):
    sp = abs(np.fft.rfft(y[:int(RATE * seconds)], 1 << 16)) ** 2
    f = np.fft.rfftfreq(1 << 16, 1 / RATE)
    return np.array([sp[(f >= a) & (f < b)].sum() for a, b in zip(edges, edges[1:])]) / sp.sum()
