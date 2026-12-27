import { defineConfig } from "vitest/config";
import { panel, POLICY } from "jtx-panel-kit/build/vite.mjs";

// The kit's policy, and a little less: the page makes no pictures and no media, so blob: is out. Everything the page itself needs is in its own code, also the
// firmware's image (for the files for the chip) and the example programs, so it may load nothing at all (connect-src 'none').
// The demo unit's worker is a file of its own, and a page's policy doesn't reach into it: there the image is loaded from its address, and the emulated DSP is
// compiled while it runs (`new Function`). So nothing is loosened for it here. Without compiling, the demo unit interprets its programs, more slowly.
const policy = POLICY.replace("img-src 'self' data: blob:", "img-src 'self' data:").replace(" media-src 'self' blob:;", "");

const config = panel(import.meta.url, {
  policy,
  notices: "./THIRD_PARTY.md",
  // at the addresses that they always had
  files: {
    "assets/": "./assets/*.bin",
    "assets/icon.svg": "./assets/icon.svg",
    "assets/programs/": "./assets/programs/*.json",
    "docs/": "./docs/*.md",
    "CNAME": "./CNAME",
    "LICENSE": "../LICENSE",
    "THIRD_PARTY.md": "./THIRD_PARTY.md",
  },
}) as { server: { fs: { allow: string[] } }; resolve: object };
// the golden tests run the page as it was before version 6 beside this one (tests/golden/old.ts)
if (process.env.OLD_PAGE) config.server.fs.allow.push(process.env.OLD_PAGE);
export default defineConfig(config);
