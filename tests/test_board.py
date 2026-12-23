"""The routines that drive the board, against data sheet limits and under load: the exact 1 ms tick, the serial set-up, the
key scan with bouncing keys, the wheel at speed, the EEPROM bus's times, the DSP load's time, no MIDI byte lost."""
import random

import pytest

import build_fw303
import mon
from emu51 import IE, IP, P3, PCON, SCON, TCON, TMOD, Board
from test_fw303 import (  # noqa: F401
    KEYCODE, KEYNEW, KEYS, SETTINGS, S, WHEEL, WHEELTOT, ask, boot, built, eeprom, image, power_on, traced, w3image, writes)

SEQSP, STEPMS, RXOVF = 0x0A, 0x12, 0x35
RETI = 0x32


def lost(b):
    """MIDI bytes that never reached the parser: the ring was full, or the interrupt came too late."""
    return b.iram[RXOVF] + b.rx_lost


def timed(b, start, end):
    """Log (start cycle, cycles taken) of each run of the interrupt handler at `start` (before `end`), LCALL and RETI included."""
    log, began = [], []

    def enter(b):
        began.append(b.cycles - 2)
    b.hooks[start] = enter
    for a in range(start, end):
        if b.code[a] == RETI:
            b.hooks[a] = lambda b: log.append((began[-1], b.cycles + 2 - began[-1]))
    return log


def traffic(r, ms):
    """Notes, CCs and clocks back to back for ms."""
    out = bytearray()
    while len(out) * 0.32 < ms:
        out += bytes(r.choice([[0x90, r.randrange(30, 60), r.choice([0, 90, 110])], [0xB0, r.choice([70, 71, 81]), r.randrange(128)],
                               [0xFE], [0x99, 36, 100]]))
    return bytes(out)


# ---- the tick ---------------------------------------------------------------------------------------------------------------

def test_the_tick_is_exactly_1000_cycles(image, built):
    """The handler starts late by its latency, but that never adds up: 6000 ticks take 6 s."""
    b = boot(image, eeprom(marker=0xFF), ms=2000)
    log = timed(b, S(built[1], 'tick_isr'), S(built[1], 'wheel_isr'))
    b.midi_in(bytes([0xB0, 104, 127, 0xB0, 108, 60]) + traffic(random.Random(1), 3000))
    for _ in range(60):
        b.wheel(1)
        b.run_ms(95)
    late = [t - 1000 * i for i, (t, _) in enumerate(log)]
    assert len(log) in (5999, 6000, 6001)
    assert max(late) - min(late) < 250, (min(late), max(late))              # (the serial handler, a wheel step)
    assert abs(sum(late[-500:]) - sum(late[:500])) / 500 < 25               # and no drift


def test_a_software_reloaded_timer_would_run_slow():
    """The emulator's interrupt latency is real enough to show the fault the tick had: Timer 0 reloaded by its handler."""
    code = bytearray(256)
    code[0:2] = bytes([0x80, 0x2E])                                         # SJMP 0x30
    code[0x0B:0x13] = bytes([0x75, 0x8A, 0x18, 0x75, 0x8C, 0xFC, 0x05, 0x40])       # TL0, TH0 <- 0xFC18; INC 0x40
    code[0x13] = RETI
    code[0x30:0x3E] = bytes([0x75, 0x89, 0x01, 0x75, 0xA8, 0x82, 0xD2, 0x8D, 0xD2, 0x8C, 0xA4, 0xA4, 0x80, 0xFC])
    b = Board(bytes(code))
    b.iram[0x40] = 0
    b.watch[0x40] = []
    b.run_ms(100)
    at = []
    b.hooks[0x0B] = lambda b: at.append(b.cycles)
    b.run_ms(1000)
    period = (at[-1] - at[0]) / (len(at) - 1)
    assert 1003 < period < 1012, period


@pytest.mark.parametrize('stepms', [50, 75, 120, 250])
def test_exact_tempo(image, built, stepms):
    """The internal clock's 16ths, over 6 s and with MIDI traffic: every one within 4 ms of its place, none drifting."""
    b = boot(image, eeprom(marker=0xFF), ms=2000)
    b.iram[STEPMS] = stepms
    at = []
    b.hooks[S(built[1], 'seq_step')] = lambda b: at.append(b.cycles)
    b.midi_in(bytes([0xB0, 104, 127]) + traffic(random.Random(2), 5900))
    b.run_ms(6000)
    n = len(at)
    assert n == 6000 // stepms or n == 6000 // stepms + 1
    late = [t - at[0] - i * stepms * 1000 for i, t in enumerate(at)]
    assert all(abs(x) < 4000 for x in late), late
    third = n // 3
    assert abs(sum(late[-third:]) / third - sum(late[:third]) / third) < 1000


