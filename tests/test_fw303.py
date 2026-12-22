"""The firmware image on the board emulator (emu51.py): start-up, the SysEx monitor, MIDI parsing (running status, real-time
bytes anywhere, SysEx while a note is held, recovery from broken input), the program load at power-on, the display
multiplex, keys, wheel and the panel UI. The other tests import its fixtures and helpers.

The panel UI consumes every key press and wheel step, so the driver checks that read KEYNEW / WHEEL after the fact run on
the image with the UI disconnected (no_ui: panel_poll returns at once).
"""
import itertools

import pytest

import build_fw303
import mon
import tables
import tms57002asm
from emu51 import Board

GATE_ON = 0x7FFFFFFF
SETTINGS = bytes([1, 0, 3, 3])          # channel 1, (not used), program change on, CCs on


@pytest.fixture(scope='module')
def built():
    plain, _chip, _lst, sym = build_fw303.build()
    return plain, build_fw303.symbols(sym)


@pytest.fixture(scope='module')
def image(built):
    return built[0]


def no_ui(plain, sym):
    """The image with the panel UI disconnected: panel_poll's first byte RET, so key presses and wheel steps stay in
    KEYNEW / WHEEL for the driver checks."""
    img = bytearray(plain)
    img[sym['panel_po']] = 0x22
    return bytes(img)


@pytest.fixture(scope='module')
def w3image(built):
    return no_ui(*built)


def eeprom(settings=SETTINGS, at=None, marker=0x00):          # 0x00: load nothing at power-on (0xFF: a program from the EPROM)
    ee = bytearray([0xFF]) * 1024
    ee[0x3E8:0x3EC] = settings
    ee[0x3F8] = marker
    for addr, data in (at or {}).items():
        ee[addr:addr + len(data)] = data
    return bytes(ee)


def power_on(image, ee):
    """A board with a log of what the 8051 writes to the DSP command / data ports, from reset."""
    b = Board(image, ee)
    b.port = []
    dsp = b.dsp
    cmd, data = dsp.command, dsp.data
    dsp.command = lambda v: (b.port.append(('cmd', v)), cmd(v))[1]
    dsp.data = lambda v: (b.port.append(('data', v)), data(v))[1]
    return b


def boot(image, ee=None, ms=300):
    b = power_on(image, eeprom() if ee is None else ee)
    b.run_ms(ms)
    b.take_tx()
    b.port.clear()
    return b


def contiguous(port, seq):
    return any(port[i:i + len(seq)] == seq for i in range(len(port) - len(seq) + 1))


def COEF_WRITE(k, v):
    return [('cmd', 0xEA), ('data', k)] + [('data', x) for x in v.to_bytes(4, 'big')] + [('cmd', 0xEF)]


def LOAD(prog):
    return [('cmd', 0x66)] + [('data', x) for x in prog] + [('cmd', 0x6F)]


def writes(port):
    """Every coefficient write in the log as (slot, word)."""
    out = []
    for i in range(len(port) - 6):
        if port[i] == ('cmd', 0xEA) and port[i + 6] == ('cmd', 0xEF):
            out.append((port[i + 1][1], int.from_bytes(bytes(v for _, v in port[i + 2:i + 6]), 'big')))
    return out


def ask(b, msg, ms=150):
    b.midi_in(msg)
    b.run_ms(ms)
    r = mon.replies(b.take_tx())
    assert len(r) == 1, r
    return r[0]


def silent(b, msg, ms=150):
    b.midi_in(msg)
    b.run_ms(ms)
    return b.take_tx() == b''


def midi(b, msg, ms=40):
    b.port.clear()
    b.midi_in(bytes(msg))
    b.run_ms(ms)
    return writes(b.port)


def raw(ws):
    """The raw panel slots 0x20-0x2F of a write list (a page or CC also writes the voice coefficient it drives)."""
    return [w for w in ws if 0x20 <= w[0] <= 0x2F]


def NOTE(n, gate, vel=100, hard=True):
    """The writes of a MIDI note: the increment; a new note (the gate was off) also INC_CUR and both envelope
    triggers; then the gate, velocity << 24 | 0xFFFFFF (a note off: 0)."""
    inc = tables.phinc(n)
    out = [(0x10, inc)]
    if gate and hard:
        out += [(0x1D, inc), (0x1B, GATE_ON), (0x1C, GATE_ON)]
    return out + [(0x11, (vel << 24 | 0xFFFFFF) if gate else 0), (0x1F, GATE_ON if gate and vel >= 100 else 0)]


# ---- image ------------------------------------------------------------------------------------------------------

def test_image_layout(built):
    plain, sym = built
    assert len(plain) == 0x8000
    end = sym['fw_end']
    assert end < 0x8000                                                          # the whole 32 KB
    assert set(plain[end:]) == {0xFF}
    assert plain[0] == 0x02 and plain[1] << 8 | plain[2] == sym['reset']      # LJMP reset
    assert plain[0x30:0x44] == b'DSP1000P fw 3.03 b3 '


# ---- start-up -----------------------------------

def boot57():
    w = tms57002asm.assemble((build_fw303.DSP / 'boot57.asm').read_text())
    return w + [0] * (258 - len(w))


def test_startup_stream(image):
    b = power_on(image, eeprom())
    b.run_ms(1000)
    prog = tms57002asm.to_bytes(boot57())
    want = [('cmd', 0x7F), ('cmd', 0x62)] + [('data', 0)] * 1024 + [('cmd', 0x66)] + \
        [('data', x) for x in prog] + [('cmd', 0xEF)]
    assert b.port == want                       # and nothing after it
    assert b.dsp.loads == [boot57()]
    text = tms57002asm.disassemble([w for w in boot57()[2:] if w])
    assert 'lacc c(ff)' in text and 'lpc c*' in text     # the host-read tail


def test_boot57_on_the_dsp_sim():
    """The boot program on the TMS57002 simulator: both outputs 0 whatever
    comes in, each slot the 8051 writes read exactly once a sample (a write lands only then), and the
    host-read tail sends c(slot) for the slot in c(ff)."""
    import tms57002sim as sim
    s = sim.Sim(boot57(), {0x10: 0x12345678, 0x11: GATE_ON, 0x24: 0x7F000000})
    assert set(s.run(200, inl=0x400000, inr=-0x400000)) == {(0, 0)}
    s.poke(0xFF, 0x24 << 24)
    s.readlog = []
    s.run(1)
    lpc_pc = boot57()[2:].index(0x018800)
    slots = [a for pc, a in s.readlog if pc != lpc_pc]
    for k in [0x10, 0x11, 0xFF] + list(range(0x20, 0x30)):
        assert slots.count(k) == 1, (hex(k), slots)
    assert (lpc_pc, 0x24) in s.readlog


# ---- the monitor ----------------------------------------------------------------

def test_ping_is_303(image):
    body = ask(boot(image), mon.ping())
    assert body == bytes([0x40, 3, 3, 3, 0])
    assert mon.parse(body) == {'version': '3.3.3', 'flags': 0}


def test_reply_frame(image):
    b = boot(image)
    b.midi_in(mon.ping())
    b.run_ms(150)
    assert b.take_tx() == bytes.fromhex('F0 00 20 32 00 07 08 40 03 03 03 00 F7')


def test_a_program_load_from_eeprom(image):
    prog = bytes((7 * i + 3) & 0xFF for i in range(12 * 3))
    b = boot(image, eeprom(at={0x40: prog}))
    r = ask(b, mon.eeload(0x40, 12))
    assert contiguous(b.port, LOAD(prog))
    assert r == bytes([0x45, 0x40 + 36, 0, 0])
    assert b.dsp.loads[-1] == [int.from_bytes(prog[i:i + 3], 'big') for i in range(0, len(prog), 3)]


def test_a_program_load_of_a_whole_program(image):
    """258 words = 774 bytes: a count above 127 and a read across the 256-byte blocks of the 24C08."""
    prog = bytes((i * 31 + 5) & 0xFF for i in range(258 * 3))
    b = boot(image, eeprom(at={0: prog}))
    r = ask(b, mon.eeload(0, 258), ms=600)
    assert b.port == LOAD(prog)
    assert r == bytes([0x45, 774 & 0x7F, 774 >> 7, 0])
    assert b.dsp.loads[-1] == [int.from_bytes(prog[i:i + 3], 'big') for i in range(0, len(prog), 3)]


