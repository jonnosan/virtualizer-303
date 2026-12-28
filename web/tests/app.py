"""The whole built page, used as a person would, in headless Chrome on the demo unit: the real firmware image, emulated. These are the tests of the page before
version 6 (its tests/test_app.py), on the views of this one, and some of its own.

    npm run test:browser            (npm run build, browser.py, then this; needs uv and Chrome)
    uv run --no-project --with playwright==1.66.1 python tests/app.py [WORDS]        only the tests whose name has them

No MIDI device is touched: the browser's way to MIDI is replaced before the page loads. What a test says about the unit it reads from the unit's memory, not from the
page. Exit status 0: all passed.
"""
from __future__ import annotations

import json
import pathlib
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

from browser import WEB, serve

TABS = ['start', 'play', 'drums', 'sequencer', 'modulation', 'setups', 'lab', 'firmware', 'log', 'help']
# M: the page's model. No test can reach a real MIDI device; what the browser gives instead is up to the test
BEFORE = """
Object.defineProperty(window, 'M', { get: () => window.virtualizer.model });
Object.defineProperty(Navigator.prototype, 'requestMIDIAccess', { configurable: true, value: async () => {
  if (window.fakeMidi) return window.fakeMidi;
  throw new DOMException('Permission denied by the test.', 'NotAllowedError');
} });
delete window.showSaveFilePicker;
"""


def until(page, expression, seconds=10):
    """Wait until an expression is true. (Playwright's own waiting needs eval, which the page's policy forbids.)"""
    for _ in range(int(seconds * 20)):
        if page.evaluate(f'!!({expression})'):
            return
        page.wait_for_timeout(50)
    raise AssertionError(f'after {seconds} s still not: {expression}')


def start_demo(page):
    tab(page, 'start')
    page.click('#demo')
    until(page, "M.state === 'on'", 20)
    tab(page, 'play')


def tab(page, name):
    page.click(f'#tab-{name}')
    page.wait_for_selector(f'#tab-{name}[aria-selected=true]')


def garble(page, how):
    """What the unit says reaches the page changed. how: JavaScript with `b`, the message, which it may change; window.garble turns it off."""
    page.evaluate("""(how) => { const ears = M.demo._ears, before = [...ears]; window.garble = true; ears.clear();
      const change = { bits: (b) => { if (b[7] === 0x41 && b[8] === 3) { b[13] ^= 1; b[15] ^= 1; } }, other: (b) => { if (b[7] === 0x40) b[8] = 2; } }[how];
      for (const hear of before) ears.add((b) => { if (window.garble) { b = b.slice(); change(b); } hear(b); }); }""", how)


def ram(page, addr, n=1):
    b = page.evaluate('([a, n]) => M.unit.peek(0, a, n).then((b) => [...b])', [addr, n])
    return b[0] if n == 1 else b


def knob(page, name, attr='param'):
    return page.locator(f'#view [data-{attr}="{name}"] [role=slider]')


def saw_synth(page):
    """The example the tests use, once the lab has opened with its first one."""
    until(page, "!['', 'Untitled'].includes(document.querySelector('#draft-name').value)")
    page.click('[data-program=\"saw-synth\"] [data-do=edit]')
    until(page, "document.querySelector('#draft-name').value === 'Saw synth'")


def text(page, selector):
    return page.locator(selector).first.inner_text().strip()


def drag(page, locator, dx, dy):
    locator.scroll_into_view_if_needed()
    box = locator.bounding_box()
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y + dy, steps=12)
    page.mouse.up()


def record(page):
    """Keep every message the page sends that is no system exclusive one, with its time."""
    page.evaluate('''() => { const { port } = M.unit; const send = port.send.bind(port); window.sent = [];
      port.send = (b) => { if (b[0] !== 0xF0) window.sent.push([performance.now(), ...b]); send(b); }; }''')


def sent(page):
    return page.evaluate('() => window.sent.splice(0)')


def until_last(page, cc, param):
    """Wait until the last value that went out for a drum control is the one its knob shows. (The Unit adds pans after requests of its own.)"""
    until(page, f'''(() => {{ const last = window.sent.filter((m) => m[1] === 0xB9 && m[2] === {cc}).at(-1);
      return last && last[3] === Number(document.querySelector('[data-param="{param}"] [role=slider]').getAttribute('aria-valuenow')); }})()''')


def program(page, n):
    page.evaluate('n => M.setProgram(n)', n)
    until(page, f'M.program === {n}')


def yes(page, button):
    page.click(f'dialog >> button:text-is("{button}")')


def save_file(page, click):
    with page.expect_download() as d:
        click()
    path = pathlib.Path(tempfile.mkdtemp()) / d.value.suggested_filename
    d.value.save_as(path)
    return path


# ---- the tests; each gets a page of its own with nothing stored ----------------------------------------------------------


def test_play(page):
    start_demo(page)
    record(page)
    # a drag moves the knob and the unit, at a bearable rate, and the last value arrives
    drag(page, knob(page, 'cutoff'), 0, -60)
    until(page, 'M.touched.size === 0')
    value = int(knob(page, 'cutoff').get_attribute('aria-valuenow'))
    assert value > 80 and ram(page, 0x24) == value, (value, ram(page, 0x24))
    ccs = [m for m in sent(page) if m[1] == 0xB0 and m[2] == 70]
    assert ccs and ccs[-1][3] == value
    # a flood of movements: at most about 60 a second
    page.evaluate('''async () => { const end = performance.now() + 1000; let v = 0;
      while (performance.now() < end) { M.set('resonance', v = (v + 1) % 128); await new Promise((r) => setTimeout(r)); }
      M.set('resonance', 77); }''')
    until(page, 'M.touched.size === 0')
    ccs = [m for m in sent(page) if m[2] == 71]
    assert 20 < len(ccs) <= 64 and ccs[-1][3] == 77 and ram(page, 0x25) == 77, len(ccs)
    # double-click, and the keys
    knob(page, 'cutoff').dblclick()
    until(page, "M.value('cutoff') === 50")
    until(page, "document.querySelector('[data-param=cutoff] .value').textContent === '322 Hz'")
    knob(page, 'cutoff').focus()
    page.keyboard.press('ArrowUp')
    page.keyboard.press('PageDown')
    until(page, "M.sound.values.cutoff === 41")
    # one step at a time the tempo gets on, although the unit keeps it more coarsely
    for want in range(47, 53):
        page.evaluate("M.set('tempo', M.value('tempo') + 1)")
        page.wait_for_timeout(500)
        assert page.evaluate("M.value('tempo')") == want
    page.click('[data-param=waveform] >> text=Square')
    until(page, 'M.sound.values.waveform === 1')
    page.select_option('[data-param=delaySync] select', label='1/8')
    until(page, 'M.touched.size === 0')
    assert ram(page, 0xC6) == 5
    assert 'Tied to the tempo' in text(page, '[data-param=delayTime]')
    return f'{len(ccs)} messages in a second of turning'


def test_rest_of_play(page):
    """The second oscillator, drive and the live input: from the page's knobs to the DSP's slots."""
    start_demo(page)
    slot = lambda k: int(page.evaluate('k => M.unit.peek(3, k * 4, 4).then((b) => b.reduce((a, x) => a * 256 + x, 0))', k))  # noqa: E731
    old = {k: slot(k) for k in (0x2B, 0x2C, 0x4B, 0x4C, 0x4D, 0x4E, 0x4F, 0x51)}
    for name, dy in (('drive', -40), ('outputLevel', 40), ('inputLevel', -40), ('osc2Interval', -30), ('osc2Detune', -30), ('osc2Level', -40), ('osc2Mix', -40)):
        if knob(page, name).count():
            drag(page, knob(page, name), 0, dy)
            page.wait_for_timeout(150)
    page.click('[data-param=osc2Wave] >> text=Saw')
    until(page, 'M.touched.size === 0')
    new = {k: slot(k) for k in old}
    same = [hex(k) for k in old if new[k] == old[k] and k != 0x4C]
    assert not same, f'no change in slots {same}'
    page.click('[data-param=fxMode] >> text=On')
    page.wait_for_timeout(400)
    assert slot(0x4C) == 0 and slot(0x11) == 0x7FFFFFFF
    page.click('[data-param=fxMode] >> text=Off')
    page.wait_for_timeout(400)
    assert slot(0x4C) == 0x7FFFFFFF and slot(0x11) == 0


def test_keyboard(page):
    start_demo(page)
    record(page)
    page.keyboard.down('a')
    page.keyboard.down('s')
    page.keyboard.up('a')
    page.keyboard.up('s')
    page.keyboard.press('x')
    page.keyboard.press('Shift+A')
    page.wait_for_timeout(100)
    notes = [m[1:] for m in sent(page) if m[1] in (0x90, 0x80)]
    assert notes == [[0x90, 36, 90], [0x90, 38, 90], [0x80, 36, 0], [0x80, 38, 0], [0x90, 48, 115], [0x80, 48, 0]], notes
    # the mouse: louder further down, and a slide when it moves on
    a, b = page.locator('.pk[data-note="33"]').bounding_box(), page.locator('.pk[data-note="35"]').bounding_box()
    page.mouse.move(a['x'] + a['width'] / 2, a['y'] + a['height'] * 0.9)
    page.mouse.down()
    page.wait_for_timeout(60)
    assert ram(page, 0x20) & 2 and ram(page, 0x3D) == 33, 'the note does not sound'
    page.mouse.move(b['x'] + b['width'] / 2, b['y'] + b['height'] * 0.9)
    page.mouse.up()
    page.wait_for_timeout(100)
    notes = [m[1:] for m in sent(page) if m[1] in (0x90, 0x80)]
    assert [n[:2] for n in notes] == [[0x90, 33], [0x90, 35], [0x80, 33], [0x80, 35]] and notes[0][2] >= 100, notes
    # not while typing, and nothing is left hanging when the view changes
    page.keyboard.down('d')
    tab(page, 'help')
    page.keyboard.up('d')
    tab(page, 'sequencer')
    page.locator('.pattern.bass .number').focus()
    page.keyboard.type('d')
    page.wait_for_timeout(100)
    notes = [m[1:3] for m in sent(page) if m[1] in (0x90, 0x80)]
    assert notes == [[0x90, 52], [0x80, 52]], notes


