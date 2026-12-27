/** The build and publishing of the page (.github/workflows/pages.yml), as far as it can be tried without GitHub. The rules are the kit's, and so are these tests
 *  (jtx-panel-kit/tests/workflow.test.ts): which job may do what, and the step that joins the live page and `next`, run as it stands there. */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const flow = readFileSync("../.github/workflows/pages.yml", "utf8"), body = flow.slice(flow.indexOf("\njobs:\n") + 7);
const jobs = Object.fromEntries(body.split(/^  (?=[a-z]+:$)/m).filter((x) => x.trim()).map((x) => [x.slice(0, x.indexOf(":")), x]));
/** the script of the step that has `mark` in it, as the shell gets it */
const script = (job: string, mark: string) => {
  const step = jobs[job]!.split(/^      - /m).find((s) => s.includes(mark))!, run = /run: \|\n((?: {10}.*\n|\n)+)/.exec(`${step}\n`)![1]!;
  return run.replace(/^ {10}/gm, "");
};

describe("the live page and `next`", () => {
  it("are built on two machines, and only a third, that runs nothing of either, publishes", () => {
    expect(Object.keys(jobs)).toEqual(["live", "next", "join", "deploy"]);
    const runs = (j: string) => /npm |node |npx /.test(jobs[j]!.replace(/#.*/g, ""));
    expect(["live", "next", "join", "deploy"].map(runs)).toEqual([true, true, false, false]);
    expect(Object.keys(jobs).filter((j) => /origin next/.test(jobs[j]!))).toEqual(["next"]);
    expect(Object.keys(jobs).filter((j) => /(pages|id-token|contents): write/.test(jobs[j]!))).toEqual(["deploy"]);
    expect(flow.slice(0, flow.indexOf("\njobs:\n"))).not.toMatch(/^[^#]*: write/m);
    expect(jobs.next).not.toMatch(/^\s*cache:/m); // main would take from it
  });
  it("whatever becomes of `next`, the live page goes on; whatever becomes of main, nothing does", () => {
    expect(jobs.next).toMatch(/^    continue-on-error: true$/m);
    expect(jobs.next).toMatch(/^    timeout-minutes: \d+$/m);
    expect(jobs.join).toMatch(/^    if: .*!cancelled\(\) && needs\.live\.result == 'success'/m);
    expect(jobs.live).not.toMatch(/^    continue-on-error/m);
  });
  const joined = (next: ((dir: string) => void) | "broken" | null, spoil = false) => {
    const tmp = mkdtempSync(join(tmpdir(), "flow-")), at = (...p: string[]) => join(tmp, ...p), put = (f: string, t: string) => (mkdirSync(join(f, ".."), { recursive: true }), writeFileSync(f, t));
    put(at("dist/index.html"), "live"), put(at("dist/CNAME"), "x.example"), mkdirSync(at("live"));
    execFileSync("tar", ["-cf", at("live/live.tar"), "-C", at("dist"), "."]);
    const sum = createHash("sha256").update(readFileSync(at("live/live.tar"))).digest("hex");
    if (spoil) put(at("dist/index.html"), "changed"), execFileSync("tar", ["-cf", at("live/live.tar"), "-C", at("dist"), "."]);
    if (next === "broken") put(at("next/next.tar"), "no archive");
    else if (next) put(at("beta/index.html"), "next"), next(at("beta")), mkdirSync(at("next")), execFileSync("tar", ["-cf", at("next/next.tar"), "-C", at("beta"), "."]);
    if (!spawnSync("sha256sum", ["--version"]).pid) (mkdirSync(at("bin")), writeFileSync(at("bin/sha256sum"), '#!/bin/sh\nexec shasum -a 256 "$@"\n', { mode: 0o755 }));
    const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script("join", "sha256sum")], { env: { ...process.env, PATH: `${process.env.PATH}:${at("bin")}`, RUNNER_TEMP: tmp, SUM: sum }, encoding: "utf8" });
    return { status: r.status, said: r.stdout + r.stderr, site: at("site"), read: (f: string) => readFileSync(at("site", f), "utf8"), files: existsSync(at("site")) ? readdirSync(at("site")).sort() : [] };
  };
  it("joined, `next` stands at /next/ and nowhere else, without an address of its own", () => {
    const r = joined((d) => { writeFileSync(join(d, "CNAME"), "stolen.example"), mkdirSync(join(d, "next")), writeFileSync(join(d, "next/x"), "x"), symlinkSync("/etc/hosts", join(d, "hosts")); });
    expect([r.status, r.files, r.read("index.html"), r.read("CNAME"), r.read("next/index.html"), readdirSync(join(r.site, "next"))], r.said).toEqual([0, ["CNAME", "index.html", "next"], "live", "x.example", "next", ["index.html"]]);
  });
  it("without `next`, or with one that can't be read, the live page is whole", () => {
    for (const next of [null, "broken"] as const) {
      const r = joined(next);
      expect([r.status, r.files, r.read("index.html")], r.said).toEqual([0, ["CNAME", "index.html"], "live"]);
    }
  });
  it("a live page that isn't the one that was built is not published", () => {
    expect(joined(null, true).status).not.toBe(0);
  });
});
it("runs go one after the other from the first step on, so that an older commit is never published over a newer one", () => {
  const top = flow.slice(0, flow.indexOf("\njobs:\n"));
  expect(top).toMatch(/^concurrency:\n {2}group: pages-run-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: false$/m);
  expect(/^ {4}concurrency:\n {6}group: (.+)$/m.exec(jobs.deploy!)?.[1]).toBe("pages"); // the same name would have the two wait for each other
});
it("it works in web/, also while main still has the page of plain files", () => {
  expect(jobs.live).toMatch(/if test -f package\.json; then\n\s+npm ci\n\s+npm run typecheck\n\s+npm test\n\s+npm run build\n\s+else\n\s+python3 make_site\.py dist\n/);
  for (const job of ["live", "next"]) expect(jobs[job]).toMatch(/^\s+cd web$/m);
  expect(jobs.live).toContain("-C web/dist .");
});
