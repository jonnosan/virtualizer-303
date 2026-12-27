/** The tabs, and the addresses that they have had before: others link to those. */
export const TABS = [['start', 'Start'], ['play', 'Play'], ['drums', 'Drums'], ['sequencer', 'Sequencer'], ['modulation', 'Modulation'], ['setups', 'Setups'], ['lab', 'Sound code'], ['firmware', 'Firmware'], ['log', 'MIDI log'], ['help', 'Help']]
  .map(([id, name]) => ({ id, name }));
/** From the page before version 6. Its other addresses are the tabs' own still. */
const BEFORE: Record<string, string | undefined> = { '#install': '#firmware', '#midi': '#log' };

/** An address of before becomes the one of now, without a step in the history. Call it before the page is drawn: the frame reads the address after this. */
export function mindOldAddresses() {
  const mind = () => {
    const now = BEFORE[location.hash.toLowerCase()];
    if (now) history.replaceState(null, '', now);
  };
  mind();
  addEventListener('popstate', mind);
}
