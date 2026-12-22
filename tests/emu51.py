"""A small 8051/8032 emulator with the DSP1000P's peripherals, for testing the firmware without a unit.

Nothing here talks to a device. Every peripheral is a model of what the code expects of the board, not a measured
behaviour, but for the coefficient writes, whose rule was measured on a real unit:

- CPU: 8032 (256 B IRAM, Timer0/1/2, UART, INT0/INT1), 12 MHz, 1 machine cycle = 1 us.
- Interrupts, after the 8052 data sheet: two priorities; a request waits for the end of the instruction, for one more after
  a RETI or a write to IE or IP, and for a handler of the same or higher priority; the hardware's LCALL takes 2 cycles. A
  flag set in an instruction's last cycle is seen one instruction later (not Timer 2's, which is polled in the cycle that sets it).
- Timer 2: a 16-bit timer that reloads from RCAP2 at the overflow and sets TF2, which software must clear. With CP/RL2 set it
  only sets TF2; as a baud clock (RCLK, TCLK) it sets nothing; as a counter (C/T2) it stands still.
- XDATA I/O by the low address byte (P2 = 0x80 at reset): 0x00 DSP status, 0x10 DSP data, 0x20 DSP command,
  0x30 display strobe, 0x31 display segments.
- DSP host port (a TMS57002 model, host side only): command 0xEA = parameter write (address byte, then 4-byte
  words, address auto-increments), 0xFE = host read (4 bytes of the coefficient c(0xFF)'s top byte points at),
  0x62 = coefficient load (4-byte words from 0), 0x66 = program load (3-byte words), 0x6F / 0xEF = end. Status
  reads 0x02 (write ready, read not busy).
- A parameter write lands when the program in the DSP reads that slot (tms57002asm.reads: in every sample for certain). A write to
  another slot stays stuck (`dsp.stuck`), and the next one, to whatever slot, is stored with the stuck one's data instead of its own
  (`dsp.spoiled` lists them). A host read of the stuck slot frees it: the write lands. A host read needs the ending that every program
  here has (lacc c(ff) ... lpc c*). Without it the write to c(ff) that starts the read stays stuck too, and the status says busy.
  conftest.py fails every test in which a write was spoiled or left stuck, unless it sets `dsp.may_stick`. Not measured, so on the
  safe side: that a stuck write outlives a program load, that a host read of another slot does not help, and that the chip always
  takes all of the stuck data (it was the whole word or a part).
- 24C08 I2C EEPROM on P3.4 (SDA) / P3.5 (SCL), 1 KB, 16-byte pages.
- Keys: a code from the firmware's key map (0x28 EFFECT ...) held on the P1 matrix (row nibble / column nibble): it ties its
  lines together, so all of them are low when the port drives one low.
- Data wheel: INT0 edge with P3.3 as direction (`wheel(steps)`).
- UART: `midi_in(bytes)` queues bytes that arrive at 31250 baud (320 us each); everything sent lands in `tx`. The set-up in SCON,
  PCON and the timers counts: a byte is lost (`rx_lost`) unless the receiver is on, in mode 1, within 3 % of the baud rate, and
  when the one before was not fetched in time.

    from emu51 import Board
    b = Board(open('image.bin','rb').read()); b.run_ms(3000); b.midi_in(bytes.fromhex('F0002032 7F074800F7'))
"""
from __future__ import annotations

import collections
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'src/dsp'))
import tms57002asm  # noqa: E402

PSW, ACC, B_, SP, DPL, DPH = 0xD0, 0xE0, 0xF0, 0x81, 0x82, 0x83
P0, P1, P2, P3 = 0x80, 0x90, 0xA0, 0xB0
TCON, TMOD, TL0, TL1, TH0, TH1 = 0x88, 0x89, 0x8A, 0x8B, 0x8C, 0x8D
SCON, SBUF, IE, IP, PCON = 0x98, 0x99, 0xA8, 0xB8, 0x87
T2CON, RCAP2L, RCAP2H, TL2, TH2 = 0xC8, 0xCA, 0xCB, 0xCC, 0xCD

