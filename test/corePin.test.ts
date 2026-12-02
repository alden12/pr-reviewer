/**
 * The reviewer's dependency on core must take core's own version, or Yarn installs the published attraverso instead of
 * linking the workspace (cloud's `corePin.test.ts` has the story). Cloud pins it exactly; the reviewer is published,
 * so it takes a range, since an exact pin would make every reviewer release depend on whatever core happens to be, a
 * prerelease included. It starts at 1.0's first prerelease, which ranges skip unless they name it: the judge step edits
 * the Review rules as a context item, which 0.x keeps as a section (decided in #194's review: only Alden runs the
 * reviewer, so it may require 1.0 for a while).
 *
 * Only in the monorepo: the public mirror (DIST-1) has no `../core`, so there is no workspace to pin to. The manifests
 * are read inside the test, since vitest still runs a skipped suite's body to collect it.
 */
import { existsSync, readFileSync } from "node:fs";
import semver from "semver";
import { describe, expect, it } from "vitest";

const manifest = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const inMonorepo = existsSync(new URL("../../core/package.json", import.meta.url));

describe.skipIf(!inMonorepo)("the reviewer's pin on core", () => {
  it("takes core's version, so Yarn links the workspace rather than fetching the published package", () => {
    const core = manifest("../../core/package.json") as { version: string };
    const reviewer = manifest("../package.json") as { dependencies: Record<string, string> };
    expect(semver.satisfies(core.version, reviewer.dependencies.attraverso!)).toBe(true);
  });

  it("takes 1.0's first prerelease, where Review rules is an item, and no 0.x core, where it is a section", () => {
    const reviewer = manifest("../package.json") as { dependencies: Record<string, string> };
    expect(semver.satisfies("1.0.0-alpha.0", reviewer.dependencies.attraverso!)).toBe(true);
    expect(semver.satisfies("0.10.0", reviewer.dependencies.attraverso!)).toBe(false);
  });
});
