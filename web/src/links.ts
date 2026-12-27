/** Links out of the page, all in one place. Only the page's own files are on the web server, so the documents are read on GitHub. @module links */
export const REPO_NAME = 'jonnosan/virtualizer-303';
const REPO = `https://github.com/${REPO_NAME}`;
const FILES = `${REPO}/blob/main`;

export const LINKS = Object.freeze({
  repo: REPO,
  issues: `${REPO}/issues`,
  source: `${FILES}/SOURCE.md`,
  page: `${REPO}/tree/main/web`,
  firmware: `${REPO}/tree/main/firmware`,
  manual: `${FILES}/MANUAL.md`,
  install: `${FILES}/INSTALL.md`,
  licence: `${FILES}/LICENSE`,
  thirdParty: `${FILES}/web/THIRD_PARTY.md`,
  background: 'https://github.com/jonnosan/jtx-undocumented-midi-details/tree/main/dsp1000p',
  dspFormat: `${FILES}/web/docs/dsp-program-format.md`,
});
