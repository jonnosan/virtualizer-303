"""The published files by themselves: make_site.py's folder on a web server, visited in headless Chrome.

    uv run --no-project --with playwright python tests/test_site.py

The page must start, the demo unit must sound, every view must open, without a complaint in the console, a missing file or a request
to another host. The addresses of the files must be right to the letter, upper and lower case too, as on the real server. Uses
no MIDI device. Exit status 0 = passed.
"""
from __future__ import annotations

import pathlib
import re
import sys
import tempfile

from playwright.sync_api import sync_playwright

from app_page import ROOT, open_app, serve, start_demo, tab, until

sys.path.insert(0, str(ROOT))
import make_site  # noqa: E402

VIEWS = ['play', 'drums', 'sequencer', 'modulation', 'setups', 'lab', 'midi', 'install', 'help']
REPO = 'https://github.com/jonnosan/virtualizer-303'


def visit(site: pathlib.Path) -> str:
    files = {p.relative_to(site).as_posix() for p in site.rglob('*') if p.is_file()}
    home, stop = serve(site, '')
    asked, bad, links = set(), [], set()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'])
        page, problems = open_app(browser, home)
        page.context.on('request', lambda r: asked.add(r.url))
        page.context.on('response', lambda r: bad.append((r.status, r.url)) if r.status >= 400 else None)
        page.context.on('requestfailed', lambda r: bad.append((r.failure, r.url)))
        page.reload()
        start_demo(page)
        page.evaluate("() => { window.peak = 0; virtualizer.demo.addEventListener('level', (e) => { window.peak = Math.max(window.peak, e.detail.left); }); }")
        page.keyboard.down('a')
        until(page, 'window.peak > 0.01', 20)
        page.keyboard.up('a')
        for name in VIEWS:
            tab(page, name)
            page.wait_for_timeout(300)
            links |= set(page.eval_on_selector_all('a[href]', '(all) => all.map((a) => a.href)'))
        browser.close()
    stop()
    assert not problems, f'the console says: {problems}'
    assert not bad, f'failed: {bad}'
    away = [u for u in asked if not u.startswith((home, f'blob:{home}'))]
    assert not away, f'requests to elsewhere: {away}'
    paths = {re.sub(r'[?#].*', '', u[len(home):]) or 'index.html' for u in asked if u.startswith(home)}
    assert paths <= files, f'other spelling than the file: {paths - files}'
    missing = []
    for link in links:
        if link.startswith((f'{REPO}/blob/main/', f'{REPO}/tree/main/')):
            if not (ROOT.parent / link[len(REPO) + len('/blob/main/'):].split('#')[0]).exists():
                missing.append(link)
        elif link.startswith(home):
            if (link[len(home):].split('#')[0] or 'index.html') not in files:
                missing.append(link)
    assert not missing, f'dead links: {missing}'
    assert any(link.startswith(REPO) for link in links), 'no link to the repository'
    return f'{len(files)} files, {len(paths)} asked for, {len(links)} links'


def main() -> int:
    with tempfile.TemporaryDirectory() as folder:
        site = pathlib.Path(folder) / 'site'
        make_site.make(site)
        try:
            print('ok   the published files:', visit(site))
        except Exception as e:
            print(f'FAIL the published files: {type(e).__name__}: {e}')
            return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
