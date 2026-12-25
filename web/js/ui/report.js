/** Report a bug: a new issue on GitHub in a new tab, with what we always ask for filled in. The owner sees all of it there before anything
 *  is sent. @module ui/report */
import { LINKS } from './links.js';
import { PAGE_VERSION } from './status.js';
import { h } from './dom.js';

/** The page, the firmware and the browser, for a report or the log's copy. @param {import('./app.js').App} app */
export const about = (app) => [`virtualizer-303 editor, version ${PAGE_VERSION}`,
  app.unit?.firmware ? `firmware ${app.unit.firmware.version} build ${app.unit.firmware.build}${app.demo ? ' (demo unit)' : ''}` : 'no unit connected', navigator.userAgent];

/** @param {import('./app.js').App} app */
export function reportUrl(app) {
  const [page, firmware, browser] = about(app);
  const body = ['**What happened:**', '', '', '**What I expected:**', '', '', '**What I did, step by step:**', '', '',
    '**MIDI log** (on the page: the MIDI log tab, Copy, paste it here):', '', '', '---', `Page: ${page}`, `Firmware: ${firmware}`, `Browser: ${browser}`].join('\n');
  return `${LINKS.issues}/new?body=${encodeURIComponent(body)}`;
}

/** A link whose address is made when it is used, so that it says what is connected then. @param {import('./app.js').App} app */
export function reportLink(app, text = 'Report a bug') {
  const a = /** @type {HTMLAnchorElement} */ (h('a', { class: 'report', href: reportUrl(app), target: '_blank', rel: 'noopener' }, text));
  for (const e of ['pointerdown', 'focus', 'click']) a.addEventListener(e, () => { a.href = reportUrl(app); });
  return a;
}

/** The line under every view. @param {import('./app.js').App} app */
export const footer = (app) => {
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  return [reportLink(app), ' · Source code: ', link(LINKS.source, 'the firmware'), ', ', link(LINKS.page, 'this page')];
};
