"""The 808 kit's settings and hits (tb808.asm, slots from gen_808.SLOTS), matched to recordings of an 808-style drum module
(normal hits):

kick 52 Hz sliding to about 45, tau 170 ms; toms 96 / 139 / 194 Hz, tau 91 / 55 / 38 ms; claves 2620 Hz tau 5 ms; rim 470 Hz
tau 3 ms; snare tone 172 Hz + bright noise, tau 28 ms; clap noise around 1.1 kHz, tau 25 ms; hats noise above 6 kHz, closed
tau 6 ms, open 130 ms; cowbell 800 Hz (with a lower partner), tau 73 ms. Peaks relative to the kick in dB: snare -1.2,
clap -2.4, lt -1.9, mt -5.1, ht -8.2, claves -6.9, rim -2.7, closed -14, open -10.7, cowbell -2.7.
Not matched: the clap's repeated bursts, the hats' metallic partials, accents.
"""
import math

import pans
from gen_808 import SLOTS
from tables import RATE
from coefs import FULL, decay_coef, g_coef, q31

KICK_PEAK = 0.45                        # of full scale
REL_DB = {'kick': 0, 'snare': -1.2, 'clap': -2.4, 'lt': -1.9, 'mt': -5.1, 'ht': -8.2, 'claves': -6.9, 'rim': -2.7,
          'closed': -14, 'open': -10.7, 'cowbell': -2.7}
TUNED = {'lt': (96, 0.091), 'mt': (139, 0.055), 'ht': (194, 0.038), 'claves': (2620, 0.005), 'rim': (470, 0.003)}
# level coefficients and trigger values, fitted to those peaks
LEVELS = {'KLV': 0.514, 'SLV': 0.392, 'CLV': 0.9, 'HLV': 0.131, 'BLV': 0.165, 'lt': 0.413, 'mt': 0.287, 'ht': 0.201,
          'claves': 0.228, 'rim': 0.431, 'closed': 0.695, 'open': 0.999}


def kk(hz):
    return q31(2 * math.sin(math.pi * hz / RATE))


def phase_inc(hz):
    return int(round(hz / RATE * 2 ** 32))


def named(values):
    return {SLOTS[k]: v for k, v in values.items()}


# the voices with their own gain slots (gen_808: P?L / P?R); the tuned voices' pans are written at each hit (fw303.asm)
PAN_SLOTS = {'kick': 'PK', 'snare': 'PS', 'clap': 'PC', 'hats': 'PH', 'cowbell': 'PB'}


def settings(levels=None):
    lv = dict(LEVELS, **(levels or {}))
    top = lambda v: q31(min(v, 0.999))
    gains = {'PTL': FULL, 'PTR': FULL}
    for voice, p in PAN_SLOTS.items():
        gains[p + 'L'], gains[p + 'R'] = pans.words(pans.DEFAULT[voice])
    return named({**gains, 'ZERO': 0, 'ONE': FULL, 'KB': kk(44.5), 'KD': kk(52) - kk(44.5), 'KPD': decay_coef(0.06),
                  'KAD': decay_coef(0.17), 'KLV': top(lv['KLV']), 'SK': kk(172), 'STD': decay_coef(0.028),
                  'SND': decay_coef(0.028), 'SLV': top(lv['SLV']), 'SMX': top(0.8), 'CHP': g_coef(800),
                  'CLP': g_coef(1500), 'CAD': decay_coef(0.025), 'CLV': top(lv['CLV']), 'HHP': g_coef(7000),
                  'HCD': decay_coef(0.006), 'HOD': decay_coef(0.13), 'HLV': top(lv['HLV']), 'BI1': phase_inc(540),
                  'BI2': phase_inc(800), 'BAD': decay_coef(0.073), 'BLV': top(lv['BLV']), 'N': q31(0.3)})


def hit(voice, levels=None):
    """The (slot, value) writes that trigger one voice."""
    lv = dict(LEVELS, **(levels or {}))
    w = {'kick': {'KAE': FULL, 'KPE': FULL, 'KS': 0, 'KC': q31(0.9)},
         'snare': {'STE': FULL, 'SNE': FULL, 'SS': 0, 'SC': q31(0.9)},
         'clap': {'CAE': FULL},
         'closed': {'HCE': q31(min(lv['closed'], 0.999)), 'HOE': 0},
         'open': {'HOE': q31(min(lv['open'], 0.999))},
         'cowbell': {'BAE': FULL}}
    if voice in TUNED:
        hz, tau = TUNED[voice]
        w[voice] = {'TK': kk(hz), 'TAD': decay_coef(tau), 'TLV': q31(min(lv[voice], 0.999)), 'TAE': FULL, 'TS': 0,
                    'TC': q31(0.9)}
    return [(SLOTS[k], v) for k, v in w[voice].items()]


VOICES = list(REL_DB)
