"""The whole-page tests on a REAL unit with firmware 3.03, through Chrome's Web MIDI.

    uv run --no-project --with playwright python tests/real_unit.py PORT BACKUP.bin [WORDS]

PORT: the MIDI interface's name as the browser shows it. It plays notes, changes every sound control and saves, loads and erases
setups; the last ones need a build with program 5 and store one. The unit's whole EEPROM is written to BACKUP.bin first (an existing file is never replaced) and put back at the end, also
after a failure. WORDS: only the tests whose name has them."""
from __future__ import annotations

import pathlib
import sys
import time

from playwright.sync_api import sync_playwright

import test_app as T
from app_page import serve, until

NAMES = ('play', 'rest_of_play', 'keyboard', 'panel', 'programs', 'drums', 'sequencer', 'modulation', 'lfo_on_a_drum', 'channels', 'blocked_channels',
         'notes_end', 'setups', 'lab', 'kit_choice', 'clap_in_the_sequencer', 'store_what_the_knobs_say', 'duo_and_picks', 'midi_log')
PORT, BACKUP = sys.argv[1], pathlib.Path(sys.argv[2])
WORDS = ' '.join(sys.argv[3:])


def connect(page):
    page.wait_for_selector('.ports select, button:text-is("Choose MIDI ports"):not([disabled])')
    page.wait_for_timeout(300)                              # with leave given already the page lists the ports by itself
    if not page.locator('.ports select').count():
        page.click('text=Choose MIDI ports')
    page.wait_for_selector('.ports select')
    page.locator('.ports select').nth(0).select_option(label=PORT)
    assert page.locator('.ports select').nth(1).evaluate('(e) => e.selectedOptions[0].textContent') == PORT
    page.click('.ports >> text=Connect')
    until(page, "virtualizer.state === 'on'", 20)


def fresh(page):
    """Connected, with the unit as after power-on: program 0, the default sound, no setups."""
    connect(page)
    page.evaluate('''async () => { const u = virtualizer.unit; const send = (...b) => u.port.send(b);
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await u.poke(2, 0x3E8, [1]); await u.poke(2, 0x3F9, [10]); await wait(100);      // the channels, first of all
      send(0xB0, 104, 0); send(0xB0, 123, 0); send(0xC0, 0); await wait(400);
      for (let n = 0; n < 8; n++) if ((await u.peek(2, n * 48, 1))[0] === 0xD5) await u.setups.erase(n);
      await u.poke(2, 0x180, [0]); await wait(200);                                      // no program 5 (all of it is put back at the end)
      await u.romload(); await wait(200);
      for (const [k, v] of [[88, 0], [87, 0], [86, 0], [89, 127], [90, 52], [94, 64], [92, u.features.calm ? 26 : 0], [95, 0], [102, 0], [103, 0], [105, 46],
        [108, 0], [112, 0], [106, 0], [110, 0], [107, 64], [111, 64], [109, 0], [113, 0], [114, 0], [115, 0], [116, 0], [119, 0]]) { send(0xB0, k, v); await wait(8); }
      await wait(2600); await u.poke(0, 0x3F, [0]); await wait(100); }''')              # the display as before the first key


def main():
    url, stop = serve()
    failed = []
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required'])

        def visit():
            c = browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
            c.grant_permissions(['midi', 'midi-sysex'], origin='/'.join(url.split('/')[:3]))
            page, problems = c.new_page(), []
            page.on('console', lambda m: problems.append(m.text) if m.type in ('error', 'warning') else None)
            page.on('pageerror', lambda e: problems.append(str(e)))
            page.goto(url)
            page.wait_for_selector('.welcome')
            return page, problems

        page, _ = visit()
        connect(page)
        image = bytes(page.evaluate('virtualizer.unit.peek(2, 0, 1024).then((b) => [...b])'))
        if BACKUP.exists():
            print('backup exists already, kept; the unit', 'still matches it' if BACKUP.read_bytes() == image else 'DIFFERS from it')
        else:
            BACKUP.write_bytes(image)
        image = BACKUP.read_bytes()
        assert len(image) == 1024
        print('setups in the unit before:', [n for n in range(8) if image[48 * n] == 0xD5])
        page.context.close()
        T.start_demo = fresh
        try:
            for name in NAMES:
                if WORDS not in name:
                    continue
                start = time.time()
                page, problems = visit()
                try:
                    note = getattr(T, 'test_' + name)(page) or ''
                    print(f'ok   {name} ({time.time() - start:.1f} s) {note}' + (f' console: {problems}' if problems else ''), flush=True)
                except Exception as e:
                    failed.append(name)
                    print(f'FAIL {name}: {type(e).__name__}: {str(e)[:500]}\n     console: {problems}', flush=True)
                    page.screenshot(path=str(BACKUP.with_name(f'fail-{name}.png')))
                page.context.close()
        finally:
            page, _ = visit()
            connect(page)
            left = page.evaluate('''async (want) => { const u = virtualizer.unit;
              const now = [...await u.peek(2, 0, 1024)];
              for (let a = 0; a < 1024; a += 4) if (want.slice(a, a + 4).some((b, i) => b !== now[a + i])) await u.poke(2, a, want.slice(a, a + 4));
              const then = [...await u.peek(2, 0, 1024)]; return then.filter((b, i) => b !== want[i]).length; }''', list(image))
            print('EEPROM put back' if left == 0 else f'EEPROM: {left} BYTES DIFFER from {BACKUP}')
            page.context.close()
        browser.close()
    stop()
    print('all passed' if not failed else f'failed: {failed}')
    return bool(failed)


if __name__ == '__main__':
    sys.exit(main())
