"""Build the firmware from source and check it against the released images: python build.py

Needs Python 3.9 or later and SDCC (sdas8051 and sdld; https://sdcc.sourceforge.net) on the PATH, or its bin folder in the
environment variable SDCC_BIN. Writes to build/:
  dsp1000p-303-3.03-27c512.bin   64 KB for a W27C512 / 27C512: the 32 KB image twice
  dsp1000p-303-3.03-27c256.bin   32 KB for a 27C256
  plain.bin                      the 32 KB as the CPU sees them (not for burning: the board crosses data lines D3 and D4)
  fw303.lst, fw303.sym           the assembler's listing and symbols
Exits with an error when the two images differ from firmware/SHA256SUMS (--no-check: for a changed source).
"""
import argparse
import hashlib
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / 'src/8051'))
import build_fw303  # noqa: E402


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--no-check', action='store_true', help='do not compare with firmware/SHA256SUMS')
    check = not p.parse_args().no_check
    plain, chip, lst, sym = build_fw303.build()
    out = ROOT / 'build'
    out.mkdir(exist_ok=True)
    images = {'dsp1000p-303-3.03-27c512.bin': chip + chip, 'dsp1000p-303-3.03-27c256.bin': chip}
    for name, data in {**images, 'plain.bin': plain}.items():
        (out / name).write_bytes(data)
    (out / 'fw303.lst').write_text(lst)
    (out / 'fw303.sym').write_text(sym)
    end = build_fw303.symbols(sym)['fw_end']
    print(f'code and tables: {end} bytes, {build_fw303.SIZE - end} free of {build_fw303.SIZE}')
    want = {}
    for line in (ROOT / 'firmware/SHA256SUMS').read_text().splitlines():
        digest, name = line.split()
        want[name] = digest
    same = True
    for name, data in images.items():
        digest = hashlib.sha256(data).hexdigest()
        ok = digest == want.get(name)
        same = same and ok
        print(f'{digest}  build/{name}  checksum {sum(data):08X}  ' + ('= the released image' if ok else 'NOT the released image'))
    return 0 if same or not check else 1


if __name__ == '__main__':
    sys.exit(main())
