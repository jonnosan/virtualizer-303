"""The front panel in each of the five programs: every key, every page, the wheel; the pages for program, patterns, delay
sync, tempo and setups; and nothing written that the loaded program does not read."""
import random

import pytest

import build_fw303
from test_fw303 import eeprom, KC, LABEL, PAGE, PAGES, VALUE, VALS, boot, built, image, shown, visible, writes  # noqa: F401

P = {p.label: i for i, p in enumerate(PAGES)}
SEQSP, SEQF, STEPMS, DSYNC, PROG, UIMODE = 0x0A, 0x0B, 0x12, 0xC6, 0x79, 0x3F
COMBOS = [0x43, 0x13, 0x19, 0x44]


def program(b, n):
    b.midi_in(bytes([0xC0, n]))
    b.run_ms(900)
    b.take_tx()


def press(b, name, after=200):
    b.press(KC[name] if isinstance(name, str) else name, ms=120, after_ms=after)


def turn(b, n, gap=150):
    for _ in range(abs(n)):
        b.run_ms(gap)
        b.wheel(1 if n > 0 else -1)
    b.run_ms(60)


def goto(b, label):
    if b.iram[UIMODE] == 0:
        press(b, 'ENGINE L')                                # awake: the wheel acts at once
    for _ in range(len(PAGES)):
        if b.iram[PAGE] == P[label]:
            return
        press(b, 'EDIT B')
    assert b.iram[PAGE] == P[label], label


def reads(n):
    return build_fw303.reads(build_fw303.source(n))


def mode(b):
    return b.iram[PROG]


@pytest.fixture
def b(image):
    return boot(image, ms=2500)


@pytest.mark.parametrize('n', [0, 1, 2, 3, 4, 6])
def test_every_key(b, n):
    program(b, n)
    for name in list(KC) + COMBOS:
        program(b, n)                                       # IN/OUT or a page may have changed things
        b.midi_in(bytes([0xB0, 104, 0]))
        b.run_ms(20)
        b.port.clear()
        press(b, name, 300)
        bad = {s for s, _ in writes(b.port)} - reads(mode(b))
        assert not bad, (name, [hex(x) for x in bad])
        assert mode(b) == n, name                           # no key changes the program by itself


@pytest.mark.parametrize('n', [0, 1, 2, 3, 4, 6])
def test_every_page_turned_both_ways(b, n):
    program(b, n)
    for i, page in enumerate(PAGES):
        if page.label == 'Pr' or i not in visible(n):
            continue
        goto(b, page.label)
        b.port.clear()
        turn(b, 3)
        turn(b, 40, gap=20)                                 # accelerated, past the top

        turn(b, -2)
        turn(b, -60, gap=20)
        turn(b, 5)
        bad = {s for s, _ in writes(b.port)} - reads(n)
        assert not bad, (page.label, [hex(x) for x in bad])
        assert b.iram[PAGE] == i and mode(b) == n, page.label
        if page.virtual and page.label.startswith('S'):
            assert 0 <= b.iram[0x7A + page.slot - 8] <= page.max, page.label
        if page.label == 'dL':
            assert b.dsp.coef[0x4A] == build_fw303.voice_curves()[2][b.iram[0x34]]
        if page.slot >= 0x20 and not page.virtual and not page.eeprom:
            assert 0 <= b.iram[VALS + page.slot - 0x20] <= page.max, page.label
    assert b.max_sp <= 0xFB, hex(b.max_sp)


def test_program_page(b):
    goto(b, 'Pr')
    for want in (1, 2, 3, 4, 6):                            # (none stored: 5 is passed over)
        loads = len(b.dsp.loads)
        turn(b, 1)
        b.run_ms(900)
        assert mode(b) == want and len(b.dsp.loads) == loads + 1
    for want, kit in ((1, 0x80), (3, 0x80), (0, 0x80), (0, 0), (0, 0)):    # 7, 8: with the 808; 9: FX mode; 10: the last
        turn(b, 1)
        assert mode(b) == want and (b.iram[SEQF] if want else b.iram[SEQSP]) & 0x80 == kit
    assert b.iram[0xCA] == 0
    for _ in range(9):
        turn(b, -1)
    assert not b.iram[SEQSP] & 0x80
    b.run_ms(900)
    assert mode(b) == 0


def test_engine_l_and_the_pattern_pages(b):
    program(b, 1)                                           # (program 0 has no drum page)
    press(b, 'ENGINE L')
    assert b.iram[PAGE] == P['Pr']
    goto(b, 'bP')
    turn(b, 3)
    assert b.iram[SEQSP] >> 4 == 3
    goto(b, 'dP')
    turn(b, 5)
    assert b.iram[SEQF] >> 4 & 7 == 5
    turn(b, 9, gap=20)
    assert b.iram[0xC5] == 0x80 and b.iram[SEQSP] >> 4 == 3 # 8: the empty one
    turn(b, -1)
    assert b.iram[0xC5] == 0 and b.iram[SEQF] >> 4 & 7 == 7