def test_panel(page):
    start_demo(page)
    until(page, "document.querySelector('#says').textContent.startsWith('Idle')")
    page.click('[data-key="EQ LO"]')
    until(page, "document.querySelector('#says').textContent.includes('CU')")
    page.locator('.wheel').focus()
    page.wait_for_timeout(1000)
    for _ in range(3):
        page.keyboard.press('ArrowUp')
    # the wheel moved the unit, and the knob in the page followed
    until(page, "M.sound.values.cutoff === 53")
    until(page, """document.querySelector('[data-param=cutoff] [role=slider]').getAttribute('aria-valuenow') === '53'""")
    assert page.locator('[data-key="EQ LO"] i.lit').count() == 1
    # round with the mouse: a quarter turn clockwise is six steps
    box = page.locator('.wheel').bounding_box()
    x, y, r = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2, 30
    page.mouse.move(x, y - r)
    page.mouse.down()
    for px, py in ((0.38, -0.92), (0.71, -0.71), (0.92, -0.38), (1, 0.03)):
        page.mouse.move(x + r * px, y + r * py)
    page.mouse.up()
    until(page, "M.sound.values.cutoff === 59")
    # the sequencer from its key; lights and ladders follow
    page.click('[data-key="IN/OUT"]')
    until(page, "document.querySelectorAll('.front.whole .step.lit').length === 1")
    page.click('[data-key=EFFECT]')
    until(page, "document.querySelector('[data-key=EFFECT] .lit') && M.value('bassRandom') > 0")
    page.click('[data-key="IN/OUT"]')
    until(page, "!M.sound.running")
    page.click('[data-key=STORE]')
    until(page, "document.querySelector('[data-key=STORE] span').textContent === 'Save here'")
    page.click('[data-key=STORE]')
    until(page, "document.querySelector('#says').textContent === 'Setup saved'")
    assert page.evaluate('M.unit.peek(2, 0, 1).then((b) => b[0])') == 0xD5


def test_programs(page):
    start_demo(page)
    page.click('[data-program="1"]')
    until(page, 'M.program === 1')
    assert ram(page, 0x79) == 1
    page.wait_for_timeout(200)
    group = page.locator('.group', has=page.locator('h2', has_text='Second oscillator'))
    assert 'Only in program 0.' in group.inner_text() and group.inner_text().count('Only in') == 1
    assert knob(page, 'osc2Detune').get_attribute('aria-disabled') == 'true'
    assert knob(page, 'cutoff').get_attribute('aria-disabled') != 'true'
    assert 'Always saw here.' in text(page, '[data-param=waveform]')
    page.click('[data-program="2"]')
    until(page, 'M.program === 2')
    page.wait_for_timeout(200)
    assert 'Only in programs 0, 1 and 3.' in text(page, '.group.main') and 'no 303 voice' in text(page, '#keys-hint')
    # the unit changes by itself: the page follows
    page.evaluate('M.unit.port.send([0xC0, 0])')
    until(page, 'M.program === 0')
    page.wait_for_selector('[data-program="0"][aria-checked=true]')


def test_drums(page):
    start_demo(page)
    tab(page, 'drums')
    assert 'Program 0 has no drums' in page.inner_text('#view')
    page.click('#no-drums >> text=2: 808')
    page.wait_for_selector('[data-param="808.kick.pan"]')
    record(page)
    for pad in page.locator('.pad').all():
        pad.click()
    page.keyboard.press('a')
    page.wait_for_timeout(150)
    until(page, 'window.sent.filter((m) => m[1] === 0x99).length >= 12')
    hits = [m[2] for m in sent(page) if m[1] == 0x99]
    assert hits == [36, 38, 39, 42, 46, 56, 41, 45, 48, 75, 37, 36], hits
    for (id_, cc) in (('kick.level', 20), ('kick.drop', 23), ('clap.tone', 47), ('toms.decay', 54)):
        drag(page, knob(page, f'808.{id_}'), 0, 30)
        until_last(page, cc, f'808.{id_}')
        last = [m for m in sent(page) if m[1] == 0xB9 and m[2] == cc][-1]     # the Unit also puts pans back that its requests spoil
        assert last[3] == int(knob(page, f'808.{id_}').get_attribute('aria-valuenow')) < 64, (id_, last)
    track = knob(page, '808.snare.pan')
    track.scroll_into_view_if_needed()
    box = track.bounding_box()
    page.mouse.move(box['x'] + box['width'] * 0.4, box['y'] + 10)
    page.mouse.down()
    page.mouse.move(box['x'] + box['width'] * 0.98, box['y'] + 10, steps=8)
    page.mouse.up()
    until_last(page, 71, '808.snare.pan')
    last = [m for m in sent(page) if m[1] == 0xB9 and m[2] == 71][-1]
    assert last[3] >= 122 and text(page, '[data-param="808.snare.pan"] output').startswith('R '), last
    track.dblclick()
    until(page, "document.querySelector('[data-param=\"808.snare.pan\"] [role=slider]').getAttribute('aria-valuenow') === '52'")
    page.click('text=Reset the kit')
    until(page, "M.value('808.kick.level') === 64")
    # the max 606: its accent zone, its clap and its bus
    program(page, 4)
    page.wait_for_selector('[data-param="max606.clap.level"]')
    assert not page.locator('[data-param$="kit.compression"], [data-param$="kit.release"]').count()
    pad = page.locator('.pad[data-voice=kick]')
    sent(page)
    pad.click(position={'x': 20, 'y': 10})
    pad.click(position={'x': 20, 'y': 66})
    until(page, 'window.sent.filter((m) => m[1] === 0x99).length >= 2')
    assert [m[3] >= 112 for m in sent(page) if m[1] == 0x99] == [False, True]
    drag(page, knob(page, 'max606.kit.drive'), 0, -40)
    until(page, "M.sound.values['max606.kit.drive'] > 64")
    sent(page)
    page.click('.pad[data-voice=clap]', position={'x': 20, 'y': 10})
    until(page, 'window.sent.some((m) => m[1] === 0x99)')
    assert [m[2] for m in sent(page) if m[1] == 0x99] == [39]
    for (id_, cc) in (('clap.level', 57), ('clap.decay', 59)):
        drag(page, knob(page, f'max606.{id_}'), 0, 30)
        until_last(page, cc, f'max606.{id_}')
        assert [m for m in sent(page) if m[1] == 0xB9][-1][2] == cc
    pan = knob(page, 'max606.clap.pan')
    assert pan.get_attribute('aria-valuenow') == '76'
    pan.focus()
    page.keyboard.press('Home')
    until_last(page, 77, 'max606.clap.pan')
    assert sent(page)[-1][1:] == [0xB9, 77, 0]
    program(page, 3)
    page.wait_for_selector('.kit[data-kit="606"]')
    assert 'mono' in text(page, '.stereo')


def test_sequencer(page):
    start_demo(page)
    program(page, 1)
    tab(page, 'sequencer')
    page.click('#run')
    until(page, 'M.sound.running')
    seen = set()
    for _ in range(60):
        seen |= set(page.evaluate("[...document.querySelectorAll('.grid.drum .now')].map((e) => Number(e.dataset.step))"))
        page.wait_for_timeout(50)
    assert len(seen) >= 14, f'live position: only steps {sorted(seen)}'
    page.click('.pattern.bass [data-pattern="5"]')
    page.click('.pattern.drum [data-pattern="3"]')
    until(page, 'M.sound.values.bassPattern === 5 && M.sound.values.drumPattern === 3')
    assert 'C3' in text(page, '.grid.bass')
    page.click('.pattern.bass >> text=New random')
    until(page, 'M.sound.values.bassRandom > 0')
    page.fill('.pattern.drum .number', '99')
    page.keyboard.press('Enter')
    until(page, 'M.sound.values.drumRandom === 99')
    # the arrow keys step through the patterns, and each one plays at once
    page.locator('.pattern.drum .number').focus()
    for want in (100, 101, 102):
        page.keyboard.press('ArrowUp')
        until(page, f"M.value('drumRandom') === {want}", 2)
        assert page.input_value('.pattern.drum .number') == str(want)
    until(page, 'M.sound.values.drumRandom === 102')
    page.keyboard.press('Control+A')
    page.keyboard.type('200')                                                   # there is none: the one that plays stays, and is shown again
    page.keyboard.press('Enter')
    until(page, "document.querySelector('.pattern.drum .number').value === '102'")
    assert page.evaluate("M.value('drumRandom')") == 102
    page.click('.pattern.bass [data-pattern="0"]')
    until(page, 'M.sound.values.bassRandom === 0')
    assert page.locator('.pattern.bass [data-pattern="0"][aria-checked=true]').count() == 1
    page.click('.pattern.drum [data-pattern="8"]')                              # the empty ones: a start plays nothing, and keys play
    page.click('.pattern.bass [data-pattern="8"]')
    until(page, 'M.sound.values.bassPattern === 8 && M.sound.values.drumPattern === 8')
    until(page, "document.querySelector('.transport').textContent.includes('keys play as when')")
    assert page.locator('.grid.drum .hit.on').count() == 0 and page.locator('.pattern [data-pattern="8"][aria-checked=true]').count() == 2
    page.click('.pattern.bass [data-pattern="0"]')
    until(page, 'M.sound.values.bassPattern === 0')
    page.locator('.pattern.bass [data-pattern="0"]').blur()
    page.keyboard.down('a')
    until(page, "document.querySelector('.transport').textContent.includes('Transposed by +3')")
    page.keyboard.up('a')
    # a MIDI clock from outside takes over, and shows
    page.evaluate('() => { window.ticks = setInterval(() => M.unit.port.send([0xF8]), 20); }')
    until(page, "document.querySelector('#clock').textContent.startsWith('MIDI clock')")
    page.evaluate('() => clearInterval(window.ticks)')
    until(page, "document.querySelector('#clock').textContent === 'Internal'")
    page.click('#run')
    until(page, '!M.sound.running')
    program(page, 2)
    page.wait_for_timeout(200)
    assert 'Silent here.' in text(page, '.pattern.bass h2')
    return f'{len(seen)} of 16 steps seen'


def test_modulation(page):
    start_demo(page)
    tab(page, 'modulation')
    first = page.locator('.lfo').nth(0)
    first.locator('[aria-label=Square]').click()
    drag(page, first.locator('[data-param=lfo1Depth] [role=slider]'), 0, -50)
    until(page, 'M.touched.size === 0')
    assert ram(page, 0xD1) == 3 and 25 < ram(page, 0xD3) < 45
    assert 'moves between' in first.inner_text()
    # the speed remembers where it stood, free and in tempo, also while another tab is open
    page.evaluate("M.set('lfo1Speed', 80)")
    until(page, 'M.sound.values.lfo1Speed === 80')
    first.locator('text=In tempo').click()
    until(page, 'M.sound.values.lfo1Speed > 95')
    tab(page, 'play')
    tab(page, 'modulation')
    first.locator('text=Free').click()
    until(page, 'M.sound.values.lfo1Speed === 80')
    first.locator('text=In tempo').click()
    first.locator('select').nth(1).select_option(label='1/8')
    until(page, "M.sound.values.lfo1Speed === 120")
    first.locator('select').nth(0).select_option(index=7)
    until(page, "M.sound.values.lfo1Target === 64")
    assert 'does nothing in program 0' in first.inner_text()
    first.locator('select').nth(0).select_option(label='Cutoff')
    until(page, "M.sound.values.lfo1Target === 0")
    tab(page, 'play')
    ring = page.locator('[data-param=cutoff] .mod').get_attribute('stroke-dasharray')
    assert float(ring.split()[2]) > 20, ring


