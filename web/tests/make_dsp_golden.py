"""Write data/dsp.json: what js/dsp/ must reproduce, computed by the firmware's own Python assembler and coefficient maths.

    python tests/make_dsp_golden.py [--fw DIR]

DIR: the firmware's source repository (default: the folder above this app). For every DSP program in DIR/src/dsp: its words,
its disassembly and, for the programs of the image, the coefficient slots it reads. Then random instruction words with their
disassembly, and coefficient values. Needs Python 3.10+; nothing here talks to a device.
"""
from __future__ import annotations

import argparse
import json
import math
import pathlib
import random
import re
import sys

sys.dont_write_bytecode = True
HERE = pathlib.Path(__file__).resolve().parent


def reads(source: str) -> list[int]:
    """The slots a program reads, as the firmware's build finds them (build_fw303.reads)."""
    out = set()
    for line in source.split('\n'):
        code = line.split('#')[0].strip()
        if code and not code.startswith('sacc'):
            out |= {int(x, 16) for x in re.findall(r'c\(([0-9a-f]{2})\)', code)}
            out |= {int(x, 16) for x in re.findall(r'\blcak ([0-9a-f]{2})\b', code)}
    return sorted(out - {0xFF})




def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--fw', type=pathlib.Path, default=HERE.parents[1])
    dsp = ap.parse_args().fw.resolve() / 'src/dsp'
    sys.path.insert(0, str(dsp))
    import coefs as C
    import tables
    import tms57002asm as A

    programs = []
    for path in sorted(dsp.glob('*.asm')):
        src = path.read_text(encoding='utf-8')
        words = A.assemble(src)
        while words[-1] == 0:
            words.pop()
        text = A.disassemble_program(A.to_bytes(words), 0, len(words)).split('\n')
        programs.append({'name': path.name, 'words': [f'{w:06x}' for w in words], 'text': [t.rstrip() for t in text],
                         'reads': reads(src)})

    rnd = random.Random(57002)
    ones = [op for cat, op in A.OPS if cat == '1'] + [0]
    twos = [op for cat, op in A.OPS if cat == '2'] + [0]
    threes = [op for cat, op in A.OPS if cat == '3']
    words = [rnd.choice(ones) << 18 | rnd.choice(twos) << 11 | rnd.randrange(0x800) for _ in range(3000)]
    words += [0x3F << 18 | rnd.choice(threes) << 11 | rnd.randrange(0x800) for _ in range(300)]

    values = [['hz', f, 1, C.g_coef(f)] for f in (40, 150, 800, 8000)]
    values += [['decayMs', ms, 1, C.decay_coef(ms / 1000)] for ms in (30, 200, 4000)]
    values += [['riseMs', ms, 1, C.glide_coef(ms / 1000)] for ms in (0, 5, 60, 1000)]
    values += [['linear', k, -1 / 16, C.kneg_coef(k)] for k in (0, 2.5, 6)]
    values += [['linear', x, 1, C.q31(x)] for x in (0, 0.1, 0.5, 0.72, 1)]
    values += [['semitones', s, 1 / 16, C.q31(2 ** (s / 12) / 16)] for s in (-24, 0, 7)]
    values += [['note', n, 1, round(tables.phinc_exact(n))] for n in (0, 45, 69, 127)]
    values += [['delayMs', 100, 1, round(0.1 * tables.RATE)], ['db', -6, 1, C.q31(10 ** (-6 / 20))]]
    assert all(math.isfinite(v[1]) for v in values)

    out = {'programs': programs, 'random': [[f'{w:06x}', A.disassemble_word(w)] for w in words], 'values': values,
           'pitch': [tables.phinc(n) for n in range(128)]}
    path = HERE / 'data/dsp.json'
    path.write_text(json.dumps(out, separators=(',', ':')) + '\n', encoding='utf-8', newline='\n')
    print(f'{path.name}: {len(programs)} programs, {len(words)} random words, {len(values)} values')
    return 0


if __name__ == '__main__':
    sys.exit(main())