def test_the_handlers_are_short(image, built):
    b = boot(image)
    sym = built[1]
    ticks = timed(b, S(sym, 'tick_isr'), S(sym, 'wheel_isr'))
    b.key = 0x28
    b.iram[0x51] = 100
    b.run_ms(300)
    assert max(d for _, d in ticks) <= 110 and sum(d for _, d in ticks) / len(ticks) <= 68
    b = boot(image)
    wheel = timed(b, S(sym, 'wheel_isr'), S(sym, 'uart_isr'))
    b.wheel(3)
    b.wheel(-3)
    assert len(wheel) == 6 and max(d for _, d in wheel) <= 45


def test_the_display_has_time_to_go_dark(image):
    """The gaps between strobe 0, the segments and the new strobe: in every tick the same, whatever else the tick does, and no
    shorter than on units known to show no ghosts (the original firmware: 12 and 11 us at least)."""
    b = traced(boot(image, eeprom(marker=0xFF), ms=2000))
    b.midi_in(bytes([0xB0, 104, 127]))                                      # the sequencer: the beat light's point comes and goes
    b.key = 0x28
    b.run_ms(2000)
    at = next(i for i, (_, port, v) in enumerate(b.dlog) if port == 0x30 and v == 0)
    log = b.dlog[at:]
    points = {seg >> 7 for (_, _, seg), (_, _, st) in zip(log[1::3], log[2::3]) if st == 4}
    gaps = {(y[0] - x[0], z[0] - y[0]) for x, y, z in zip(log[::3], log[1::3], log[2::3])}
    assert points == {0, 1} and gaps == {(13, 14)}


# ---- the serial port ------------------------------------------------------------------------------------------------------------

def test_the_serial_set_up(image):
    b = boot(image)
    assert b.bit_time() == 32                                               # 31250 baud at 12 MHz
    assert b.sfr[SCON] & 0xF0 == 0x70 and not b.sfr[PCON] & 0x80            # mode 1, the stop bit checked, the receiver on
    assert b.sfr[TMOD] == 0x20 and b.sfr[TCON] & 0xF1 == 0x41               # Timer 1 only, the wheel on an edge
    assert b.sfr[IP] == 0x10 and b.sfr[IE] == 0xB1                          # serial high; EA, Timer 2, serial, INT0
    assert b.sfr[P3] & 0x0F == 0x0F


def test_a_wrong_serial_set_up_is_seen(built):
    plain, sym = built
    at = S(sym, 'uart_init')
    i = plain.index(bytes([0x75, SCON, 0x70]), at)
    for v in (0x40, 0x60, 0xB0, 0x30):                                      # receiver off, off, mode 2, mode 0
        img = bytearray(plain)
        img[i + 2] = v
        b = boot(bytes(img))
        b.midi_in(mon.ping())
        b.run_ms(100)
        assert b.take_tx() == b'' and b.rx_lost
    i = plain.index(bytes([0x74, 0xFF, 0xF5, 0x8D]), at)
    img = bytearray(plain)
    img[i + 1] = 0xFE
    b = boot(bytes(img))
    b.midi_in(mon.ping())
    b.run_ms(100)
    assert b.take_tx() == b''


def test_a_start_again_by_a_call_of_address_0(image):
    """The monitor's op 03 as a restart: the board routines set everything up again from whatever state it is in."""
    b = boot(image, eeprom(marker=0xFF), ms=1000)
    b.midi_in(bytes([0x90, 45, 100, 0xB0, 104, 127]))
    b.run_ms(200)
    b.midi_in(mon.call(0))
    b.run_ms(1500)
    b.take_tx()
    assert ask(b, mon.ping())[0] == 0x40 and not b.iram[0x0B] & 1
    b.port.clear()
    b.midi_in(bytes([0x90, 45, 100]))
    b.run_ms(20)
    assert any(s == 0x11 and v for s, v in writes(b.port))
    b.press(0x22)
    b.wheel(2)
    assert b.iram[0x0B] & 1 and b.iram[WHEELTOT] == 2