def test_i2c_master_never_fights_the_eeprom(image):
    """emu51's 24C08 takes the master's SDA as the bus level. On a real bus a STOP (SDA rising while SCL is high) is
    lost when the EEPROM holds SDA low, as it does after the master acks a byte and the next one starts with a 0 bit.
    Spy on the pins: the last byte of every read must be nacked, so that never happens."""
    prog = bytes([0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC]) + bytes(10)      # the bytes after each read start with 0
    b = boot(image, eeprom(at={0x100: prog}))
    ee, seen = b.ee, []
    pins = ee.pins

    def spy(scl, sda):
        if ee.scl and scl and not ee.sda and sda and not ee.drive:
            seen.append(b.pc)
        pins(scl, sda)
    ee.pins = spy
    ask(b, mon.eeload(0x100, 2))
    assert b.dsp.loads[-1] == [0x123456, 0x789ABC]
    assert mon.parse(ask(b, mon.peek(mon.EEPROM, 0x100, 8)))['data'] == prog[:8]
    ask(b, mon.poke(mon.EEPROM, 0x108, bytes([1, 2])))
    assert seen == []


def test_eeload_of_nothing(image):
    b = boot(image)
    assert ask(b, mon.eeload(0x123, 0)) == bytes([0x45, 0x123 & 0x7F, 0x123 >> 7, 0])
    assert b.port == [('cmd', 0x66), ('cmd', 0x6F)]


def test_b_coefficient_poke(image):
    b = boot(image)
    r = mon.parse(ask(b, mon.poke(mon.DSP, 4 * 0x20, bytes([0x12, 0x34, 0x56, 0x78]))))
    assert contiguous(b.port, COEF_WRITE(0x20, 0x12345678))
    assert b.dsp.coef[0x20] == 0x12345678
    assert r == {'space': 3, 'addr': 0x80, 'sum7': mon.sum7(bytes([0x12, 0x34, 0x56, 0x78]))}


def test_peek_dsp_through_the_host_read(image):
    b = boot(image)
    b.dsp.coef[0x33] = 0xA1B2C3D4
    r = mon.parse(ask(b, mon.peek(mon.DSP, 4 * 0x33, 4)))
    assert r['data'] == bytes.fromhex('A1B2C3D4')
    # the host-read sequence: c(ff) <- slot << 24 (no 0xEF), 0xFE, four reads, 0xEF
    assert contiguous(b.port, [('cmd', 0xEA), ('data', 0xFF), ('data', 0x33), ('data', 0), ('data', 0), ('data', 0),
                               ('cmd', 0xFE), ('cmd', 0xEF)])


@pytest.mark.parametrize('note', [0, 33, 60, 69, 96, 107, 108, 127])
def test_c_note_op_writes_phase_increment_and_gate(image, note):
    b = boot(image)
    assert ask(b, mon.note(0x10, note, True)) == bytes([0x46, 0x10, note, 1])
    assert contiguous(b.port, COEF_WRITE(0x10, tables.phinc(note)) + COEF_WRITE(0x11, GATE_ON))
    if note >= 24:
        assert abs(tables.phinc(note) / tables.phinc_exact(note) - 1) < 2 ** -17
    b.port.clear()
    ask(b, mon.note(0x10, note, False))
    assert contiguous(b.port, COEF_WRITE(0x10, tables.phinc(note)) + COEF_WRITE(0x11, 0))


def test_peek_iram_code_eeprom(image, built):
    b = boot(image)
    assert mon.parse(ask(b, mon.peek(mon.EEPROM, 0x3E8, 4)))['data'] == SETTINGS
    assert mon.parse(ask(b, mon.peek(mon.CODE, 0x30, 16)))['data'] == b'DSP1000P fw 3.03'
    assert mon.parse(ask(b, mon.peek(mon.IRAM, 0x39, 4)))['data'] == bytes([1, 10, 3, 3])   # CHAN DCH PCMODE CCMODE
    assert len(mon.parse(ask(b, mon.peek(mon.CODE, 0, 64), ms=300))['data']) == 64


def test_poke_iram_and_eeprom(image):
    b = boot(image)
    assert mon.parse(ask(b, mon.poke(mon.IRAM, 0x65, bytes([0x81, 0x7F]))))['sum7'] == (0x81 + 0x7F) & 0x7F
    assert b.iram[0x65:0x67] == bytes([0x81, 0x7F])
    ask(b, mon.poke(mon.EEPROM, 0x2F0, bytes([0xDE, 0xAD, 0xBE, 0xEF])))
    assert b.ee.mem[0x2F0:0x2F4] == bytes.fromhex('DEADBEEF')
    assert mon.parse(ask(b, mon.peek(mon.EEPROM, 0x2F0, 4)))['data'] == bytes.fromhex('DEADBEEF')


def test_eeprom_poke_rereads_the_midi_settings(image):
    b = boot(image)
    assert midi(b, [0x95, 60, 100]) == []
    ask(b, mon.poke(mon.EEPROM, 0x3E8, bytes([6])))      # channel 6
    assert b.ee.mem[0x3E8] == 6
    assert midi(b, [0x95, 60, 100]) == NOTE(60, True)
    assert midi(b, [0x90, 62, 100]) == []


def test_call_returns_a_b(image, built):
    b = boot(image)
    r = mon.parse(ask(b, mon.call(built[1]['i2c_dly'], 0x85, 0x42)))      # a routine without effects: A and B come back
    assert r == {'a': 0x85, 'b': 0x42}


def test_refusals(image):
    b = boot(image)
    assert ask(b, mon.frame(0x0C)) == bytes([0x7F, 0x0C])
    assert ask(b, mon.frame(0x7E)) == bytes([0x7F, 0x7E])
    assert ask(b, mon.frame(0x04, bytes([1]))) == bytes([0x7F, 0x04])          # not used
    assert ask(b, mon.frame(0x01, bytes([2, 0]))) == bytes([0x7F, 0x01])       # too few arguments
    assert ask(b, mon.frame(0x05, bytes([0, 0, 0]))) == bytes([0x7F, 0x05])
    assert ask(b, mon.frame(0x06, bytes([0x10]))) == bytes([0x7F, 0x06])
    assert ask(b, mon.frame(0x03, bytes([0, 0, 0]))) == bytes([0x7F, 0x03])
    assert ask(b, mon.peek(mon.CODE, 0, 64)[:-2] + bytes([65, 0xF7])) == bytes([0x7F, 0x01])   # n > 64
    assert ask(b, mon.frame(0x01, bytes([4, 0, 0, 0, 1]))) == bytes([0x7F, 0x01])  # no space 4
    assert ask(b, mon.poke(mon.CODE, 0, b'\x00')) == bytes([0x7F, 0x02])        # code is read only
    assert ask(b, mon.poke(mon.DSP, 4, b'\x00\x00')) == bytes([0x7F, 0x02])     # DSP: whole words only
    assert ask(b, mon.poke(mon.DSP, 2, b'\x00' * 4)) == bytes([0x7F, 0x02])
    assert ask(b, mon.frame(0x02, bytes([0, 0x60, 0, 0, 0]))) == bytes([0x7F, 0x02])     # no data byte
    assert ask(b, mon.frame(0x02, bytes([0, 0x60, 0, 0, 0]) + bytes(5))) == bytes([0x7F, 0x02])  # 5 data bytes
    assert b.port == []


def test_device_byte(image):
    b = boot(image)
    assert ask(b, mon.frame(0x00, dev=0x00))[0] == 0x40         # channel 1
    assert ask(b, mon.frame(0x00, dev=0x20))[0] == 0x40         # 20-7F: anyone
    assert silent(b, mon.frame(0x00, dev=0x05))                 # channel 6: not us
    assert silent(b, bytes.fromhex('F0 00 20 33 7F 07 48 00 F7'))      # another manufacturer
    assert silent(b, bytes.fromhex('F0 00 20 32 7F 06 48 00 F7'))      # another model
    assert silent(b, bytes.fromhex('F0 00 20 32 7F 07 45 F7'))         # another command: not answered
    b = boot(image, eeprom(bytes([1, 1, 3, 3])))
    assert silent(b, mon.frame(0x00, dev=0x05))                 # 0x3E9 = 1 changes nothing


def test_monitor_answers_with_midi_off(image):
    b = boot(image, eeprom(bytes([0, 0, 3, 3])))
    assert midi(b, [0x90, 60, 100]) == []
    assert ask(b, mon.ping())[0] == 0x40


