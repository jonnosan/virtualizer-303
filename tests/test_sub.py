"""The second oscillator (program 0 only): CC 89 wave, 90 semitones, 92 level on OUT R, 94 detune, 95 level into the filter,
their panel pages SU SE Sd So SF, and the sound from the firmware's own coefficient writes."""
import math
import random

import numpy as np
import pytest

import build_fw303
import tms57002sim as sim
import tb303 as T
from tables import RATE
from test_fw303 import (  # noqa: F401
    KC, PAGE, PAGES, VALUE, boot, built, eeprom, image, number_banks, shown, traced, writes)

WAVE, SEMI, FINE, LVL, MIX = 89, 90, 94, 92, 95
IRAM = dict(zip(('wave', 'semi', 'fine', 'level', 'mix'), range(0x7A, 0x7F)))
SUB = {T.K_O2RATIO, T.K_O2SHAPE, T.K_O2LEV, T.K_O2MIX, T.K_O2LP}
P = {p.label: i for i, p in enumerate(PAGES)}


def send(b, msg, ms=40):
    b.port.clear()
    b.midi_in(bytes(msg))
    b.run_ms(ms)
    return dict(writes(b.port))


def cc(b, num, value, ms=40):
    return send(b, [0xB0, num, value], ms)


def rom(image):
    """Booted with the ROM voice (program 0) loaded."""
    return boot(image, ee=eeprom(marker=0xFF), ms=1000)


def cents(word, ref):
    return 1200 * math.log2(word / ref)


@pytest.fixture
def b(image):
    return rom(image)


LEVEL0 = build_fw303.O2_DEFAULTS[LVL]


def test_the_default_on_out_r_only(b):
    c = b.dsp.coef
    assert (c[T.K_O2LEV], c[T.K_O2MIX]) == (LEVEL0 << 24, 0)
    assert c[T.K_O2RATIO] == T.o2_ratio(-12) and c[T.K_O2SHAPE] == T.O2_SQUARE and c[T.K_O2LP] == 0x7FFFFFFF
    assert [b.iram[a] for a in IRAM.values()] == [1, 12, 50, LEVEL0, 0]
    for num, v in build_fw303.O2_DEFAULTS.items():              # the CC values the manual gives as defaults
        before = bytes(b.iram[0x7A:0x7F])
        cc(b, num, v)
        assert bytes(b.iram[0x7A:0x7F]) == before, num


def test_the_default_is_about_as_loud_as_the_303_and_0_is_silent(image):
    """RMS of a note's first 0.25 s on each output, over the range the built-in patterns play (A1-A2), within 2 dB; level 0: nothing."""
    for note, vel in ((33, 90), (33, 127), (40, 90), (45, 90)):
        b = rom(image)
        send(b, [0x90, note, vel], 8)
        y = voice(b, 12000)
        left, right = (math.sqrt((y[:, i] ** 2).mean()) for i in (0, 1))
        assert abs(20 * math.log10(right / left)) < 2, (note, vel)
        assert abs(y[:, 1]).max() < 0.9
    cc(b, LVL, 0)
    assert abs(voice(b, 3000)[500:, 1]).max() < 1e-5


def test_every_semitone_and_the_clamps(b):
    for value in range(128):
        semis = min(24, max(-24, value - 64))
        got = cc(b, SEMI, value, 15)
        assert set(got) == {T.K_O2RATIO}, value                   # one value changed: one write
        assert abs(cents(got[T.K_O2RATIO], T.o2_ratio(semis))) < 0.01, (value, semis)


@pytest.mark.parametrize('semis', [-24, -13, -12, -5, 0, 7, 12, 23, 24])
def test_detune(b, semis):
    cc(b, SEMI, 64 + semis)
    for value in (0, 14, 39, 63, 64, 65, 89, 114, 127):
        detune = min(50, max(-50, value - 64))
        got = cc(b, FINE, value)[T.K_O2RATIO]
        assert abs(cents(got, T.o2_ratio(semis, detune))) < 0.6, (semis, detune)    # linear approximation
        assert b.iram[IRAM['fine']] == detune + 50