def test_setups(page):
    start_demo(page)
    page.evaluate("M.set('cutoff', 101)")
    until(page, 'M.sound.values.cutoff === 101')
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="3"] button:not([disabled])')
    page.click('[data-slot="3"] >> text=Save here')
    page.wait_for_selector('[data-slot="3"].used')
    page.fill('[data-slot="3"] input[type=text]', 'Bright')
    page.keyboard.press('Enter')
    page.evaluate("M.set('cutoff', 20)")
    until(page, 'M.sound.values.cutoff === 20')
    page.click('[data-slot="0"] >> text=Save here')
    page.wait_for_selector('[data-slot="0"].used')
    page.click('[data-slot="3"] >> text=Load')
    until(page, 'M.sound.values.cutoff === 101')
    page.wait_for_selector('[data-slot="3"] button:not([disabled])')
    one = save_file(page, lambda: page.click('[data-slot="3"] >> text=Download'))
    every = save_file(page, lambda: page.click('text=Download all'))
    assert one.name == 'setup-bright.json' and json.loads(one.read_text())['name'] == 'Bright'
    assert [s['slot'] for s in json.loads(every.read_text())['setups']] == [0, 3]
    page.click('[data-slot="3"] >> text=Erase')
    yes(page, 'Erase')
    page.wait_for_selector('[data-slot="3"]:not(.used) button:not([disabled])')
    page.set_input_files('[data-slot="5"] input[type=file]', one)
    page.wait_for_selector('[data-slot="5"].used')
    assert page.input_value('[data-slot="5"] input[type=text]') == 'Bright'
    # all of them, over what is there
    page.wait_for_selector('[data-slot="5"] button:not([disabled])')
    page.set_input_files('#upload-all', every)
    page.wait_for_selector('dialog >> text=Overwritten: 0.')
    yes(page, 'Write')
    page.wait_for_selector('[data-slot="3"].used')
    # a damaged file changes nothing
    bad = json.loads(one.read_text())
    bad['bytes'] = bad['bytes'][:-2] + '00'
    broken = one.with_name('broken.json')
    broken.write_text(json.dumps(bad))
    page.wait_for_selector('[data-slot="6"] button:not([disabled])')
    page.set_input_files('[data-slot="6"] input[type=file]', broken)
    until(page, "document.querySelector('#toast').textContent.includes('damaged')")
    # the power-on sound
    if not page.locator('#demo-power').count():
        return 'the power-on sound: not on a real unit'
    page.click('#demo-power')
    until(page, 'M.sound.values.cutoff === 20', 15)


def test_lab(page):
    start_demo(page)
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="2"] >> text=Save here')
    page.wait_for_selector('[data-slot="2"].used')
    before = page.evaluate('M.unit.peek(2, 0, 1024).then((b) => [...b])')
    tab(page, 'lab')
    saw_synth(page)
    # an error names its line; no upload until it is gone
    area = page.locator('#draft-source')
    good = area.input_value()
    area.fill(good.replace('sacc c(1d)', 'sack c(1d)', 1))
    page.wait_for_selector('#editor .sc-findings .error >> text=/line \\d+/')
    assert page.is_disabled('#draft-load') and page.locator('.gutter .bad').count() == 1
    # slots that the firmware writes and nobody reads: named, and added
    head, rest = good.split('# ---- slots the firmware writes')
    area.fill(head + '# ---- the ending' + rest.split('# ---- the ending')[1])
    page.wait_for_selector('#left-out >> text=c(1f)')     # this build leaves such writes out: no warning
    assert not page.locator('#editor .sc-findings .warning').count()
    page.locator('text=Add the reads').first.click()
    until(page, "!document.querySelector('#editor .sc-findings li')")
    area.fill(good)
    until(page, "!document.querySelector('#editor .sc-findings .error')")
    page.click('#editor >> role=radio[name="Values and controls"]')
    data = page.locator('#draft-data')
    data.fill('{')
    page.wait_for_selector('#editor .sc-findings .error >> text=Values and controls')
    page.click('[data-program="mono101-bass"] [data-do=edit]')
    yes(page, 'Replace')
    until(page, "document.querySelector('#draft-said').textContent.startsWith('Assembled')")
    path = save_file(page, lambda: page.click('#draft-save'))
    assert json.loads(path.read_text())['format'] == 'virtualizer-303/dsp-program'
    page.click('#draft-load')
    yes(page, 'Upload and run')
    start = time.time()
    page.wait_for_selector('.dock .piano', timeout=120000)
    took = time.time() - start
    assert text(page, '#sc-runs') == 'Saw synth' or 'mono101' in text(page, '#sc-runs')
    assert page.evaluate('M.unit.peek(2, 0, 1024).then((b) => [...b])') == before, 'the EEPROM is not as it was'
    word = 'M.unit.peek(3, 0x14 * 4, 4).then((b) => [...b].join())'
    old = page.evaluate(word)
    page.fill('[data-control=cutoff]', '420')
    page.wait_for_timeout(300)
    assert page.evaluate(word) != old, 'the control did not reach the DSP'
    page.locator('.dock .piano-keys').focus()
    page.keyboard.down('a')
    page.wait_for_timeout(100)
    assert ram(page, 0x3D) == 36
    page.keyboard.up('a')
    # somebody chooses program 0 from another device: the page notices, although the number was 0 before
    if page.evaluate('M.features.user'):
        page.evaluate('M.unit.port.send([0xC0, 0])')
        until(page, '!M.lab')
        page.wait_for_selector('#sc-runs >> text=own program')
        page.click('#draft-load')
        yes(page, 'Upload and run')
        page.wait_for_selector('.dock .piano', timeout=120000)
    page.click('#sc-back')
    until(page, '!M.lab && !M.busy', 20)
    assert page.evaluate('M.unit.program') == 0
    return f'upload {took:.0f} s'


def test_lab_sends_what_is_written(page):
    """The buttons go by the text as it is now, also when it was typed a moment ago and is not checked yet."""
    start_demo(page)
    tab(page, 'lab')
    saw_synth(page)
    page.evaluate("""() => { const area = document.querySelector('#draft-source'); area.value = 'this is no program'; area.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#draft-load').click(); }""")
    page.wait_for_timeout(500)
    assert not page.locator('dialog[open]').count(), page.inner_text('dialog')
    assert page.is_disabled('#draft-load') and page.locator('#draft-said.bad').count()


def test_setups_broke_off(page):
    """What was in a slot while another setup went in, and only this browser has now: it can be saved, put back and forgotten."""
    start_demo(page)
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.evaluate("M.set('cutoff', 101)")
    until(page, 'M.sound.values.cutoff === 101')
    page.click('[data-slot="3"] >> text=Save here')
    page.wait_for_selector('[data-slot="3"].used')
    page.wait_for_selector('[data-slot="3"] button:not([disabled])')
    good = page.evaluate('M.unit.peek(2, 144, 40).then((b) => [...b])')
    page.click('[data-slot="3"] >> text=Erase')
    yes(page, 'Erase')
    page.wait_for_selector('[data-slot="3"]:not(.used) button:not([disabled])')
    page.click('#disconnect')
    until(page, "M.state === 'none'")
    page.evaluate("""(b) => { const hex = b.map((x) => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('demo:virtualizer-303.setups.before', JSON.stringify([3, 6].map((slot) => ({ time: new Date().toISOString(), slot, name: '<b>Mine</b>', bytes: hex })))); }""", good)
    start_demo(page)
    page.wait_for_selector('#setup-before-1')
    assert '"<b>Mine</b>"' in text(page, '#setup-before-0') and 'slot 3' in text(page, '#setup-before-0')
    path = save_file(page, lambda: page.click('#setup-save-0'))
    assert json.loads(path.read_text())['slot'] == 3 and path.name == 'setup-b-mine-b.json', path
    page.click('#setup-back-0')
    yes(page, 'Put it back')
    until(page, "document.querySelectorAll('[id^=setup-before]').length === 1")
    assert page.evaluate('M.unit.peek(2, 144, 40).then((b) => [...b])') == good
    assert 'slot 6' in text(page, '#setup-before-0')
    page.click('#setup-forget-0')
    yes(page, 'Forget')
    until(page, "!document.querySelector('#setup-before-0')")
    assert page.evaluate("localStorage.getItem('demo:virtualizer-303.setups.before')") is None


def test_lab_breaks_off(page):
    """The page goes away in the middle of an upload: the setups come back on the next visit, and only for this unit."""
    start_demo(page)
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="1"] >> text=Save here')
    page.wait_for_selector('[data-slot="1"].used')
    before = page.evaluate('M.unit.peek(2, 0, 774).then((b) => [...b])')
    tab(page, 'lab')
    saw_synth(page)
    page.click('#draft-load')
    yes(page, 'Upload and run')
    page.wait_for_selector('#sc-step >> text=Writing the program', timeout=20000)
    page.wait_for_timeout(5000)
    page.on('dialog', lambda d: d.accept())
    page.reload()
    page.wait_for_selector('#tab-start')
    start_demo(page)
    page.wait_for_selector('.notice.alert >> text=broke off')
    tab(page, 'lab')
    assert page.is_disabled('#draft-load')
    page.click('.notice >> text=Put the setups back')
    until(page, '!M.needsRepair && !M.busy', 60)
    assert page.evaluate('M.unit.peek(2, 0, 774).then((b) => [...b])') == before
    # cancelling puts them back as well
    saw_synth(page)
    page.click('#draft-load')
    yes(page, 'Upload and run')
    page.wait_for_selector('#sc-step >> text=Writing the program', timeout=20000)
    page.wait_for_timeout(1000)
    page.click('#sc-stop')
    until(page, '!M.busy', 60)
    assert page.evaluate('M.unit.peek(2, 0, 774).then((b) => [...b])') == before


