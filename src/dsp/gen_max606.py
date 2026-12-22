"""Writes tbmax606.asm, the "max 606" kit (MIDI program 4): the drums alone, stereo, with a bus compressor and drive, and
holds its settings, hits and drum-channel controls. python gen_max606.py

Voices: BD, SD, LT, HT, hats (CH and OH: one metallic source, two envelopes) and CY, matched to recordings of a 606-style
drum machine.

Slots: the four voices of the 606 kit in tb303x606.asm keep its slots (tb606 slot + 0x40; c(16) zero and c(45) one shared).
New: 0x83-0xBF.
"""
import math
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import pans  # noqa: E402
from tables import RATE  # noqa: E402
from coefs import FULL, decay_coef, q31  # noqa: E402

SLOTS = {
    # the slots of tb303x606's kit, same meaning
    'ZERO': 0x16, 'ONE': 0x45,
    'KK': 0x50, 'KAD': 0x58, 'KLV': 0x59, 'KE': 0x5B, 'KS': 0x5C, 'KC': 0x5D, 'SK': 0x5E, 'STD': 0x5F,
    'SND': 0x70, 'SLV': 0x71, 'SMX': 0x72, 'STE': 0x73, 'SNE': 0x74, 'SS': 0x75, 'SC': 0x76,
    'HCD': 0x77, 'HOD': 0x78, 'HLV': 0x79, 'HHP': 0x7A, 'HCE': 0x7B, 'HOE': 0x7C, 'SLP': 0x7D, 'N': 0x7E,
    'T': 0x81, 'SHP': 0x82,
}
_NEW = ['SKD',
        'LK', 'LKD', 'LAD', 'LLV', 'LE', 'LS', 'LC',                 # low tom
        'HK', 'HKD', 'HAD', 'HTV', 'HE', 'HS', 'HC',                 # high tom
        'CFD', 'CSD', 'CLV', 'CF', 'CS',                             # cymbal: a fast and a slow envelope
        'P1', 'P2', 'P3', 'I1', 'I2', 'I3', 'SG', 'NG', 'BG', 'A1', 'A2',   # the metallic source and its resonator
        'LTL', 'HTL', 'HHL', 'CYL', 'LTR', 'HTR', 'HHR', 'CYR',      # pan
        'CDET', 'CENV', 'CREL', 'CAMT', 'CG', 'HALF', 'DRV',   # compressor and drive
        'TINY',                                                  # keeps abs off -full scale
        'SDR']                                                   # the snare's right gain (SLV: its left)
SLOTS.update({n: 0x83 + i for i, n in enumerate(_NEW)})
assert max(SLOTS.values()) < 0xC0 and len(set(SLOTS.values())) == len(SLOTS)

# d-memory (circular: what is written at d(x) is at d(x+1) next sample). Voice outputs in mix order, then delay lines.
D_BD, D_SD, D_LT, D_HT, D_HH, D_CY = range(6)
D_X, D_U, D_Y = 0x10, 0x14, 0x18        # metal source, its first difference, the resonator's output
D_L, D_R = 0x20, 0x22


def c(name):
    return f'c({SLOTS[name]:02x})'


def d(addr):
    return f'd({addr:02x})'


def mul(x, y, plus='ZERO'):
    """A = plus + x * y"""
    return [f'lacc {c(x)}', f'mpy {c(y)},a', 'nop', f'add {c(plus)},m']


def put(name):
    return [f'sacc {c(name)}']


def decay(env, rate):
    return mul(env, rate) + put(env)


def sine(s, cc, k):
    """the magic circle: s += k cc ; cc -= k s"""
    return mul(cc, k, s) + put(s) + [f'mpy {c(k)},a', 'nop', f'sub {c(cc)},m'] + put(cc)


def times(level):
    """A = A * level"""
    return [f'mpy {c(level)},a', 'nop', f'add {c("ZERO")},m']


