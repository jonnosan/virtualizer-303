"""The note table and the sample rate, shared by the build and the tests."""
RATE = 46875.0   # the TMS57002 sample rate in the DSP1000P: 12 MHz / 256


def phinc_exact(note: int) -> float:
    """Phase increment, in 2**-32 cycles per sample, of MIDI note `note` (A4 = 69 = 440 Hz)."""
    return 440.0 * 2 ** ((note - 69) / 12) / RATE * 2 ** 32


def phinc_table() -> list[int]:
    """The 12 values (notes 96..107) the 8051 shifts to reach every note."""
    return [round(phinc_exact(96 + s)) for s in range(12)]


def phinc(note: int) -> int:
    """What the 8051 computes for `note` (0-127): table value shifted by the octave."""
    o, s = divmod(note, 12)
    v = phinc_table()[s]
    return (v >> (8 - o) if o <= 8 else v << (o - 8)) & 0xFFFFFFFF


def phinc_inc() -> str:
    """phinc.inc: the table as .db lines."""
    lines = ['PHINC:                                  ; 12 x 4 bytes, MSB first']
    for s, v in enumerate(phinc_table()):
        lines.append('        .db     0x%02X,0x%02X,0x%02X,0x%02X         ; note %d' % (*v.to_bytes(4, 'big'), 96 + s))
    return '\n'.join(lines) + '\n'
