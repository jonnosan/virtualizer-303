"""The tests import the build and the DSP generators from src/."""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
for folder in ('src/8051', 'src/dsp', 'tests'):
    sys.path.insert(0, str(ROOT / folder))
