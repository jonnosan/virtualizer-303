/** What must be true of the whole repository, and of the page's files. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { claimRows, claimRowsIn } from 'jtx-panel-kit/core/claims';
import { CLAIMS } from '../src/claims';
import { IMAGES, chipFile, sha256 } from '../src/stock';
import { IMAGE } from './pretend';

const files = execFileSync('git', ['-C', '..', 'ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate'], { encoding: 'utf8' }).split('\n')
  .filter((f) => /\.(tsx?|mjs|css|html|md|json|py|svg|asm|lst|yml|txt)$|\/[^.]*$/.test(f));

it('no file holds a private path, an e-mail address or a word of PRIVATE_WORDS (separated by commas; so that the words themselves are not here)', () => {
  const own = (process.env.PRIVATE_WORDS ?? '').split(',').map((w) => w.trim()).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const words = new RegExp(['[a-z]:[/\\\\]+users[/\\\\]+\\w', '/(?:Users|home)/\\w', '[\\w.+-]+@[\\w-]+\\.[a-z]{2,}', ...own].join('|'), 'i');
  expect(files.length).toBeGreaterThan(80);
  const found = files.flatMap((f) => {
    let text: string;
    try { text = readFileSync(`../${f}`, 'utf8'); } catch { return []; }          // deleted, and not committed yet
    if (text.includes('\r')) return [`${f}: CRLF`];
    const m = words.exec(text.replaceAll('https://github.com/jonnosan/', '').replace(/git\+https:\/\/github\.com\S+/g, '').replace(/uses: \S+@\S+/g, ''));
    return m ? [`${f}: ${m[0]}`] : [];
  });
  expect(found).toEqual([]);
});

it('the README says of each claim what the page says', () => {
  expect(claimRowsIn(readFileSync('README.md', 'utf8'))).toEqual(claimRows(CLAIMS));
});

it('the page has the released firmware, and nobody can install the kit with a key of ours only', async () => {
  const sums = readFileSync('../firmware/SHA256SUMS', 'utf8');
  for (const image of IMAGES) {
    const file = chipFile(IMAGE, image.copies);
    expect(sums).toContain(`${await sha256(file)}  ${image.name}`);
    expect(await sha256(file)).toBe(image.sha256);
    expect(Buffer.compare(readFileSync(`../firmware/${image.name}`), file)).toBe(0);
  }
  for (const f of ['package.json', 'package-lock.json']) expect(readFileSync(f, 'utf8')).not.toContain('git+ssh');
});
