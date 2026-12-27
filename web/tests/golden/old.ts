/**
 * The page as it was before version 6, run as it is: its bytes were tried on a real unit, so they are what the new code is held to. It isn't in this branch
 * any more. OLD_PAGE names the folder `web/` of a clone at release v3.03 (0edd945); without it these tests are skipped.
 */
import { existsSync } from 'node:fs';

export const OLD = process.env.OLD_PAGE && existsSync(`${process.env.OLD_PAGE}/js/ui/app.js`) ? process.env.OLD_PAGE : null;

/** One of the old page's own modules. */
export const old = (path: string): Promise<any> => import(/* @vite-ignore */ `${OLD}/js/${path}`);