# ---- the keys ---------------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize('name', list(KEYS))
def test_every_key_with_bounces(w3image, name):
    """Contacts that chatter for up to 20 ms at both ends, at any phase against the scan: one press, with the right code."""
    r = random.Random(name)
    b = boot(w3image)
    code = KEYS[name]
    b.watch[KEYNEW] = []

    def chatter(ms, end):
        t = 0
        while t < ms:
            b.key = r.choice([0, code])
            d = r.choice([0.1, 0.5, 1, 3])
            b.run_ms(d)
            t += d
        b.key = end
    for _ in range(12):
        seq = b.iram[0x65]
        b.watch[KEYNEW].clear()
        chatter(r.uniform(0, 20), code)
        b.run_ms(r.uniform(57, 120))
        assert b.iram[KEYCODE] == code
        chatter(r.uniform(0, 20), 0)
        b.run_ms(r.uniform(60, 90))
        assert [v for _, v in b.watch[KEYNEW]] == [code] and b.iram[0x65] == (seq + 1) & 0xFF
        assert b.iram[0xD0] == code and b.iram[KEYCODE] == 0


def scans(b, codes):
    """One key code per scan (8 ms, from the middle between two scans)."""
    while b.iram[0x15] & 7 != 4:
        b.run_ms(0.25)
    for c in codes:
        b.key = c
        b.run_ms(8)
    b.key = 0


@pytest.mark.parametrize('codes,want', [
    ([0x28] * 6, []), ([0x28] * 7, [0x28]), ([0x28] * 60, [0x28]),                  # the 6th scan after the contact decides
    ([0x28] * 3 + [0x29] * 20, [0x29]), ([0x28] * 10 + [0x29] * 20, [0x28]),        # another key joins: in the window, after it
    ([0x28, 0, 0x28] + [0x28] * 5, []), ([0x28, 0, 0x28] + [0x28] * 6, [0x28]),     # a new contact starts the window again
    ([0x28] * 5 + [0, 0x28] + [0x28] * 5, []), ([0x28] * 5 + [0, 0x28] + [0x28] * 6, [0x28]),     # ... at its last scan too
    ([0x28] + [0] * 5 + [0x28] * 7, [0x28]), ([0x28] * 7 + [0] + [0x24] * 7, [0x28, 0x24])])
def test_the_settle_window(w3image, codes, want):
    b = boot(w3image)
    b.watch[KEYNEW] = []
    scans(b, codes)
    b.run_ms(100)
    assert [v for _, v in b.watch[KEYNEW]] == want


# ---- the wheel ----------------------------------------------------------------------------------------------------------------------

def test_the_wheel_both_ways_at_speed(w3image):
    """500 steps in random directions, 1 to 3 ms apart and low for 0.3 ms, with bounces, under dense MIDI: none lost, none added."""
    r = random.Random(3)
    b = boot(w3image)
    b.midi_in(traffic(r, 1500))
    total = 0
    for _ in range(500):
        up = r.random() < 0.5
        total += 1 if up else -1
        for _ in range(r.choice([0, 0, 1, 2])):                             # low for a few us only: no step
            b.step_edge(up)
            b.run_cycles(r.choice([1, 3]))
            b.step_release()
            b.run_cycles(r.choice([20, 60]))
        b.step_edge(up)
        b.run_ms(0.3)
        b.step_release()
        b.run_ms(r.uniform(0.7, 2.7))
    assert b.iram[WHEEL] == b.iram[WHEELTOT] == total & 0xFF
    assert lost(b) == 0


def test_edges_while_a_step_is_handled_are_its_bounces(w3image, built):
    b = boot(w3image)
    at = S(built[1], 'wheel_isr')
    for extra in (4, 12, 20, 24):                                           # an edge that many cycles into the handler
        n = b.iram[WHEELTOT]
        b.step_edge(True)
        assert b.run_until(at, 2)
        b.run_cycles(extra)
        b.step_edge()
        b.run_ms(0.5)
        b.step_release()
        b.run_ms(3)
        assert b.iram[WHEELTOT] == n + 1, extra


# ---- the EEPROM's bus -----------------------------------------------------------------------------------------------------------------

