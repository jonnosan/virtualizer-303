"""TMS57002 assembler, and the lossless disassembler that is its inverse.

The instruction set comes from MAME's `tmsinstr.lst` (beside this file; BSD-3-Clause, see THIRD_PARTY.md). An
instruction word is 24 bits (bits 23-18 category-1 op, 17-11 category-2 op, 10-0 memory
operand; category 3 = 0x3F in 23-18, op in 17-11, immediate in 7-0).

Source, one word per line:
    mac d*+,c*+ ; add c(05),a        # category-1 op ; category-2 op, either may be absent; '#' starts a comment
    b 1f                              # category 3: immediate in hex
    nop
    st0 diri plri diro som=1 plro sel # setup words (names below), or  st0 = 0x0288a2
    st1 movm
A line may end with `{mem=0x123}` to force the 11-bit memory field when the operands do not determine it
(unused bits, or the d-/c-primary choice). `assemble()` returns the 24-bit words; `to_bytes()` the 3-byte
big-endian stream the 8051 loads.

Operand spelling (MAME's get_memadr): `d(xx)` / `c(xx)` direct address, `d*` / `c*` indirect, `d*+` / `c*+` indirect
with post-increment.
"""
import pathlib
import re

TABLE = pathlib.Path(__file__).resolve().parent / 'tmsinstr.lst'
N_WORDS = 258           # a program: ST0, ST1 and 256 instructions

ST0_FIELDS = [('incs', 0, 1), ('diri', 1, 1), ('fi', 2, 1), ('sim', 3, 1), ('plri', 5, 1), ('pbci', 6, 1),
              ('diro', 7, 1), ('fo', 8, 1), ('som', 9, 2), ('plro', 11, 1), ('pbco', 12, 1), ('cns', 13, 1),
              ('word', 14, 1), ('sel', 15, 1), ('m', 16, 2), ('sram', 21, 1)]
ST1_FIELDS = [('aov', 0, 1), ('sfai', 1, 1), ('sfao', 2, 1), ('aovm', 3, 1), ('movm', 5, 1), ('mov', 6, 1),
              ('sfma', 7, 2), ('sfmo', 11, 2), ('rnd', 15, 3), ('crm', 18, 2), ('dbp', 20, 1), ('cas', 21, 1)]


def load_table(path=TABLE):
    """{(category, op): template} and {template-key: (category, op)}; the key is the template with operands blanked."""
    ops = {}
    lines = pathlib.Path(path).read_text().splitlines()
    for i, line in enumerate(lines):
        m = re.match(r'^([a-z0-9]+)\s+(1|2a|2b|3)\s+([0-9a-f]{2})\s', line)
        if m:
            ops[('2' if m.group(2).startswith('2') else m.group(2), int(m.group(3), 16))] = lines[i + 1].strip()
    return ops


OPS = load_table()
OPRE = r'([dc])(?:\(([0-9a-f]{2})\)|\*(\+?))'


def _pattern(t):
    out, i = '', 0
    for m in re.finditer(r'%[dci]', t):
        out += re.escape(t[i:m.start()])
        out += r'([0-9a-f]{2})' if m.group(0) == '%i' else (r'(d(?:\([0-9a-f]{2}\)|\*\+?))' if m.group(0) == '%d'
                                                              else r'(c(?:\([0-9a-f]{2}\)|\*\+?))')
        i = m.end()
    return re.compile(out + re.escape(t[i:]) + '$')


PATTERNS = [(k, t, _pattern(t)) for k, t in OPS.items()]


def _operand(s):
    """('direct', addr) | ('plain',) | ('inc',) from `d(xx)` `d*` `d*+`."""
    m = re.fullmatch(OPRE, s)
    if m.group(2):
        return 'direct', int(m.group(2), 16)
    return ('inc',) if m.group(3) else ('plain',)


def _mem(d, c):
    """The canonical 11-bit memory field for the d / c operands (None when unused)."""
    if c and c[0] == 'direct':
        v = 0x400 | 0x100 | c[1]
        return v | (0x200 if d and d[0] == 'inc' else 0)
    if d and d[0] == 'direct':
        return 0x100 | d[1] | (0x200 if c and c[0] == 'inc' else 0)
    # neither direct: the d side is primary (bit 10 clear): bit 7 = d post-increment, bit 9 = c post-increment
    return (0x80 if d and d[0] == 'inc' else 0) | (0x200 if c and c[0] == 'inc' else 0)


def _encode_part(text):
    for (cat, op), t, rx in PATTERNS:
        m = rx.match(text)
        if m:
            return cat, op, m.groups()
    raise ValueError(f'unknown instruction: {text!r}')


def encode_word(line):
    """One source line (no comment) -> 24-bit word."""
    forced = None
    m = re.search(r'\{mem=(0x[0-9a-f]+|\d+)\}\s*$', line)
    if m:
        forced, line = int(m.group(1), 0), line[:m.start()]
    line = line.strip()
    if line in ('', 'nop'):
        return forced or 0
    cat1 = cat2 = 0
    imm = None
    d = c = None
    for part in (p.strip() for p in line.split(';')):
        cat, op, args = _encode_part(part)
        t = OPS[(cat, op)]
        ops_in_t = re.findall(r'%[dci]', t)
        for kind, a in zip(ops_in_t, args):
            if kind == '%d':
                d = _operand(a)
            elif kind == '%c':
                c = _operand(a)
            else:
                imm = int(a, 16)
        if cat == '3':
            return (0x3F << 18) | (op << 11) | (forced & 0x700 if forced else 0) | (imm or 0)
        if cat == '1':
            cat1 = op
        else:
            cat2 = op
    mem = _mem(d, c) if forced is None else forced
    return (cat1 << 18) | (cat2 << 11) | mem