def test_wave_level_and_mix(b):
    assert cc(b, WAVE, 0)[T.K_O2SHAPE] == T.O2_SAW
    assert cc(b, WAVE, 63)[T.K_O2SHAPE] == T.O2_SAW
    assert cc(b, WAVE, 64)[T.K_O2SHAPE] == T.O2_SQUARE
    for v in (0, 1, 64, 127):
        assert cc(b, LVL, v)[T.K_O2LEV] == v << 24
        assert cc(b, MIX, v)[T.K_O2MIX] == build_fw303.voice_curves()[5][v]
    assert cc(b, 81, 8) and b.dsp.coef[T.K_O2MIX] == build_fw303.voice_curves()[5][127]      # other CCs leave it


@pytest.mark.parametrize('program', [1, 2, 3, 4])
def test_other_programs_get_no_sub_writes_and_program_0_gets_them_back(b, program):
    for num, v in ((WAVE, 0), (SEMI, 71), (FINE, 70), (LVL, 90), (MIX, 80)):
        cc(b, num, v)
    mine = {k: b.dsp.coef[k] for k in SUB}
    send(b, [0xC0, program], 1500)
    start = build_fw303.vinit(program)
    for num in (WAVE, SEMI, FINE, LVL, MIX):
        assert cc(b, num, 100) == {}, num
    for k in SUB & set(start):                                  # the 808's own 0x51 (and 0x52) keep their values
        assert b.dsp.coef[k] == start[k] & 0xFFFFFFFF, hex(k)
    for num, v in ((WAVE, 0), (SEMI, 71), (FINE, 70), (LVL, 90), (MIX, 80)):
        cc(b, num, v)
    send(b, [0xC0, 0], 1500)
    assert {k: b.dsp.coef[k] for k in SUB} == mine


def test_romload_puts_the_sub_back_to_its_default(b):
    cc(b, LVL, 90)
    cc(b, MIX, 80)
    b.midi_in(bytes.fromhex('F0 00 20 32 00 07 48 08 F7'))
    b.run_ms(600)
    assert (b.dsp.coef[T.K_O2LEV], b.dsp.coef[T.K_O2MIX]) == (LEVEL0 << 24, 0)


def test_cc_receive_off(image):
    b = boot(image, ee=eeprom(bytes([1, 0, 3, 0]), marker=0xFF), ms=1000)
    assert cc(b, LVL, 90) == {} and b.iram[IRAM['level']] == LEVEL0


def turn(b, n):
    for _ in range(abs(n)):
        b.run_ms(150)
        b.wheel(1 if n > 0 else -1)
    b.run_ms(60)


def test_the_sub_pages(image):
    b = traced(rom(image))
    def goto(label):
        for _ in range(len(PAGES)):
            if b.iram[PAGE] == P[label]:
                break
            b.press(KC['EDIT B'], ms=70, after_ms=20)
        assert b.iram[PAGE] == P[label]
        b.run_ms(900)                                             # the label, then the value
    goto('SU')
    assert shown(b) == VALUE(1)
    b.port.clear()
    turn(b, -1)
    assert dict(writes(b.port))[T.K_O2SHAPE] == T.O2_SAW and shown(b) == VALUE(0)
    goto('SE')
    assert shown(b) == tuple(number_banks(12, True))              # -12
    turn(b, 1)
    assert shown(b) == tuple(number_banks(11, True))
    for _ in range(11):
        turn(b, 1)
    assert shown(b) == VALUE(0) and abs(cents(b.dsp.coef[T.K_O2RATIO], T.o2_ratio(0))) < 0.01
    turn(b, 3)
    assert shown(b) == VALUE(3)
    goto('Sd')
    assert shown(b) == VALUE(0)
    turn(b, -2)
    assert shown(b) == tuple(number_banks(2, True))
    assert abs(cents(b.dsp.coef[T.K_O2RATIO], T.o2_ratio(3, -2))) < 0.5
    goto('So')
    assert shown(b) == VALUE(LEVEL0)
    turn(b, 5)
    assert shown(b) == VALUE(LEVEL0 + 5) and b.dsp.coef[T.K_O2LEV] == LEVEL0 + 5 << 24
    goto('SF')
    turn(b, 7)
    assert shown(b) == VALUE(7) and b.dsp.coef[T.K_O2MIX] == build_fw303.voice_curves()[5][7]
    cc(b, LVL, 99)                                                # a CC changes the shown value of its page
    goto('So')
    cc(b, LVL, 111)
    b.run_ms(20)
    assert shown(b) == VALUE(111)


