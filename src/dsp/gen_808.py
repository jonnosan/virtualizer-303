"""Writes tb808.asm, the 808 kit (MIDI program 2), from the voice list below; tb808.py has its settings. python gen_808.py

One tuned-percussion voice (a sine with its own k, decay and level, set at each hit) is the low, mid and high tom, the claves
and the rim shot. Stereo: each voice's output goes to d(00-05) and each side is mixed with its own gains (pans.py;
the tuned voice's gains are written at each hit, the two cowbell squares share one). Coefficient slots are handed out by name (SLOTS)."""
import pathlib

HERE = pathlib.Path(__file__).resolve().parent
_NAMES = ['KB', 'KD', 'KPD', 'KAD', 'KLV', 'KPE', 'KAE', 'KS', 'KC', 'K',          # kick
          'TK', 'TAD', 'TLV', 'TAE', 'TS', 'TC',                                    # tuned percussion
          'SK', 'STD', 'SND', 'SLV', 'SMX', 'STE', 'SNE', 'SS', 'SC',              # snare
          'CHP', 'CLP', 'CAD', 'CLV', 'CAE', 'CA', 'CB', 'CF',                      # clap
          'HHP', 'HCD', 'HOD', 'HLV', 'HCE', 'HOE', 'HA', 'HB', 'H2', 'H1',         # hats
          'BI1', 'BI2', 'BAD', 'BLV', 'BP1', 'BP2', 'BAE', 'BX',                    # cowbell
          'N', 'T', 'MIX',
          'PKL', 'PTL', 'PSL', 'PCL', 'PHL', 'PBL',                                # pan gains, left ...
          'PKR', 'PTR', 'PSR', 'PCR', 'PHR', 'PBR']                                # ... and right, in mix order
SLOTS = {'ZERO': 0x16, 'ONE': 0x45}
_free = (s for s in range(0x50, 0x100) if s not in (0x16, 0x45, 0xFF))
SLOTS.update({n: next(_free) for n in _NAMES})


def c(name):
    return f'c({SLOTS[name]:02x})'


def mul(x, y, plus='ZERO'):
    """A = plus + x * y"""
    return [f'lacc {c(x)}', f'mpy {c(y)},a', 'nop', f'add {c(plus)},m']


def put(name):
    return [f'sacc {c(name)}']


def decay(env, rate):
    return mul(env, rate) + put(env)


def sine(s, cc, k):
    """the magic circle: s += k cc ; cc -= k s"""
    return mul(cc, k, s) + put(s) + [f'lacc {c(s)}', f'mpy {c(k)},a', 'nop', f'sub {c(cc)},m'] + put(cc)


def onepole(state, x, rate, hp=None):
    """state += rate (x - state); with hp: hp = x - state (before the update)"""
    out = [f'lacc {c(state)}', f'sub {c(x)},a']                 # A = x - state
    if hp:
        out += put(hp)
    return out + [f'mpy {c(rate)},a', 'nop', f'add {c(state)},m'] + put(state)


# the voices in mix order: each output is at d(its index)
D_KICK, D_TUNED, D_SNARE, D_CLAP, D_HATS, D_BELL = range(6)


def out(d):
    return [f'sacd d({d:02x})']


def mix(sig, env, level, d):
    """d(d) = sig * env * level"""
    return mul(sig, env) + put('T') + mul('T', level) + out(d)


def square(phase, inc):
    return [f'lacc {c(phase)}', f'add {c(inc)},a'] + put(phase)


def clip(x, out):
    return [f'lacc {c(x)}', f'mpy {c("ONE")},a', 'sfmo 4', 'nop', f'add {c("ZERO")},m', 'sfmo 0'] + put(out)


def program():
    p = ['st0 diri plri diro plro sel m=2', 'st1 movm', 'raom']
    p += square('BP1', 'BI1') + square('BP2', 'BI2')                    # cowbell phases wrap
    p += ['saom']
    # noise x' = 1 - 2 x^2
    p += [f'lacc {c("N")}', f'mpy {c("N")},a', 'nop', f'sub {c("ONE")},m'] + put('T') + [f'sub {c("T")},m'] + put('N')
    # kick: k = KB + KD x pitch env
    p += mul('KPE', 'KD', 'KB') + put('K') + sine('KS', 'KC', 'K') + mix('KS', 'KAE', 'KLV', D_KICK)
    p += decay('KPE', 'KPD') + decay('KAE', 'KAD')
    # tuned percussion: toms, claves, rim
    p += sine('TS', 'TC', 'TK') + mix('TS', 'TAE', 'TLV', D_TUNED) + decay('TAE', 'TAD')
    # snare: tone + the hats' highpassed noise (computed below, one sample late)
    p += sine('SS', 'SC', 'SK')
    p += mul('H2', 'SNE') + put('T') + mul('T', 'SMX') + put('T') + mul('SS', 'STE', 'T') + put('T') + mul('T', 'SLV') + out(D_SNARE)
    p += decay('STE', 'STD') + decay('SNE', 'SND')
    # clap: noise highpassed at CHP then lowpassed at CLP
    p += onepole('CA', 'N', 'CHP', hp='CF') + onepole('CB', 'CF', 'CLP') + mix('CB', 'CAE', 'CLV', D_CLAP) + decay('CAE', 'CAD')
    # hats: two one-pole highpasses, closed and open envelopes
    p += onepole('HA', 'N', 'HHP', hp='H1') + onepole('HB', 'H1', 'HHP', hp='H2')
    p += [f'lacc {c("HCE")}', f'add {c("HOE")},a'] + put('T') + mul('H2', 'T') + put('T') + mul('T', 'HLV') + out(D_HATS)
    p += decay('HCE', 'HCD') + decay('HOE', 'HOD')
    # cowbell: two squares
    p += clip('BP1', 'BX') + [f'lacc {c("BX")}', f'mpy {c("BAE")},a', 'nop', f'add {c("ZERO")},m'] + put('T')
    p += mul('T', 'BLV') + put('MIX')
    p += clip('BP2', 'BX') + mul('BX', 'BAE') + put('T') + mul('T', 'BLV', 'MIX') + out(D_BELL) + decay('BAE', 'BAD')
    # out: each side the six voices times its own gains
    for side, so in (('L', 'so0_l'), ('R', 'so0_r')):
        p += [f'lirk {D_KICK:02x}']
        p += [f'{"mac" if i else "mpy"} d*+,{c(g + side)}' for i, g in enumerate(('PK', 'PT', 'PS', 'PC', 'PH', 'PB'))]
        p += ['nop', f'domh {so}']
    p += ['bioz 00', 'lacc c(ff)', 'lcaa', 'lpc c*', 'idle']
    return p


def build():
    import tms57002asm as H
    head = ('# tb808.asm: GENERATED by gen_808.py, do not edit. The 808 kit (MIDI program 2): kick, tuned percussion (toms, claves,\n'
            '# rim), snare, clap, closed and open hat, cowbell, in stereo (pans.py). Slots: gen_808.SLOTS; settings: tb808.py.\n')
    body = '\n'.join(program()) + '\n'
    w = H.words(head + body)
    idle = [i - 2 for i, x in enumerate(w) if x == 0xFC4000][-1]
    return head + body.replace('bioz 00', f'bioz {idle:02x}'), idle


if __name__ == '__main__':
    import sys
    sys.path.insert(0, str(HERE))
    text, idle = build()
    (HERE / 'tb808.asm').write_text(text, newline='\n')
    print('idle at', idle, 'of 255')
