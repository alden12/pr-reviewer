import { describe, expect, it } from "vitest";
import { readShare, showsProgress } from "../src/ui/readProgress";

describe("readShare", () => {
  // A 1000px file, on an 800px screen.
  it("is the share of the file above the bottom of the screen", () => {
    expect(readShare(0, 1000, 800)).toBe(0.8);
    expect(readShare(-100, 1000, 800)).toBe(0.9);
  });

  it("is full as soon as the file's bottom is on screen, and stays full past it", () => {
    expect(readShare(-200, 1000, 800)).toBe(1);
    expect(readShare(-900, 1000, 800)).toBe(1);
    expect(readShare(-200.2, 1000.4, 800)).toBe(1); // a fraction of a pixel short still counts
  });

  it("is empty before the file reaches the screen", () => {
    expect(readShare(900, 1000, 800)).toBe(0);
  });

  it("is full for a file that fits on screen, and for one with no height", () => {
    expect(readShare(100, 300, 800)).toBe(1);
    expect(readShare(100, 0, 800)).toBe(1);
  });
});

describe("showsProgress", () => {
  it("shows a bar only on a file taller than the screen", () => {
    expect(showsProgress(1000, 800)).toBe(true);
    expect(showsProgress(800, 800)).toBe(false);
    expect(showsProgress(300, 800)).toBe(false);
  });
});