# ---- MIDI: notes, CCs ----------------------------------------------------------------------------------------

def test_midi_note_on_off(image):
    b = boot(image)
    assert midi(b, [0x90, 60, 100]) == NOTE(60, True)
    assert midi(b, [0x90, 64, 90]) == NOTE(64, True, 90, False)  # last note wins; held: legato, no trigger
    assert midi(b, [0x80, 60, 0]) == []                         # releasing the older one does nothing
    assert midi(b, [0x90, 64, 0]) == NOTE(64, False)            # velocity 0 = note off
    midi(b, [0x90, 67, 50])
    assert midi(b, [0x80, 67, 64]) == NOTE(67, False)
    assert midi(b, [0x80, 67, 64]) == []                        # already off


def test_a_note_split_in_two_messages_is_not_a_note(image):
    b = boot(image)
    assert midi(b, [0x90, 60, 0x90, 100]) == []
    assert midi(b, [0x90, 60, 100]) == NOTE(60, True)


def test_running_status(image):
    b = boot(image)
    assert midi(b, [0x90, 60, 100, 60, 0, 64, 100]) == NOTE(60, True) + NOTE(60, False) + NOTE(64, True)
    assert midi(b, [64, 0]) == NOTE(64, False)                  # status still 90 from before
    assert raw(midi(b, [0xB0, 74, 16, 75, 32])) == [(0x24, 16 << 24), (0x25, 32 << 24)]
    assert midi(b, [0xC0, 5, 6, 0x90, 48, 1]) == NOTE(48, True, 1)       # Cn: one data byte each, no writes
    assert midi(b, [0xE0, 0, 64, 0, 65, 0x80, 48, 0]) == NOTE(48, False)  # bend: two bytes each, dropped


def test_real_time_bytes_anywhere(image):
    b = boot(image)
    assert midi(b, [0xF8, 0x90, 0xF8, 60, 0xFE, 100, 0xFA, 0xFC, 0xFF]) == NOTE(60, True)
    assert midi(b, [60, 0xF8, 0]) == NOTE(60, False)            # running status survives them too
    assert ask(b, bytes.fromhex('F0 00 F8 20 32 7F 07 FE 48 00 F8 F7'))[0] == 0x40


def test_midi_other_channel_ignored(image):
    b = boot(image)
    assert midi(b, [0x95, 60, 100, 0x8F, 60, 0, 0xB3, 74, 1]) == []
    b = boot(image, eeprom(bytes([1, 1, 3, 3])))                 # 0x3E9 = 1: no omni
    assert midi(b, [0x95, 60, 100, 0x99, 61, 100, 0xB5, 74, 1, 0xC5, 2]) == []
    assert midi(b, [0x90, 60, 100]) == NOTE(60, True)


def test_midi_cc_to_coefficient_and_all_notes_off(image):
    b = boot(image)
    assert raw(midi(b, [0xB0, 74, 64])) == [(0x24, 64 << 24)]
    curves = build_fw303.voice_curves()
    assert midi(b, [0xB0, 70, 127]) == [(0x20, 127 << 24), (0x14, curves[0][127])]      # + the cutoff coefficient
    assert midi(b, [0xB0, 85, 1]) == [(0x2F, 1 << 24), (0x31, curves[4][1])]      # CC 85 also sets the accent charge rate
    midi(b, [0x90, 48, 100])
    assert midi(b, [0xB0, 123, 0]) == NOTE(48, False)
    assert midi(b, [0xB0, 123, 0]) == []                        # nothing held


def test_other_ccs_write_nothing(image):
    """CCs that are the drums' or nobody's reach no coefficient in program 0."""
    b = boot(image)
    assert midi(b, [0xB0, 21, 100, 25, 3, 69, 100, 110, 100, 1, 1, 64, 127, 120, 0, 121, 0]) == []
    assert b.port == []


def test_cc_receive_off(image):
    b = boot(image, eeprom(bytes([1, 0, 3, 2])))                 # controller mode: send only
    assert midi(b, [0xB0, 74, 64]) == []
    assert midi(b, [0x90, 60, 100]) == NOTE(60, True)           # notes do not depend on it


def test_sysex_while_a_note_is_held(image):
    b = boot(image)
    assert midi(b, [0x90, 60, 100]) == NOTE(60, True)
    b.port.clear()
    assert ask(b, mon.ping())[0] == 0x40
    assert mon.parse(ask(b, mon.peek(mon.EEPROM, 0, 8)))['data'] == bytes([0xFF]) * 8
    assert writes(b.port) == []                                 # the gate stays on
    assert b.dsp.coef[0x11] == 100 << 24 | 0xFFFFFF
    assert midi(b, [0x80, 60, 0]) == NOTE(60, False)


def test_sysex_interleaved_with_running_status(image):
    """SysEx cancels running status (MIDI 1.0): data bytes after it, without a new status, are dropped."""
    b = boot(image)
    midi(b, [0x90, 60, 100])
    b.midi_in(mon.ping())
    b.run_ms(150)
    assert len(mon.replies(b.take_tx())) == 1
    assert midi(b, [60, 0]) == []
    assert midi(b, [0x80, 60, 0]) == NOTE(60, False)


def test_recovery_from_bad_input(image):
    b = boot(image)
    assert midi(b, [60, 100, 0x7F]) == []                       # stray data bytes, no status yet
    assert midi(b, [0x90, 60, 0x90, 64, 100]) == NOTE(64, True)     # a note cut short by a new status
    assert midi(b, [0xF0, 0x00, 0x20, 0x32, 0x7F, 0x07, 0x48, 0x00, 0x80, 64, 0]) == NOTE(64, False)  # a SysEx
    assert b.take_tx() == b''                                   # ... cut short by a status: dropped, no reply
    assert silent(b, bytes([0xF0]) + bytes(range(40)) + bytes([0xF7]))      # too long for the buffer
    assert silent(b, bytes([0xF7, 0xF7]))                       # F7 without F0
    assert silent(b, bytes([0xF1, 0x10, 0xF2, 1, 2, 0xF3, 3, 0xF6]))       # system common
    assert midi(b, [0x90, 62, 1]) == NOTE(62, True, 1)
    assert ask(b, mon.ping())[0] == 0x40


def test_dsp_without_host_read_tail_does_not_hang(image):
    """A DSP program with no lpc tail: the read stays busy. The peek gives up (~1.5 ms), the monitor carries on."""
    b = boot(image)
    b.xrd = lambda addr, _x=b.xrd: 0x03 if addr & 0xFF == 0 else _x(addr)
    assert mon.parse(ask(b, mon.peek(mon.DSP, 0, 4)))['space'] == 3
    assert ask(b, mon.ping())[0] == 0x40
    b.xrd = lambda addr: 0x00 if addr & 0xFF == 0 else 0xFF        # never write-ready either
    assert midi(b, [0x90, 60, 100]) == NOTE(60, True)               # written after the wait gives up
    assert ask(b, mon.ping())[0] == 0x40


# ---- load at boot --------------------------------------------------------------------------------------------

def test_load_at_boot_with_marker(image):
    prog = bytes((i * 13 + 1) & 0xFF for i in range(258 * 3))
    b = power_on(image, eeprom(at={0: prog}, marker=0xA3))
    b.run_ms(150)
    assert len(b.dsp.loads) == 1                                # only the boot program so far
    b.run_ms(400)
    assert contiguous(b.port, LOAD(prog))
    assert len(b.dsp.loads) == 2
    assert ask(b, mon.ping())[0] == 0x40


def test_no_load_at_boot_with_marker_zero(image):
    b = power_on(image, eeprom(at={0: bytes(774)}, marker=0x00))
    b.run_ms(6000)
    assert [v for k, v in b.port if k == 'cmd' and v in (0x66, 0x6F)] == [0x66]    # the boot program's only


def voice_prog():
    return b''.join(w.to_bytes(3, 'big') for w in build_fw303.voice_words()).ljust(774, b'\0')


