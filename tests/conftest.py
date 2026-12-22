"""The tests import the build and the DSP generators from src/."""
import pathlib
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
for folder in ('src/8051', 'src/dsp', 'tests'):
    sys.path.insert(0, str(ROOT / folder))

import emu51  # noqa: E402


@pytest.fixture(autouse=True)
def no_write_is_spoiled():
    """In every test, with every program: the firmware never leaves a coefficient write stuck, which would spoil the next one."""
    emu51.Dsp.all.clear()
    yield
    for d in emu51.Dsp.all:
        if not d.may_stick:
            assert not d.spoiled and not d.stuck, ([(hex(s), hex(w), hex(k)) for s, w, (k, _) in d.spoiled[:8]], d.stuck)
