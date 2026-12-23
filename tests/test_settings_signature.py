"""The settings bytes of the EEPROM (0x3E8-0x3EB, 0x3F8, 0x3F9) count only with this firmware's signature at 0x3FA; without it they are
set right at the first start, whatever another firmware left there."""
import random

import pytest

import emu51
from test_fw303 import boot, built, eeprom, image, power_on  # noqa: F401

SIG = b'\x33\xCC'


def after(image, ee, ms=1200):
    b = power_on(image, bytes(ee))
    b.run_ms(ms)
    return b


def unsigned(settings, start=0xFF, drum=0xFF):
    ee = bytearray(eeprom(settings=bytes(settings), marker=start))
    ee[0x3F9] = drum
    ee[0x3FA:0x3FC] = b'\xFF\xFF'
    return ee


@pytest.mark.parametrize('settings,start,drum,want', [
    ((0, 1, 0, 0), 0x00, 0, (1, 10)), ((255, 255, 255, 255), 0xFF, 0xFF, (1, 10)), ((7, 0, 3, 2), 0xA3, 16, (7, 16)),
    ((16, 0, 2, 0), 0x12, 1, (16, 1)), ((17, 9, 9, 9), 0, 17, (1, 10)), ((1, 0, 1, 1), 0xFF, 12, (1, 12))])
def test_first_start(image, settings, start, drum, want):
    ee = unsigned(settings, start, drum)
    b = after(image, ee)
    m = b.ee.mem
    assert (m[0x3E8], m[0x3F9]) == want and m[0x3EA] == m[0x3EB] == 1 and m[0x3F8] == 0xFF and bytes(m[0x3FA:0x3FC]) == SIG
    assert (b.iram[0x39], b.iram[0x3A], b.iram[0x3B], b.iram[0x3C]) == (*want, 1, 1)
    keep = [i for i in range(1024) if i not in (0x3E8, 0x3EA, 0x3EB, 0x3F8, 0x3F9, 0x3FA, 0x3FB)]
    assert all(m[i] == ee[i] for i in keep)                                 # the presets of the original above all
    assert len(b.dsp.loads) >= 2 and b.iram[0x79] == 0                      # and it plays
    again = after(image, bytes(m))
    assert bytes(again.ee.mem) == bytes(m)


def test_signed_settings_stay(image):
    for settings, start in (((0, 5, 0, 0), 0xFF), ((9, 0, 1, 0), 0x00)):
        ee = eeprom(settings=bytes(settings), marker=start)
        b = after(image, ee)
        assert bytes(b.ee.mem) == ee and b.iram[0x39] == settings[0]


def test_a_whole_eeprom_of_anything(image):
    r = random.Random(1)
    for _ in range(6):
        ee = bytes(r.randrange(256) for _ in range(1024))
        b = after(image, ee)
        m = b.ee.mem
        assert 1 <= m[0x3E8] <= 16 and 1 <= m[0x3F9] <= 16 and bytes(m[:0x3E8]) == ee[:0x3E8] and bytes(m[0x3FA:0x3FC]) == SIG


def test_power_lost_on_the_way(image):
    """Cut anywhere: the next start finishes it."""
    ee = unsigned((0, 1, 0, 0), 0x00, 0)
    done = bytes(after(image, ee).ee.mem)
    seen = set()
    for ms in range(1, 70, 3):
        cut = bytes(after(image, ee, ms).ee.mem)
        seen.add(cut)
        assert bytes(after(image, cut, 400).ee.mem) == done, ms
    assert len(seen) > 4


def test_one_bad_read_costs_nothing(image, monkeypatch):
    ee = eeprom(settings=bytes((9, 0, 0, 0)), marker=0xFF)
    b = power_on(image, ee)
    first = [True]
    mem = b.ee.mem

    class Flaky(bytearray):
        def __getitem__(self, i):
            if i == 0x3FA and first[0]:
                first[0] = False
                return 0xFF
            return super().__getitem__(i)
    b.ee.mem = Flaky(mem)
    b.run_ms(500)
    assert not first[0] and bytes(b.ee.mem) == ee


def test_a_write_that_was_lost(image):
    """Nothing is signed that did not hold; the next start does it again."""
    ee = unsigned((0, 1, 0, 0), 0x00, 0)
    done = bytes(after(image, ee).ee.mem)

    class Deaf(bytearray):
        def __setitem__(self, i, v):
            if i != self.at:
                super().__setitem__(i, v)
    for at in (0x3E8, 0x3EA, 0x3EB, 0x3F8, 0x3F9):
        b = power_on(image, bytes(ee))
        b.ee.mem = Deaf(ee)
        b.ee.mem.at = at
        b.run_ms(1200)
        m = bytes(b.ee.mem)
        assert m[at] == ee[at] and m[0x3FA:0x3FC] == b'\xFF\xFF', hex(at)
        assert bytes(after(image, m).ee.mem) == done