# machine cycles per opcode (Intel 8051 table)
_CYC = [1] * 256
for _op in (0x02, 0x12, 0x22, 0x32, 0x80, 0x90, 0x73, 0x83, 0x93, 0xA3, 0xC0, 0xD0, 0x10, 0x20, 0x30,
            0x40, 0x50, 0x60, 0x70, 0x43, 0x53, 0x63, 0x75, 0x85, 0x86, 0x87, 0x92, 0xA0, 0xA2, 0xA6, 0xA7, 0xB0,
            0xB4, 0xB5, 0xB6, 0xB7, 0xD5, 0x72, 0x82, 0xE0, 0xE2, 0xE3, 0xF0, 0xF2, 0xF3):
    _CYC[_op] = 2
for _op in range(0x01, 0x100, 0x20):
    _CYC[_op] = 2  # AJMP
for _op in range(0x11, 0x100, 0x20):
    _CYC[_op] = 2  # ACALL
for _op in list(range(0x88, 0x90)) + list(range(0xA8, 0xB0)) + list(range(0xB8, 0xC0)) + list(range(0xD8, 0xE0)):
    _CYC[_op] = 2
_CYC[0x84] = _CYC[0xA4] = 4
_CYC[0x10] = 2


class I2CEeprom:
    """24C08: device 0b1010 + A9 A8 + R/W; 1 KB; 16-byte page writes."""

    def __init__(self, data: bytes | None = None):
        self.mem = bytearray(data or bytes(1024))
        self.scl = self.sda = 1
        self.state = "idle"
        self.bits = self.nbits = 0
        self.addr = 0
        self.read = False
        self.drive = 1  # what the slave pulls SDA to (1 = released)
        self.out = 0
        self.first = True
        self.writes = 0

    def pins(self, scl: int, sda: int):
        if self.scl and scl and self.sda != sda:  # SDA changes while SCL high
            if not sda:
                self.state, self.bits, self.nbits, self.first = "dev", 0, 0, True
                self.drive = 1
            else:
                self.state = "idle"
                self.drive = 1
        elif not self.scl and scl:  # rising SCL: sample
            self._rise(sda)
        elif self.scl and not scl:  # falling SCL: set up our output
            self._fall()
        self.scl, self.sda = scl, sda

    def _rise(self, sda):
        if self.state in ("dev", "word", "data"):
            if self.nbits < 8:
                self.bits = (self.bits << 1) | sda
                self.nbits += 1
        elif self.state == "rd":
            if self.nbits < 8:
                self.nbits += 1
            elif self.nbits == 8:  # the master's ack bit
                if sda:
                    self.state, self.drive = "idle", 1
                else:
                    self.nbits = 9

    def _fall(self):
        st = self.state
        if st in ("dev", "word", "data"):
            if self.nbits == 8:  # 8 bits in: ack on the 9th clock
                b = self.bits
                if st == "dev":
                    if b >> 4 != 0xA:
                        self.state, self.drive = "idle", 1
                        return
                    self.addr = (self.addr & 0xFF) | ((b >> 1) & 3) << 8
                    self.read = bool(b & 1)
                    self._next = "rdack" if self.read else "word"
                elif st == "word":
                    self.addr = (self.addr & 0x300) | b
                    self._next = "data"
                else:
                    page = self.addr & ~0xF
                    self.mem[self.addr] = b
                    self.writes += 1
                    self.addr = page | ((self.addr + 1) & 0xF)
                    self._next = "data"
                self.drive = 0
                self.nbits = 9
            elif self.nbits == 9:  # ack clock done
                self.drive = 1
                self.bits = self.nbits = 0
                self.state = self._next
                if self.state == "rdack":
                    self._load()
        elif st == "rd":
            if self.nbits < 8:
                self.drive = (self.out >> (7 - self.nbits)) & 1
            elif self.nbits == 8:
                self.drive = 1
            else:
                self.addr = (self.addr + 1) & 0x3FF
                self._load()

    def _load(self):
        self.out = self.mem[self.addr]
        self.state = "rd"
        self.nbits = 0
        self.drive = (self.out >> 7) & 1