def test_lab_install(page):
    """A program that starts at power-on: the setups are locked out while it is there, and come back."""
    start_demo(page)
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="0"] >> text=Save here')
    page.wait_for_selector('[data-slot="0"].used')
    before = page.evaluate('M.unit.peek(2, 0, 774).then((b) => [...b])')
    tab(page, 'lab')
    saw_synth(page)
    page.click('#install')
    with page.expect_download(timeout=120000) as d:
        yes(page, 'Install')
    assert d.value.suggested_filename == 'setups-backup.json'
    until(page, 'M.installed && !M.busy')
    # it runs already: with its keys and its controls, which reach the DSP
    page.wait_for_selector('.dock .piano')
    assert page.locator('#sc-now [data-control]').count() == page.evaluate('M.lab.compiled.controls.length') > 3
    slot = 'M.unit.peek(3, 0x14 * 4, 4).then((b) => [...b].join())'
    old = page.evaluate(slot)
    page.fill('[data-control=cutoff]', '420')
    page.wait_for_timeout(300)
    assert page.evaluate(slot) != old, 'the control did not reach the DSP'
    assert 'is in your downloads' in text(page, '#sc-said') and 'comes back when the unit is switched off and on' in text(page, '#sc-now')
    tab(page, 'play')
    page.click('[data-key=STORE]')
    until(page, "document.querySelector('#toast').textContent.includes('installed where the setups are kept')")
    tab(page, 'setups')
    page.wait_for_selector('text=No room for setups')
    assert not page.is_visible('.slots')
    # it starts with the unit: after a power cycle, and on the next visit
    page.click('#demo-power')
    page.wait_for_timeout(2500)
    assert 'Sound code: Saw synth' in text(page, '#program')
    # a unit that has just started has its own program for a moment, and may be asked just then
    page.wait_for_timeout(4000)
    page.evaluate("() => { const { unit } = M; unit.restarted(); unit.foreign = false; unit._emit('looked', { foreign: false }); }")
    page.wait_for_timeout(5000)
    assert 'Sound code: Saw synth' in text(page, '#program') and page.evaluate('M.unit.foreign')
    # but somebody who chooses program 0 right after the start is believed, a little later
    page.evaluate('() => { M.unit.restarted(); M.unit.port.send([0xC0, 0]); }')
    until(page, '!M.lab', 15)
    page.reload()
    page.wait_for_selector('#tab-start')
    start_demo(page)
    assert 'Sound code: Saw synth' in text(page, '#program')
    assert 'is installed and starts with the unit' in text(page, '#lab-runs')
    tab(page, 'lab')
    page.wait_for_selector('#no-controls >> text=is installed and started with the unit')
    page.click('#sc-back')
    until(page, '!M.lab && !M.busy', 20)
    page.click('#uninstall')
    until(page, '!M.installed && !M.busy', 60)
    assert page.evaluate('M.unit.peek(2, 0, 774).then((b) => [...b])') == before
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"].used')


def test_channels(page):
    start_demo(page)
    page.select_option('#channel-303', '5')
    until(page, 'M.unit.settings.ch303 === 5')
    record(page)
    drag(page, knob(page, 'drive'), 0, -20)
    page.wait_for_timeout(300)
    got = sent(page)
    assert {m[1] for m in got} == {0xB4}, got
    page.select_option('#channel-303', '10')
    page.wait_for_selector('.notice >> text=same MIDI channel')
    page.select_option('#channel-303', '0')
    page.wait_for_selector('.notice >> text=channel is off')
    assert 'channel is off' in text(page, '.group.main')
    # what the original firmware may have left
    page.evaluate('M.unit.poke(2, 0x3EB, [2])')
    page.wait_for_selector('.notice >> text=ignore control changes')
    page.click('#receive')
    until(page, 'M.unit.settings.controlChange')


def test_sound(page):
    """The demo unit is heard, and its volume works."""
    start_demo(page)
    page.evaluate('() => { window.peak = 0; M.demo.addEventListener("level", (e) => { window.peak = Math.max(window.peak, e.detail.left); }); }')
    page.keyboard.down('a')
    until(page, 'window.peak > 0.02')
    page.keyboard.up('a')
    page.fill('#volume', '30')
    assert page.evaluate('M.demo.volume') == 0.3


def caption(page):
    return text(page, '#says')


def toast(page):
    return page.locator('#toast').inner_text()


def channel(page, part, value):
    page.select_option('#channel-303' if part == 1 else '#channel-drum', value)
    page.wait_for_timeout(500)


def test_lfo_on_a_drum(page):
    """An LFO keeps a drum decay's value itself; every view shows that one."""
    start_demo(page)
    program(page, 1)
    page.evaluate("M.set('606.kick.decay', 100)")
    page.evaluate("M.set('lfo1Depth', 20)")
    tab(page, 'modulation')
    first = page.locator('.lfo').nth(0)
    first.locator('select').nth(0).select_option(label='Kick decay')
    until(page, "M.value('606.kick.decay') === 64")
    assert ram(page, 0xD7) == 64 and 'around 65 ms' in first.inner_text(), first.inner_text()
    page.evaluate("M.set('606.kick.decay', 90)")
    page.wait_for_timeout(600)
    program(page, 3)                                    # sets it back, as every drum control (build 2 of the firmware kept it)
    page.wait_for_timeout(600)
    kept = 90 if page.evaluate('M.unit.firmware.build') == 2 else 64
    assert (ram(page, 0xD7), page.evaluate("M.value('606.kick.decay')")) == (kept, kept)
    page.evaluate("M.set('606.kick.decay', 90)")
    page.wait_for_timeout(600)
    tab(page, 'drums')
    dial = knob(page, '606.kick.decay')
    assert dial.get_attribute('aria-valuenow') == '90'
    ring = page.locator('[data-param="606.kick.decay"] .mod').get_attribute('stroke-dasharray')
    assert float(ring.split()[2]) > 20, ring


def test_power_cycle(page):
    start_demo(page)
    program(page, 2)
    page.evaluate("M.set('808.kick.level', 110)")
    page.wait_for_timeout(500)
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="0"] >> text=Save here')
    page.wait_for_selector('[data-slot="0"].used')
    assert page.evaluate("M.value('808.kick.level')") == 110
    tab(page, 'play')
    page.evaluate("() => { window.captions = {}; M.on('display', () => { window.captions[document.querySelector('#says').textContent] = 1; }); }")
    page.evaluate('M.powerCycleDemo()')
    until(page, "document.querySelector('#says').textContent.startsWith('Starting')")
    page.evaluate('() => { window.captions = {}; }')
    page.wait_for_timeout(2500)
    assert page.evaluate("[M.program, M.value('808.kick.level')]") == [2, 64]
    assert page.evaluate('Object.keys(captions).filter((c) => /Page|Note/.test(c) && !c.startsWith("Idle"))') == [], ('the version is no page and no note', page.evaluate('Object.keys(captions)'))


def test_blocked_channels(page):
    """With the 303's channel off, or the drums on the same one, the page says so and can still stop the sequencer."""
    start_demo(page)
    program(page, 1)
    tab(page, 'sequencer')
    page.click('#run')
    until(page, 'M.sound.running')
    for part, value in ((1, '0'), (2, '1')):
        if part == 2:
            channel(page, 1, '1')
        channel(page, part, value)
        for kind in ('bass', 'drum'):
            until(page, f"document.querySelector('.pattern.{kind} h2').innerText.includes('cannot be changed from here')")
            heading = text(page, f'.pattern.{kind} h2')
            assert 'Silent' not in heading and 'cannot be changed from here' in heading, heading
            assert page.locator(f'.pattern.{kind}.off').count() == 0
        record(page)
        page.click('#let-go')
        assert not [m for m in sent(page) if m[2:] == [123, 0]] and 'Nothing was sent' in toast(page), toast(page)
        page.click('#run')
        until(page, '!M.sound.running')
        assert not ram(page, 0x0B) & 1
        page.click('#run')
        until(page, 'M.sound.running')
    channel(page, 2, '10')
    page.click('#let-go')
    page.wait_for_timeout(50)
    assert [m for m in sent(page) if m[2:] == [123, 0]]


def test_caption(page):
    """The display: dashes until somebody touches the panel, then the last value for good, and the steps while nobody does."""
    start_demo(page)
    until(page, "document.querySelector('#says').textContent.startsWith('Idle')")
    page.keyboard.down('a')
    page.wait_for_timeout(300)
    assert caption(page).startswith('Idle'), caption(page)      # it shows no notes
    page.keyboard.up('a')
    page.click('[data-key=EFFECT]')
    until(page, "document.querySelector('#says').textContent.startsWith('Random pattern')")
    until(page, "document.querySelector('#says').textContent.startsWith('Page CU')")
    page.wait_for_timeout(2500)
    assert caption(page).startswith('Page CU') and page.evaluate('M.display.text') == '50', caption(page)
    program(page, 1)
    page.evaluate('M.toggleRun()')
    until(page, 'M.sound.running')
    page.evaluate("""() => { window.rings = new Set(); M.on('display', () => { const d = M.display;
      if (d.shows === 'steps') window.rings.add(d.digits[1].segments << 7 | d.digits[2].segments); }); }""")
    until(page, "document.querySelector('#says').textContent.startsWith('The steps')", 15)
    page.wait_for_timeout(2500)
    rings = page.evaluate('[...rings]')
    assert len({x & 0b01111110111111 for x in rings}) == 8, rings    # one outer segment at a time, eight places
    assert any(x & 0b10000000000000 for x in rings) and any(x & 0b1000000 for x in rings), 'the bars of OUT L and OUT R'
    assert text(page, '#says').startswith('The steps')
    page.locator('.wheel').focus()
    page.keyboard.press('ArrowUp')
    until(page, "document.querySelector('#says').textContent.startsWith('Page CU')")
    page.wait_for_timeout(300)
    assert ram(page, 0x24) == 50, 'the first movement only brings the page back'
    return f'{len(rings)} pictures'