def program():
    p = ['st0 diri plri diro plro sel m=2', 'st1 movm']
    # noise x' = 1 - 2 x^2. raom (in the multiply's spare slot): the sawtooth phases below must wrap
    p += [f'lacc {c("N")}', f'mpy {c("N")},a', 'raom', f'sub {c("ONE")},m'] + put('T') + [f'sub {c("T")},m'] + put('N')
    # ---- metal: three sawtooths (623, 817, 1267.5 Hz; their harmonics are the recorded peaks) + a little noise
    for i, (ph, inc) in enumerate((('P1', 'I1'), ('P2', 'I2'), ('P3', 'I3'))):
        p += [f'lacc {c(ph)}', f'add {c(inc)},a', f'sacc {c(ph)}', f'{"mac" if i else "mpy"} {c("SG")},a']
    p += [f'lacc {c("N")}', f'mac {c("NG")},a', 'saom', f'add {c("ZERO")},m', f'sacd {d(D_X)}']
    # its highpass for the snare: hp = x - LP ; LP += HHP hp (saturating, from here on)
    p += [f'lacc {c("SLP")}', f'sub {c("N")},a'] + put('SHP') + [f'mpy {c("HHP")},a', 'nop', f'add {c("SLP")},m'] + put('SLP')
    p += [f'lacd {d(D_X + 1)}', f'sub {d(D_X)},a', f'sacd {d(D_U)}']                     # x - x[n-1]
    p += [f'lacd {d(D_U + 2)}', f'sub {d(D_U)},a', f'mpy {c("BG")},a',                  # u - u[n-2]
          f'lacd {d(D_Y + 1)}', f'mac {c("A1")},a', f'lacd {d(D_Y + 2)}', f'mac {c("A2")},a', 'nop',
          f'add {c("ZERO")},m', f'sacd {d(D_Y)}']
    # ---- kick
    p += sine('KS', 'KC', 'KK') + mul('KS', 'KE') + [f'sacd {d(D_BD)}'] + decay('KE', 'KAD')
    # ---- snare: the tone falls in pitch with its envelope (k = SK + SKD x STE); + highpassed noise
    p += mul('STE', 'SKD', 'SK') + put('T') + sine('SS', 'SC', 'T')
    p += mul('SHP', 'SNE') + [f'mpy {c("SMX")},a', f'lacc {c("SS")}', f'mac {c("STE")},a', 'nop', f'add {c("ZERO")},m',
                              f'sacd {d(D_SD)}']
    p += decay('STE', 'STD') + decay('SNE', 'SND')
    # ---- toms: the pitch falls with the amplitude envelope
    for s, cc, env, k, kd, ad, lv, out in (('LS', 'LC', 'LE', 'LK', 'LKD', 'LAD', 'LLV', D_LT),
                                           ('HS', 'HC', 'HE', 'HK', 'HKD', 'HAD', 'HTV', D_HT)):
        p += mul(env, kd, k) + put('T') + sine(s, cc, 'T')
        p += mul(s, env) + times(lv) + [f'sacd {d(out)}'] + decay(env, ad)
    # ---- hats and cymbal: the metal x envelope x level
    for e1, e2, lv, out in (('HCE', 'HOE', 'HLV', D_HH), ('CF', 'CS', 'CLV', D_CY)):
        p += [f'lacc {c(e1)}', f'add {c(e2)},a'] + put('T')
        p += [f'lacd {d(D_Y)}'] + [f'mpy {c("T")},a', 'nop', f'add {c("ZERO")},m'] + times(lv) + [f'sacd {d(out)}']
    p += decay('HCE', 'HCD') + decay('HOE', 'HOD') + decay('CF', 'CFD') + decay('CS', 'CSD')
    # ---- mix (half scale): BD in the middle (its pan is its level), SD level x pan in SLV (left) / SDR (right), the rest
    # each side its own gain
    for gains, out in ((('KLV', 'SLV', 'LTL', 'HTL', 'HHL', 'CYL'), D_L), (('KLV', 'SDR', 'LTR', 'HTR', 'HHR', 'CYR'), D_R)):
        p += [f'lirk {D_BD:02x}']
        p += [f'{"mac" if i else "mpy"} d*+,{c(g)}' for i, g in enumerate(gains)]
        # the second mix's spare slot points c* at TINY for the detector
        p += ['nop' if out == D_L else f'lcak {SLOTS["TINY"]:02x}', f'add {c("ZERO")},m', f'sacd {d(out)}']
    # ---- bus compressor, stereo linked: det = (|L| + |R|) / 2 ; env = max(det, env x CREL) ; g = 1 - CAMT env
    # A = d + TINY, not d: abs of -full scale stays negative (and the gain with it); TINY = 0xFF cannot overflow +full
    p += [f'add {d(D_L)},c*', 'abs', f'mpy {c("HALF")},a', f'add {d(D_R)},c*', 'abs', f'mac {c("HALF")},a', 'nop',
          f'add {c("ZERO")},m'] + put('CDET')
    p += mul('CENV', 'CREL') + put('CENV') + [f'sub {c("CDET")},a']             # A = det - env x rel (= e)
    p += [f'mpy {c("HALF")},a', 'abs', f'mac {c("HALF")},a', 'nop',            # max(e, 0) = e/2 + |e|/2
          f'add {c("CENV")},m'] + put('CENV')
    p += [f'mpy {c("CAMT")},a', 'nop', f'sub {c("ONE")},m'] + times('DRV') + put('CG')
    # ---- drive: g x DRV, then x16 with the hard clip (DRV 1/8 = unity: the mix is at half scale)
    p += [f'lacd {d(D_L)}', f'mpy {c("CG")},a', 'sfmo 4', 'nop', 'domh so0_l',
          f'lacd {d(D_R)}', f'mpy {c("CG")},a', 'nop', 'domh so0_r', 'sfmo 0']
    p += ['bioz 00', f'lacc c(ff)', 'lcaa', 'lpc c*', 'idle']
    return p