class Dsp:
    """Host side of a TMS57002 as the 8051 drives it."""
    all: list[Dsp] = []  # every one made, for conftest.py

    def __init__(self):
        self.coef = [0] * 256
        self.pmem = [0] * 258  # the program memory: a load shorter than 258 words leaves the rest
        self.prog = []
        self.reads: frozenset[int] = frozenset()  # what the program reads
        self.host = False  # it answers host reads
        self.stuck = None  # (slot, word) of a write that waits for a read that does not come
        self.spoiled = []  # (slot, its word, the stuck write that took its place)
        self.may_stick = False
        self.cmd = None
        self.buf = []
        self.addr = None
        self.rd = []
        self.busy = False
        self.writes = []  # (addr, word) parameter writes, in order
        self.loads = []  # every program load, in order: a list of 3-byte words each
        Dsp.all.append(self)

    def runs(self, words):
        """The program in the DSP from now on (also for tests that want another one there than was loaded)."""
        self.pmem[: len(words)] = words[:258]
        code = self.pmem[2:]
        self.reads = frozenset(tms57002asm.reads(code))
        self.host = 0x4805FF in code and 0x018800 in code[code.index(0x4805FF) :]
        if self.stuck and self._lands(self.stuck[0]):
            self.coef[self.stuck[0]] = self.stuck[1]
            self.stuck = None

    def _lands(self, slot):
        return self.host if slot == 0xFF else slot in self.reads

    def command(self, v):
        if self.cmd == 0x66:
            self.runs(self.prog)
        self.cmd, self.buf, self.addr = v, [], None
        self.busy = False
        if v == 0x66:
            self.prog = []
            self.loads.append(self.prog)
        if v == 0x62:
            self.addr = 0
        if v == 0xFE:
            self.busy = not self.host
            w = self.coef[(self.coef[0xFF] >> 24) & 0xFF] if self.host else 0xFFFFFFFF
            self.rd = [(w >> 24) & 0xFF, (w >> 16) & 0xFF, (w >> 8) & 0xFF, w & 0xFF]

    def data(self, v):
        c = self.cmd
        if c == 0xEA and self.addr is None:
            self.addr = v
        elif c in (0xEA, 0x62):
            self.buf.append(v)
            if len(self.buf) == 4:
                w = int.from_bytes(bytes(self.buf), "big")
                if c == 0x62:
                    self.coef[self.addr] = w
                else:
                    self.write(self.addr, w)
                self.addr = (self.addr + 1) & 0xFF
                self.buf = []
        elif c == 0x66:
            self.buf.append(v)
            if len(self.buf) == 3:
                self.prog.append(int.from_bytes(bytes(self.buf), "big"))
                self.buf = []

    def write(self, slot, w):
        """A parameter write by the chip's rule."""
        self.writes.append((slot, w))
        if self.stuck:
            at, old = self.stuck
            self.stuck = None
            if slot == 0xFF and w >> 24 == at and self.host:  # the host reads that slot
                self.coef[at] = old
            else:
                self.spoiled.append((slot, w, (at, old)))
                w = old
        if self._lands(slot):
            self.coef[slot] = w
        else:
            self.stuck = (slot, w)

    def read(self):
        return self.rd.pop(0) if self.rd else 0


