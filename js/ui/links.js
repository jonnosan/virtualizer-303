/** Links out of the app, all in one place. Only the app's own folder is on the web server, so the documents are read on GitHub.
 *  @module ui/links */
const REPO = 'https://github.com/jonnosan/virtualizer-303';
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
