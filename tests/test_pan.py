"""The drum pans (pans.py) and the drum channel setting (EEPROM 0x3F9) on the emulator; each pan also heard in the DSP
simulator, as left / right levels, from the coefficients the firmware wrote."""
import numpy as np
import pytest

import build_fw303
import gen_808 as G8
import gen_max606 as M
import tms57002asm as H
import mon
import pans
import tms57002sim as sim
from test_fw303 import NOTE, ask, boot, built, eeprom, image, midi, writes  # noqa: F401

# voice -> the drum note, per program (MIDI program 2 the 808, 4 max 606)
NOTES = {2: {'kick': 36, 'snare': 38, 'clap': 39, 'hats': 42, 'cowbell': 56, 'lt': 41, 'mt': 45, 'ht': 48,
             'claves': 75, 'rim': 37},
         4: {'kick': 36, 'snare': 38, 'hats': 42, 'lt': 41, 'ht': 48, 'cymbal': 51}}
PANNED = [(p, v) for p in (2, 4) for v in NOTES[p] if not (p == 4 and v == 'kick')]


def send(b, msg, ms=40):
    b.midi_in(bytes(msg))
    b.run_ms(ms)


def program(image, n, settings=bytes([1, 0, 3, 3]), at=None):
    b = boot(image, eeprom(settings, at), ms=600)
    send(b, [0xC0 | (settings[0] - 1), n], 1500)
    b.port.clear()
    return b


def heard(b, n, note, velocity=127):
    """(left peak, right peak) of one hit: the simulator fed the coefficients as the firmware left them."""
    send(b, [0x99, note, velocity], 60)
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[0xFF] = 0xFB000000
    if n == 4:
        coefs[M.SLOTS['CAMT']] = 0                     # no compressor: its gain follows the sum of the sides
    w = build_fw303.program_words(n)
    y = np.array(list(sim.Sim(w + [0] * (258 - len(w)), coefs).run(3000)), dtype=float) / 2 ** 23
    return abs(y).max(axis=0)


@pytest.mark.parametrize('n,voice', PANNED)
def test_every_pan_in_the_simulator(image, n, voice):
    b = program(image, n)
    cc, note = pans.CC[voice], NOTES[n][voice]

    def ratio(pan):
        left, right = pans.words(pan)
        return left / 2 ** 31, right / 2 ** 31

    default = heard(b, n, note)
    send(b, [0xB9, cc, 64])
    centre = heard(b, n, note)
    assert centre[0] == pytest.approx(centre[1], rel=0.01) and centre[0] > 0.02
    assert default == pytest.approx(centre * ratio(pans.DEFAULT[voice]), rel=0.03)
    for pan in (0, 32, 127):
        send(b, [0xB9, cc, pan])
        assert heard(b, n, note) == pytest.approx(centre * ratio(pan), rel=0.03, abs=1e-3), pan


def test_808_kick_and_max_606_kick(image):
    assert heard(program(image, 4), 4, 36)[0] == pytest.approx(heard(program(image, 4), 4, 36)[1], rel=1e-6)


def test_each_tom_keeps_its_own_pan(image):
    b = program(image, 2)
    slots = G8.SLOTS['PTL'], G8.SLOTS['PTR']
    set_to = {'lt': 1, 'mt': 30, 'ht': 90, 'claves': 110, 'rim': 127}
    for voice, pan in set_to.items():
        assert midi(b, [0xB9, pans.CC[voice], pan]) == []                      # kept for the hit
    for voice, pan in set_to.items():
        got = midi(b, [0x99, NOTES[2][voice], 100])
        assert got[:2] == list(zip(slots, pans.words(pan))), voice


@pytest.mark.parametrize('n', [2, 4])
def test_level_cc_keeps_the_pan_and_pan_cc_the_level(image, n):
    b = program(image, n)
    cc = dict((name, num) for num, name, _ in M.CCS) if n == 4 else {'SLV': 24}
    for level in (70, 20):
        send(b, [0xB9, cc['SLV'], level])
        send(b, [0xB9, pans.CC['snare'], 30])
        a = heard(b, n, 38)
        send(b, [0xB9, cc['SLV'], 64])
        send(b, [0xB9, cc['SLV'], level])
        assert heard(b, n, 38) == pytest.approx(a, rel=1e-6)
        assert a[1] / a[0] == pytest.approx(30 / 64, rel=0.03)
        send(b, [0xB9, pans.CC['snare'], 64])
        c = heard(b, n, 38)
        assert c[0] == pytest.approx(a[0], rel=0.01) and c[1] == pytest.approx(c[0], rel=0.01)
    send(b, [0xB9, cc['SLV'], 0])
    assert heard(b, n, 38)[0] < c[0] * 0.9


