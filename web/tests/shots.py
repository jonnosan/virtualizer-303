"""Pictures of every view on the demo unit, at 1280 and 1600 pixels, into shots/.

    uv run --no-project --with playwright python tests/shots.py [WIDTH ...]

Uses no MIDI device: the page's Web MIDI is replaced before it loads.
"""
from __future__ import annotations

import sys

from playwright.sync_api import sync_playwright

from app_page import ROOT, open_app, serve, start_demo, tab, until

SHOTS = ROOT / 'shots'
HEIGHTS = {1280: 860, 1600: 1000}


def main() -> None:
    SHOTS.mkdir(exist_ok=True)
    url, stop = serve()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'])
        for width in [int(a) for a in sys.argv[1:]] or [1280, 1600]:
            page, problems = open_app(browser, url, width, HEIGHTS.get(width, 900))

            def shot(name: str, full: bool = True) -> None:
                page.wait_for_timeout(250)
                page.screenshot(path=str(SHOTS / f'{name}-{width}.png'), full_page=full)

            page.on('pageerror', lambda e: print('error:', e.stack))
            shot('0-connect')
            start_demo(page)
            page.wait_for_timeout(1800)                     # past the version on the display
            shot('1-play')
            tab(page, 'drums')
            shot('2-drums-none')
            for program, kit in ((1, '606'), (2, '808'), (4, 'max606')):
                page.evaluate('n => virtualizer.setProgram(n)', program)
                page.wait_for_selector(f'.pads[class~="{kit}"]')
                page.wait_for_timeout(700)
                shot(f'2-drums-{kit}')
            page.evaluate('virtualizer.setProgram(1)')
            until(page, 'virtualizer.program === 1')
            page.evaluate("virtualizer.set('drumBox', 127)")
            page.wait_for_selector('.pads[class~="808s"]')
            page.wait_for_timeout(700)
            shot('2-drums-808-small')
            tab(page, 'play')
            page.wait_for_timeout(700)
            shot('1-play-program-1')
            tab(page, 'sequencer')
            page.evaluate("virtualizer.set('drumRandom', 17)")
            page.click('.go')
            page.wait_for_timeout(1200)
            shot('3-sequencer')
            page.click('.go')
            tab(page, 'modulation')
            page.evaluate("""() => { for (const [k, v] of Object.entries({ lfo1Depth: 30, lfo1Speed: 108, lfo2Shape: 110, lfo2Target: 65, lfo2Depth: 40 }))
                virtualizer.set(k, v); }""")
            page.wait_for_timeout(700)
            shot('4-modulation')
            tab(page, 'setups')
            page.wait_for_selector('.slot-empty')
            page.click('[data-slot="0"] >> text=Save here')
            page.wait_for_selector('[data-slot="0"].used')
            page.fill('[data-slot="0"] input.slot-name', 'Rolling 125')
            page.press('[data-slot="0"] input.slot-name', 'Enter')
            page.wait_for_timeout(3300)
            shot('5-setups')
            tab(page, 'lab')
            until(page, "!['', 'Untitled'].includes(document.querySelector('.lab-name').value)")
            page.select_option('[aria-label="Example programs"]', 'saw-synth.json')
            until(page, "document.querySelector('.lab-name').value === 'Saw synth'")
            shot('6-lab')
            page.click('text=Upload and run')
            page.click('dialog >> text=Upload and run')
            page.wait_for_timeout(6000)
            shot('6-lab-uploading', full=False)
            page.wait_for_selector('.lab-running .piano', timeout=120000)
            page.wait_for_timeout(3300)
            shot('6-lab-running')
            page.click('text=Back to the 303 >> nth=0')
            until(page, '!virtualizer.lab', 20)
            page.click('text=Store in the unit')
            shot('6-lab-store', full=False)
            page.click('dialog >> text=Store and start')
            until(page, 'virtualizer.program === 5', 60)
            page.wait_for_timeout(3300)
            shot('6-lab-stored')
            tab(page, 'help')
            shot('7-help')
            for text in problems:
                print('console:', text)
            page.context.close()
        browser.close()
    stop()


if __name__ == '__main__':
    main()
