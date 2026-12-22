"""What the tests of the whole page share: a web server on a sub-path, and the page with Web MIDI taken away or replaced, so that no
test can reach a real MIDI device."""
from __future__ import annotations

import functools
import http.server
import pathlib
import threading

ROOT = pathlib.Path(__file__).resolve().parents[1]

# Runs before the page's own code. window.fakeMidi is what the tests set up; without it access is refused.
NO_REAL_MIDI = '''
Object.defineProperty(Navigator.prototype, 'requestMIDIAccess', { configurable: true, writable: true, value: async () => {
  if (window.fakeMidi) return window.fakeMidi;
  throw new DOMException('Permission denied by the test.', 'NotAllowedError');
} });
Object.defineProperty(navigator, 'permissions', { value: { query: async () => ({ state: 'prompt' }) } });
'''


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript'}

    def log_message(self, *args):
        pass

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


def serve(folder=ROOT.parent, path=f'{ROOT.name}/'):
    """Serve the folder above the app, so that the app is on a sub-path; or another folder and path. Returns the page's address and a
    function that stops the server."""
    http.server.ThreadingHTTPServer.request_queue_size = 64     # the page asks for all its modules at once
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(folder)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f'http://127.0.0.1:{server.server_port}/{path}', server.shutdown


def open_app(browser, url, width=1280, height=900, midi=''):
    """A fresh visit (nothing stored). midi: script that sets window.fakeMidi. Returns the page and the list its complaints go to."""
    page = browser.new_context(viewport={'width': width, 'height': height}, accept_downloads=True).new_page()
    page.add_init_script(NO_REAL_MIDI + midi)
    problems = []
    page.on('console', lambda m: problems.append(m.text) if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: problems.append(str(e)))
    page.goto(url)
    page.wait_for_selector('.welcome')
    return page, problems


def start_demo(page):
    page.click('text=Start the demo unit')
    until(page, "virtualizer.state === 'on'", 20)


def tab(page, name):
    page.click(f'#tab-{name}')
    page.wait_for_selector(f'#views > .view.{name}')


def until(page, expression, seconds=10):
    """Wait until an expression is true. (Playwright's own wait_for_function needs eval, which the page's policy forbids.)"""
    for _ in range(int(seconds * 20)):
        if page.evaluate(expression):
            return
        page.wait_for_timeout(50)
    raise AssertionError(f'after {seconds} s still not: {expression}')