class Bus:
    """The times on SCL and SDA (cycles = us) as the master drives them, against the 24C08's 100 kHz limits."""
    LIMITS = {'low': 4.7, 'high': 4.0, 'start set-up': 4.7, 'start hold': 4.0, 'stop set-up': 4.7, 'bus free': 4.7,
              'data set-up': 0.25, 'read': 4.5}

    def __init__(self, b):
        self.b, self.pins, self.least = b, b.ee.pins, {}
        self.fell = self.rose = self.moved = self.stop = self.start = -10 ** 6
        b.ee.pins = self.spy
        rd = b.rd_bit

        def read(bit):
            if bit == 0xB4 and b.ee.scl:                                    # MOV C,SDA with the clock high
                self.note('read', b.cycles - self.fell)
            return rd(bit)
        b.rd_bit = read

    def note(self, what, t):
        self.least[what] = min(t, self.least.get(what, 10 ** 9))

    def spy(self, scl, sda):
        ee, t = self.b.ee, self.b.cycles
        if scl and not ee.scl:
            self.note('low', t - self.fell)
            self.note('data set-up', t - self.moved)
            self.rose = t
        elif ee.scl and not scl:
            self.note('high', t - self.rose)
            self.note('start hold', t - self.start)
            self.fell = t
        if sda != ee.sda:
            assert not (scl != ee.scl)
            self.moved = t
            if scl and not sda:
                self.note('start set-up', t - self.rose)
                self.note('bus free', t - self.stop)
                self.start = t
            elif scl:
                self.note('stop set-up', t - self.rose)
                self.stop = t
        self.pins(scl, sda)


def test_eeprom_times(image):
    b = boot(image, eeprom(marker=0xFF), ms=1000)
    bus = Bus(b)
    ask(b, mon.poke(mon.EEPROM, 0x2F0, bytes([0xAA, 0x55, 0x00, 0xFF])))
    assert mon.parse(ask(b, mon.peek(mon.EEPROM, 0x2EE, 8)))['data'] == bytes([0xFF, 0xFF, 0xAA, 0x55, 0x00, 0xFF, 0xFF, 0xFF])
    b.midi_in(bytes([0xB0, 117, 2]))
    b.run_ms(500)
    ask(b, mon.eeload(0, 20))
    assert set(bus.least) == set(Bus.LIMITS)
    for what, least in Bus.LIMITS.items():
        assert bus.least[what] >= least * 1.4, (what, bus.least[what])      # room for slow edges


def test_eeprom_byte_time(image, built):
    """At most 260 us a byte, interrupts included: a pass over a setup reads 40 in one go."""
    b = boot(image, eeprom(marker=0xFF), ms=1000)
    at = []
    b.hooks[S(built[1], 'i2c_rd')] = lambda b: at.append(b.cycles)
    ask(b, mon.eeload(0, 100), ms=300)
    assert len(at) == 301 and (at[-1] - at[0]) / 300 < 350                 # with the DSP's side of it and rm_word; one to end the read
    at.clear()
    b.midi_in(bytes([0xB0, 118, 0]))
    b.run_ms(60)
    gaps = [y - x for x, y in zip(at, at[1:]) if y - x < 1000]
    assert len(gaps) >= 38 and sum(gaps) / len(gaps) < 320


@pytest.mark.parametrize('words', [1, 2, 85, 86, 170, 171, 256, 257, 341])
def test_eeload_counts(image, words):
    """Counts round the edges of the byte counter's two halves; the last byte alone is not acknowledged."""
    ee = bytes((i * 7 + 3) & 0xFF for i in range(0x3E8))
    b = boot(image, eeprom(at={0: ee}, marker=0x00))
    b.ee.mem[0x3F8] = 0
    r = ask(b, mon.eeload(1, words), ms=600)
    end = 1 + 3 * words
    assert r == bytes([0x45, end & 0x7F, end >> 7 & 0x7F, 0])
    data = b.ee.mem
    assert b.dsp.loads[-1] == [int.from_bytes(bytes(data[(a + k) & 0x3FF] for k in range(3)), 'big') for a in range(1, end, 3)]
    assert b.ee.state == 'idle'


