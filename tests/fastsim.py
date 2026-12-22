"""The programs of these kits as straight-line Python, about 15 times faster than tests/tms57002sim.py and the same to the
bit (test_tbmax606_sim.py compares them): the multiplier's two-word delay, sfmo and raom / saom are resolved when compiling.
Only the instructions the drum programs use; anything else raises."""
import re

import tms57002asm as H

FULL48, MASK = (1 << 47) - 1, 0xFFFFFFFF


def _body(source):
    lines = [x.split('#')[0].strip() for x in source.split('\n')]
    return [x for x in lines if x and not x.startswith(('st0', 'st1'))]


def compile_program(source):
    """source -> step(c, d, base): one sample; c, d are lists of signed 32 / 24-bit words, base the circular d offset."""
    H.words(source)                                             # it assembles
    out, n, last = ['def step(c, d, b):', ' a = 0; m0 = 0; l = r = 0'], 0, 'm0'
    aovm, sfmo, idx, cptr = False, 0, 0, 0
    emit = lambda s: out.append(' ' + s)
    macc = 'm0'

    def operand(t):
        nonlocal idx
        m = re.fullmatch(r'([cd])(?:\(([0-9a-f]{2})\)|\*(\+?))', t)
        if m[1] == 'c':
            return f'c[{int(m[2], 16) if m[2] else cptr}]'
        k = int(m[2], 16) if m[2] else idx
        if m[3]:
            idx += 1
        return f'd[({k} + b) & 255]'

    def mo(reg):
        """The multiplier's output at this sfmo, saturated (48 bits)."""
        emit(f'q = {reg} << {sfmo}' if sfmo else f'q = {reg}')
        emit(f'q = {FULL48} if q > {FULL48} else {-FULL48 - 1} if q < {-FULL48 - 1} else q')

    def result(expr):
        emit(f'a = {expr}')
        if aovm:
            emit('a = 2147483647 if a > 2147483647 else -2147483648 if a < -2147483648 else a')
        else:
            emit('a = ((a + 2147483648) & 4294967295) - 2147483648')

    for text in _body(source):
        readable, last = last, macc                             # what the word before the previous one multiplied
        for part in [p.strip() for p in reversed(text.split(';'))]:
            op, _, arg = part.partition(' ')
            args = arg.split(',') if arg else []
            if op in ('nop', 'bioz', 'lcaa', 'lpc', 'idle'):
                if op == 'idle':
                    emit('return l, r')
            elif op == 'raom':
                aovm = False
            elif op == 'saom':
                aovm = True
            elif op == 'sfmo':
                sfmo = int(arg)
            elif op == 'lirk':
                idx = int(arg, 16)
            elif op == 'lcak':
                cptr = int(arg, 16)
            elif op == 'lacc':
                emit(f'a = {operand(arg)}')
            elif op == 'lacd':
                emit(f'a = {operand(arg)} << 8')
            elif op == 'sacc':
                emit(f'{operand(arg)} = a')
            elif op == 'sacd':
                emit(f'{operand(arg)} = a >> 8')
            elif op == 'abs':
                emit('a = -a if -2147483648 < a < 0 else a')
            elif op in ('mpy', 'mac'):
                x, y = (operand(v) if v != 'a' else 'a' for v in args)
                shift = 7 if 'd[' in x + y else 15
                n += 1
                emit(f'm{n} = ' + (f'{macc} + ' if op == 'mac' else '') + f'(({x} * {y}) >> {shift})')
                macc = f'm{n}'
            elif op in ('add', 'sub'):
                x = operand(args[0]) + (' << 8' if args[0][0] == 'd' else '')
                if args[1] == 'm':
                    mo(readable)
                    y = '(q >> 16)'
                else:
                    y = 'a' if args[1] == 'a' else operand(args[1])
                result(f'({x}) {"+" if op == "add" else "-"} {y}')
            elif op == 'domh':
                mo(readable)
                emit(f'{arg[-1]} = q >> 24')
            else:
                raise NotImplementedError(text)
    env = {}
    exec('\n'.join(out), env)                                   # noqa: S102  our own text
    return env['step']


def signed(v):
    v &= MASK
    return v - (1 << 32) if v >> 31 else v


class Fast:
    """tms57002sim.Sim's interface for these programs: poke, run -> [(L, R)] in 24-bit integers."""
    _cache = {}

    def __init__(self, source, coefs):
        if source not in self._cache:
            self._cache[source] = compile_program(source)
        self.step = self._cache[source]
        self.c = [0] * 256
        for k, v in coefs.items():
            self.poke(k, v)
        self.d, self.base = [0] * 256, 0

    def poke(self, k, v):
        self.c[k] = signed(v)

    def run(self, n):
        out, step, c, d, b = [], self.step, self.c, self.d, self.base
        for _ in range(n):
            b = (b - 1) & 255
            out.append(step(c, d, b))
        self.base = b
        return out