def test_kit_choice(page):
    """Programs 1 and 3: 606 or 808, in the drums view, at the panel and in setups; old setups have the 606."""
    start_demo(page)
    program(page, 1)
    tab(page, 'drums')
    page.wait_for_selector('.kit[data-kit="606"]')
    page.evaluate("M.set('606.kick.level', 100)")
    until(page, "M.sound.values['606.kick.level'] === 100")
    record(page)
    page.click('[data-param=drumBox] >> text=808')
    page.wait_for_selector('.kit[data-kit="808s"]')
    until(page, "M.sound.kit === '808s'")
    assert [0xB0, 119, 64] in [m[1:] for m in sent(page)] and ram(page, 0x0B) & 0x80
    assert knob(page, '808s.kick.level').get_attribute('aria-valuenow') == '64', 'the controls start from the middle again'
    assert '170 ms' in text(page, '[data-param="808s.kick.decay"]')
    page.click('.pad[data-voice=open]')
    drag(page, knob(page, '808s.kick.tune'), 0, -300)
    page.wait_for_timeout(300)
    assert [m[1:] for m in sent(page)][-1] == [0xB9, 21, 121]
    tab(page, 'play')
    assert page.get_attribute('[data-program="7"]', 'aria-checked') == 'true' and text(page, '#program') == 'Program 7: 303 saw + 808'
    # on its page at the panel
    for _ in range(30):
        if page.evaluate("M.display.page") == 'bo':
            break
        page.click('[data-key="EDIT B"]')
        page.wait_for_timeout(200)
    until(page, "document.querySelector('#says').textContent === 'Page bo: Kit of programs 1 and 3 (CC 119)'")
    page.wait_for_timeout(1000)
    assert page.evaluate('M.display.text') == '1'
    page.locator('.wheel').focus()
    page.keyboard.press('ArrowDown')
    until(page, "M.kit === '606' && M.value('drumBox') === 0")
    page.keyboard.press('ArrowUp')
    until(page, "M.kit === '808s'")
    # a setup keeps it; a file from before there was a choice has the 606
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="1"] >> text=Save here')
    page.wait_for_selector('[data-slot="1"].used >> text=808 kit')
    page.wait_for_selector('[data-slot="1"] button:not([disabled])')
    one = save_file(page, lambda: page.click('[data-slot="1"] >> text=Download'))
    old = json.loads(one.read_text())
    data = bytearray.fromhex(old['bytes'])
    assert data[30] & 0x80, data.hex()                              # byte 30, bit 7
    data[30] &= 0x7F
    total = 0x5A
    for b in data[1:-1]:
        total = ((total << 1 | total >> 7) + b) & 0xFF
    data[-1] = total
    old['bytes'] = data.hex()
    path = one.with_name('old.json')
    path.write_text(json.dumps(old))
    page.set_input_files('[data-slot="2"] input[type=file]', path)
    page.wait_for_selector('[data-slot="2"].used >> text=606 kit')
    page.wait_for_selector('[data-slot="2"] button:not([disabled])')
    page.click('[data-slot="2"] >> text=Load')
    until(page, "M.kit === '606'")
    page.wait_for_selector('[data-slot="1"] button:not([disabled])')
    page.click('[data-slot="1"] >> text=Load')
    until(page, "M.kit === '808s'")


def test_clap_in_the_sequencer(page):
    start_demo(page)
    program(page, 4)
    tab(page, 'sequencer')
    page.click('.pattern.drum [data-pattern="1"]')
    until(page, "document.querySelector('.grid.drum').ariaLabel.includes('Clap: 5 13')")
    assert page.locator('.pattern.drum .thumbs button >> nth=1 >> .clap').first.is_visible()
    program(page, 2)                                                # the 808 has a clap, but no pattern plays it
    until(page, "!document.querySelector('.grid.drum').ariaLabel.includes('Clap')")
    assert not page.locator('.pattern.drum .thumbs button >> nth=1 >> .clap').first.is_visible()
    # the pads light up with the pattern
    program(page, 4)
    page.click('#run')
    tab(page, 'drums')
    page.wait_for_selector('.pad.hit[data-voice=clap]')


def store(page, button='Store and start'):
    page.click('#stored-store')
    page.wait_for_selector('dialog >> text=preset data that the original firmware keeps')
    yes(page, button)


def test_store(page):
    """A program of one's own as program 5: stored, read back, chosen, named, kept through power-off and in setups, taken away."""
    start_demo(page)
    five = page.locator('[data-program="5"]')
    assert five.is_disabled() and 'None stored' in five.inner_text()
    page.evaluate('M.setProgram(5)')
    until(page, "document.querySelector('#toast').textContent.includes('no program of your own')")
    page.evaluate('M.unit.setups.save(6)')
    before = eeprom(page)[:0x180]
    tab(page, 'lab')
    saw_synth(page)
    side = page.inner_text('[data-part=stored]')
    assert 'None is stored' in side and 'takes 299 of 616 bytes.' in side, side
    assert page.input_value('#stored-name') == 'SAW SYNT'
    page.fill('#stored-name', 'Saw!')
    store(page)
    start = time.time()
    page.wait_for_selector('#sc-step >> text=Writing the program', timeout=20000)
    page.wait_for_selector('#sc-step >> text=Reading it back', timeout=60000)
    until(page, "document.querySelector('#toast').textContent.includes('is stored and runs as program 5')", 30)
    took = time.time() - start
    until(page, 'M.program === 5')
    assert ram(page, 0x79) == 5 and ram(page, 0x23) & 2 and eeprom(page)[:0x180] == before
    assert text(page, '#program') == 'Program 5: Saw!'
    page.wait_for_selector('#stored-now >> text=/Stored: Saw!, .* It runs now/')
    # it plays, and the controls reach it
    tab(page, 'play')
    assert five.is_enabled() and 'Saw!' in five.inner_text() and five.get_attribute('aria-checked') == 'true'
    assert 'Your own program plays' in text(page, '#keys-hint')
    cutoff = 'M.unit.peek(3, 0x14 * 4, 4).then((b) => [...b].join())'
    old = page.evaluate(cutoff)
    page.evaluate('() => { window.peak = 0; M.demo.addEventListener("level", (e) => { window.peak = Math.max(window.peak, e.detail.left); }); }')
    page.keyboard.down('a')
    until(page, 'window.peak > 0.02')
    page.keyboard.up('a')
    drag(page, knob(page, 'cutoff'), 0, -50)
    page.wait_for_timeout(500)
    assert page.evaluate(cutoff) != old
    page.wait_for_timeout(300)
    assert 'Program 5 has no drums' in (tab(page, 'drums') or page.inner_text('#view'))
    # after a change to another program and back it is as stored; a setup names it
    program(page, 2)
    page.evaluate('M.setProgram(5)')
    until(page, 'M.program === 5')
    page.wait_for_timeout(300)
    assert page.evaluate(cutoff) == old
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="0"] >> text=Save here')
    page.wait_for_selector('[data-slot="0"] >> text=5: Saw!, as it is stored')
    page.click('#demo-power')
    page.wait_for_timeout(2500)
    until(page, 'M.program === 5')
    assert text(page, '#program') == 'Program 5: Saw!'
    # over it with another one, the controls as they stand; then the first one's bytes are gone
    tab(page, 'lab')
    page.click('#stored-open')
    until(page, "document.querySelector('#draft-name').value === 'Saw!'")
    until(page, "!document.querySelector('#editor .sc-findings .error')")
    assert 'MIDI notes and the unit' in text(page, '#draft-said')          # the page works out the note slots
    page.click('[data-program=\"template\"] [data-do=edit]')
    until(page, "!['Saw!', 'Untitled'].includes(document.querySelector('#draft-name').value)")
    store(page)
    until(page, "document.querySelector('#toast').textContent.includes('TEMPLATE') || document.querySelector('#toast').textContent.includes('is stored and runs')", 60)
    until(page, 'M.program === 5 && M.user.name !== "Saw!"')
    page.click('#stored-remove')
    yes(page, 'Remove')
    until(page, 'M.user === null && !M.unit.stored && !M.busy')
    assert 'None is stored' in page.inner_text('[data-part=stored]')
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] >> text=none is stored, so program 0 comes instead')
    return f'{took:.0f} s'


def test_store_what_the_knobs_say(page):
    """A program that runs from the lab is stored with its controls as they stand."""
    start_demo(page)
    tab(page, 'lab')
    saw_synth(page)
    page.click('#draft-load')
    yes(page, 'Upload and run')
    page.wait_for_selector('.dock .piano', timeout=120000)
    word = 'M.unit.peek(3, 0x14 * 4, 4).then((b) => [...b].join())'
    old = page.evaluate(word)
    page.fill('[data-control=cutoff]', '420')
    page.wait_for_timeout(400)
    want = page.evaluate(word)
    page.click('#stored-store')
    page.wait_for_selector('dialog >> text=stored as they stand now')
    yes(page, 'Store and start')
    until(page, "document.querySelector('#toast').textContent.includes('is stored and runs as program 5')", 60)
    until(page, 'M.program === 5 && !M.lab')
    assert page.evaluate(word) == want != old


def test_store_breaks_off(page):
    """A store that is cancelled, or whose line breaks: the program before it comes back, or there is none and the page says so."""
    start_demo(page)
    tab(page, 'lab')
    saw_synth(page)
    store(page)
    until(page, "document.querySelector('#toast').textContent.includes('is stored and runs as program 5')", 60)
    before = page.evaluate('M.unit.peek(2, 0x180, 616).then((b) => [...b])')
    page.click('[data-program=\"template\"] [data-do=edit]')
    until(page, "document.querySelector('#draft-name').value !== 'Saw synth'")
    store(page)
    page.wait_for_selector('#sc-step >> text=Writing the program', timeout=20000)
    page.click('#sc-stop')
    until(page, "document.querySelector('#toast').textContent.includes('The program that was stored before is back')", 60)
    until(page, '!M.busy')
    assert page.evaluate('M.unit.peek(2, 0x180, 616).then((b) => [...b])') == before and page.evaluate('M.user.name') == 'SAW SYNT'
    lose(page, 12)
    store(page)
    until(page, "document.querySelector('#toast').textContent.includes('no program 5 now')", 60)
    until(page, 'M.user === null && !M.busy')
    page.evaluate('() => { window.lost = false; }')
    assert ram(page, 0x23) & 2 == 0
    # the one before is kept, over a reload too, and comes back
    assert 'kept in this browser' in toast(page)
    page.wait_for_selector('.notice.alert >> text=/The program that was there before, "SAW SYNT", is still in this browser/')
    assert page.is_disabled('#stored-store')
    page.on('dialog', lambda d: d.accept())
    page.reload()
    page.wait_for_selector('#tab-start')
    start_demo(page)
    path = save_file(page, lambda: page.click('.notice.alert >> text=Save it as a file'))
    assert json.loads(path.read_text())['midi']['pitch'] == ['0x10']
    page.click('.notice.alert >> text=Put it back')
    until(page, "!M.busy && !M.displaced && M.user?.name === 'SAW SYNT'", 60)
    assert page.evaluate('M.unit.peek(2, 0x180, 616).then((b) => [...b])') == before
    assert not page.is_visible('.notice.alert')
    # the page goes away in the middle; this time it is forgotten
    tab(page, 'lab')
    until(page, "!['', 'Untitled'].includes(document.querySelector('#draft-name').value)")
    store(page)
    page.wait_for_selector('#sc-step >> text=Writing the program', timeout=20000)
    page.wait_for_timeout(1000)
    page.reload()
    page.wait_for_selector('#tab-start')
    start_demo(page)
    page.click('.notice.alert >> text=Forget it')
    yes(page, 'Forget')
    until(page, '!M.displaced')
    assert not page.is_visible('.notice.alert')


EARLY = WEB / 'tests/data/firmware-3.03-b3-early.bin'