def voice(b, n=24000):
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[0xFF] = 0xFB000000
    return np.array(list(sim.Sim(T.words(), coefs).run(n)), dtype=float) / 2 ** 23


def fundamental(y):
    sp = abs(np.fft.rfft(y * np.hanning(len(y)), 1 << 17))
    f = np.fft.rfftfreq(1 << 17, 1 / RATE)
    m = (f > 20) & (f < 1000)
    return f[m][sp[m].argmax()]


@pytest.mark.parametrize('semis,hz', [(-12, 55), (0, 110), (7, 164.8)])
def test_both_oscillators_sound_on_a_note(b, semis, hz):
    cc(b, SEMI, 64 + semis)
    cc(b, LVL, 100)
    send(b, [0x90, 45, 100], 60)
    y = voice(b)[4000:]
    assert abs(y[:, 0]).max() > 0.02 and abs(y[:, 1]).max() > 0.2
    assert fundamental(y[:, 0]) == pytest.approx(110, rel=0.02)
    assert fundamental(y[:, 1]) == pytest.approx(hz, rel=0.02)


def test_sub_follows_transpose_sequencer_and_glide(b):
    cc(b, LVL, 100)
    cc(b, 77, 90)                                                 # a long slide
    send(b, [0x90, 45, 100], 60)
    send(b, [0x90, 57, 100], 60)                                  # legato: only the target moves; the DSP glides
    assert b.dsp.coef[T.K_INC] != b.dsp.coef[T.K_INCCUR]
    y = voice(b, 60000)
    assert fundamental(y[2000:8000, 1]) < 100 and fundamental(y[36000:, 1]) == pytest.approx(110, rel=0.03)
    send(b, [0x80, 57, 0], 40)
    ratio = b.dsp.coef[T.K_O2RATIO]
    send(b, [0xB0, 104, 127], 30)
    b.port.clear()
    send(b, [0x90, 45, 100], 1900)                                # a held key transposes the running pattern
    ws = writes(b.port)
    assert any(s == T.K_INC for s, _ in ws) and b.dsp.coef[T.K_O2RATIO] == ratio
    assert not {s for s, _ in ws} & SUB                           # notes never rewrite the sub's settings


def test_a_flood_of_sub_ccs_loses_no_bytes(b):
    """Running status at wire rate, the sequencer and both LFOs running: nothing dropped, the last values land."""
    r = random.Random(3)
    b.midi_in(bytes([0xB0, 108, 60, 109, 0, 112, 60, 113, 30, 104, 127]))
    msg = [0xB0]
    last = {}
    for _ in range(300):
        num, v = r.choice([WAVE, SEMI, FINE, LVL, MIX]), r.randrange(128)
        last[num] = v
        msg += [num, v]
    b.midi_in(bytes(msg))
    b.run_ms(600)
    assert b.iram[0x35] == 0, b.iram[0x35]
    assert b.iram[IRAM['level']] == last[LVL] and b.iram[IRAM['mix']] == last[MIX]
    assert b.dsp.coef[T.K_O2LEV] == last[LVL] << 24
    assert b.max_sp <= 0xFB, hex(b.max_sp)
