"""The 606 kit's settings (tb606.asm slots), matched to recordings of a 606-style drum machine where settings alone can.

Kick sine 50.2 Hz tau 65 ms; snare tone 200 Hz, tau about 25 ms, noise 2-11 kHz; hats closed tau about 28 ms, open about
200 ms. Relative peaks (normal hits): kick 0 dB, snare 0, closed hat -2, open hat -5.5. Not matched: the hats' discrete
peaks (6.3-8.9 kHz) and their fall above 11 kHz (one-pole highpassed noise is all the program has room for), the kick's
louder first cycle, accents.
"""
import math

from tables import RATE
from coefs import FULL, decay_coef, q31


def kk(hz):
    return q31(2 * math.sin(math.pi * hz / RATE))


HIT = {'kick': ((0x1B, FULL), (0x1C, 0), (0x1D, q31(0.9))),           # slot writes that trigger each voice
       'snare': ((0x33, FULL), (0x34, FULL), (0x35, 0), (0x36, q31(0.9))),
       'closed': ((0x3B, FULL), (0x3C, 0)),                           # a closed hit chokes the open hat
       'open': ((0x3C, q31(0.668)),)}                             # quieter than closed, by its trigger value

LEVELS = {'kick': 0.539, 'snare': 0.45, 'mix': 0.996, 'hat': 0.358}    # KLV, SLV, SMX, HLV, fitted to those peaks


def settings(levels=None):
    lv = dict(LEVELS, **(levels or {}))
    return {0x10: kk(50.2), 0x18: decay_coef(0.065), 0x19: q31(min(lv['kick'], 0.999)),
            0x1E: kk(200), 0x1F: decay_coef(0.028), 0x30: decay_coef(0.030), 0x31: q31(min(lv['snare'], 0.999)),
            0x32: q31(min(lv['mix'], 0.999)), 0x37: decay_coef(0.028), 0x38: decay_coef(0.22),
            0x39: q31(min(lv['hat'], 0.999)), 0x3A: q31(0.45), 0x45: FULL, 0x3E: q31(0.3)}
