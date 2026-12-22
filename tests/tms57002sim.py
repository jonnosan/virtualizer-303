# license:BSD-3-Clause
# copyright-holders:Olivier Galibert
"""A minimal TMS57002 simulator for the DSP programs of this repository, following MAME's tms57002.cpp, tms57kdec.cpp and
tmsinstr.lst (BSD-3-Clause, Olivier Galibert; see THIRD_PARTY.md) for the instructions these programs use.

What it does not model, so what a program that runs here does not prove:
- ST1 is fixed at MOVM (0x20): any other value is refused. The AOV / MOV flags and the rounding modes are left out;
- the host port: `poke` changes a coefficient at once, whether the program reads the slot or not. On the chip a write to a
  slot that the program does not read stays stuck, and the next write is stored with its data (emu51.py models that);
- `bioz` does nothing, as in MAME. On the chip it branches: it must name the program's `idle` (test_programs.py checks);
- the delay memory answers after 2 instructions. The chip needs about 14 between a wre, the rde and the srbd.
An instruction that is not implemented raises NotImplementedError.

    s = Sim(tms57002asm.words(source_text), {0x10: 0x01000000}); s.poke(0x11, 0x7FFFFFFF); s.run(1000)   # -> [(L, R), ...]
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'src/dsp'))
from tms57002asm import OPS  # noqa: E402

ST1_MODELLED = 0x20
M32 = 0xFFFFFFFF


def s32(v):
    v &= M32
    return v - (1 << 32) if v & 0x80000000 else v


def s24(v):
    v &= 0xFFFFFF
    return v - (1 << 24) if v & 0x800000 else v


def uses_operands(w):
    if w >> 18 == 0x3F:
        return False, False
    t = ''
    for cat, op in (('1', w >> 18), ('2', (w >> 11) & 0x7F)):
        if op:
            t += OPS[(cat, op)]
    return '%c' in t, '%d' in t


class Sim:
    """The chip running `words` (ST0, ST1 + 256 instructions) with coefficient memory `coefs` ({slot: u32}, the rest 0)."""

    def __init__(self, words, coefs=None, zmac_clears=True, raom_same_word=False):
        if len(words) != 258:
            raise ValueError(f'a program is ST0, ST1 + 256 words, not {len(words)}')
        if words[1] != ST1_MODELLED:
            raise ValueError(f'only ST1 = {ST1_MODELLED:#x} is modelled, not {words[1]:#x}')
        self.st0, self.st1 = words[0], words[1]
        self.prog = list(words[2:])
        self.c = [0] * 256
        for k, v in (coefs or {}).items():
            self.poke(k, v)
        self.d = [0] * 256
        self.ba0 = 0
        self.xba = 0
        self.xmem = {}
        self.macc = self.mr = self.mw = 0
        self.aacc = 0
        self.sfmo = 0
        self.aovm = False
        self.xbusy = None   # (kind, word_adr, steps_left)
        self.xrd = 0
        self.si = [0, 0]
        self.so = [0, 0]
        self.zc = zmac_clears
        self.rsw = raom_same_word
        self.trace = None
        self.readlog = []

    # memory operands (xmode in tms57kdec.cpp)
    def operands(self, w):
        mem = w & 0x7FF
        inc = set()
        if mem & 0x400:      # c primary
            if mem & 0x100:
                ca = ('dir', mem & 0xFF)
            else:
                ca = ('ind',)
                if mem & 0x80:
                    inc.add('ca')
            da = ('ind',)
            dinc = bool(mem & 0x200)
        else:
            if mem & 0x100:
                da = ('dir', mem & 0xFF)
            else:
                da = ('ind',)
                if mem & 0x80:
                    inc.add('id')
            ca = ('ind',)
            cinc = bool(mem & 0x200)
            dinc = None
        return mem, ca, da, inc

    def mo(self):
        m = self.mr
        s = self.sfmo
        lim = {0: 0xf800000000000, 1: 0xfe00000000000, 2: 0xff80000000000}
        over = False
        if s in lim:
            m1 = m & lim[s]
            if m1 and m1 != lim[s]:
                over = True
            m = m << (0, 2, 4)[s]
        else:
            m >>= 8
        m1 = m & 0xf800000000000
        if m1 and m1 != 0xf800000000000:
            over = True
        if over:   # MOVM = 1 (ST1 = 0x20)
            m = -(1 << 47) if m & 0x8000000000000 else (1 << 47) - 1
        return m

    def wa(self, r):
        if r < -2147483648 or r > 2147483647:
            if self.aovm:
                r = max(-2147483648, min(2147483647, r))
        self.aacc = r & M32

    def poke(self, k, v):
        """Coefficient k <- v (32 bits), as a host write would (here: at once)."""
        self.c[k] = v & 0xFFFFFFFF

    def run(self, n, inl=0, inr=0):
        """n samples -> [(L, R)], the outputs so0_l / so0_r as signed 24-bit integers."""
        out = []
        for _ in range(n):
            so = self.run_sample(inl, inr)
            out.append((s24(so[0]), s24(so[1])))
        return out

    def run_sample(self, inl=0, inr=0):
        self.si = [inl & 0xFFFFFF, inr & 0xFFFFFF]
        self.ba0 = (self.ba0 - 1) & 0xFF
        self.xba = (self.xba - 1) & 0x7FFFF
        pc, self.ca, self.id = 0, 0, 0
        steps = 0
        while True:
            steps += 1
            if steps > 400:
                raise RuntimeError('runaway')
            # external memory step
            if self.xbusy:
                kind, adr, left = self.xbusy
                left -= 1
                if left == 0:
                    if kind == 'r':
                        self.xrd = (self.xmem.get(adr, 0) << 8) & 0xFFFFFF
                    self.xbusy = None
                else:
                    self.xbusy = (kind, adr, left)
            self.mr, self.mw = self.mw, self.macc
            w = self.prog[pc]
            npc = (pc + 1) & 0xFF
            r = self.exec_word(pc, w)
            if r == 'idle':
                break
            if r is not None:
                npc = r
            pc = npc
        return self.so

    # helpers
    def dadr(self, da):
        return ((da[1] if da[0] == 'dir' else self.id) + self.ba0) & 0xFF

    def cadr(self, ca):
        return ca[1] if ca[0] == 'dir' else self.ca

    def rc(self, ca, pc):
        a = self.cadr(ca)
        self.readlog.append((pc, a))
        return self.c[a]

    def exec_word(self, pc, w):
        mem, ca, da, inc = self.operands(w)
        uses_c = uses_d = False
        D = lambda: (self.d[self.dadr(da)] << 8) & M32           # %d
        D24 = lambda: s24(self.d[self.dadr(da)])                 # %d24 sign-extended
        def WD(v):
            self.d[self.dadr(da)] = v & 0xFFFFFF
        def WC(v):
            self.c[self.cadr(ca)] = v & M32
        f1 = w >> 18
        branch = None
        if f1 == 0x3F:
            op, imm = (w >> 11) & 0x7F, w & 0xFF
            a = s32(self.aacc)
            if op == 0x50:
                branch = imm if a > 0 else None
            elif op == 0x58:
                branch = imm if a < 0 else None
            elif op == 0x60:
                branch = imm if self.aacc else None
            elif op == 0x70:
                pass                  # bioz: no body
            elif op == 0x08:
                return 'idle'
            elif op == 0x20:
                self.id = imm
            elif op == 0x18:
                self.ca = imm
            else:
                raise NotImplementedError(f'cat3 {op:02x} at {pc:02x}')
            return branch
        op2 = (w >> 11) & 0x7F
        post = []
        # cat2a (pre)
        if op2:
            if op2 in (0x10, 0x11):
                WD(self.si[op2 - 0x10]); uses_d = True
            elif op2 == 0x03:
                WD((self.mo() >> 24) & 0xFFFFFF); uses_d = True
            elif op2 == 0x05:
                WC(self.mo() >> 16); uses_c = True
            elif op2 == 0x02:
                WD(self.aacc >> 8); uses_d = True
            elif op2 == 0x01:
                WC(self.aacc); uses_c = True
            elif op2 == 0x0F:
                WD(self.xrd); uses_d = True
            elif op2 in (0x20, 0x21):
                self.so[op2 - 0x20] = (self.mo() >> 24) & 0xFFFFFF
            elif op2 == 0x08:
                self.ca = self.aacc >> 24
            elif op2 == 0x31:
                self.rc(ca, pc)
            elif op2 == 0x04:
                uses_d = True     # smld: no body
            elif op2 in (0x60, 0x61, 0x62, 0x63, 0x3C, 0x3D):
                post.append(op2)
            else:
                raise NotImplementedError(f'cat2 {op2:02x} at {pc:02x}')
            if self.rsw:
                for p in [p for p in post if p in (0x3C, 0x3D)]:
                    self.aovm = p == 0x3D
                    post.remove(p)
        # cat1
        if f1:
            a = s32(self.aacc)
            if f1 == 0x01:
                if s32(self.aacc) < 0:
                    self.aacc = (-self.aacc) & M32
            elif f1 == 0x03:
                self.wa(s32(D()) + a)
            elif f1 == 0x04:
                self.wa(s32(self.rc(ca, pc)) + a)
            elif f1 == 0x05:
                self.wa(s32(D()) + (self.mo() >> 16))
            elif f1 == 0x06:
                self.wa(s32(self.rc(ca, pc)) + (self.mo() >> 16))
            elif f1 == 0x07:
                self.wa(s32(D()) + s32(self.rc(ca, pc)))
            elif f1 == 0x09:
                self.wa(s32(D()) - a)
            elif f1 == 0x0A:
                self.wa(s32(self.rc(ca, pc)) - a)
            elif f1 == 0x0B:
                self.wa(s32(D()) - (self.mo() >> 16))
            elif f1 == 0x0C:
                self.wa(s32(self.rc(ca, pc)) - (self.mo() >> 16))
            elif f1 == 0x0D:
                self.wa(s32(D()) - s32(self.rc(ca, pc)))
            elif f1 == 0x11:
                self.aacc = D()
            elif f1 == 0x12:
                self.aacc = self.rc(ca, pc)
            elif f1 == 0x16:
                self.aacc = self.rc(ca, pc) & D()
            elif f1 == 0x15:
                self.aacc &= self.rc(ca, pc)
            elif f1 == 0x21:
                self.macc = (s32(self.rc(ca, pc)) * D24()) >> 7
            elif f1 == 0x22:
                self.macc = (s32(self.rc(ca, pc)) * a) >> 15
            elif f1 == 0x24:
                self.macc = self.macc + ((s32(self.rc(ca, pc)) * D24()) >> 7)
            elif f1 == 0x25:
                self.macc = self.macc + ((a * D24()) >> 7)
            elif f1 == 0x26:
                self.macc = self.macc + ((s32(self.rc(ca, pc)) * a) >> 15)
            elif f1 == 0x30:
                if self.zc:
                    self.macc = 0
            elif f1 == 0x31:
                self.macc = self.mw = s32(D()) << 16
            elif f1 == 0x33:
                self.macc = self.mw = s32(self.rc(ca, pc)) << 16
            elif f1 == 0x38:   # wre
                cv = self.rc(ca, pc)
                if not self.xbusy:
                    adr = (((cv + self.xba) << 1) & 0xFFFFF) >> 1
                    self.xmem[adr] = (self.d[self.dadr(da)] >> 8) & 0xFFFF
                    self.xbusy = ('w', adr, 2)
            elif f1 == 0x39:   # rde
                cv = self.rc(ca, pc)
                if not self.xbusy:
                    adr = (((cv + self.xba) << 1) & 0xFFFFF) >> 1
                    self.xbusy = ('r', adr, 2)
            else:
                raise NotImplementedError(f'cat1 {f1:02x} at {pc:02x}')
        for p in post:
            if p in (0x60, 0x61, 0x62, 0x63):
                self.sfmo = p - 0x60
            elif p == 0x3C:
                self.aovm = False
            elif p == 0x3D:
                self.aovm = True
        # pointer increments (xmode): only for an operand type some part of the word uses
        cu, du = uses_operands(w)
        mem2 = w & 0x7FF
        if mem2 & 0x400:
            if cu and not (mem2 & 0x100) and (mem2 & 0x80):
                self.ca = (self.ca + 1) & 0xFF
            if du and mem2 & 0x200:
                self.id = (self.id + 1) & 0xFF
        else:
            if du and not (mem2 & 0x100) and (mem2 & 0x80):
                self.id = (self.id + 1) & 0xFF
            if cu and mem2 & 0x200:
                self.ca = (self.ca + 1) & 0xFF
        return branch