def build():
    """(the .asm text, the address of idle)."""
    import tms57002asm as H
    head = ('# tbmax606.asm: GENERATED by gen_max606.py, do not edit. The "max 606" kit (MIDI program 4): BD, SD, LT, HT, CH,\n'
            '# OH, CY in stereo, a linked bus compressor and drive. Slots: gen_max606.SLOTS; settings and hits: gen_max606.py.\n')
    body = '\n'.join(program()) + '\n'
    w = H.words(head + body)
    idle = [i - 2 for i, x in enumerate(w) if x == 0xFC4000][-1]
    return head + body.replace('bioz 00', f'bioz {idle:02x}'), idle


# ---- settings ------------------------------------------------------------------------------------------------------
# Each voice's accented peak and accent step (dB) as recorded; level coefficients fitted in the emulator
# (test_tbmax606_sim.py holds the peaks to these).
PEAK_ACCENT = 0.45                                       # the accented kick, of full scale
REL_ACCENT_DB = {'kick': 0, 'snare': 1.6, 'lt': -3.7, 'ht': -7.2, 'closed': -0.3, 'open': 0.7, 'cymbal': 2.6}
ACCENT_DB = {'kick': 5.3, 'snare': 7.0, 'lt': 7.1, 'ht': 5.1, 'closed': 6.8, 'open': 11.6, 'cymbal': 4.8}
VOICES = list(ACCENT_DB)
LEVELS = {'KLV': 0.269, 'SLV': 0.271, 'LLV': 0.17, 'HTV': 0.113, 'HLV': 0.408, 'CLV': 0.576}
# gain slot prefix -> the voice's pan name (pans.py)
PAN = {'LT': 'lt', 'HT': 'ht', 'HH': 'hats', 'CY': 'cymbal'}


def kk(hz):
    return q31(2 * math.sin(math.pi * hz / RATE))


def inc(hz):
    return int(round(hz / RATE * 2 ** 32))


def named(values):
    return {SLOTS[k]: v for k, v in values.items()}