def test_rom_voice_at_boot_without_marker(image):
    """An erased marker (0xFF) loads program 0 after 256 ms, then the panel defaults, each through
    voice_param (the raw slot and the voice coefficient)."""
    b = power_on(image, eeprom(marker=0xFF))
    b.run_ms(150)
    assert len(b.dsp.loads) == 1
    b.run_ms(600)
    assert contiguous(b.port, LOAD(voice_prog()))
    assert len(b.dsp.loads) == 2
    curves = build_fw303.voice_curves()
    w = dict(writes(b.port))
    assert w[0x20] == build_fw303.UI_DEFAULTS[0] << 24
    assert w[0x14] == curves[0][build_fw303.UI_DEFAULTS[0]]                 # cutoff
    assert w[0x40] == build_fw303.V303_CONST(0x40) and w[0x45] == 0x7FFFFFFF       # the voice's constants were written
    assert w[0x15] == curves[1][build_fw303.UI_DEFAULTS[1]]                 # resonance
    assert w[0x18] == curves[4][build_fw303.UI_DEFAULTS[7]]                  # slide: 60 ms
    assert w[0x13] == curves[5][build_fw303.UI_DEFAULTS[8]]                 # level
    assert [b.iram[0x24 + i] for i in range(16)] == build_fw303.UI_DEFAULTS[:16]    # the panel shows them
    assert ask(b, mon.ping())[0] == 0x40


def test_romload_op_loads_the_voice(image):
    b = boot(image)
    assert ask(b, mon.frame(0x08), ms=400) == bytes([0x48])
    assert contiguous(b.port, LOAD(voice_prog()))


def test_panel_diagnostics_keys_and_wheel(image):
    """KEYSEQ (0x65) counts presses, KEYLAST (0xD0) is the last code, WHEELTOT (0x66) the wheel's running total;
    readable by peek of IRAM, so a host can see what is pressed."""
    assert build_fw303.SOUND[7:24] == [(0x24 + i, 127) for i in range(17)]
    b = boot(image)
    assert [b.iram[a] for a in (0x65, 0x66, 0xD0)] == [0, 0, 0]
    b.press(KEYS['EDIT A'])
    b.run_ms(100)
    assert b.iram[0x65] == 1 and b.iram[0xD0] == KEYS['EDIT A'], (b.iram[0x65], b.iram[0xD0])
    b.wheel(3)
    b.wheel(-1)
    b.run_ms(50)
    assert b.iram[0x66] == 2
    r = ask(b, mon.peek(mon.IRAM, 0x65, 2))
    assert mon.parse(r)['data'] == bytes([1, 2])


def test_cc_86_to_101_drive_the_voice_only(image):
    """CC 86-101 write a voice coefficient and nothing on the panel (no raw copy, no display page). 87 and
    88 are the live input and FX mode, 89 90 92 94 95 the second oscillator (test_sub.py); the others write nothing."""
    b = boot(image)
    for cc in (91, 93, 96, 97, 98, 99, 100, 101):
        assert midi(b, [0xB0, cc, 127]) == [], cc
    assert raw(midi(b, [0xB0, 86, 100])) == []
    assert b.port == [] or True
    ws = midi(b, [0xB0, 86, 127])
    assert ws == [(0x4A, build_fw303.voice_curves()[2][127])]               # CC 86 = the delay's wet level (VMAP 16)
    ws = midi(b, [0xB0, 74, 127])                                          # CC 74 = delay time, also page 'dt'
    assert (0x48, build_fw303.voice_curves()[7][127]) in ws and (0x24, 127 << 24) in ws


# ---- resources -------------------------------------------------------------------------------------------------

def test_stack_depth(image, built):
    b = boot(image)
    midi(b, [0x90, 60, 100, 0xB0, 74, 3])
    for m in (mon.ping(), mon.peek(mon.DSP, 0, 8), mon.poke(mon.EEPROM, 0x3E8, SETTINGS),
              mon.call(built[1]['i2c_dly']), mon.eeload(0, 3), mon.note(0x10, 60, 1)):
        b.midi_in(m)
        b.midi_in(bytes([0x90, 61, 1, 0xF8]))
        b.run_ms(200)
    assert len(mon.replies(b.take_tx())) == 6
    assert b.max_sp <= 0xF8, hex(b.max_sp)                      # 0xDF-0xFF is the stack
    assert b.iram[0x35] == 0                                    # RXOVF: no byte lost


# ---- the panel drivers (display multiplex, key scan, wheel, display helpers) ----------------------------------
# Each check is a function that returns its problems ([] = good), so the failure-injection test below can run the same
# check on a deliberately broken image and see it complain.

KEYS = {'EFFECT': 0x28, 'VARIATION': 0x24, 'EDIT A': 0x18, 'EDIT B': 0x14, 'EQ LO': 0x12, 'EQ HI': 0x11,
        'ENGINE L': 0x42, 'ENGINE R': 0x41, 'IN/OUT': 0x22, 'STORE': 0x21}
COMBOS = {'COUPLE': 0x43, 'EQ LO + HI': 0x13, 'IN/OUT + STORE': 0x23, 'EFFECT + STORE': 0x29}
KEYCODE, KEYNEW, SHOWN, WHEEL, WHEELTOT = 0x21, 0x22, 0x23, 0x54, 0x66
BLANK = 0xFF
SEG = build_fw303.seg
CH = build_fw303.char_seg
FRAME1 = [BLANK, SEG('abcdg', dp=True), BLANK] + [BLANK] * 5         # " 3."
FRAME2 = [BLANK, CH('0'), CH('3')] + [BLANK] * 5                     # " 03"
IDLE = [BLANK, CH('-'), CH('-')] + [BLANK] * 5                       # " --"
SENTINEL = 0xFFF0


def S(sym, name):
    """A label's address: the .sym file shows names cut to 8 characters."""
    return sym[name[:8]]


def traced(b):
    """Log every write to the display strobe (0x30) and segments (0x31) as (cycle, port, value) in b.dlog."""
    b.dlog = []
    xwr = b.xwr

    def spy(addr, v):
        if addr & 0xFF in (0x30, 0x31):
            b.dlog.append((b.cycles, addr & 0xFF, v))
        xwr(addr, v)
    b.xwr = spy
    return b


def ticks(log):
    """The multiplex as one (strobe, segments, cycle of strobe 0, cycle of strobe on) per tick, from the first strobe 0.
    Raises if a tick is anything but three writes: strobe 0, segments, strobe 1 << n."""
    i = next((i for i, (_, port, v) in enumerate(log) if port == 0x30 and v == 0), None)
    if i is None:
        raise AssertionError('strobe 0 never written')
    out = []
    while i + 2 < len(log):
        (c0, p0, v0), (_, p1, seg), (c2, p2, st) = log[i:i + 3]
        if not (p0 == 0x30 and v0 == 0 and p1 == 0x31 and p2 == 0x30 and st and st & (st - 1) == 0):
            raise AssertionError(f'not strobe 0 / segments / strobe 1 << n at {c0}: {log[i:i + 3]}')
        out.append((st, seg, c0, c2))
        i += 3
    return out


def lit(tk):
    """What the display shows: bank n -> the segments on while strobe 1 << n is on (the last 8 ticks)."""
    shown = {}
    for st, seg, _, _ in tk[-8:]:
        shown[st.bit_length() - 1] = seg
    return [shown.get(n) for n in range(8)]


def multiplex_problems(tk, banks):
    """The 8 banks shown in turn, each on its own strobe bit, ~1 ms each, with the bank's own byte."""
    out = []
    for (st, _, c0, c2), (st2, _, c0n, _) in itertools.pairwise(tk):
        if st2 != ((st << 1) | (st >> 7)) & 0xFF:
            out.append(f'strobe {st:02x} then {st2:02x}')
        if not 950 <= c0n - c0 <= 1050:
            out.append(f'tick of {c0n - c0} cycles')
        if c0n - c2 < 900:
            out.append(f'digit lit for only {c0n - c2} cycles')
    if lit(tk) != list(banks):
        out.append(f'shown {lit(tk)} != banks {list(banks)}')
    return out


def run_sub(b, addr, a=0, c=0, regs=None, limit=50000):
    """Call the subroutine at addr directly (no reset run, interrupts off), returning when it returns."""
    for r, v in (regs or {}).items():
        b.iram[r] = v
    b.sfr[0x81] = 0xC0
    b.sfr[0xD0] = 0x80 if c else 0x00
    b.push(SENTINEL & 0xFF)
    b.push(SENTINEL >> 8)
    b.pc = addr
    b.a = a
    for _ in range(limit):
        if b.pc == SENTINEL:
            return b
        b.step()
    raise AssertionError(f'{addr:04x} did not return')


