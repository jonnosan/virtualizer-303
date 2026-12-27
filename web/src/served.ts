/** The files that lie beside the page at addresses of their own (vite.config.ts), found from the page wherever it is served: at the address itself, under
 *  /next/, or in any folder. */
export const FIRMWARE_IMAGE = 'assets/firmware-3.03-plain.bin';
/** The DSP lab's examples; index.json lists the others. */
export const PROGRAMS_FOLDER = 'assets/programs/';

export const served = (path: string) => new URL(path, document.baseURI).href;