def test_early_build(page):
    """An early build 3, whose answer to a ping ends in 0: nothing is offered that it does not have, and what it has works."""
    page.context.route('**/firmware-3.03-plain.bin', lambda route: route.fulfill(body=EARLY.read_bytes(), content_type='application/octet-stream'))
    start_demo(page)
    assert page.evaluate('[M.unit.firmware.flags, M.features.calm]') == [0, False], 'not the early image'
    assert not page.locator('[data-program="5"]').is_visible()
    assert knob(page, 'osc2Level').get_attribute('aria-valuenow') == '0'
    knob(page, 'osc2Level').focus()
    page.keyboard.press('ArrowUp')
    page.keyboard.press('Delete')
    until(page, 'M.touched.size === 0')
    assert ram(page, 0x7D) == 0, 'its default'
    until(page, "document.querySelector('#says').textContent.startsWith('Idle')", 15)
    page.keyboard.down('a')
    until(page, "document.querySelector('#says').textContent === 'Note 36 (C2)'")
    page.keyboard.up('a')
    page.click('[data-key="EDIT A"]')
    until(page, "M.display.page === 'dC'")
    program(page, 1)
    tab(page, 'drums')
    page.wait_for_selector('.kit[data-kit="606"]')
    assert not page.locator('[data-param=drumBox]').is_visible()
    program(page, 4)
    page.wait_for_selector('[data-param="max606c.kit.compression"]')
    assert not page.locator('.pad[data-voice=clap]').count()
    drag(page, knob(page, 'max606c.kit.release'), 0, -40)
    page.wait_for_timeout(400)
    assert page.evaluate("M.sound.values['max606c.kit.release']") > 64
    tab(page, 'sequencer')
    assert 'Clap' not in page.locator('.grid.drum').get_attribute('aria-label')
    # setups: its own are fine, the new ones are refused with a reason
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="1"] >> text=Save here')
    page.wait_for_selector('[data-slot="1"].used button:not([disabled])')
    vectors = json.loads((WEB / 'tests/data/vectors.json').read_text())['setups']['slots']
    for n, why in ((3, '808 kit'), (4, 'program 5')):
        path = pathlib.Path(tempfile.mkdtemp()) / 'new.json'
        path.write_text(json.dumps({'format': 'virtualizer-303/setup', 'version': 1, 'slot': 2, 'name': '', 'bytes': vectors[n]['bytes']}))
        page.set_input_files('[data-slot="2"] input[type=file]', path)
        until(page, f"document.querySelector('#toast').textContent.includes('{why}')")
    assert not page.locator('[data-slot="2"].used').count()
    # one that a later build left in the unit
    page.evaluate('(b) => M.unit.poke(2, 48 * 3, b).then(() => M.tell("setups"))', list(bytes.fromhex(vectors[4]['bytes'])))
    page.wait_for_selector('[data-slot="3"] >> text=/takes the slot for empty.*program 5/')
    assert not page.locator('[data-slot="3"] button:text-is("Load")').count()
    # the lab: no program 5, the warning about lost writes, and an upload
    tab(page, 'lab')
    saw_synth(page)
    assert not page.locator('#stored-store').is_visible()
    page.click('#draft-load')
    yes(page, 'Upload and run')
    page.wait_for_selector('.dock .piano', timeout=120000)
    page.click('#sc-back')
    until(page, '!M.lab && !M.busy', 20)
    assert page.evaluate('M.program') == 4


def test_focus(page):
    """The keyboard: nothing hides under the drawn keys, one stop for a row of choices, no focus lost, and menus let go."""
    start_demo(page)
    program(page, 1)
    hidden = """() => { const e = document.activeElement, dock = document.querySelector('.dock');
      if (!dock || dock.contains(e) || !e.closest('main')) return null;
      const r = (e.closest('.ctl') ?? e).getBoundingClientRect(), d = dock.getBoundingClientRect();
      return getComputedStyle(dock).position === 'sticky' && r.bottom > d.top + 1 || r.bottom > innerHeight + 1 ? `${e.outerHTML.slice(0, 80)} ${r.bottom} ${d.top}` : null; }"""
    for height in (700, 768, 800, 855, 870, 900):
        page.set_viewport_size({'width': 1280, 'height': height})
        for name in ('play', 'sequencer'):
            tab(page, name)
            page.evaluate('scrollTo(0, 0)')
            page.wait_for_timeout(100)
            stops = 0
            for _ in range(50):
                page.keyboard.press('Tab')
                where = page.evaluate(hidden)
                assert not where, f'{name} at {height}: {where}'
                if page.evaluate("!!document.activeElement.closest('.dock')"):
                    break
                stops += page.evaluate("document.activeElement.getAttribute('role') === 'radio' && !!document.activeElement.closest('.programs, .thumbs')")
            assert stops == {'play': 1, 'sequencer': 2}[name], (name, stops)
    page.set_viewport_size({'width': 1280, 'height': 900})
    # the arrows move the focus, Enter chooses
    tab(page, 'play')
    page.locator('[data-program="1"]').focus()
    page.keyboard.press('ArrowRight')
    page.keyboard.press('ArrowRight')
    page.wait_for_timeout(300)
    assert page.evaluate('[document.activeElement.dataset.program, M.program]') == ['3', 1]
    page.keyboard.press('Enter')
    until(page, 'M.program === 3')
    tab(page, 'sequencer')
    page.locator('.pattern.bass [data-pattern="0"]').focus()
    page.keyboard.press('ArrowLeft')
    page.keyboard.press('Space')
    until(page, 'M.sound.values.bassPattern === 8')
    # a number field on Enter, a menu after the mouse: the keys play again
    record(page)
    page.locator('.pattern.bass .number').click()
    page.keyboard.type('12')
    page.keyboard.press('Enter')
    page.keyboard.press('a')
    page.wait_for_timeout(100)
    assert [m[1:3] for m in sent(page) if m[1] == 0x90] == [[0x90, 36]]
    program(page, 0)
    tab(page, 'play')
    menu = page.locator('[data-param=delaySync] select')
    menu.focus()
    menu.dispatch_event('pointerdown')
    menu.select_option(label='1/8')
    assert page.evaluate('document.activeElement === document.body')
    menu.focus()
    menu.dispatch_event('keydown', {'key': 'ArrowDown'})
    menu.select_option(label='1/4')
    assert page.evaluate("document.activeElement.tagName") == 'SELECT', 'chosen with the keyboard: the focus stays'
    # the setups view gives the focus back after a job
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="1"] button:not([disabled])')
    mine = "document.activeElement.closest('[data-slot]')?.dataset.slot + document.activeElement.textContent"
    page.locator('[data-slot="1"] >> text=Save here').focus()
    page.keyboard.press('Enter')
    until(page, f"document.querySelector('[data-slot=\"1\"].used') && {mine} === '1Save here'")
    page.locator('[data-slot="1"] >> text=Erase').focus()
    page.keyboard.press('Enter')
    yes(page, 'Erase')
    until(page, f"document.querySelector('[data-slot=\"1\"]:not(.used)') && {mine} === '1Save here'")


def test_reasons(page):
    """What most controls of a group have in common is said once, in the heading."""
    start_demo(page)
    program(page, 2)
    page.wait_for_timeout(300)
    group = page.locator('.group.main')
    assert group.inner_text().count('Only in programs 0, 1 and 3.') == 1, group.inner_text()
    assert 'Only in programs 0, 1 and 3.' in group.locator('h2').inner_text() and 'Only in program 0.' in group.locator('[data-param=waveform]').inner_text()
    channel(page, 2, '1')
    assert group.inner_text().count('The drums have the same MIDI channel') == 0 or group.locator('h2 .reason').inner_text()
    program(page, 1)
    page.wait_for_timeout(300)
    assert group.inner_text().count('The drums have the same MIDI channel') == 1, group.inner_text()


def test_setup_names(page):
    """Two slots with the same sound have names of their own."""
    start_demo(page)
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    for slot in (0, 1):
        page.wait_for_selector(f'[data-slot="{slot}"] button:not([disabled])')
        page.click(f'[data-slot="{slot}"] >> text=Save here')
        page.wait_for_selector(f'[data-slot="{slot}"].used')

    def names():
        tab(page, 'help')
        tab(page, 'setups')
        page.wait_for_timeout(200)
        return [page.input_value(f'[data-slot="{s}"] input[type=text]') for s in (0, 1)]

    def name(slot, to):
        page.fill(f'[data-slot="{slot}"] input[type=text]', to)
        page.keyboard.press('Enter')

    page.wait_for_selector('[data-slot="1"] button:not([disabled])')
    name(0, 'One')
    assert names() == ['One', '']
    name(1, 'Two')
    assert names() == ['One', 'Two']
    name(0, '')
    assert names() == ['', 'Two']


def test_notes_end(page):
    """Notes that this page has on end when it lets go of the unit."""
    start_demo(page)
    record(page)
    page.evaluate('window.log = window.sent')
    page.keyboard.down('a')
    page.wait_for_timeout(60)
    page.click('#disconnect')
    page.keyboard.up('a')
    assert [m[1:] for m in page.evaluate('window.log')] == [[0x90, 36, 90], [0x80, 36, 0]]
    start_demo(page)
    record(page)
    page.keyboard.down('s')
    page.wait_for_timeout(60)
    page.evaluate("dispatchEvent(new Event('pagehide'))")
    assert [m[1:] for m in sent(page)] == [[0x90, 38, 90], [0x80, 38, 0]]
    page.evaluate("dispatchEvent(new Event('pagehide'))")
    assert not sent(page), 'nothing on, nothing sent'


def lose(page, after):
    """From now on the unit does not hear EEPROM writes, after so many of them."""
    page.evaluate("""(n) => { const { port } = M.unit; const send = port.send.bind(port); window.lost = true;
      port.send = (b) => { if (window.lost && b[0] === 0xF0 && b[7] === 2 && b[8] === 2 && n-- <= 0) return; send(b); }; }""", after)


def eeprom(page):
    return page.evaluate('M.unit.peek(2, 0, 774).then((b) => [...b])')