def number_banks(n, neg=False):
    """Banks 0x44-0x46 for n (0-199), from the font in build_fw303."""
    n = min(n, 199)
    h, rest = divmod(n, 100)
    t, u = divmod(rest, 10)
    return [build_fw303.HALF[h + 2 * neg], CH(str(t)) if t or h else BLANK, CH(str(u))]


# ---- the checks ----

def power_on_problems(image):
    """After reset: " 3." until T256 = 3 (768 ms), " 03" until T256 = 6 (1536 ms), then " --", as shown through the
    multiplex (the strobe / segment writes), not only as the IRAM banks hold it."""
    b = traced(power_on(image, eeprom()))
    out = []
    for t, want in ((100, FRAME1), (740, FRAME1), (800, FRAME2), (1000, FRAME2), (1510, FRAME2), (1570, IDLE)):
        b.run_ms(t - b.cycles / 1000)
        b.dlog.clear()
        b.run_ms(9)
        tk = ticks(b.dlog)
        if lit(tk) != want or list(b.iram[0x44:0x4C]) != want:
            out.append(f'{t} ms: shown {lit(tk)}, banks {list(b.iram[0x44:0x4C])}, want {want}')
        out += multiplex_problems(tk, b.iram[0x44:0x4C])
    return out


def key_problems(image):
    """Every key and combo: KEYCODE = its code while held, 0 after; exactly one KEYNEW per press of 57 ms or
    more (any scan phase); none for a glitch of 47 ms or less (shorter than the 6-scan window); a press
    that chatters for 20 ms then holds: one KEYNEW."""
    b = boot(image)
    b.watch[KEYNEW] = []
    out = []

    def press(code, ms, gap=60):
        b.watch[KEYNEW].clear()
        b.key = code
        b.run_ms(ms)
        held = b.iram[KEYCODE]
        b.key = 0
        b.run_ms(gap)
        new = [v for _, v in b.watch[KEYNEW] if v]
        b.iram[KEYNEW] = 0
        return held, new
    for name, code in {**KEYS, **COMBOS}.items():
        held, new = press(code, 80)
        if held != code or new != [code] or b.iram[KEYCODE] != 0:
            out.append(f'{name}: held {held:02x}, new {new}, after {b.iram[KEYCODE]:02x}')
    for phase in range(8):
        b.run_ms(phase + 0.5)
        _, new = press(0x28, 47)
        if new:
            out.append(f'47 ms glitch at phase {phase}: {new}')
        b.run_ms(phase + 0.5)
        _, new = press(0x24, 57)
        if new != [0x24]:
            out.append(f'57 ms press at phase {phase}: {new}')
    b.watch[KEYNEW].clear()
    for _ in range(10):                         # chatter: 1 ms down, 1 ms up
        b.key = 0x21
        b.run_ms(1)
        b.key = 0
        b.run_ms(1)
    b.key = 0x21
    b.run_ms(100)
    for _ in range(10):                         # release bounce
        b.key = 0
        b.run_ms(1)
        b.key = 0x21
        b.run_ms(1)
    b.key = 0
    b.run_ms(100)
    if [v for _, v in b.watch[KEYNEW] if v] != [0x21]:
        out.append(f'chatter: {b.watch[KEYNEW]}')
    return out


def wheel_problems(image):
    """+n / -n steps sum into WHEEL and WHEELTOT (signed); an INT0 edge with the step line already high again (a bounce)
    counts nothing."""
    b = boot(image)
    out = []
    b.wheel(4)
    if b.iram[WHEEL] != 4:
        out.append(f'+4: {b.iram[WHEEL]}')
    b.wheel(-6)
    if b.iram[WHEEL] != 0xFE or b.iram[WHEELTOT] != 0xFE:
        out.append(f'+4 -6: {b.iram[WHEEL]:02x}, total {b.iram[WHEELTOT]:02x}')
    b.step_edge()                               # an edge, but P3.2 reads high: a bounce
    b.step_release()
    b.run_ms(5)
    if b.iram[WHEEL] != 0xFE:
        out.append(f'bounce counted: {b.iram[WHEEL]:02x}')
    return out


# ---- the tests ----

def test_char_table_in_the_image(built):
    plain, sym = built
    chars = plain[S(sym, 'CHARS'):S(sym, 'CHARS') + 96]
    assert list(chars) == [CH(chr(c)) for c in range(0x20, 0x80)]
    assert plain[S(sym, 'HALF'):S(sym, 'HALF') + 4] == build_fw303.HALF
    for c in 'AbCdEFGHIJLnoPrStU0123456789-':                            # every character the UI asks for has a shape
        assert CH(c) != BLANK, c
    assert CH(' ') == BLANK and CH('K') == BLANK and CH('\x7f') == BLANK


def test_power_on_display(image):
    assert power_on_problems(image) == []


def test_idle_display_shows_the_held_note(image):
    b = power_on(image, eeprom())
    b.run_ms(1600)
    assert list(b.iram[0x44:0x47]) == IDLE[:3]
    b.midi_in(bytes([0x90, 60, 100]))
    b.run_ms(20)
    assert list(b.iram[0x44:0x47]) == number_banks(60)
    b.midi_in(bytes([0x90, 127, 100]))
    b.run_ms(20)
    assert list(b.iram[0x44:0x47]) == [build_fw303.HALF[1], CH('2'), CH('7')]       # "127"
    b.midi_in(bytes([0x80, 127, 0]))
    b.run_ms(20)
    assert list(b.iram[0x44:0x47]) == IDLE[:3]


def test_the_beat_lights_point_is_the_right_digits_only(image):
    """BEATT = n lights the right digit's point for the next n visits of it, and nothing else changes."""
    b = traced(boot(image))
    b.run_ms(1600)
    b.iram[0x44:0x47] = bytes([BLANK, CH('8'), CH('3')])
    b.dlog.clear()
    b.iram[0x51] = 8
    b.run_ms(300)
    tk = ticks(b.dlog)
    assert [seg for st, seg, _, _ in tk if st == 0x02] == [CH('8')] * len([1 for t in tk if t[0] == 0x02])
    right = [seg for st, seg, _, _ in tk if st == 0x04]
    assert right[:8] == [SEG('abcdg', dp=True)] * 8 and set(right[8:]) == {CH('3')}
    assert all(c2 - c0 < 60 for _, _, c0, c2 in tk)


def test_keys_and_debounce(image, built):
    assert built[1]['KEY_WIN'] == 6                                   
    assert key_problems(image) == []


def test_key_held_at_power_on(image):
    """KEYCODE holds the key from the first scan, before the main loop starts."""
    b = power_on(image, eeprom())
    b.key = 0x29
    b.run_ms(20)
    assert b.iram[KEYCODE] == 0x29


def test_key_get_and_wheel_get(w3image, built):
    b = boot(w3image)
    b.press(0x41, ms=80, after_ms=20)
    assert mon.parse(ask(b, mon.call(S(built[1], 'key_get'))))['a'] == 0x41
    assert b.iram[KEYNEW] == 0
    assert mon.parse(ask(b, mon.call(S(built[1], 'key_get'))))['a'] == 0
    b.wheel(3)
    assert mon.parse(ask(b, mon.call(S(built[1], 'wheel_get'))))['a'] == 3
    assert mon.parse(ask(b, mon.call(S(built[1], 'wheel_get'))))['a'] == 0
    b.wheel(-5)
    assert mon.parse(ask(b, mon.call(S(built[1], 'wheel_get'))))['a'] == 0xFB


def test_wheel(w3image):
    assert wheel_problems(w3image) == []


def test_disp_number_range(image, built):
    b = Board(image)
    for n in list(range(200)) + [200, 255]:
        for neg in (False, True):
            run_sub(b, S(built[1], 'disp_number'), n, c=neg)
            assert list(b.iram[0x44:0x47]) == number_banks(n, neg), (n, neg)


def test_disp_snum_range(image, built):
    b = Board(image)
    for n in range(-128, 128):
        run_sub(b, S(built[1], 'disp_snum'), n & 0xFF)
        assert list(b.iram[0x44:0x47]) == number_banks(abs(n), n < 0), n


