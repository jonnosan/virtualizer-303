"""The built page (dist/) in a real Chrome, headless: what only a browser can show. The demo unit in its worker, with its sound, under the page's content
policy; the page in a sub-folder, as it is under /next/; no request to anywhere else.

    npm run test:browser            (npm run build, then this; needs uv and Chrome)

No MIDI device is touched: navigator.requestMIDIAccess is replaced before the page loads, and the sound goes to no device. Exit status 0: all passed.
OLD_PAGE=.../web runs the page as it was before version 6 beside it, to compare how fast their demo units are.
"""
from __future__ import annotations

import functools
import http.server
import os
import pathlib
import sys
import threading

from playwright.sync_api import sync_playwright

WEB = pathlib.Path(__file__).resolve().parents[1]
NO_MIDI = "Object.defineProperty(navigator, 'requestMIDIAccess', { value: () => Promise.reject(new Error('no test may ask for MIDI')) });"
SOUND = '''async (port) => {
  const { context, gain } = port.sound;
  const sides = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
  gain.connect(sides);
  const ears = [0, 1].map((side) => {
    const ear = new AnalyserNode(context, { fftSize: 32768, smoothingTimeConstant: 0 });
    sides.connect(ear, side);
    return ear;
  });
  const stats = [];
  port.addEventListener('stats', (e) => stats.push(e.detail));
  port.send([0x90, 45, 90]);                                            // A2, 110 Hz
  await new Promise((r) => { setTimeout(r, 5000); });
  const heard = ears.map((ear) => {
    const y = new Float32Array(16384);
    ear.getFloatTimeDomainData(y);
    let best = 0, period = 0;
    for (let lag = Math.floor(context.sampleRate / 400); lag < context.sampleRate / 40; lag++) {
      let sum = 0;
      for (let i = 0; i < 8192; i++) sum += y[i] * y[i + lag];
      if (sum > best * 1.001) { best = sum; period = lag; }
    }
    return { hz: context.sampleRate / period, peak: Math.max(...y.map(Math.abs)) };
  });
  port.send([0x80, 45, 0]);
  return { heard, stats };
}'''


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def log_message(self, *args):
        pass


def serve(folder: pathlib.Path) -> str:
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(folder)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f'http://127.0.0.1:{server.server_port}'


def until(page, what: str) -> None:
    """(Playwright's own waiting needs eval, which the page's policy forbids.)"""
    for _ in range(200):
        if page.evaluate(f'!!({what})'):
            return
        page.wait_for_timeout(50)
    raise AssertionError(f'not after 10 s: {what}')


def load(stats: list) -> float:
    return sum(s['load'] for s in stats[1:]) / max(1, len(stats) - 1)