def test_tempo_page(b):
    goto(b, 'tE')
    assert b.iram[STEPMS] == 120
    turn(b, 1)
    assert b.iram[STEPMS] == round(15000 / 126)
    turn(b, 80, gap=20)
    assert b.iram[STEPMS] == round(15000 / 199)
    turn(b, -100, gap=20)
    assert b.iram[STEPMS] == 250
    turn(b, 1)
    assert b.iram[STEPMS] == round(15000 / 61)


def test_delay_sync_page(b):
    goto(b, 'dS')
    b.port.clear()
    turn(b, 5)
    assert b.iram[DSYNC] == 5 and [v for s, v in writes(b.port) if s == 0x48][-1] == 120 * 12 * 125 // 16
    turn(b, -5)
    assert b.iram[DSYNC] == 0


def test_store_and_recall_from_the_panel(b):
    program(b, 1)
    goto(b, 'bP')
    turn(b, 2)
    goto(b, 'dP')
    turn(b, 6)
    press(b, 'EFFECT')                                      # a random bass pattern on top
    seed = b.iram[0xC4]
    press(b, 'STORE')                                       # shows the setups page
    assert b.iram[PAGE] == P['rc']
    turn(b, 3)                                              # choosing a slot loads nothing
    assert b.iram[0xC4] == seed
    press(b, 'STORE', 400)                                  # saves to slot 3
    assert saved(b, 3)[-14:-12] == [seed, 0] and saved(b, 3)[-10:-8] == [0x20, 0x60]
    goto(b, 'bP')
    turn(b, 3)                                              # from the random pattern: built-in bass 3
    press(b, 'STORE')                                       # to the page again (slot 0 shown)
    turn(b, 3)
    assert b.iram[SEQSP] >> 4 == 3 and b.iram[0xC4] == 0    # still ours
    press(b, 'STORE', 400)                                  # overwrites the used slot with what plays now
    assert saved(b, 3)[-14:-12] == [0, 0] and saved(b, 3)[-10:-8] == [0x30, 0x60]
    goto(b, 'bP')
    turn(b, -4)
    press(b, 'STORE')
    turn(b, 3)
    press(b, 'ENGINE R', 150)                               # loads
    assert b.iram[SEQSP] >> 4 == 3 and b.iram[SEQF] >> 4 & 7 == 6 and b.iram[PAGE] == P['rc']


def saved(b, slot):
    """The values of a setup slot (build_fw303.SOUND's order), or None when it is not a good one."""
    s = bytes(b.ee.mem[48 * slot:48 * slot + len(build_fw303.SOUND) + 2])
    return list(s[1:-1]) if s == build_fw303.slot_bytes(list(s[1:-1])) else None


def test_store_from_another_page_only_shows_slot_0(b):
    press(b, 'STORE')
    turn(b, 2)
    press(b, 'EQ LO', 9000)
    before = bytes(b.ee.mem)
    press(b, 'STORE', 400)
    assert bytes(b.ee.mem) == before
    press(b, 'STORE', 400)                                  # slot 0: what the page starts with
    assert saved(b, 0) and bytes(b.ee.mem[48:]) == before[48:]


def test_tempo_turned_slowly_never_sticks(b):
    goto(b, 'tE')
    seen = [b.iram[STEPMS]]
    for _ in range(60):
        turn(b, 1)
        seen.append(b.iram[STEPMS])
    assert all(y < x or y == 75 for x, y in zip(seen, seen[1:])) and seen[-1] == 75
    for _ in range(190):
        turn(b, -1)
        seen.append(b.iram[STEPMS])
    assert seen[-1] == 250


def test_the_live_input_and_fx_mode(b):
    full = 0x7FFFFFFF

    def send(msg):
        b.port.clear()
        b.midi_in(bytes(msg))
        b.run_ms(40)
        return dict(writes(b.port))
    assert send([0xB0, 87, 100])[0x4B] == 100 << 24
    on = send([0xB0, 88, 127])
    assert (on[0x11], on[0x1B], on[0x19], on[0x4C]) == (full, full, full, 0)
    assert send([0x90, 45, 100])[0x11] != 0
    assert send([0x80, 45, 0])[0x11] == full                 # the note ends, the VCA stays open
    off = send([0xB0, 88, 0])
    assert off[0x11] == 0 and off[0x4C] == full and off[0x19] != full
    goto(b, 'In')
    b.port.clear()
    turn(b, 3)
    assert dict(writes(b.port))[0x4B] == 103 << 24
    goto(b, 'Fh')
    turn(b, 1)
    assert b.iram[SEQSP] & 0x80
    program(b, 2)
    assert not b.iram[SEQSP] & 0x80 and b.iram[0x7F] == 0
    assert send([0xB0, 87, 100, 0xB0, 88, 127]) == {}
    program(b, 0)
    turn(b, 0)