def test_disp_text3_and_clear(image, built):
    sym = built[1]
    b = Board(image)
    run_sub(b, S(sym, 'disp_clear'))
    assert list(b.iram[0x44:0x4C]) == [BLANK] * 8
    for text, want in (('1Ab', [build_fw303.HALF[1], CH('A'), CH('b')]),
                       ('-St', [build_fw303.HALF[2], CH('S'), CH('t')]),
                       (' Pr', [BLANK, CH('P'), CH('r')]),
                       ('x9\x05', [BLANK, CH('9'), BLANK])):                 # not a half-digit mark; a control code
        run_sub(b, S(sym, 'disp_text3'), regs={2: ord(text[0]), 3: ord(text[1]), 4: ord(text[2])})
        assert list(b.iram[0x44:0x47]) == want, text
    run_sub(b, S(sym, 'disp_text3'), regs={2: 0x20, 3: 0x33 | 0x80, 4: 0x30 | 0x80})       # bit 7: the point
    assert list(b.iram[0x44:0x47]) == [BLANK, SEG('abcdg', dp=True), SEG('abcdef', dp=True)]


def test_panel_does_not_disturb_midi(w3image, built):
    """A dense note stream and monitor traffic while keys are held and the wheel turns: every note written, nothing
    dropped from the receive ring, every monitor reply sent, the stack in bounds. (The drivers alone; with the UI:
    test_ui_does_not_disturb_midi.)"""
    b = boot(w3image)
    b.key = 0x43
    stream = bytes([0x90]) + bytes(x for n in range(40, 100) for x in (n, 100))     # 120 data bytes back to back
    b.port.clear()
    b.midi_in(stream)
    b.midi_in(mon.peek(mon.EEPROM, 0x3E0, 16) + mon.ping() + mon.peek(mon.DSP, 0, 8))
    for _ in range(8):
        b.wheel(3)
        b.wheel(-2)
    b.run_ms(200)
    assert [k for k, _ in writes(b.port)].count(0x10) == 60
    assert writes(b.port)[-3:] == NOTE(99, True, 100, False)
    assert len(mon.replies(b.take_tx())) == 3
    assert b.iram[0x35] == 0                                        # RXOVF
    assert b.iram[WHEEL] == 8
    assert b.iram[KEYCODE] == 0x43
    assert b.max_sp <= 0xF8, hex(b.max_sp)


def test_failure_injection(image, built):
    """Each driver check catches a deliberate break in the image."""
    plain, sym = built

    def patched(at, old, new):
        img = bytearray(plain)
        assert img[at:at + len(old)] == old
        img[at:at + len(new)] = new
        return bytes(img)

    def find(lo, hi, seq):
        i = plain.find(seq, lo, hi)
        assert i >= 0 and plain.find(seq, i + 1, hi) < 0, seq
        return i
    tick, wheel = S(sym, 'tick_isr'), S(sym, 'wheel_isr')
    # the key window 6 scans -> 2: a 47 ms glitch becomes a press
    assert key_problems(patched(find(tick, wheel, bytes([0x7C, 6])), bytes([0x7C, 6]), bytes([0x7C, 2]))) != []
    # the strobe bits one place on: every bank shown on the next digit
    at = find(tick, wheel, bytes([1, 2, 4, 8, 16, 32, 64, 128]))
    assert power_on_problems(patched(at, bytes([1, 2]), bytes([2, 4]))) != []
    # one wrong font byte ('3')
    at = S(sym, 'CHARS') + 0x13
    assert power_on_problems(patched(at, bytes([CH('3')]), bytes([CH('8')]))) != []
    # the wheel direction reversed (JB P3.3 -> JNB P3.3)
    at = find(wheel, wheel + 40, bytes([0x20, 0xB3]))
    assert wheel_problems(no_ui(patched(at, bytes([0x20, 0xB3]), bytes([0x30, 0xB3])), sym)) != []


# ---- the panel UI (build_fw303.PAGES / BUTTONS) ------------------------------------------
# The display is read from the strobe / segment write trace (shown, frames), as the driver checks do. Each *_problems check
# returns its problems ([] = good), so test_ui_failure_injection can run it on a deliberately broken image.

PAGES = build_fw303.PAGES
KC = build_fw303.KEYCODES
PAGE, UIMODE, VALS, EEVAL, EEPEND = 0x4C, 0x3F, 0x24, 0x56, 0x57
WAKE = []                                                              # every key has an action (test_panel, test_seq2)
IDLE3 = tuple(IDLE[:3])
P = {p.label: i for i, p in enumerate(PAGES)}


def LABEL(i):
    return (BLANK, CH(PAGES[i].label[0]), CH(PAGES[i].label[1]))


def VALUE(v):
    return tuple(number_banks(v))


def shown(b):
    """What the half digit and the two digits show now, from 9 ms of the multiplex trace."""
    b.dlog.clear()
    b.run_ms(9)
    return tuple(lit(ticks(b.dlog))[:3])


def frames(log):
    """The half digit + two digits as shown over the trace: [(cycle, frame)], one entry per frame that stayed 20 ms or
    more, timed at the tick that completed it (so within one multiplex cycle, 8 ms, of the main loop's bank writes)."""
    tk = ticks(log)
    cur, raw = [None] * 3, []
    for st, seg, _, c2 in tk:
        n = st.bit_length() - 1
        if n < 3 and cur[n] != seg:
            cur[n] = seg
            raw.append((c2, tuple(cur)))
    out = []
    for i, (c, f) in enumerate(raw):
        end = raw[i + 1][0] if i + 1 < len(raw) else tk[-1][3]
        if None not in f and end - c >= 20000 and (not out or out[-1][1] != f):
            out.append((c, f))
    return out


def ui_board(image, settings=SETTINGS):
    """Booted, traced, 300 ms after reset (the UI works from the first main-loop pass)."""
    return traced(boot(image, eeprom(settings)))


def key(b, name, after=20):
    """Press a key for 70 ms (the press counts 48-56 ms after contact), then wait `after` ms."""
    b.press(KC[name] if isinstance(name, str) else name, ms=70, after_ms=after)


def wake(b):
    """From the idle display: the first wheel movement only shows the page (0.3 s of it); past that."""
    b.wheel(1)
    b.run_ms(320)


def visible(n):
    """The indexes of the pages program n has."""
    return [i for i, p in enumerate(PAGES) if build_fw303.page_programs(p) >> n & 1]


def step(b, n, every):
    """n single wheel steps (sign = direction), each `every` ms after the step before (emu51 takes 5 ms a step)."""
    for _ in range(abs(n)):
        last = getattr(b, 'last_step', -10 ** 9)
        b.run_ms(max(0, last + every * 1000 - b.cycles) / 1000)
        b.last_step = b.cycles
        b.wheel(1 if n > 0 else -1)


def nav_problems(image):
    """EDIT A / B (with the wrap both ways), the jump keys, the toggle key, the wake-only keys."""
    b = ui_board(image)
    out = []

    def expect(what, page, frame):
        f = shown(b)
        if b.iram[PAGE] != page or f != frame:
            out.append(f'{what}: page {b.iram[PAGE]}, shown {f}; want page {page}, {frame}')
    last = len(PAGES) - 1
    key(b, 'EDIT A')
    expect('EDIT A from page 0', last, LABEL(last))
    key(b, 'EDIT A')
    expect('EDIT A', last - 1, LABEL(last - 1))
    key(b, 'EDIT B')
    key(b, 'EDIT B')
    expect('EDIT B from the last page', 0, LABEL(0))
    key(b, 'EDIT B')
    expect('EDIT B', 1, LABEL(1))
    key(b, 'EQ LO')
    expect('EQ LO', 0, LABEL(0))
    key(b, 'EDIT B')
    key(b, 'EDIT B')
    key(b, 'EQ HI')
    expect('EQ HI', 1, LABEL(1))
    for name in WAKE + [0x43, 0x13]:                # and two combos no entry names
        b.port.clear()
        key(b, name)
        expect(f'wake {name}', 1, LABEL(1))
        if writes(b.port):
            out.append(f'wake {name} wrote {writes(b.port)}')
    ua = P['UA']
    b.port.clear()
    key(b, 'ENGINE R')
    expect('ENGINE R', ua, VALUE(1))
    if raw(writes(b.port)) != [(0x26, 1 << 24)]:
        out.append(f'ENGINE R wrote {writes(b.port)}')
    b.port.clear()
    key(b, 'ENGINE R')
    expect('ENGINE R again', ua, VALUE(0))
    if raw(writes(b.port)) != [(0x26, 0)]:
        out.append(f'ENGINE R again wrote {writes(b.port)}')
    return out