def main() -> int:
    problems: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'])

        def tab(url: str):
            page = browser.new_context().new_page()
            page.add_init_script(NO_MIDI)
            page.on('console', lambda m: problems.append(m.text) if m.type in ('error', 'warning') else None)
            page.on('pageerror', lambda e: problems.append(str(e)))
            page.on('requestfailed', lambda r: problems.append(f'failed: {r.url}'))
            page.on('response', lambda r: problems.append(f'{r.status} {r.url}') if r.status >= 400 else None)
            page.on('request', lambda r: problems.append(f'elsewhere: {r.url}') if not r.url.startswith((url.rsplit('/web/', 1)[0], 'data:', 'blob:')) else None)
            page.goto(url)
            return page

        base = serve(WEB.parent)                                     # so the page is served from a sub-folder
        page = tab(f'{base}/web/dist/index.html')
        page.click('#demo')
        until(page, "virtualizer.model.state === 'on'")
        m = page.evaluate('({ v: virtualizer.model.unit.firmware, program: virtualizer.model.program, phase: virtualizer.model.session?.status.phase ?? virtualizer.model.link.session.status.phase })')
        assert m == {'v': {'version': '3.03', 'build': 5, 'flags': 15}, 'program': 0, 'phase': 'ready'}, m

        r = page.evaluate(f'({SOUND})(virtualizer.model.demo)')
        (left, right), stats = r['heard'], r['stats']
        assert abs(left['hz'] - 110) < 1.5 and left['peak'] > 0.01, f'left: {left}'
        assert abs(right['hz'] - 55) < 1 and right['peak'] > 0.01, f'right, the second oscillator: {right}'
        s = stats[-1]
        assert s['sound'] and s['compiled'] and abs(s['speed'] - 1) < 0.1 and s['gaps'] <= 1, s
        new = load(stats)
        print(f"ok   sound: {left['hz']:.1f} Hz left, {right['hz']:.1f} Hz right, compiled, {100 * new:.0f} % of a core, {s['gaps']} gaps")

        slow = page.evaluate('''async () => {
          const { model } = virtualizer, out = [];
          for (let i = 0; i < 20; i++) {
            const t = performance.now();
            await model.unit.ping();
            out.push(performance.now() - t);
          }
          return Math.max(...out);
        }''')
        assert slow < 150, f'a ping took {slow:.0f} ms'
        page.evaluate("virtualizer.model.set('cutoff', 99); virtualizer.model.pressKey('EQ LO')")
        until(page, "virtualizer.model.sound.values.cutoff === 99 && virtualizer.model.display.text === 'CU'")
        print(f'ok   a control and a key; the slowest of 20 pings took {slow:.0f} ms')

        page.evaluate("virtualizer.slots.show(true)")
        until(page, 'virtualizer.slots.list?.length === 8')
        page.evaluate("virtualizer.slots.save(4)")
        until(page, 'virtualizer.slots.list[4]?.ok')
        until(page, "localStorage.getItem('virtualizer-303.demo.eeprom')?.length > 1000")
        # another tab: a demo unit of its own, which has nothing of the first and leaves nothing
        kept = page.evaluate("localStorage.getItem('virtualizer-303.demo.eeprom')")
        two = page.context.new_page()
        two.add_init_script(NO_MIDI)
        two.goto(f'{base}/web/dist/index.html')
        two.click('#demo')
        until(two, "virtualizer.model.state === 'on'")
        two.evaluate('virtualizer.slots.show(true)')
        until(two, 'virtualizer.slots.list?.length === 8')
        assert not two.evaluate('virtualizer.slots.list.some((x) => x.ok)'), 'the second tab has the first one\'s setups'
        # and it says so
        assert 'keeps nothing after you leave it' in two.inner_text('#demo-forgets') and not page.locator('#demo-forgets').count()
        two.evaluate('virtualizer.slots.save(1)')
        until(two, 'virtualizer.slots.list[1].ok')
        two.wait_for_timeout(500)
        assert two.evaluate("localStorage.getItem('virtualizer-303.demo.eeprom')") == kept, 'the second tab wrote over the first one\'s'
        two.close()
        page.click('#disconnect')
        until(page, "virtualizer.model.state === 'none'")
        page.reload()
        page.click('#tab-start')
        page.click('#demo')
        until(page, "virtualizer.model.state === 'on'")
        page.evaluate("virtualizer.slots.show(true)")
        until(page, 'virtualizer.slots.list?.[4]?.ok')
        print('ok   a setup is kept over a visit; a second tab has a demo unit of its own')

        for path in ('assets/firmware-3.03-plain.bin', 'assets/programs/index.json', 'assets/programs/saw-synth.json', 'assets/icon.svg', 'docs/dsp-program-format.md', 'LICENSE', 'THIRD_PARTY.md', 'THIRD-PARTY.txt'):
            assert page.request.get(f'{base}/web/dist/{path}').status == 200, path
        print('ok   the files at their addresses')
        page.close()

        if os.environ.get('OLD_PAGE'):
            folder = pathlib.Path(os.environ['OLD_PAGE']).resolve()
            old = tab(f'{serve(folder.parent)}/{folder.name}/index.html')
            old.get_by_role('button', name='Start the demo unit').click()
            until(old, "virtualizer.state === 'on'")
            was = load(old.evaluate(f'({SOUND})(virtualizer.demo)')['stats'])
            print(f'ok   the old page: {100 * was:.0f} % of a core, the new one: {100 * new:.0f} %')
            assert new < was * 1.3 + 0.02, 'the demo unit has become slower'
        browser.close()
    for text in problems:
        print('FAIL', text)
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
