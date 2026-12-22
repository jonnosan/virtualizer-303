// @ts-check
/**
 * Locks between the tabs of this page, by the browser's Web Locks. The browser lets go of a lock when its tab closes or reloads, so
 * none is ever left behind. Without Web Locks (an address without https) every lock is free. @module dsp/locks
 */

/** @returns {LockManager|null} */
const manager = () => globalThis.navigator?.locks ?? null;

/**
 * Take a lock that no other tab has. @param {string} name
 * @returns {Promise<(() => Promise<any>)|null>} what lets go of it, done when it can be taken again; null: somebody has it
 */
export function takeLock(name) {
  const locks = manager();
  if (!locks) return Promise.resolve(async () => {});
  return new Promise((resolve) => {
    const held = locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) return void resolve(null);
      return new Promise((release) => { resolve(() => { release(undefined); return held; }); });
    });
    held.catch(() => resolve(async () => {}));  // refused altogether, as storage can be: then there are no locks here
  });
}

/** Whether somebody has a lock now. @param {string} name @returns {Promise<{done: Promise<void>}|null>} done: it is free again */
export async function freeLock(name) {
  const release = await takeLock(name);
  if (release) {
    await release();
    return null;
  }
  return { done: /** @type {LockManager} */ (manager()).request(name, () => {}).then(() => {}, () => {}) };
}