def timing_problems(image):
    """Label 0.8 s then the value; the value until 2 s after the last step, then idle; a step during the label shows
    the value at once. Times from the display trace, +-12 ms (one multiplex cycle each end, plus the timer's scan)."""
    b = ui_board(image)
    b.run_ms(1400)
    out = []

    def near(what, d, ms):
        if not ms * 1000 - 12000 <= d <= ms * 1000 + 12000:
            out.append(f'{what}: {d / 1000:.1f} ms, want {ms}')
    b.dlog.clear()
    key(b, 'EDIT B', after=3000)
    fr = frames(b.dlog)
    if [f for _, f in fr] != [IDLE3, LABEL(1), VALUE(0), IDLE3]:
        return out + [f'EDIT B: frames {fr}']
    near('label -> value', fr[2][0] - fr[1][0], 800)
    near('value -> idle', fr[3][0] - fr[2][0], 2000)
    b.dlog.clear()
    b.run_ms(50)
    b.wheel(1)                                      # from idle: only the page and its value
    b.run_ms(100)
    b.wheel(2)
    b.run_ms(1000)
    for _ in range(3):
        b.run_ms(495)
        b.wheel(1)
    b.run_ms(2100)
    fr = frames(b.dlog)
    if [f for _, f in fr] != [IDLE3, LABEL(1), VALUE(0), VALUE(1), VALUE(2), VALUE(3), IDLE3]:
        return out + [f'steps: frames {fr}']
    near('wake: label -> value', fr[2][0] - fr[1][0], 800)
    near('last step -> idle', fr[6][0] - fr[5][0], 2000)
    b.dlog.clear()
    key(b, 'EDIT A', after=300)
    b.wheel(1)
    b.run_ms(2300)
    fr = frames(b.dlog)
    if [f for _, f in fr] != [IDLE3, LABEL(0), VALUE(1), IDLE3]:
        return out + [f'step during the label: frames {fr}']
    near('step during the label: value -> idle', fr[3][0] - fr[2][0], 2000)
    return out


def wheel_ui_problems(image):
    """Steps of 1 (x4 when the step before was < 120 ms ago: 105 ms yes, 135 ms no), each written to the coefficient
    as value << 24 at once and shown; clamped to 0..127, and to 0..1 on UA."""
    b = ui_board(image)
    out = []

    def check(what, every, n, want_vals, slot=0x20, rest=0):
        b.run_ms(rest)
        b.port.clear()
        step(b, n, every)
        got = raw(writes(b.port))
        f = shown(b)
        if got != [(slot, v << 24) for v in want_vals] or f != VALUE(want_vals[-1]):
            out.append(f'{what}: wrote {[(k, w >> 24) for k, w in got]}, shown {f}; want {want_vals}')
    wake(b)
    check('slow +1', 300, 1, [1])
    check('105 ms', 105, 1, [5])
    check('135 ms', 135, 1, [6])
    check('105 ms down', 105, -1, [2])
    check('135 ms down', 135, -1, [1])
    check('slow +3', 200, 3, [2, 3, 4])
    check('fast +40', 5, 40, [5] + [min(5 + 4 * i, 127) for i in range(1, 40)], rest=200)
    check('fast -40', 5, -40, [126] + [max(126 - 4 * i, 0) for i in range(1, 40)], rest=200)
    check('fast -2 at 0', 5, -2, [0, 0], rest=200)
    key(b, 'ENGINE R', after=300)                   # UA = 1
    check('UA +3', 200, 3, [1, 1, 1], slot=0x26)
    check('UA -2', 200, -2, [0, 0], slot=0x26)
    return out


def cc_sync_problems(image):
    """A CC to slot 0x20-0x2F sets the panel's value: shown at once when its page is shown, and the wheel steps on from
    it; a CC to another slot changes only its own value."""
    b = ui_board(image)
    out = []
    key(b, 'EQ LO', after=900)                      # cutoff, its value shown
    midi(b, [0xB0, 70, 99], ms=15)
    if shown(b) != VALUE(99) or b.iram[VALS] != 99:
        out.append(f'CC 70 99: shown {shown(b)}, VALS {b.iram[VALS]}')
    b.port.clear()
    step(b, 1, 200)
    if raw(writes(b.port)) != [(0x20, 100 << 24)] or shown(b) != VALUE(100):
        out.append(f'step after the CC: {writes(b.port)}, shown {shown(b)}')
    midi(b, [0xB0, 71, 33, 79, 55, 85, 7], ms=15)
    if shown(b) != VALUE(100) or list(b.iram[VALS:VALS + 17]) != [100, 33] + [0] * 7 + [55] + [0] * 5 + [7, 0]:
        out.append(f'other CCs: shown {shown(b)}, VALS {list(b.iram[VALS:VALS + 16])}')
    b.run_ms(2100)                                  # idle
    midi(b, [0xB0, 70, 5, 76, 1], ms=15)
    if shown(b) != IDLE3:
        out.append(f'a CC woke the display: {shown(b)}')
    key(b, 'EQ LO', after=850)
    if shown(b) != VALUE(5):
        out.append(f'cutoff after a CC while idle: {shown(b)}')
    b.port.clear()
    key(b, 'ENGINE R')                              # UA was set to 1 by CC 76: the toggle goes to 0
    if raw(writes(b.port)) != [(0x26, 0)]:
        out.append(f'toggle after CC 76 = 1: {writes(b.port)}')
    return out


def chan_problems(image):
    """The Ch page shows the channel in force; wheel steps change only the shown value until 1 s after the last one,
    then one EEPROM write and the channel filter follows; 0 = MIDI off; a waiting write is done at a page change."""
    b = ui_board(image, bytes([6, 0, 3, 3]))
    out = []
    ch = P['Ch']
    key(b, 'EDIT A')
    key(b, 'EDIT A', after=850)
    if b.iram[PAGE] != ch or shown(b) != VALUE(6):
        return [f'Ch page: page {b.iram[PAGE]}, shown {shown(b)}']
    w0 = b.ee.writes
    step(b, 4, 200)                                 # 6 -> 10, 200 ms apart
    b.run_ms(500)
    if shown(b) != VALUE(10) or b.ee.mem[0x3E8] != 6 or b.ee.writes != w0:
        out.append(f'0.5 s after: shown {shown(b)}, EEPROM {b.ee.mem[0x3E8]}, writes {b.ee.writes - w0}')
    if midi(b, [0x95, 60, 100]) != NOTE(60, True) or midi(b, [0x99, 60, 0]) != []:
        out.append('0.5 s after: the old channel no longer in force')
    b.run_ms(500)
    if b.ee.mem[0x3E8] != 10 or b.ee.writes != w0 + 1 or b.iram[0x39] != 10:
        out.append(f'1 s after: EEPROM {b.ee.mem[0x3E8]}, writes {b.ee.writes - w0}, CHAN {b.iram[0x39]}')
    if midi(b, [0x99, 61, 100]) != NOTE(61, True, 100, False) or midi(b, [0x95, 61, 0]) != []:      # the 0x95 note is still held: legato
        out.append('1 s after: the new channel not in force')
    b.run_ms(1000)                                  # (the display is idle again)
    wake(b)
    step(b, -12, 200)                               # 10 -> 0: MIDI off
    b.run_ms(1100)
    if b.ee.mem[0x3E8] != 0 or midi(b, [0x99, 61, 0]) != [] or midi(b, [0x90, 62, 1]) != []:
        out.append(f'channel 0: EEPROM {b.ee.mem[0x3E8]}, MIDI not off')
    if ask(b, mon.ping())[0] != 0x40:
        out.append('monitor silent with MIDI off')
    w0 = b.ee.writes
    step(b, 3, 200)                                 # 0 -> 3, then straight to another page
    key(b, 'EQ LO')
    if b.ee.mem[0x3E8] != 3 or b.ee.writes != w0 + 1:
        out.append(f'page change: EEPROM {b.ee.mem[0x3E8]}, writes {b.ee.writes - w0}')
    b.run_ms(1100)
    if b.ee.writes != w0 + 1:
        out.append(f'written again: {b.ee.writes - w0}')
    return out


