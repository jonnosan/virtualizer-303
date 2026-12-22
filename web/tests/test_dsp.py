"""Tests of js/dsp/ (assembler, checks, packages, upload) in headless Chrome, and of the example programs in a DSP simulator.

    uv run --no-project --with playwright python tests/test_dsp.py [--fw DIR] [--sim SIM.PY] [--asm DIR ...] [WORDS]

WORDS: only the tests whose name has them. DIR: the firmware's source repository (default: the folder above this app); its
simulator (tests/tms57002sim.py) plays the example programs. SIM.PY: another one with the same class Sim(words, coefs).
--asm: also assemble every .asm file of a folder and compare with the firmware's Python assembler. What is missing is
skipped, with a line that says so. Uses no MIDI device and no real unit. Exit status 0 = all passed.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import importlib.util
import json
import math
import pathlib
import sys
import threading
import time

from playwright.sync_api import sync_playwright

sys.dont_write_bytecode = True
ROOT = pathlib.Path(__file__).resolve().parents[1]
RATE = 46875
FULL = 0x7FFFFFFF
PEAK = 2 ** 23


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def log_message(self, *args):
        pass


def module(path: pathlib.Path):
    sys.path.insert(0, str(path.parent))
    spec = importlib.util.spec_from_file_location(path.stem, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


# ---- the example programs in the simulator --------------------------------------------------------------------------------
def rms(x):
    return math.sqrt(sum(v * v for v in x) / len(x))


def power(x, f):
    """The level of frequency f in x (one DFT bin, Hann window)."""
    n = len(x)
    re = im = 0.0
    for i, v in enumerate(x):
        w = v * (0.5 - 0.5 * math.cos(2 * math.pi * i / n))
        re += w * math.cos(2 * math.pi * f * i / RATE)
        im += w * math.sin(2 * math.pi * f * i / RATE)
    return math.hypot(re, im) * 4 / n


def step(note):
    return round(440 * 2 ** ((note - 69) / 12) / RATE * 2 ** 32)


class Player:
    def __init__(self, sim_mod, program, word):
        self.p, self.word = program, word
        words = program['words'] + [0] * (258 - len(program['words']))
        self.s = sim_mod.Sim(words, {k: v for k, v in program['start']})

    def set(self, control, value):
        c = next(c for c in self.p['controls'] if c['id'] == control)
        self.s.poke(c['slot'], self.word(c, value))

    def on(self, note, velocity=100, legato=False):
        """What the firmware writes at a note."""
        for slot, w in [(0x10, step(note))] + ([] if legato else [(0x1D, step(note)), (0x1B, FULL), (0x1C, FULL)]) + \
                [(0x11, velocity << 24 | 0xFFFFFF)]:
            self.s.poke(slot, w)

    def off(self):
        self.s.poke(0x11, 0)

    def run(self, n, left=0, right=0):
        out = self.s.run(n, left, right)
        return [a for a, _ in out], [b for _, b in out]

    def feed(self, n, f, level=0.25):
        """A sine into both inputs."""
        out = [self.s.run(1, *[round(level * PEAK * math.sin(2 * math.pi * f * i / RATE))] * 2)[0] for i in range(n)]
        return [a for a, _ in out], [b for _, b in out]


def sim_saw(new):
    p = new('saw-synth.json')
    left, right = p.run(500)
    assert not any(left + right), 'sound without a note'
    p.on(45)                                                    # 110 Hz
    left, right = p.run(8000)
    assert left == right and max(map(abs, left)) < 0.9 * PEAK, 'level'
    x = left[3000:]
    f = 110.0
    assert power(x, f) > 20 * power(x, f * 1.5), 'pitch'
    assert rms(x) > 0.01 * PEAK, 'too quiet'

    def tone(**settings):
        q = new('saw-synth.json')
        q.set('env', 0)
        q.set('resonance', 0)
        for k, v in settings.items():
            q.set(k, v)
        q.on(45)
        y = q.run(8000)[0][3000:]
        return power(y, 110 * 20) / power(y, 110)

    assert tone(cutoff=4000) > 10 * tone(cutoff=300), 'the cutoff does nothing'
    q = new('saw-synth.json')                                   # the envelope closes the filter and the note fades
    q.set('adecay', 100)
    q.on(45)
    y = q.run(20000)[0]
    assert rms(y[1000:3000]) > 5 * rms(y[17000:19000]), 'decay'
    q = new('saw-synth.json')
    q.on(45)
    q.run(3000)
    q.off()
    y = q.run(3000)[0]
    assert rms(y[-500:]) < 1e-4 * PEAK, 'the note does not end'
    q = new('saw-synth.json')                                   # slide: overlapping notes glide
    q.set('glide', 100)
    q.on(45)
    q.run(1000)
    q.on(57, legato=True)
    q.run(1000)
    mid = q.s.c[0x1D]
    assert step(45) * 1.05 < mid < step(57) * 0.95, 'slide'
    q = new('saw-synth.json')                                   # the worst settings stay inside, without a runaway
    for k, v in dict(cutoff=8000, resonance=6, env=1, drive=1, level=1, adecay=4000).items():
        q.set(k, v)
    q.on(33, 127)
    y = q.run(12000)[0]
    assert rms(y[2000:]) > 0.02 * PEAK, 'no sound at full settings'
    q.set('resonance', 0)
    y = q.run(6000)[0][3000:]
    assert abs(sum(y) / len(y)) < 0.2 * PEAK, 'offset'


def sim_tremolo(new):
    p = new('stereo-tremolo.json')
    p.set('depth', 0)
    left, right = p.feed(6000, 440)
    peak = max(map(abs, left[2000:])) / PEAK
    assert 0.23 < peak < 0.26 and left == right, f'at depth 0 and drive 1 the sound passes unchanged, got {peak:.3f}'
    p = new('stereo-tremolo.json')
    p.set('tone', 200)
    p.set('depth', 0)
    low = max(map(abs, p.feed(6000, 4000)[0][3000:])) / PEAK
    assert low < 0.02, f'tone: {low}'
    p = new('stereo-tremolo.json')
    p.set('depth', 0)
    p.set('drive', 16)
    y = p.feed(4000, 440)[0][2000:]
    assert max(map(abs, y)) <= PEAK and rms(y) > 0.85 * PEAK, 'drive clips'
    p = new('stereo-tremolo.json')                              # one tremolo cycle: opposite sides
    p.set('speed', 5)
    p.set('depth', 1)
    left, right = p.feed(RATE // 5, 1000)
    n = len(left) // 20
    a = [rms(left[i * n:(i + 1) * n]) for i in range(20)]
    b = [rms(right[i * n:(i + 1) * n]) for i in range(20)]
    assert a.index(min(a)) in (9, 10) and min(a) < 0.1 * max(a), f'left: {a}'
    assert b.index(max(b)) in (9, 10) and min(b) < 0.1 * max(b), f'right: {b}'


def sim_template(new):
    p = new('template.json')
    p.on(57)
    left, right = p.run(6000)
    assert left == right and power(left, 220) > 20 * power(left, 330), 'pitch'
    peak = max(map(abs, left)) / PEAK
    assert abs(peak - 0.3 * 101 / 128) < 0.01, f'level {peak}'
    p.off()
    assert not any(p.run(10)[0][3:]), 'gate'
    p.set('input', 1)
    left, right = p.run(10, PEAK // 4, -PEAK // 8)
    assert abs(left[-1] - PEAK // 4) < 4 and abs(right[-1] + PEAK // 8) < 4, 'inputs'


SIM_TESTS = {'saw synth': sim_saw, 'stereo tremolo': sim_tremolo, 'template': sim_template}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--fw', type=pathlib.Path, default=ROOT.parent)
    ap.add_argument('--sim', type=pathlib.Path)
    ap.add_argument('--asm', type=pathlib.Path, action='append', default=[])
    ap.add_argument('words', nargs='*')
    a = ap.parse_args()
    only = ' '.join(a.words)
    failed = ran = 0

    def report(name, error, ms):
        nonlocal failed, ran
        ran += 1
        failed += bool(error)
        print(f'{"FAIL" if error else "ok  "} {name} ({ms / 1000:.1f} s){": " + error if error else ""}', flush=True)

    golden = json.loads((ROOT / 'tests/data/dsp.json').read_text(encoding='utf-8'))
    programs = ROOT / 'assets/programs'
    golden['packages'] = {n: (programs / n).read_text(encoding='utf-8') for n in json.loads((programs / 'index.json').read_text())}
    if a.asm:
        asm = module(a.fw.resolve() / 'src/dsp/tms57002asm.py')
        for path in sorted(p for d in a.asm for p in d.glob('*.asm')):
            src = path.read_text(encoding='utf-8')
            if src.lstrip('# \n').startswith(';') or '.module' in src:
                continue                                        # an 8051 source
            words = asm.assemble(src)
            golden['programs'].append({'name': path.name, 'words': [f'{w:06x}' for w in words], 'source': src,
                                       'text': [t.rstrip() for t in asm.disassemble_program(asm.to_bytes(words), 0, len(words)).split('\n')]})

    # the folder above, so that the app is served from a sub-path
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(ROOT.parent)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required'])
        page = browser.new_page()
        problems = []
        page.on('console', lambda m: problems.append(m.text) if m.type in ('error', 'warning') else None)
        page.on('pageerror', lambda e: problems.append(str(e)))
        page.goto(f'http://127.0.0.1:{server.server_port}/{ROOT.name}/tests/dsp.html')
        page.wait_for_function('window.dspTests')
        for r in page.evaluate('([g, w]) => dspTests.run(g, w)', [golden, only]):
            report(r['name'] + (f': {r["note"]}' if r.get('note') else ''), r.get('error'), r['ms'])
        for text in problems:
            report('browser console', text, 0)

        sim = a.sim or a.fw.resolve() / 'tests/tms57002sim.py'
        if sim.exists():
            sim_mod = module(sim.resolve())
            compiled = page.evaluate('(g) => dspTests.compiled(g)', golden)

            def word(control, value):
                return page.evaluate('([k, v, s]) => dspTests.toWord(k, v, s)', [control['curve'], value, control['scale']])

            for name, fn in SIM_TESTS.items():
                if only and only not in f'simulator: {name}':
                    continue
                t, error = time.perf_counter(), None
                try:
                    fn(lambda n: Player(sim_mod, compiled[n], word))
                except (AssertionError, RuntimeError, NotImplementedError) as e:
                    error = f'{type(e).__name__}: {e}'
                report(f'simulator: {name}', error, 1000 * (time.perf_counter() - t))
        else:
            print(f'skipped: the simulator tests ({sim} is not there; see --fw and --sim)')
        browser.close()
    server.shutdown()
    print(f'{ran} tests, {failed} failed')
    return 1 if failed or not ran else 0


if __name__ == '__main__':
    sys.exit(main())