def test_fx_mode_passes_the_input_through_the_filter(image):
    import numpy as np
    import tms57002sim as sim
    import tms57002asm as H
    b = boot(image, ee=eeprom(marker=0xFF), ms=2500)                       # program 0 loaded, as at a normal power-on
    b.port.clear()
    b.midi_in(bytes([0xB0, 87, 127, 0xB0, 88, 127, 0xB0, 70, 110]))
    b.run_ms(100)
    coefs = {k: v for k, v in enumerate(b.dsp.coef[:0x100])}
    coefs[0xFF] = 0xFB000000
    s = sim.Sim(H.words((H.TABLE.parent / 'tb303.asm').read_text()), coefs)
    out = []
    for i in range(3000):
        x = int(0.3 * np.sin(2 * np.pi * 500 * i / 46875) * (2 ** 23 - 1))
        out += [left for left, _ in s.run(1, inl=x)]
    assert abs(np.array(out[1500:])).max() / 2 ** 23 > 0.02

@pytest.mark.parametrize('seed', [11, 12, 13, 14, 15, 16, 17, 18, 19, 20])
def test_random_panel_and_midi(image, seed):
    r = random.Random(seed)
    b = boot(image, ms=2500)
    codes = list(KC.values()) + COMBOS
    n = [0, 1, 2, 3, 4, 6][seed % 6]
    program(b, n)
    programs = b.watch[0x79] = []
    for _ in range(300):
        k = r.random()
        before = mode(b)
        programs.clear()
        b.port.clear()
        if k < 0.35:
            press(b, r.choice(codes), r.choice([60, 200]))
        elif k < 0.65:
            b.wheel(r.choice([-5, -1, 1, 2, 9]))
            b.run_ms(r.choice([5, 40, 200]))
        else:
            b.midi_in(bytes(r.choice([[0x90, r.randrange(128), r.choice([0, 90, 127])], [0x80, 40, 0],
                                      [0xB0, r.randrange(70, 119), r.randrange(128)], [0xF8], [0xF8, 0xF8], [0xFA], [0xFC],
                                      [0x99, r.choice([36, 38, 42, 46, 49]), r.choice([100, 127])], [0xC0, r.randrange(12)],
                                      [0xB0, r.choice([89, 90, 92, 94, 95]), r.randrange(128)], [0xB9, r.randrange(20, 55), r.randrange(128)]])))
            b.run_ms(r.choice([2, 20, 90]))
        after = mode(b)
        if not programs:                                            # (a quick turn of the wheel can go through another one and back)
            bad = {s for s, _ in writes(b.port)} - reads(after)
            assert not bad, (before, [hex(x) for x in bad])
    assert b.max_sp <= 0xFB, hex(b.max_sp)
    b.run_ms(1100)                                                  # (a changed channel still to be written)
    b.iram[0x39], b.iram[0x3A] = 1, 10                              # the wheel may have changed either channel
    program(b, 0)
    b.run_ms(1000)
    b.midi_in(bytes([0xB0, 104, 0, 0xB0, 123, 0]))
    b.run_ms(100)
    b.port.clear()
    b.midi_in(bytes([0x90, 45, 100]))
    b.run_ms(60)
    assert any(s == 0x11 and v for s, v in writes(b.port))          # still alive, still plays


def test_fx_mode_is_program_0_only_and_survives_the_sequencer(image):
    b = boot(image, ee=eeprom(marker=0xFF), ms=2500)

    def send(msg, ms=40):
        b.midi_in(bytes(msg))
        b.run_ms(ms)
    program(b, 1)
    send([0xB0, 88, 127])
    assert not b.iram[SEQSP] & 0x80
    program(b, 0)
    send([0xB0, 88, 127])
    send([0xB0, 104, 127], 1500)                            # the sequencer runs, rests and all
    send([0xB0, 104, 0], 100)
    assert (b.dsp.coef[0x11], b.dsp.coef[0x1B], b.dsp.coef[0x4C]) == (0x7FFFFFFF, 0x7FFFFFFF, 0)
    send([0xB0, 123, 0])
    assert b.dsp.coef[0x11] == 0x7FFFFFFF
    send([0xB0, 88, 0])
    assert (b.dsp.coef[0x11], b.dsp.coef[0x4C]) == (0, 0x7FFFFFFF)