def test_lab_remove_breaks_off(page):
    """Removing an installed program breaks off: the setups are offered on the next visit, and come back."""
    start_demo(page)
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    page.click('[data-slot="2"] >> text=Save here')
    page.wait_for_selector('[data-slot="2"].used')
    before = eeprom(page)
    tab(page, 'lab')
    saw_synth(page)
    page.click('#install')
    with page.expect_download(timeout=120000) as d:
        yes(page, 'Install')
    backup = pathlib.Path(tempfile.mkdtemp()) / 'backup.json'
    d.value.save_as(backup)
    until(page, 'M.installed && !M.busy')
    assert not page.is_visible('.notice.alert')
    lose(page, 10)
    page.click('#uninstall')
    page.wait_for_selector('.notice.alert >> text=broke off', timeout=60000)
    until(page, '!M.busy')
    page.click('#disconnect')
    start_demo(page)
    page.wait_for_selector('.notice.alert >> text=/Saw synth/')
    assert page.evaluate('[M.installed, M.pending.belongs]') == [False, True]
    page.click('.notice >> text=Put the setups back')
    until(page, '!M.needsRepair && !M.busy', 60)
    assert eeprom(page) == before and not page.is_visible('.notice.alert')
    assert page.evaluate("[localStorage.getItem('demo:virtualizer-303.dsp.installed'), localStorage.getItem('demo:virtualizer-303.dsp.pending')]") == [None, None]
    # nothing kept is no success
    page.evaluate("() => { M.needsRepair = true; M.pending = { time: '', program: 'x', belongs: true, damaged: false }; M.tell('notice'); }")
    page.click('.notice >> text=Put the setups back')
    until(page, "document.querySelector('#toast').textContent.includes('no setups to put back')")
    # the file works at any time
    page.wait_for_timeout(300)
    tab(page, 'lab')
    page.evaluate('M.unit.setups.erase(2)')
    page.set_input_files('#backup-file', backup)
    yes(page, 'Overwrite the setups')
    until(page, "!M.busy && document.querySelector('#toast').textContent.includes('of the file are in the unit')", 60)
    assert eeprom(page) == before
    # but a program 5 that was stored since then stays
    page.click('[data-program=\"template\"] [data-do=edit]')
    until(page, "document.querySelector('#draft-name').value !== 'Saw synth'")
    store(page)
    until(page, "document.querySelector('#toast').textContent.includes('is stored and runs as program 5')", 60)
    until(page, '!M.busy')
    five = page.evaluate('M.unit.peek(2, 0x180, 616).then((b) => [...b])')
    page.evaluate('M.unit.setups.erase(2)')
    page.set_input_files('#backup-file', backup)
    page.wait_for_selector('dialog >> text=stays as it is')
    yes(page, 'Overwrite the setups')
    until(page, "!M.busy && document.querySelector('#toast').textContent.includes('Program 5 is as before')", 60)
    assert eeprom(page)[:0x180] == before[:0x180] and page.evaluate('M.unit.peek(2, 0x180, 616).then((b) => [...b])') == five
    page.click('#stored-remove')
    yes(page, 'Remove')
    until(page, 'M.user === null && !M.busy')
    page.set_input_files('#backup-file', backup)
    yes(page, 'Overwrite the setups')
    until(page, "!M.busy && document.querySelector('#toast').textContent.includes('of the file are in the unit')", 60)
    assert eeprom(page) == before
    # setups left behind by an earlier page: offered too
    page.evaluate("""(text) => { const b = JSON.parse(text); delete b.format; localStorage.setItem('demo:virtualizer-303.dsp.installed', JSON.stringify(b)); }""", backup.read_text())
    page.evaluate("""() => { const b = JSON.parse(localStorage.getItem('demo:virtualizer-303.dsp.installed'));
      const image = Array.from(b.image.slice(0, 80).match(/../g), (x) => parseInt(x, 16)); return M.unit.poke(2, 0, image); }""")
    page.click('#disconnect')
    start_demo(page)
    page.click('.notice.alert >> text=Put the setups back')
    until(page, '!M.leftOver && !M.busy', 60)
    assert eeprom(page) == before


def test_lab_bad_program(page):
    """A program that does not take its values is taken out again; if that fails there is a way back."""
    start_demo(page)
    program(page, 3)
    tab(page, 'lab')
    saw_synth(page)
    garble(page, 'bits')
    page.click('#draft-load')
    yes(page, 'Upload and run')
    until(page, "document.querySelector('#toast').textContent.includes('does not take its values')", 90)
    assert 'The 303 is back' in toast(page), toast(page)
    until(page, '!M.busy')
    assert page.evaluate('[M.lab, M.needsRepair, M.program]') == [None, False, 3]
    # and when the way back is cut too
    page.evaluate("() => { window.kept = M.unit.programChange; M.unit.programChange = async () => { throw new Error('cut'); }; }")
    page.click('#draft-load')
    yes(page, 'Upload and run')
    until(page, "document.querySelector('#toast').textContent.includes('still loaded')", 90)
    until(page, '!M.busy')
    until(page, "M.loader.runs.is === 'ours'")                                  # the unit's next answer says that it is still in
    page.wait_for_selector('#sc-runs >> text=Saw synth')
    assert page.is_enabled('#sc-back')
    assert 'Sound code: Saw synth' in text(page, '#program')
    page.evaluate('() => { window.garble = false; M.unit.programChange = window.kept; }')
    page.click('#sc-back')
    until(page, '!M.lab && !M.busy', 20)
    # cancelled, with the line cut before the setups were back
    page.click('#draft-load')
    yes(page, 'Upload and run')
    page.wait_for_selector('#sc-step >> text=Writing the program', timeout=20000)
    page.wait_for_timeout(500)
    lose(page, 0)
    page.click('#sc-stop')
    until(page, "document.querySelector('#toast').textContent.length > 0 && M.needsRepair && !M.busy", 60)
    assert 'as before' not in toast(page), toast(page)
    page.evaluate('() => { window.lost = false; }')
    page.click('.notice >> text=Put the setups back')
    until(page, '!M.needsRepair && !M.busy', 60)





def test_storage_blocked(page):
    """A browser that keeps no site data: the demo unit starts all the same, and nobody claims that an upload broke off."""
    page.evaluate("Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } })")
    start_demo(page)
    page.wait_for_timeout(300)
    assert not page.evaluate('M.needsRepair') and not page.is_visible('.notice')
    tab(page, 'setups')
    page.wait_for_selector('[data-slot="0"] button:not([disabled])')
    tab(page, 'lab')
    saw_synth(page)
    page.click('#draft-load')
    yes(page, 'Upload and run')
    until(page, "document.querySelector('#toast').textContent.includes('does not let the page keep data')")


























def test_duo_and_picks(page):
    """Program 6 has two kits on the desk in turn, 7 to 10 are chosen like the others, and the words under the display say it."""
    start_demo(page)
    page.click('[data-program="6"]')
    until(page, 'M.program === 6')
    tab(page, 'drums')
    assert page.get_attribute('[data-side=R]', 'aria-checked') == 'true'
    record(page)
    page.click('.pad[data-voice=kick]')
    page.click('[data-side=L]')
    page.click('.pad[data-voice=kick]')
    assert [m[1:3] for m in sent(page)] == [[0x99, 36], [0x90, 36]], sent(page)
    drag(page, knob(page, '808l.snare.tune'), 0, -40)
    page.wait_for_timeout(300)
    assert sent(page)[-1][1:3] == [0xB0, 25] and page.locator('[data-param="808l.snare.tune"] .cc').inner_text() == 'CC 25'
    tab(page, 'sequencer')
    assert '808 drums' in text(page, '.pattern.bass h2') and page.locator('.pattern.bass .hit').count() == 64
    tab(page, 'drums')
    assert page.get_attribute('[data-side=L]', 'aria-checked') == 'true', 'the kit on the desk is forgotten'
    tab(page, 'play')
    for n, name in ((10, 'Gated input'), (9, 'Input effect'), (8, '303 square + 808'), (0, '303')):
        page.click(f'[data-program="{n}"]')
        until(page, f"M.pick === {n} && document.querySelector('#program').textContent === 'Program {n}: {name}'")
        until(page, f"document.querySelector('[data-program=\"{n}\"]').ariaChecked === 'true'")
    page.click('[data-key="ENGINE L"]')
    until(page, "document.querySelector('#says').textContent === 'Program 0: 303'")
    page.click('[data-key="EQ HI"]')
    until(page, "document.querySelector('#says').textContent === 'Page rE: Resonance (CC 71)'")


def test_another_firmware_after_silence(page):
    """The unit falls silent and something else answers: the page lets go of it, and has sent nothing but a ping."""
    start_demo(page)
    page.evaluate("""() => { const { port } = M.unit; const { send } = port; window.quiet = true; window.out = []; M.unit.timeout = 100;
      port.send = (b) => { if (window.quiet) return; window.out.push(b[0] === 0xF0 ? b[7] : 'short'); send.call(port, b); }; }""")
    page.wait_for_selector('#trouble-away')
    garble(page, 'other')
    page.keyboard.press('a')
    page.evaluate('() => { window.quiet = false; }')
    page.wait_for_selector('#trouble >> text=Another firmware answers now')
    assert set(page.evaluate('window.out')) == {0}, page.evaluate('window.out')


# A Web MIDI with one interface, behind which something answers a ping as MODE says: another firmware, or nobody.
FAKE = """
(() => {
  const port = (type) => Object.assign(new EventTarget(), { type, name: 'Desk', id: type, state: 'connected', connection: 'closed', open: async () => {}, close: async () => {} });
  const input = port('input'), output = port('output');
  window.heard = [];
  output.send = (b) => {
    window.heard.push(b[7]);
    if (%s && b[7] === 0) { const e = new Event('midimessage'); e.data = Uint8Array.of(0xF0, 0, 0x20, 0x32, 0, 7, 8, 0x40, 2, 0, 5, 0, 0xF7); input.dispatchEvent(e); }
  };
  window.fakeMidi = Object.assign(new EventTarget(), { inputs: new Map([['input', input]]), outputs: new Map([['output', output]]), sysexEnabled: true });
})();
"""


def connect(page):
    page.click('#mine')
    page.wait_for_selector('#port-output')
    if not page.input_value('#port-output'):
        page.select_option('#port-output', 'output')
        page.select_option('#port-input', 'input')


def test_other_firmware(page):
    connect(page)
    page.wait_for_selector('#trouble >> text=This unit has another firmware')
    assert '2.00' in page.inner_text('#trouble') and set(page.evaluate('heard')) == {0}


test_other_firmware.midi = FAKE % 'true'


def test_silence(page):
    """Nobody answers: whatever an impatient owner presses, only pings go out, three every two seconds and no more."""
    connect(page)
    page.locator('.wheel').focus()
    for _ in range(4):
        page.keyboard.press('ArrowUp')
        page.mouse.wheel(0, 200)
    page.evaluate("M.turnWheel(3); M.pressKey('STORE'); M.noteOn(40, 90)")
    page.keyboard.press('a')
    page.wait_for_selector('#trouble >> text=No answer from the unit')
    page.wait_for_timeout(4500)
    said = page.evaluate('heard')
    assert set(said) == {0} and 6 <= len(said) <= 9, said


test_silence.midi = FAKE % 'false'