def _fields(words, fields):
    out = []
    for name, lo, n in fields:
        v = (words >> lo) & ((1 << n) - 1)
        out.append(name if (n == 1 and v) else f'{name}={v}' if v else None)
    return ' '.join(x for x in out if x)


def _setup(line, fields):
    v = 0
    for tok in line.split():
        if tok.startswith('0x'):
            return int(tok, 16)
        name, _, val = tok.partition('=')
        for n, lo, w in fields:
            if n == name:
                v |= (int(val, 0) if val else 1) << lo
                break
        else:
            raise ValueError(f'unknown setup field {name!r}')
    return v


def assemble(src):
    """Assembly text -> list of 24-bit words."""
    words = []
    for raw in src.splitlines():
        line = raw.split('#')[0].strip()
        if not line:
            continue
        m = re.match(r'(st0|st1)\s*(=\s*)?(.*)$', line)
        if m:
            words.append(_setup(m.group(3), ST0_FIELDS if m.group(1) == 'st0' else ST1_FIELDS))
        else:
            words.append(encode_word(line))
    return words


def words(src):
    """A whole program: ST0, ST1 and 256 instruction words, padded with nop."""
    w = assemble(src)
    if len(w) > N_WORDS:
        raise ValueError(f'{len(w) - 2} instructions: the TMS57002 runs at most 256 per sample')
    return w + [0] * (N_WORDS - len(w))


def reads(instructions):
    """The coefficient slots these instruction words (without ST0 and ST1) read in every sample: c(xx) and c*, up to the first branch,
    bioz or idle. A host write to any other slot does not land: it stays stuck in the port and spoils the next one. Not counted: what is
    only read behind a branch, or through a pointer CA that a calculation or a condition has set."""
    out, ca, repeat = set(), 0, 1
    for w in instructions:
        cat1, cat2 = w >> 18, (w >> 11) & 0x7F
        if cat1 == 0x3F:
            if cat2 == 0x08 or cat2 >= 0x48:                    # idle; b bgz blz bnz bioz bv
                break
            if cat2 == 0x10:                                    # rptk n: the next one n + 1 times
                repeat = (w & 0xFF) + 1
                continue
            ca = w & 0xFF if cat2 == 0x18 else None if cat2 == 0x40 else ca         # lcak; lcac
        else:
            one, two = ('%c' in OPS.get(k, '') for k in (('1', cat1), ('2', cat2)))
            if one or two:
                c_primary = w & 0x400
                direct = c_primary and w & 0x100
                step = bool(not direct and w & (0x80 if c_primary else 0x200))
                for _ in range(repeat):
                    slot = w & 0xFF if direct else ca
                    if slot is not None and (one or cat2 == 0x31):                  # (sacc, smhc: written; lpc reads)
                        out.add(slot)
                    if step and ca is not None:
                        ca = (ca + 1) & 0xFF
            if cat2 == 0x08:                                    # lcaa
                ca = None
        repeat = 1
    return out - {0xFF}


def to_bytes(words):
    return b''.join(w.to_bytes(3, 'big') for w in words)


def _operand_text(kind, mem, primary):
    if primary:
        return f'{kind}({mem & 0xFF:02x})' if mem & 0x100 else f'{kind}*+' if mem & 0x80 else f'{kind}*'
    return f'{kind}*+' if mem & 0x200 else f'{kind}*'


def disassemble_word(w):
    """Lossless text for one instruction word: canonical spelling, plus `{mem=...}` where it would not re-encode."""
    fa = w >> 18
    mem = w & 0x7FF
    if fa == 0x3F:
        t = OPS.get(('3', (w >> 11) & 0x7F))
        if t is None:
            raise ValueError(f'unknown category-3 op in {w:06x}')
        text = t.replace('%i', f'{w & 0xFF:02x}')
    else:
        cprim = bool(mem & 0x400)
        parts = []
        for cat, op in (('1', fa), ('2', (w >> 11) & 0x7F)):
            if op:
                t = OPS.get((cat, op))
                if t is None:
                    raise ValueError(f'unknown category-{cat} op in {w:06x}')
                parts.append(t.replace('%d', _operand_text('d', mem, not cprim))
                             .replace('%c', _operand_text('c', mem, cprim)))
        text = ' ; '.join(parts) or 'nop'
    if encode_word(text) != w:
        text += f' {{mem=0x{mem:03x}}}'
    return text


def disassemble(words):
    return '\n'.join(disassemble_word(w) for w in words)


def disassemble_program(img, at, n_words):
    """Source text for a program in img (3 bytes a word): st0, st1 then n_words-2 instruction words."""
    ws = [int.from_bytes(img[at + 3 * i:at + 3 * i + 3], 'big') for i in range(n_words)]
    return '\n'.join([f'st0 {_fields(ws[0], ST0_FIELDS)}', f'st1 {_fields(ws[1], ST1_FIELDS)}',
                      disassemble(ws[2:])])