# ---- time under load ------------------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize('program', [0, 1, 2, 3, 4, 6])
def test_how_long_a_program_load_takes(image, program):
    b = boot(image, eeprom(marker=0xFF), ms=1000)
    at = {}
    cmd = b.dsp.command
    b.dsp.command = lambda v: (at.__setitem__(v, b.cycles), cmd(v))
    if program == 0:
        b.midi_in(bytes([0xC0, 1]))
        b.run_ms(100)
    b.midi_in(bytes([0xC0, program]))
    b.run_ms(100)
    words = build_fw303.program_words(program)
    assert b.dsp.loads[-1] == words + [0] * (258 - len(words))
    assert at[0x6F] - at[0x66] < (9300 if program == 6 else 7900)          # us; 6 is made while it is sent


@pytest.mark.parametrize('program', [0, 1, 2, 3, 4, 6])
def test_no_midi_byte_is_lost_under_load(image, program):
    """Three seconds of a full MIDI line with the sequencer, an LFO, keys and the wheel."""
    r = random.Random(program)
    b = boot(image, eeprom(marker=0xFF), ms=1000)
    b.midi_in(bytes([0xC0, program]))
    b.run_ms(100)
    b.press(0x42)                                       # the tempo's page: on Pr, all that programs 2 and 4 would show, the wheel
    while b.iram[0x4C] != [p.label for p in build_fw303.PAGES].index('tE'):             # changes the program
        b.press(0x14)
    b.midi_in(bytes([0xB0, 104, 127, 0xB0, 108, 60, 0xB0, 109, 66 if program else 0]))
    b.run_ms(30)
    for i in range(60):
        msg = bytearray()
        while len(msg) < 156:                    # 50 ms are 156 bytes
            msg += bytes(r.choice([[0x90, r.randrange(30, 60), r.choice([0, 100])], [0x99, r.choice([36, 38, 42, 46, 41]), 120],
                                   [0xB9, r.choice([20, 22, 24, 71]), r.randrange(128)], [0xB0, r.choice([70, 73]), r.randrange(128)]]))
            if r.random() < 0.05:
                msg.append(0xF8)
        b.midi_in(bytes(msg))
        b.key = r.choice([0, 0x11])
        b.wheel(r.choice([-1, 1]))
        b.run_ms(45)
    b.key = 0
    b.run_ms(100)
    assert lost(b) == 0 and not b.rxq and b.iram[0x79] == program
    assert b.max_sp <= 0xFB, hex(b.max_sp)


def drum_flood(image, program, kind, load, ms=2000):
    """Drum hits (all notes) or drum CCs back to back at `load` of a full line, in running status, with the sequencer and both
    LFOs. Returns the board, the bytes lost and the bytes sent."""
    r = random.Random(program)
    b = boot(image, eeprom(marker=0xFF), ms=1000)
    b.midi_in(bytes([0xC0, program]))
    b.run_ms(100)
    b.midi_in(bytes([0xB0, 104, 127, 0xB0, 108, 60, 0xB0, 109, 66, 0xB0, 111, 60, 0xB0, 112, 67]))
    b.run_ms(30)
    b.midi_in(bytes([0x99 if kind == 'hits' else 0xB9]))
    gone = sent = 0
    while sent * 0.32 < ms * load:
        msg = bytes(v for _ in range(39) for v in ([r.randrange(35, 82), r.choice([64, 127])] if kind == 'hits' else
                                                   [r.randrange(20, 60), r.randrange(128)]))
        b.midi_in(msg)
        sent += len(msg)
        b.run_ms(len(msg) * 0.32 / load)
        gone += b.iram[RXOVF]                                               # (it stops at 255)
        b.iram[RXOVF] = 0
    b.run_ms(100)
    return b, gone + lost(b), sent


@pytest.mark.parametrize('kind', ['hits', 'CCs'])
@pytest.mark.parametrize('program', [1, 2, 3, 4])
def test_drum_floods(image, program, kind):
    """Random notes 35-81, of which most have no drum: at 80 % of a full line nothing is lost; on a full line of nothing else a few
    per cent may be, and the firmware goes on. (Only notes that have a drum lose more: the manual's 'Known limits'.)"""
    b, gone, _ = drum_flood(image, program, kind, 0.8)
    assert gone == 0 and b.max_sp <= 0xFB
    b, gone, sent = drum_flood(image, program, kind, 1)
    assert gone <= sent * (0.01 if kind == 'hits' else 0.08) and b.max_sp <= 0xFB
    if program in (1, 3):
        assert gone == 0
    b.take_tx()
    assert ask(b, mon.ping()) == bytes([0x40, 3, 3, 5, 15])