def test_a_program_change_resets_the_pans(image):
    b = program(image, 2)
    fresh = {v: midi(b, [0x99, NOTES[2][v], 100]) for v in ('lt', 'mt', 'ht', 'claves', 'rim')}
    send(b, [0xB9, 72, 0, 73, 0, 74, 0, 79, 0, 80, 0, 71, 0])
    send(b, [0xC0, 0, 0xC0, 2], 3000)
    for v, w in fresh.items():
        assert midi(b, [0x99, NOTES[2][v], 100]) == w, v
    assert b.dsp.coef[G8.SLOTS['PSR']] == pans.words(pans.DEFAULT['snare'])[1]
    send(b, [0xC0, 4], 1500)
    send(b, [0xB9, 71, 127, 24, 127])
    send(b, [0xC0, 0, 0xC0, 4], 3000)
    start = build_fw303.vinit(4)
    for k in ('SLV', 'SDR'):
        assert b.dsp.coef[M.SLOTS[k]] == start[M.SLOTS[k]]
    ws = dict(midi(b, [0xB9, 71, pans.DEFAULT['snare']]))                       # the level is back at 64 too
    assert ws[M.SLOTS['SLV']] == pytest.approx(start[M.SLOTS['SLV']], rel=1e-3)
    assert ws[M.SLOTS['SDR']] == pytest.approx(start[M.SLOTS['SDR']], rel=1e-3)


@pytest.mark.parametrize('n', [0, 1, 3])
def test_pan_ccs_do_nothing_elsewhere(image, n):
    b = program(image, n)
    for cc in range(pans.CC_PAN, pans.CC_PAN + len(pans.PANS)):
        assert midi(b, [0xB9, cc, 5]) == [], cc


def test_pans_only_on_the_drum_channel(image):
    b = program(image, 2)
    assert all(s != G8.SLOTS['PSL'] for s, _ in midi(b, [0xB0, 71, 5]))


@pytest.mark.parametrize('stored,channel', [(0x66, 10), (0xFF, 10), (0, 10), (17, 10), (1, 1), (5, 5), (10, 10), (16, 16)])
def test_stored_drum_channel(image, stored, channel):
    b = program(image, 2, bytes([3, 1, 3, 3]), {0x3F9: bytes([stored])})
    assert b.iram[0x3A] == channel
    on = 0x90 | (channel - 1)
    assert midi(b, [on, 36, 100]) != []
    for other in range(16):
        if other not in (channel - 1, 2):                                       # 2: the 303's (channel 3)
            assert midi(b, [0x90 | other, 36, 100, 0xB0 | other, 20, 9, 0xB0 | other, 71, 9]) == [], other
    assert midi(b, [0xB0 | (channel - 1), 20, 127]) != []


def test_drums_win_on_the_303_channel(image):
    b = program(image, 1, bytes([10, 0, 3, 3]))
    ws = midi(b, [0x99, 36, 100])
    assert ws and all(s != 0x10 for s, _ in ws)
    assert all(s != 0x20 for s, _ in midi(b, [0xB9, 70, 100]))
    b = program(image, 0, bytes([10, 0, 3, 3]))                                 # no drums: the 303's
    assert midi(b, [0x99, 60, 100]) == NOTE(60, True)


def test_a_poke_of_the_drum_channel_takes_effect(image):
    b = program(image, 2)
    ask(b, mon.poke(mon.EEPROM, 0x3F9, bytes([4])))
    b.port.clear()
    assert midi(b, [0x93, 36, 100]) != [] and midi(b, [0x99, 36, 100]) == []


def test_the_drum_channel_ignores_the_bytes_before_it(image):
    """0x3EC-0x3F1 hold anything, 0x3F2 up was never written (0x66 on a real unit): drum channel 10."""
    b = program(image, 2, bytes([1, 1, 3, 3]), {0x3EC: bytes([0x01, 0x0B, 0x3D, 0x66, 0x16, 0x00]), 0x3F2: b'\x66' * 14})
    assert b.iram[0x3A] == 10


@pytest.mark.parametrize('n', [2, 4])
def test_the_monitor_leaves_the_pans_and_the_snare_level_alone(image, built, n):
    """Every monitor op but the ones that load a program, then hits and CCs: the same writes as on a board that got none."""
    from test_fw303 import S
    b, ref = program(image, n), program(image, n)
    for x in (b, ref):
        send(x, [0xB9, 71, 31, 24, 90, 72, 5, 73, 25, 74, 50, 79, 100, 80, 126])
    kept = bytes(b.iram[0x5B:0x62])
    assert kept == (bytes([90, 31]) if n == 4 else bytes([64, pans.DEFAULT['snare']])) + \
        (bytes([5, 25, 50, 100, 126]) if n == 2 else bytes(pans.DEFAULT[v] for v in ('lt', 'mt', 'ht', 'claves', 'rim')))
    for m in (mon.ping(), mon.peek(mon.IRAM, 0, 64), mon.peek(mon.CODE, 0x7FF0, 16), mon.peek(mon.EEPROM, 0x3E0, 64),
              mon.peek(mon.DSP, 0x40, 8), mon.poke(mon.IRAM, 0x66, b'\xff'), mon.poke(mon.EEPROM, 0x2F0, b'\xff\xee\xdd\xcc'),
              mon.poke(mon.EEPROM, 0x2F0, b'\x80'), mon.poke(mon.DSP, 4 * 0xF0, b'\xff\xee\xdd\xcc'), mon.call(S(built[1], 'i2c_dly'), 0xFF, 0xFE),
              mon.note(0x10, 60, True), mon.eeload(0x3FF, 0), mon.frame(0x7E), mon.frame(0x0A, bytes(8)), mon.frame(0x0B)):
        ask(b, m)
        assert bytes(b.iram[0x5B:0x62]) == kept, m.hex()
    for msg in [[0x99, note, 100] for note in NOTES[n].values()] + ([[0xB9, 71, 90], [0xB9, 24, 40]] if n == 4 else []):
        assert midi(b, msg) == midi(ref, msg) != [], msg
