/** The firmware's image. It lies beside the page at an address of its own (vite.config.ts), found from the page wherever that is served: at the address itself,
 *  under /next/, or in any folder. The demo unit's worker loads it from there. */
export const FIRMWARE_IMAGE = 'assets/firmware-3.03-plain.bin';
export const served = (path: string) => new URL(path, document.baseURI).href;

/** The same image for the page itself, which may load nothing (its content policy has connect-src 'none'): a part of the page's own code, read when it is wanted. */
export async function firmwareImage(): Promise<Uint8Array> {
  const { default: url } = await import('../assets/firmware-3.03-plain.bin?url&inline');
  return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
}
