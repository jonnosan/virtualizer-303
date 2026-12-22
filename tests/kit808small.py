"""Reference: the 808 sounds for the small kit of tb303x606.asm and tbsq606.asm (programs 1 and 3; the programs are unchanged).

The kit's kick, snare and hats have the 808 kit's structure but for two things, and the 808 program's own values fit them:
every slot with a drum-channel control takes the setting, and the DRUMTAB table, that the 808 program (kit 2) has under the
same CC. Only these are its own:
- KK: the 808 kick slides from 52 to 44.5 Hz, this one cannot. 47.49 Hz fits the slide best; it is entry 35 of the 808's
  tune table (CC 21 = 70), so it needs no table either;
- HHP: one highpass does the work of the 808 program's two, so it has to be steeper;
- the closed and open hats' trigger values are the 808's.
"""
import gen_808
import tb606
import tb808
from build_fw303 import drum_ccs, drum_table
from coefs import q31
from gen_lite606 import KIT_BASE, SHARED

KK, HHP = 0x50, 0x7A
KK_ENTRY = 35                                                   # of 64, in the 808's table of CC 21; 32 = value 64
HHP_808 = q31(0.95)


def ccs():
    """[(CC, slot, law, value at 64)] like build_fw303.drum_ccs, for this kit: kit 1's CCs and slots, kit 2's tables."""
    theirs = {}
    for kit, cc, _, law, mid in drum_ccs():
        if kit == 2:
            theirs.setdefault(cc, []).append((law, mid))
    return [(cc, slot, *theirs[cc].pop(0)) for kit, cc, slot, _, _ in drum_ccs() if kit == 1]


def settings():
    """{slot: value}: all this kit's settings, as DRUMTAB holds them (the top 3 bytes)."""
    out = {slot: drum_table(law, mid)[KK_ENTRY if slot == KK else 32] for _, slot, law, mid in ccs()}
    return {**out, HHP: HHP_808}


def settings_606():
    return {(s if s in SHARED else s + KIT_BASE): v for s, v in tb606.settings().items()}


def changed():
    """{slot: (606 value, 808 value)}, the slots that differ."""
    old = settings_606()
    return {s: (old[s], v) for s, v in sorted(settings().items()) if old[s] & 0xFFFFFF00 != v & 0xFFFFFF00}


def hit(voice):
    """The writes of a hit. Kick and snare: the 606 kit's own records."""
    own = [(s + KIT_BASE, v) for s, v in tb606.HIT[voice]]
    theirs = dict(tb808.hit(voice))
    if voice == 'closed':
        return [(0x7B, theirs[gen_808.SLOTS['HCE']]), (0x7C, 0)]
    if voice == 'open':
        return [(0x7C, theirs[gen_808.SLOTS['HOE']])]
    return own


VOICES = ('kick', 'snare', 'closed', 'open')

if __name__ == '__main__':
    print('slot  606 kit   808 small')
    for s, (a, b) in changed().items():
        print(f'  {s:02X}  {a:08X}  {b:08X}')
    for v in ('closed', 'open'):
        print(v, 'hit:', ' '.join(f'{s:02X}={x:08X}' for s, x in hit(v)))
