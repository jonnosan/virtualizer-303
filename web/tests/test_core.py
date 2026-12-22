"""The tests of wire.js, webmidi.js, params.js, setup.js and unit.js (core/core-tests.js), in headless Chrome.

    uv run --no-project --with playwright python tests/test_core.py [WORDS]

WORDS: only the tests whose name has them. Uses no MIDI device. Exit status 0 = all passed.
"""
from __future__ import annotations

import functools
import http.server
import pathlib
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
RUN = '''async (name) => {
  const t = performance.now();
  try { return [true, (await coreTests[name]()) ?? '', performance.now() - t]; }
  catch (e) { return [false, String(e.stack || e), performance.now() - t]; }
}'''


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def log_message(self, *args):
        pass


def main() -> int:
    only = ' '.join(sys.argv[1:])
    # the folder above, so that the app is served from a sub-path
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(ROOT.parent)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    failed = ran = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True)
        page = browser.new_page()
        problems = []
        page.on('console', lambda m: problems.append(m.text) if m.type in ('error', 'warning') else None)
        page.on('pageerror', lambda e: problems.append(str(e)))
        page.goto(f'http://127.0.0.1:{server.server_port}/{ROOT.name}/tests/core/index.html')
        try:
            page.wait_for_function('window.coreTests', timeout=10000)
            names = page.evaluate('Object.keys(coreTests)')
        except Exception as e:  # the module did not load: the console says why
            names, failed = [], 1
            print('FAIL the tests did not load:', e)
        for name in (n for n in names if only in n):
            ran += 1
            ok, note, ms = page.evaluate(RUN, name)
            failed += not ok
            print(f'{"ok  " if ok else "FAIL"} {name} ({ms / 1000:.1f} s) {note}', flush=True)
        for text in problems:
            print('FAIL console:', text)
        browser.close()
    server.shutdown()
    print(f'{ran} tests, {failed} failed')
    return 1 if failed or problems or not ran else 0


if __name__ == '__main__':
    sys.exit(main())
