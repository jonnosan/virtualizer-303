"""Run every test of this app: each tests/test_*.py, one after the other.

    uv run --no-project --with playwright python tests/run.py

Needs Chrome. No MIDI device is used: the tests talk to the demo unit and to stand-ins. Exit status 0 = all passed.
Many tests run against the clock. On a shared machine (CI is set) a file that fails gets a second try.
"""
from __future__ import annotations

import os
import pathlib
import subprocess
import sys


def main() -> int:
    failed = []
    tries = 2 if os.environ.get('CI') else 1
    for path in sorted(pathlib.Path(__file__).resolve().parent.glob('test_*.py')):
        print(f'---- {path.name}', flush=True)
        for n in range(tries):
            if n:
                print(f'---- {path.name} again', flush=True)
            if not subprocess.run([sys.executable, str(path)]).returncode:
                break
        else:
            failed.append(path.name)
    print('FAILED: ' + ', '.join(failed) if failed else 'all passed')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