def settings(levels=None):
    """slot -> value for every slot the 8051 loads (states not listed start at 0). SMX (the snare's noise) is set for the
    saturating highpass, to the recordings' tone share."""
    lv = dict(LEVELS, **(levels or {}))
    top = lambda v: q31(min(v, 0.999))
    r, f0 = 0.85, 7200.0
    out = {'ZERO': 0, 'ONE': FULL, 'TINY': 0xFF,
           'KK': kk(50.2), 'KAD': decay_coef(0.065), 'KLV': top(lv['KLV']),
           'SK': kk(190), 'SKD': kk(265) - kk(190), 'STD': decay_coef(0.028), 'SND': decay_coef(0.032),
           'SLV': top(lv['SLV']), 'SMX': top(0.75), 'HHP': q31(0.45), 'N': q31(0.3),
           'LK': kk(119), 'LKD': kk(132) - kk(119), 'LAD': decay_coef(0.045), 'LLV': top(lv['LLV']),
           'HK': kk(179), 'HKD': kk(190) - kk(179), 'HAD': decay_coef(0.039), 'HTV': top(lv['HTV']),
           'HCD': decay_coef(0.024), 'HOD': decay_coef(0.17), 'HLV': top(lv['HLV']),
           'CFD': decay_coef(0.025), 'CSD': decay_coef(0.40), 'CLV': top(lv['CLV']),
           'I1': inc(623), 'I2': inc(817), 'I3': inc(1267.5), 'SG': q31(0.2), 'NG': q31(0.1), 'BG': q31(0.6),
           'A1': q31(2 * r * math.cos(2 * math.pi * f0 / RATE)), 'A2': q31(-r * r),
           'CREL': decay_coef(0.12), 'CAMT': q31(0.35), 'HALF': q31(0.5), 'DRV': q31(0.125)}
    for prefix, voice in PAN.items():
        out[prefix + 'L'], out[prefix + 'R'] = pans.words(pans.DEFAULT[voice])
    left, right = pans.words(pans.DEFAULT['snare'])
    level = out['SLV']
    out['SLV'], out['SDR'] = (level if g == pans.FULL else (level >> 16) * (g >> 23) >> 8 << 16 for g in (left, right))
    return named(out)


def hit(voice, accent=False):
    """The (slot, value) writes that trigger one voice. accent False: the envelope starts ACCENT_DB lower."""
    e = FULL if accent else q31(10 ** (-ACCENT_DB[voice] / 20))
    half = lambda: q31(0.5 * (1 if accent else 10 ** (-ACCENT_DB['cymbal'] / 20)))
    w = {'kick': lambda: {'KE': e, 'KS': 0, 'KC': q31(0.9)},
         # the accented snare is mostly noise (the tone's share of the energy 0.2), the normal one half tone (0.55)
         'snare': lambda: {'STE': e, 'SNE': FULL if accent else q31(0.264), 'SS': 0, 'SC': q31(0.432 if accent else 0.502)},
         'lt': lambda: {'LE': e, 'LS': 0, 'LC': q31(0.9)},
         'ht': lambda: {'HE': e, 'HS': 0, 'HC': q31(0.9)},
         'closed': lambda: {'HCE': e, 'HOE': 0},                    # a closed hit chokes the open hat
         'open': lambda: {'HOE': e, 'HCE': 0},
         'cymbal': lambda: {'CF': half(), 'CS': half()}}[voice]()
    return [(SLOTS[k], v) for k, v in w.items()]


# MIDI note -> voice, the 606's voices on the usual numbers
NOTES = {36: 'kick', 38: 'snare', 43: 'lt', 41: 'lt', 48: 'ht', 42: 'closed', 46: 'open', 51: 'cymbal', 49: 'cymbal'}

# drum-channel controls: (CC, slot name, law) with build_fw303.drum_table's laws, value 64 = settings()
CCS = [(20, 'KLV', 'level'), (21, 'KK', 'tune'), (22, 'KAD', 'decay'),
       (24, 'SLV', 'level'), (25, 'SK', 'tune'), (26, 'STD', 'decay'), (26, 'SND', 'decay'), (27, 'SMX', 'level'),
       (28, 'HLV', 'level'), (29, 'HCD', 'decay'), (31, 'HOD', 'decay'),
       (46, 'LLV', 'level'), (47, 'LK', 'tune'), (48, 'LAD', 'decay'),
       (49, 'HTV', 'level'), (50, 'HK', 'tune'), (51, 'HAD', 'decay'),
       (55, 'CLV', 'level'), (56, 'CSD', 'decay'),
       (57, 'CAMT', 'level'), (58, 'DRV', 'level'), (59, 'CREL', 'decay')]


if __name__ == '__main__':
    text, idle = build()
    (HERE / 'tbmax606.asm').write_text(text, newline='\n')
    print('idle at', idle, 'of 255;', idle + 1, 'words')
