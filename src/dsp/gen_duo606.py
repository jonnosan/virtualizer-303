"""MIDI program 6: two drum kits, the 808's sounds on OUT L and the 606's on OUT R. Both are the kit of tb303x606.asm (program 1);
the left one has its slots KIT_UP higher, and settings make it an 808 (kit_vals in fw303.asm).

It is not in the image: the 8051 makes it at each load from program 1's words (duo_load), and build_fw303.py checks that this gives
the program built here. `pad` no-operations before the kits put the idle where program 1 has it, so that the end is program 1's too."""
import re

import gen_lite606 as G

KIT_UP = 0x40
KIT_LOW = 0x50                                                  # the kit's own slots begin here; c(16) and c(45) are shared


def left():
    s = re.sub(r'c\(([0-9a-f]{2})\)', lambda m: f'c({int(m[1], 16) + KIT_UP:02x})' if int(m[1], 16) >= KIT_LOW else m[0], G.kit())
    return s.replace('domh so0_r', 'domh so0_l')


def build():
    import tms57002asm as H
    one = G.build()
    n = len(H.assemble(one))
    head = 'st0 diri plri diro plro sel m=2\nst1 movm\n'
    tail = re.search(r'\nbioz ..\nlacc c\(ff\)\nlcaa\nlpc c\*\nidle\n$', one)[0][1:]
    body = 'saom\n' + left() + G.kit() + tail
    pad = n - len(H.assemble(head + body))
    assert pad >= 0
    return head + 'nop\n' * pad + body
