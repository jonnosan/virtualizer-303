import { defineConfig } from "vitest/config";
import { panel, POLICY } from "jtx-panel-kit/build/vite.mjs";

// The kit's policy, but for one thing: the page loads files of its own after its start, so connect-src is 'self' and not 'none'. They are the firmware's
// image (for the demo unit and for the files for the chip) and the example programs of the DSP lab. It makes no pictures and no media, so blob: is out.
// The emulated DSP is compiled while it runs (`new Function`). That happens in the demo unit's worker, a file of its own that the page's policy doesn't
// reach, so nothing here has to be loosened for it: without it the demo unit interprets its programs, more slowly.
const policy = POLICY.replace("connect-src 'none'", "connect-src 'self'").replace("img-src 'self' data: blob:", "img-src 'self' data:").replace(" media-src 'self' blob:;", "");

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
