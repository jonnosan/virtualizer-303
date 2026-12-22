"""Copy what the web server needs, and nothing else, into a new folder: python make_site.py FOLDER

That is index.html, the assets, css, js and docs folders, the two licence files, .nojekyll (GitHub Pages serves the files as they
are) and CNAME (the site's own address). tests/test_site.py tries the result. The gh-pages branch holds it, and GitHub Pages
serves that branch.
"""
import pathlib
import shutil
import sys

WEB = pathlib.Path(__file__).resolve().parent
FOLDERS = ('assets', 'css', 'js', 'docs')
FILES = ('index.html', '.nojekyll', 'CNAME', 'THIRD_PARTY.md')


def make(out: pathlib.Path) -> None:
    out.mkdir(parents=True)
    for name in FOLDERS:
        shutil.copytree(WEB / name, out / name)
    for name in FILES:
        shutil.copy(WEB / name, out / name)
    shutil.copy(WEB.parent / 'LICENSE', out / 'LICENSE')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    make(pathlib.Path(sys.argv[1]))