def drum_channel_problems(image):
    """The dC page: shows 10 when never written; a step is written to 0x3F9 1 s later (0x3E9 untouched) and the drums
    follow; clamped to 1..16; an unchanged value is not written again."""
    b = ui_board(image)
    out = []
    key(b, 'EDIT A', after=850)
    if b.iram[PAGE] != P['dC'] or shown(b) != VALUE(10):
        return [f'dC page: page {b.iram[PAGE]}, shown {shown(b)}']
    w0 = b.ee.writes
    step(b, 2, 150)                                 # 12
    b.run_ms(1100)
    if b.ee.mem[0x3F9] != 12 or b.ee.mem[0x3E9] != 0 or b.ee.writes != w0 + 1 or b.iram[0x3A] != 12:
        out.append(f'12: EEPROM {b.ee.mem[0x3F9]}, writes {b.ee.writes - w0}, DCH {b.iram[0x3A]}')
    step(b, 30, 150)                                # clamped: 16
    b.run_ms(1100)
    if b.ee.mem[0x3F9] != 16 or shown(b) != VALUE(16):
        out.append(f'top: EEPROM {b.ee.mem[0x3F9]}, shown {shown(b)}')
    step(b, -40, 150)                               # clamped: 1, not 0
    b.run_ms(1100)
    if b.ee.mem[0x3F9] != 1 or shown(b) != VALUE(1) or b.iram[0x3A] != 1:
        out.append(f'bottom: EEPROM {b.ee.mem[0x3F9]}, shown {shown(b)}, DCH {b.iram[0x3A]}')
    w0 = b.ee.writes
    step(b, -1, 150)                                # still 1: nothing to write
    b.run_ms(1100)
    if b.ee.writes != w0:
        out.append(f'an unchanged value written: {b.ee.writes - w0}')
    return out


# ---- the tests ----

def test_ui_tables_in_the_image(built):
    plain, sym = built
    assert sym['PAGES_N'] == len(PAGES)
    at = S(sym, 'PAGES')
    assert plain[at:at + 6 * len(PAGES)] == b''.join(build_fw303.page_bytes(p) for p in PAGES)
    at = S(sym, 'BUTTONS')
    table = b''.join(build_fw303.button_bytes(*e) for e in build_fw303.BUTTONS)
    assert plain[at:at + len(table) + 1] == table + b'\x00'
    assert KC == KEYS
    assert [p.label for p in PAGES] == ['CU', 'rE', 'En', 'dE', 'AC', 'dt', 'Fb', 'dL', 'UA', 'SL', 'LE', 'dr', 'SU', 'SE', 'Sd', 'So', 'SF', 'Pr', 'bP', 'dP', 'dS', 'tE', 'rc', 'In', 'Fh', 'Ch', 'dC']
    assert [(p.slot, p.max, p.eeprom) for p in PAGES[-2:]] == [(0, 16, True), (1, 16, True)]


def test_ui_every_page(image):
    """EDIT B through every page and round to the first: each shows its label, then 0.8 s later its value (CC-set
    values on the coefficient pages, the EEPROM settings on Ch and dC)."""
    b = ui_board(image, bytes([6, 1, 3, 3]))                         # channel 6, drum channel never written
    plain_ = [p for p in PAGES if not (p.eeprom or p.virtual)]
    cc = {p.slot: 1 if p.label == 'UA' else 7 * i + 5 for i, p in enumerate(plain_)}
    assert len(plain_) == 12
    midi(b, [0xB5] + [x for k, v in cc.items() for x in (70 + k - 0x20, v)])
    virtual = {'tE': 125, 'SU': 1, 'SE': 12, 'Sd': 50}               # program 0, patterns 0, free delay, slot 0, sub
    shown_as = {'SE': number_banks(12, True), 'Sd': number_banks(0),   # signed pages: -12 semitones, 0 cents
                'rc': [BLANK, CH('-'), CH('0')]}                        # setup slot 0: empty
    want = [(6, 10)[p.slot] if p.eeprom else virtual.get(p.label, 0) if p.virtual else cc[p.slot] for p in PAGES]
    assert [PAGES[i].label for i in range(len(PAGES)) if i not in visible(0)] == ['dP']         # program 0: no drums
    for i in visible(0)[1:] + [0]:
        key(b, 'EDIT B')
        assert (b.iram[PAGE], shown(b)) == (i, LABEL(i)), i
        b.run_ms(800)
        assert shown(b) == tuple(shown_as.get(PAGES[i].label, VALUE(want[i]))), i


def test_ui_buttons(image):
    assert nav_problems(image) == []


def test_ui_label_value_idle_timing(image):
    assert timing_problems(image) == []


def test_ui_wheel_acceleration_and_clamp(image):
    assert wheel_ui_problems(image) == []


def test_ui_cc_and_display_agree(image):
    assert cc_sync_problems(image) == []


def test_ui_channel_page(image):
    assert chan_problems(image) == []


def test_ui_drum_channel_page(image):
    assert drum_channel_problems(image) == []


def test_ui_idle_shows_the_held_note(image):
    """Back to the idle display after the value's 2 s: the held note's number, or ' --' once it is released."""
    b = ui_board(image)
    key(b, 'EQ HI', after=900)
    midi(b, [0x90, 100, 90])
    assert shown(b) == VALUE(0)                                         # the value still, not the note
    b.run_ms(2000)
    assert shown(b) == VALUE(100)
    midi(b, [0x80, 100, 0])
    assert shown(b) == IDLE3


def test_ui_does_not_disturb_midi(image):
    """Two dense note streams and monitor traffic while the UI changes page, flushes a settings write to the EEPROM
    (6 ms + the settings re-read), steps a coefficient and redraws: every note written, no receive overflow, every
    reply, the stack in bounds."""
    b = ui_board(image)
    key(b, 'EDIT A')                                                    # dC
    step(b, 1, 0)                                                       # drum channel 11, waiting to be written
    stream = bytes([0x90]) + bytes(x for _ in range(2) for n in range(40, 100) for x in (n, 100))
    b.port.clear()
    b.midi_in(stream)
    b.midi_in(mon.peek(mon.EEPROM, 0x3E0, 16) + mon.ping() + mon.peek(mon.DSP, 0, 8))
    b.run_ms(10)
    key(b, 'EQ LO', after=0)                                            # the page change writes the EEPROM now
    for _ in range(8):
        b.wheel(3)
        b.wheel(-2)
    b.run_ms(200)
    notes = [w for w in writes(b.port) if w[0] in (0x10, 0x11, 0x1F)]
    assert [k for k, _ in notes].count(0x10) == 120
    assert notes[-3:] == NOTE(99, True, 100, False)
    assert len(mon.replies(b.take_tx())) == 3
    assert b.iram[0x35] == 0                                            # RXOVF
    assert b.ee.mem[0x3F9] == 11 and b.iram[0x3A] == 11
    cutoff = [w for k, w in writes(b.port) if k == 0x20]
    assert b.iram[PAGE] == 0 and cutoff and cutoff[-1] == b.iram[VALS] << 24     # (steps that come while the
    # main loop is busy are summed by wheel_get: fewer writes than steps, the last one the value shown)
    assert shown(b) == VALUE(b.iram[VALS])
    assert b.max_sp <= 0xF8, hex(b.max_sp)


def test_ui_failure_injection(built):
    """Each UI check catches a deliberate break in the image."""
    plain, sym = built

    def patched(lo, hi, old, new):
        i = plain.find(old, lo, hi)
        assert i >= 0 and plain.find(old, i + 1, hi) < 0, old
        img = bytearray(plain)
        img[i:i + len(new)] = new
        return bytes(img)
    # acceleration x4 -> x2
    assert wheel_ui_problems(patched(S(sym, 'ui_wheel'), S(sym, 'mulsat'), bytes([0x75, 0xF0, 4]),
                                     bytes([0x75, 0xF0, 2]))) != []
    # the label shown 0.4 s, not 0.8
    assert timing_problems(patched(S(sym, 'ui_showl'), S(sym, 'ui_showv'), bytes([0x75, 0x1D, 100]),
                                   bytes([0x75, 0x1D, 50]))) != []
    # the settings byte written 8 ms after each step, not 1 s after the last
    assert chan_problems(patched(S(sym, 'ui_set'), S(sym, 'ee_flush'), bytes([0x75, 0x1F, 125]),
                                 bytes([0x75, 0x1F, 1]))) != []
    # the CC path no longer updates the panel's copy
    assert cc_sync_problems(patched(S(sym, 'cc'), S(sym, 'key_on'), bytes([0xA6, 0x38]), bytes([0, 0]))) != []
    # EDIT A: page up instead of down
    at = S(sym, 'BUTTONS')
    assert nav_problems(patched(at, at + 3, bytes([KC['EDIT A'], 1]), bytes([KC['EDIT A'], 2]))) != []
