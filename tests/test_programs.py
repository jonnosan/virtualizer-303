"""The assembler, rules every DSP program must keep that the simulator cannot show, and the image itself."""
import hashlib

import pytest

import build_fw303
import tms57002asm as A

BIOZ, IDLE = 0xFF8000, 0xFC4000         # bioz: its target in the low byte
SOURCES = sorted(p.name for p in build_fw303.DSP.glob('*.asm'))


def words(name):
    return A.assemble((build_fw303.DSP / name).read_text())


def test_setup_fields_and_forms():
    assert A.assemble('st0 diri plri diro plro sel m=2') == [0x0288A2]
    assert A.assemble('st1 movm') == [0x20]
    assert A.assemble('st0 = 0x0288a2')[0] == 0x0288A2
    assert A.assemble('nop') == [0]
    for line in ('mac d*+,c*+ ; add c(05),a', 'b 1f', 'idle', 'add d(12),m'):
        w, = A.assemble(line)
        assert A.assemble(A.disassemble_word(w)) == [w]


def test_unknown_instruction():
    with pytest.raises(ValueError):
        A.assemble('frobnicate d*')


@pytest.mark.parametrize('name', SOURCES)
def test_disassembled_and_assembled_again(name):
    w = words(name)[2:]
    assert A.assemble(A.disassemble(w)) == w


@pytest.mark.parametrize('name', SOURCES)
def test_every_program_fits_and_its_bioz_names_the_idle(name):
    """On the chip a taken bioz is a real branch: a wrong target makes the program loop without waiting for the sample."""
    w = words(name)[2:]
    assert len(w) <= 256
    idle, = [i for i, x in enumerate(w) if x == IDLE]
    assert [x & 0xFF for x in w if x & 0xFFFF00 == BIOZ] == [idle]


def test_the_delay_memory_gets_its_14_slots():
    """Between the wre and the rde, and from the rde round to the next sample's srbd."""
    text = [A.disassemble_word(w) for w in words('tb303.asm')[2:]]
    at = {op: next(i for i, t in enumerate(text) if t.split(' ')[0] == op) for op in ('srbd', 'wre', 'rde', 'idle')}
    assert at['rde'] - at['wre'] >= 14
    assert at['idle'] - at['rde'] + at['srbd'] >= 14


def test_the_built_image_is_the_released_one():
    root = build_fw303.HERE.parents[1]
    want = {name: digest for digest, name in (line.split() for line in (root / 'firmware/SHA256SUMS').read_text().splitlines())}
    chip = build_fw303.build()[1]
    assert hashlib.sha256(chip).hexdigest() == want['dsp1000p-303-3.03-27c256.bin']
    assert hashlib.sha256(chip * 2).hexdigest() == want['dsp1000p-303-3.03-27c512.bin']