class Board:
    def __init__(self, code: bytes, eeprom: bytes | None = None):
        self.code = bytearray(code) + bytes(65536 - len(code))
        self.iram = bytearray([0x5A]) * 256  # RAM powers up as garbage
        self.sfr = bytearray(256)
        self.sfr[SP] = 7
        for p in (P0, P1, P2, P3):
            self.sfr[p] = 0xFF
        self.pc = 0
        self.cycles = 0
        self.ee = I2CEeprom(eeprom)
        self.dsp = Dsp()
        self.digits = [0] * 8  # display bank n → segments last written
        self._strobe = 0
        self.tx = bytearray()
        self.rxq: collections.deque[int] = collections.deque()
        self._rx_next = 0
        self.rx_lost = 0  # bytes that arrived and could not be received
        self._hold = False  # one more instruction before the next interrupt (after RETI, a write to IE or IP)
        self._late = set()  # flags set in the last cycle: seen one instruction later
        self.key = 0  # held key code (0 = none)
        self.pins_low = 0  # P3 pins held low from outside (bit mask)
        self.inprio = []  # stack of running interrupt priorities
        self.watch: dict[int, list] = {}  # iram addr → list of (pc, value) writes
        self.max_sp = 0
        self.trace_pc = None
        self.hooks: dict[int, callable] = {}

    # ---- memory -------------------------------------------------------------------------------
    def rd_dir(self, a):
        if a < 0x80:
            return self.iram[a]
        if a == P1:
            return self._p1_read()
        if a == P3:
            v = self.sfr[P3] & ~self.pins_low
            if not self.ee.drive:
                v &= ~0x10
            return v
        if a == SBUF:
            return self._rxbuf
        return self.sfr[a]

    def wr_dir(self, a, v):
        v &= 0xFF
        if a < 0x80:
            self._wi(a, v)
            return
        self.sfr[a] = v
        if a == P3:
            self.ee.pins((v >> 5) & 1, (v >> 4) & 1)
        elif a == SBUF:
            self.tx.append(v)
            self._tx_done = self.cycles + 10 * (self.bit_time() or 32)
        elif a in (IE, IP):
            self._hold = True

    def _wi(self, a, v):
        self.iram[a] = v
        if a in self.watch:
            self.watch[a].append((self.pc, v))

    def _p1_read(self):
        drive = self.sfr[P1]
        k = self.key
        if not k:
            return drive
        return drive & ~k & 0xFF if drive & k != k else drive  # a line of the key's driven low pulls the others down

    def bit_time(self):
        """Cycles a bit of the serial port in mode 1, or None (another mode, no baud clock)."""
        s = self.sfr
        if s[SCON] & 0xC0 != 0x40:
            return None
        if s[T2CON] & 0x30:
            return (65536 - (s[RCAP2H] << 8 | s[RCAP2L])) * 32 / 12 if s[T2CON] & 0x34 == 0x34 else None
        if not s[TCON] & 0x40 or s[TMOD] & 0xF0 != 0x20:
            return None
        return (256 - s[TH1]) * (16 if s[PCON] & 0x80 else 32)

    def rd_ind(self, a):
        return self.iram[a]

    def bit_addr(self, b):
        return (0x20 + (b >> 3), 1 << (b & 7)) if b < 0x80 else (b & 0xF8, 1 << (b & 7))

    def rd_bit(self, b):
        a, m = self.bit_addr(b)
        return 1 if self.rd_dir(a) & m else 0

    def rd_bit_latch(self, b):
        a, m = self.bit_addr(b)
        return 1 if (self.iram[a] if a < 0x80 else self.sfr[a]) & m else 0

    def wr_bit(self, b, v):
        a, m = self.bit_addr(b)
        cur = self.iram[a] if a < 0x80 else self.sfr[a]
        self.wr_dir(a, (cur | m) if v else (cur & ~m))

    def xrd(self, addr):
        lo = addr & 0xFF
        if lo == 0x00:
            return 0x03 if self.dsp.busy else 0x02
        if lo == 0x10:
            return self.dsp.read()
        return 0xFF

    def xwr(self, addr, v):
        lo = addr & 0xFF
        if lo == 0x20:
            self.dsp.command(v)
        elif lo == 0x10:
            self.dsp.data(v)
        elif lo == 0x30:
            self._strobe = v
        elif lo == 0x31:
            for i in range(8):
                if self._strobe & (1 << i):
                    self.digits[i] = v

    # ---- registers ----------------------------------------------------------------------------
    @property
    def a(self):
        return self.sfr[ACC]

    @a.setter
    def a(self, v):
        self.sfr[ACC] = v & 0xFF

    def rbase(self):
        return self.sfr[PSW] & 0x18

    def r(self, n):
        return self.iram[self.rbase() + n]

    def setr(self, n, v):
        self._wi(self.rbase() + n, v & 0xFF)

    @property
    def cy(self):
        return self.sfr[PSW] >> 7

    def setcy(self, c):
        self.sfr[PSW] = (self.sfr[PSW] & 0x7F) | (0x80 if c else 0)

    def dptr(self):
        return self.sfr[DPH] << 8 | self.sfr[DPL]

    def setdptr(self, v):
        self.sfr[DPH], self.sfr[DPL] = (v >> 8) & 0xFF, v & 0xFF

    def push(self, v):
        sp = (self.sfr[SP] + 1) & 0xFF
        self.sfr[SP] = sp
        self._wi(sp, v & 0xFF)
        if sp > self.max_sp:
            self.max_sp = sp
            self.max_sp_pc = self.pc

    def pop(self):
        sp = self.sfr[SP]
        v = self.iram[sp]
        self.sfr[SP] = (sp - 1) & 0xFF
        return v

    def fetch(self):
        v = self.code[self.pc]
        self.pc = (self.pc + 1) & 0xFFFF
        return v

    def rel(self, o):
        self.pc = (self.pc + (o - 256 if o > 127 else o)) & 0xFFFF

    def parity(self):
        p = bin(self.sfr[ACC]).count("1") & 1
        self.sfr[PSW] = (self.sfr[PSW] & 0xFE) | p

    def add(self, v, c=0):
        a = self.a
        r = a + v + c
        cy = r > 0xFF
        ac = ((a & 0xF) + (v & 0xF) + c) > 0xF
        ov = ((a ^ r) & (v ^ r) & 0x80) != 0
        self.a = r
        self.sfr[PSW] = (self.sfr[PSW] & 0x3B) | (0x80 if cy else 0) | (0x40 if ac else 0) | (0x04 if ov else 0)

    def subb(self, v):
        a, c = self.a, self.cy
        r = a - v - c
        cy = r < 0
        ac = ((a & 0xF) - (v & 0xF) - c) < 0
        ov = ((a ^ v) & (a ^ r) & 0x80) != 0
        self.a = r & 0xFF
        self.sfr[PSW] = (self.sfr[PSW] & 0x3B) | (0x80 if cy else 0) | (0x40 if ac else 0) | (0x04 if ov else 0)

    # ---- operand helpers: source value by low nibble (4 #imm, 5 dir, 6/7 @Ri, 8-F Rn) ----------
    def src(self, lo):
        if lo == 4:
            return self.fetch()
        if lo == 5:
            return self.rd_dir(self.fetch())
        if lo in (6, 7):
            return self.iram[self.r(lo - 6)]
        return self.r(lo - 8)

    def dst_w(self, lo, v, d=None):
        if lo == 5:
            self.wr_dir(d, v)
        elif lo in (6, 7):
            self._wi(self.r(lo - 6), v & 0xFF)
        else:
            self.setr(lo - 8, v)

    def dst_r(self, lo):
        """read a destination operand for read-modify-write; returns (value, direct addr or None)"""
        if lo == 5:
            d = self.fetch()
            return (self.iram[d] if d < 0x80 else self.sfr[d]), d
        if lo in (6, 7):
            return self.iram[self.r(lo - 6)], None
        return self.r(lo - 8), None

    # ---- one instruction ----------------------------------------------------------------------
    def step(self):
        pc0 = self.pc
        if pc0 in self.hooks:
            self.hooks[pc0](self)
        op = self.fetch()
        self.cycles += _CYC[op]
        hi, lo = op >> 4, op & 0xF
        if lo == 1:  # AJMP / ACALL
            t = (self.pc & 0xF800) | ((op >> 5) << 8) | self.fetch()
            if op & 0x10:
                self.push(self.pc & 0xFF)
                self.push(self.pc >> 8)
            self.pc = t
        elif op == 0x00:
            pass
        elif op == 0x02:
            self.pc = self.fetch() << 8 | self.fetch()
        elif op == 0x12:
            t = self.fetch() << 8 | self.fetch()
            self.push(self.pc & 0xFF)
            self.push(self.pc >> 8)
            self.pc = t
        elif op in (0x22, 0x32):
            self.pc = self.pop() << 8
            self.pc |= self.pop()
            if op == 0x32:
                self._hold = True
                if self.inprio:
                    self.inprio.pop()
        elif op == 0x03:
            v = self.a
            self.a = (v >> 1) | ((v & 1) << 7)
        elif op == 0x13:
            v = self.a
            c = v & 1
            self.a = (v >> 1) | (self.cy << 7)
            self.setcy(c)
        elif op == 0x23:
            v = self.a
            self.a = (v << 1) | (v >> 7)
        elif op == 0x33:
            v = self.a
            self.a = (v << 1) | self.cy
            self.setcy(v >> 7)
        elif op == 0x04:
            self.a = self.a + 1
        elif op == 0x14:
            self.a = self.a - 1
        elif op in (0x05, 0x15):
            d = self.fetch()
            v = self.iram[d] if d < 0x80 else self.sfr[d]
            self.wr_dir(d, v + (1 if op == 0x05 else -1))
        elif hi in (0, 1) and lo >= 6:
            v, _ = self.dst_r(lo)
            self.dst_w(lo, v + (1 if hi == 0 else -1))
        elif op == 0xA3:
            self.setdptr((self.dptr() + 1) & 0xFFFF)
        elif op in (0x10, 0x20, 0x30):  # JBC JB JNB
            b = self.fetch()
            o = self.fetch()
            v = self.rd_bit(b)
            if op == 0x10:
                if v:
                    self.wr_bit(b, 0)
                    self.rel(o)
            elif (op == 0x20) == bool(v):
                self.rel(o)
        elif op in (0x40, 0x50, 0x60, 0x70):
            o = self.fetch()
            c = {0x40: self.cy == 1, 0x50: self.cy == 0, 0x60: self.a == 0, 0x70: self.a != 0}[op]
            if c:
                self.rel(o)
        elif op == 0x80:
            self.rel(self.fetch())
        elif op == 0x73:
            self.pc = (self.a + self.dptr()) & 0xFFFF
        elif op == 0x83:
            self.a = self.code[(self.a + self.pc) & 0xFFFF]
        elif op == 0x93:
            self.a = self.code[(self.a + self.dptr()) & 0xFFFF]
        elif hi in (2, 3) and lo >= 4:  # ADD / ADDC
            self.add(self.src(lo), self.cy if hi == 3 else 0)
        elif hi == 9 and lo >= 4:
            self.subb(self.src(lo))
        elif hi in (4, 5, 6) and lo >= 2:  # ORL ANL XRL
            f = {4: lambda x, y: x | y, 5: lambda x, y: x & y, 6: lambda x, y: x ^ y}[hi]
            if lo == 2:
                d = self.fetch()
                v = self.iram[d] if d < 0x80 else self.sfr[d]
                self.wr_dir(d, f(v, self.a))
            elif lo == 3:
                d = self.fetch()
                v = self.iram[d] if d < 0x80 else self.sfr[d]
                self.wr_dir(d, f(v, self.fetch()))
            else:
                self.a = f(self.a, self.src(lo))
        elif op in (0x72, 0x82, 0xA0, 0xB0):  # ORL/ANL C,bit and /bit
            b = self.rd_bit(self.fetch())
            if op in (0xA0, 0xB0):
                b ^= 1
            self.setcy(self.cy | b if op in (0x72, 0xA0) else self.cy & b)
        elif op == 0x74:
            self.a = self.fetch()
        elif op == 0x75:
            d = self.fetch()
            self.wr_dir(d, self.fetch())
        elif hi == 7 and lo >= 6:
            v = self.fetch()
            self.dst_w(lo, v)
        elif op == 0x84:  # DIV
            a, b = self.a, self.sfr[B_]
            psw = self.sfr[PSW] & 0x7B
            if b == 0:
                self.sfr[PSW] = psw | 0x04
            else:
                self.a, self.sfr[B_] = a // b, a % b
                self.sfr[PSW] = psw
        elif op == 0xA4:  # MUL
            r = self.a * self.sfr[B_]
            self.a, self.sfr[B_] = r & 0xFF, r >> 8
            self.sfr[PSW] = (self.sfr[PSW] & 0x7B) | (0x04 if r > 0xFF else 0)
        elif op == 0x85:
            s = self.fetch()
            d = self.fetch()
            self.wr_dir(d, self.rd_dir(s))
        elif hi == 8 and lo >= 6:
            d = self.fetch()
            self.wr_dir(d, self.src(lo))
        elif op == 0x90:
            self.setdptr(self.fetch() << 8 | self.fetch())
        elif op == 0x92:
            self.wr_bit(self.fetch(), self.cy)
        elif op == 0xA2:
            self.setcy(self.rd_bit(self.fetch()))
        elif hi == 0xA and lo >= 6:
            v = self.rd_dir(self.fetch())
            self.dst_w(lo, v)
        elif op == 0xB2:
            b = self.fetch()
            self.wr_bit(b, self.rd_bit_latch(b) ^ 1)
        elif op == 0xB3:
            self.setcy(self.cy ^ 1)
        elif hi == 0xB and lo >= 4:  # CJNE
            if lo == 4:
                x, y = self.a, self.fetch()
            elif lo == 5:
                x, y = self.a, self.rd_dir(self.fetch())
            elif lo in (6, 7):
                x, y = self.iram[self.r(lo - 6)], self.fetch()
            else:
                x, y = self.r(lo - 8), self.fetch()
            o = self.fetch()
            self.setcy(x < y)
            if x != y:
                self.rel(o)
        elif op == 0xC0:
            self.push(self.rd_dir(self.fetch()))
        elif op == 0xD0:
            self.wr_dir(self.fetch(), self.pop())
        elif op in (0xC2, 0xD2):
            self.wr_bit(self.fetch(), op == 0xD2)
        elif op in (0xC3, 0xD3):
            self.setcy(op == 0xD3)
        elif op == 0xC4:
            v = self.a
            self.a = (v >> 4) | (v << 4)
        elif op == 0xC5 or (hi == 0xC and lo >= 6):  # XCH
            if lo == 5:
                d = self.fetch()
                v = self.rd_dir(d)
                self.wr_dir(d, self.a)
                self.a = v
            elif lo in (6, 7):
                a = self.r(lo - 6)
                v = self.iram[a]
                self._wi(a, self.a)
                self.a = v
            else:
                v = self.r(lo - 8)
                self.setr(lo - 8, self.a)
                self.a = v
        elif op in (0xD6, 0xD7):  # XCHD
            a = self.r(op - 0xD6)
            v = self.iram[a]
            self._wi(a, (v & 0xF0) | (self.a & 0x0F))
            self.a = (self.a & 0xF0) | (v & 0x0F)
        elif op == 0xD4:  # DA A
            a = self.a
            c = self.cy
            if (a & 0xF) > 9 or (self.sfr[PSW] & 0x40):
                a += 6
            if (a >> 4) > 9 or c or a > 0xFF:
                a += 0x60
            if a > 0xFF:
                c = 1
            self.a = a
            self.setcy(c)
        elif op == 0xD5:
            d = self.fetch()
            o = self.fetch()
            v = (self.iram[d] if d < 0x80 else self.sfr[d]) - 1
            self.wr_dir(d, v)
            if v & 0xFF:
                self.rel(o)
        elif hi == 0xD and lo >= 8:
            o = self.fetch()
            v = (self.r(lo - 8) - 1) & 0xFF
            self.setr(lo - 8, v)
            if v:
                self.rel(o)
        elif op == 0xE0:
            self.a = self.xrd(self.dptr())
        elif op in (0xE2, 0xE3):
            self.a = self.xrd(self.sfr[P2] << 8 | self.r(op - 0xE2))
        elif op == 0xF0:
            self.xwr(self.dptr(), self.a)
        elif op in (0xF2, 0xF3):
            self.xwr(self.sfr[P2] << 8 | self.r(op - 0xF2), self.a)
        elif op == 0xE4:
            self.a = 0
        elif op == 0xF4:
            self.a = ~self.a
        elif op == 0xE5:
            self.a = self.rd_dir(self.fetch())
        elif hi == 0xE and lo >= 6:
            self.a = self.src(lo)
        elif op == 0xF5:
            self.wr_dir(self.fetch(), self.a)
        elif hi == 0xF and lo >= 6:
            self.dst_w(lo, self.a)
        else:
            raise RuntimeError(f"unhandled opcode {op:02x} at {pc0:04x}")
        self.parity()

    # ---- timers, UART, interrupts -------------------------------------------------------------
    def tick(self, n):
        s = self.sfr
        tcon, tmod = s[TCON], s[TMOD]
        if tcon & 0x10:  # TR0
            mode = tmod & 3
            if mode == 1:
                v = (s[TH0] << 8 | s[TL0]) + n
                if v > 0xFFFF:
                    s[TCON] |= 0x20
                    v &= 0xFFFF
                    if v == 0:
                        self._late.add("t0")
                s[TH0], s[TL0] = v >> 8, v & 0xFF
            elif mode == 2:
                v = s[TL0] + n
                while v > 0xFF:
                    s[TCON] |= 0x20
                    v = v - 0x100 + s[TH0]
                s[TL0] = v
        t2 = s[T2CON]
        if t2 & 0x06 == 0x04:  # TR2, counting machine cycles
            v = (s[TH2] << 8 | s[TL2]) + n
            if t2 & 0x30:  # a baud clock (bit_time): no reload here, no flag
                v &= 0xFFFF
            elif v > 0xFFFF:
                s[T2CON] |= 0x80
                v -= 0x10000
                if not t2 & 0x01:
                    v += s[RCAP2H] << 8 | s[RCAP2L]
            s[TH2], s[TL2] = (v >> 8) & 0xFF, v & 0xFF
        if self.rxq and self.cycles >= self._rx_next:
            v = self.rxq.popleft()
            bit = self.bit_time()
            if s[SCON] & 0x11 == 0x10 and bit and abs(bit / 32 - 1) < 0.03:
                self._rxbuf = v
                s[SCON] |= 0x01
                if self.cycles == self._rx_next:
                    self._late.add("ser")
            else:
                self.rx_lost += 1
            self._rx_next += 320
        if self._tx_done is not None and self.cycles >= self._tx_done:
            s[SCON] |= 0x02
            self._tx_done = None

    _tx_done = None
    _rxbuf = 0

    def irq(self):
        s = self.sfr
        ie = s[IE]
        late = self._late
        if late:
            self._late = set()
        if self._hold:
            self._hold = False
            return
        if not ie & 0x80:
            return
        cur = self.inprio[-1] if self.inprio else -1
        srcs = []
        if ie & 0x01 and s[TCON] & 0x02:
            srcs.append((s[IP] & 0x01, 0x03, "int0"))
        if ie & 0x02 and s[TCON] & 0x20 and "t0" not in late:
            srcs.append((s[IP] & 0x02, 0x0B, "t0"))
        if ie & 0x10 and s[SCON] & 0x03 and "ser" not in late:
            srcs.append((s[IP] & 0x10, 0x23, "ser"))
        if ie & 0x20 and s[T2CON] & 0xC0:
            srcs.append((s[IP] & 0x20, 0x2B, "t2"))
        best = None
        for pri, vec, name in srcs:
            p = 1 if pri else 0
            if p > cur and (best is None or p > best[0]):
                best = (p, vec, name)
        if best is None:
            return
        p, vec, name = best
        if name == "t0":
            s[TCON] &= ~0x20
        if name == "int0":
            s[TCON] &= ~0x02
        self.inprio.append(p)
        self.push(self.pc & 0xFF)
        self.push(self.pc >> 8)
        self.pc = vec
        self.cycles += 2  # the hardware LCALL
        self.tick(2)

    def run_cycles(self, n):
        end = self.cycles + n
        while self.cycles < end:
            c0 = self.cycles
            self.step()
            self.tick(self.cycles - c0)
            self.irq()

    def run_ms(self, ms):
        self.run_cycles(int(ms * 1000))

    def run_until(self, pc, limit_ms=5000):
        end = self.cycles + limit_ms * 1000
        while self.cycles < end:
            if self.pc == pc:
                return True
            c0 = self.cycles
            self.step()
            self.tick(self.cycles - c0)
            self.irq()
        return False

    # ---- the outside world --------------------------------------------------------------------
    def midi_in(self, data: bytes):
        if not self.rxq:
            self._rx_next = max(self._rx_next, self.cycles)
        self.rxq.extend(data)

    def press(self, code, ms=120, after_ms=200):
        self.key = code
        self.run_ms(ms)
        self.key = 0
        self.run_ms(after_ms)

    def wheel(self, steps):
        for _ in range(abs(steps)):
            self.step_edge(steps > 0)
            self.run_ms(1)
            self.step_release()
            self.run_ms(4)

    def step_edge(self, up=None):
        """The step line falls (with the direction line set, if given); it stays low until step_release()."""
        if up is not None:
            self.pins_low = self.pins_low & ~0x08 | (0 if up else 0x08)
        self.pins_low |= 0x04
        if self.sfr[P3] & 0x04 and self.sfr[TCON] & 0x01:  # edge-triggered, the pin an input
            self.sfr[TCON] |= 0x02

    def step_release(self):
        self.pins_low &= ~0x04

    def take_tx(self) -> bytes:
        t = bytes(self.tx)
        self.tx.clear()
        return t