def test_refused(page):
    page.click('#mine')
    page.wait_for_selector('#message >> text=did not allow MIDI')
    assert page.is_visible('#card-demo')


def test_every_tab(page):
    """Every tab fits its window, and every control has a name; at each program, since they show different things."""
    start_demo(page)
    labels = 0
    for width, number in ((1000, 4), (1280, 0), (1920, 2), (820, 6), (560, 1), (390, 4)):
        page.set_viewport_size({'width': width, 'height': 900})
        program(page, number)
        for name in TABS:
            tab(page, name)
            page.wait_for_timeout(120)
            over = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
            assert over <= 0, f'{name} is {over} px too wide at {width}'
            nameless = page.evaluate('''() => [...document.querySelectorAll('button, select, input, textarea, [role=slider], [role=spinbutton]')]
              .filter((e) => e.checkVisibility() && !(e.textContent.trim() || e.ariaLabel || e.placeholder || e.labels?.length
                || document.getElementById(e.getAttribute('aria-labelledby'))?.textContent.trim())).map((e) => e.outerHTML.slice(0, 120))''')
            assert not nameless, (name, nameless)
            cut = page.evaluate("""() => [...document.querySelectorAll('#view .value, #view .label, .keys b, .keys span')].filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent)""")
            assert not cut, (name, width, cut)
            labels += page.locator('#view .untested').count()
    assert labels


def test_old_addresses(page):
    """The addresses that the page has always had lead to the right tab, also when they are typed later, and Back works."""
    home = page.url.split('#')[0]
    for old, now in {'play': 'play', 'drums': 'drums', 'sequencer': 'sequencer', 'modulation': 'modulation', 'setups': 'setups', 'lab': 'lab', 'midi': 'log', 'install': 'firmware', 'help': 'help'}.items():
        page.goto('about:blank')
        page.goto(f'{home}#{old}')
        page.wait_for_selector(f'#tab-{now}[aria-selected=true]')
        assert page.url.endswith(f'#{now}'), page.url
    page.evaluate("location.hash = '#install'")
    page.wait_for_selector('#tab-firmware[aria-selected=true]')
    page.go_back()
    page.wait_for_selector('#tab-help[aria-selected=true]')


def test_phone(page):
    """A narrow screen without Web MIDI: the demo unit comes first, and the keys are wide enough for a finger, which turns a knob without scrolling the page."""
    page.set_viewport_size({'width': 390, 'height': 844})
    page.add_init_script('delete Navigator.prototype.requestMIDIAccess')
    page.reload()
    box = page.locator('#demo').bounding_box()
    assert box['y'] + box['height'] < 844, f'the button is at {box["y"]:.0f}'
    start_demo(page)
    assert page.locator('.pk.white').first.bounding_box()['width'] > 38
    page.click('[aria-label="Octave up"]')
    assert page.locator('.pk').first.get_attribute('data-note') == '48'
    dial = knob(page, 'cutoff')
    dial.scroll_into_view_if_needed()
    box, before, top = dial.bounding_box(), int(dial.get_attribute('aria-valuenow')), page.evaluate('scrollY')
    touch = page.context.new_cdp_session(page)
    x, y = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    touch.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
    for i in range(1, 9):
        touch.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y - 8 * i}]})
    touch.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    until(page, 'M.touched.size === 0')
    after = int(dial.get_attribute('aria-valuenow'))
    assert after > before + 30 and ram(page, 0x24) == after and page.evaluate('scrollY') == top, (before, after, page.evaluate('scrollY') - top)
    page.set_viewport_size({'width': 1280, 'height': 900})
    until(page, "document.querySelectorAll('.pk.white').length === 22")


def test_log(page):
    """What goes out, in hex and in words, without the page's own reads unless asked."""
    start_demo(page)
    tab(page, 'log')
    page.evaluate("() => { M.set('resonance', 101); M.noteOn(33, 110); }")
    until(page, "document.querySelector('.log')?.textContent.includes('Filter, resonance: 80 %')")
    log = page.inner_text('.log')
    assert 'B0 47 65' in log and 'note on A1, velocity 110' in log and 'read' not in log, log
    page.check('#polls')
    until(page, "document.querySelector('.log').textContent.includes('holds')")
    page.wait_for_timeout(1500)
    assert page.evaluate('M.log.size') <= 2048


def test_firmware(page):
    """From a unit with its original firmware to the new one and back, on the make-believe unit, with what can go wrong."""
    page.click('#stock')
    page.click('#fw-demo')
    page.click('#next')
    page.check('#fw-risk')
    page.click('#next')
    said = lambda what, kind='bad': page.wait_for_selector(f'#fw-result.{kind} >> text={what}')  # noqa: E731
    page.select_option('#fw-trouble', 'silent')
    page.click('#fw-read')
    said('Nothing answered')
    page.select_option('#fw-trouble', 'cut')
    page.click('#fw-read')
    said('not whole')
    page.select_option('#fw-trouble', 'none')
    with page.expect_download() as d:
        page.click('#fw-read')
    dump = pathlib.Path(d.value.path()).read_bytes()
    assert d.value.suggested_filename.startswith('demo-not-for') and len(dump) == 1184 and dump[:4] == bytes((0xF0, 0, 0x20, 0x32))
    said('was read and checked', 'good')
    page.check('#fw-own')
    page.click('#next')
    for name in ('dsp1000p-303-3.03-27c512.bin', 'dsp1000p-303-3.03-27c256.bin'):
        with page.expect_download() as d:
            page.click(f'text=Save {name}')
        assert pathlib.Path(d.value.path()).read_bytes() == (WEB.parent / 'firmware' / name).read_bytes(), name
    page.check('#fw-burned')
    page.click('#next')
    page.click('#fw-fitted')
    page.click('#next')
    page.click('#fw-ask')
    said('Firmware 3.03 answers', 'good')
    # the chip isn't in after all
    page.click('#back')
    page.uncheck('#fw-fitted')
    assert page.is_disabled('#next')
    # on a real unit nothing of the make-believe one is left, and a reload keeps how far its owner got
    page.click('#fw-mine')
    page.click('#next')
    page.check('#fw-risk')
    page.click('#next')
    assert page.is_disabled('#fw-read')
    page.check('#fw-own')
    page.click('#next')
    page.reload()
    page.wait_for_selector('#step-file[aria-current=step]')
    # and back, from Help
    tab(page, 'help')
    page.click('#help-back')
    page.wait_for_selector('#way-off:checked')
    page.click('#fw-demo')
    for tick in (None, 'risk', 'own', 'fitted'):
        if tick:
            page.check(f'#fw-{tick}')
        page.click('#next')
    page.set_input_files('#fw-backup', {'name': 'x.syx', 'mimeType': 'application/octet-stream', 'buffer': dump[:900]})
    said('not a memory dump')
    assert not page.locator('#fw-restore').count()
    page.set_input_files('#fw-backup', {'name': 'mine.syx', 'mimeType': 'application/octet-stream', 'buffer': dump})
    said('mine.syx is a whole dump', 'good')
    page.click('#fw-restore')
    yes(page, 'Send')
    said('The file is sent', 'good')
    assert page.evaluate('virtualizer.stock.demo.restored.length') == 1024
    # while the page has a unit, the steps for a real one wait
    start_demo(page)
    tab(page, 'firmware')
    page.click('#fw-mine')
    for tick in (None, 'risk', 'own', 'fitted'):
        if tick:
            page.check(f'#fw-{tick}')
        page.click('#next')
    page.set_input_files('#fw-backup', {'name': 'mine.syx', 'mimeType': 'application/octet-stream', 'buffer': dump})
    page.wait_for_selector('#fw-connected')
    assert page.is_disabled('#fw-restore')


def test_strangers_texts(page):
    """The texts of a program file only ever become text; and a file with faults can be put right in the editor."""
    start_demo(page)
    tab(page, 'lab')
    page.wait_for_selector('[data-program=template]')
    bad = '<img src=x onerror=hurt=1>'
    file = json.loads((WEB / 'assets/programs/saw-synth.json').read_text())
    short = '<img src=x>'
    file.update(name=bad, author=bad, notes=bad)
    for c in file['controls']:
        c.update(label=short, help=bad)
    page.set_input_files('#sc-file', {'name': f'{bad}.json', 'mimeType': 'application/json', 'buffer': json.dumps(file).encode()})
    page.wait_for_selector('#sc-file-said')
    assert 'nothing wrong was found' in page.inner_text('#sc-file-said'), page.inner_text('#sc-own')
    card = page.locator('section[data-program^=file-]')
    assert bad in card.inner_text() and not page.evaluate("!!document.querySelector('#view img, #view section img')")
    card.locator('[data-do=edit]').click()
    until(page, f"document.querySelector('#draft-name').value.startsWith('<img')")
    file['source'] = ['sack c(1d)']
    page.set_input_files('#sc-file', {'name': 'broken.json', 'mimeType': 'application/json', 'buffer': json.dumps(file).encode()})
    page.wait_for_selector('#sc-own .error')
    page.click('#file-edit')
    page.wait_for_selector('#draft-said.bad')
    assert page.input_value('#draft-source') == 'sack c(1d)' and not page.evaluate('window.hurt')


def main() -> int:
    only = ' '.join(sys.argv[1:])
    address = f'{serve(WEB.parent)}/web/dist/index.html'
    ran = failed = 0
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome', headless=True, args=['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'])
        for name, test in [(n[5:], t) for n, t in globals().items() if n.startswith('test_')]:
            if only not in name:
                continue
            ran += 1
            start = time.time()
            page = browser.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True).new_page()
            page.set_default_timeout(15000)
            page.add_init_script(BEFORE + getattr(test, 'midi', ''))
            problems: list[str] = []
            page.on('console', lambda m, to=problems: to.append(m.text) if m.type in ('error', 'warning') else None)
            page.on('pageerror', lambda e, to=problems: to.append(str(e)))
            page.on('request', lambda r, to=problems: to.append(f'elsewhere: {r.url}') if not r.url.startswith((address.rsplit('/', 1)[0], 'blob:', 'data:', 'about:')) else None)
            page.goto(address)
            page.wait_for_selector('#card-demo')
            try:
                note = test(page) or ''
                assert not problems, f'the console says: {problems}'
                print(f'ok   {name} ({time.time() - start:.1f} s) {note}', flush=True)
            except Exception as e:  # one test's failure must not hide the others
                failed += 1
                print(f'FAIL {name}: {type(e).__name__}: {e}\n     line {e.__traceback__.tb_next.tb_lineno if e.__traceback__.tb_next else 0}; console: {problems}', flush=True)
            page.context.close()
        browser.close()
    print(f'{ran} tests, {failed} failed')
    return 1 if failed or not ran else 0


if __name__ == '__main__':
    sys.exit(main())
