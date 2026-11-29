import { afterEach, describe, expect, it, vi } from "vitest";
import { cameFrom, reviewHref, writeToken } from "../src/ui/pane.ts";

/** A page at `search`, with a session storage of its own: no DOM here, and these read only the two. */
function at(search: string, stored = new Map<string, string>()) {
  vi.stubGlobal("window", { location: { search, origin: "http://127.0.0.1" } });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  return stored;
}

afterEach(() => vi.unstubAllGlobals());

describe("inside attraverso's viewer", () => {
  it("links a review by name alone, so it opens inside the frame", () => {
    at("?back=%2F");
    expect(reviewHref("a b")).toBe("?review=a%20b");
  });

  it("keeps the viewer it came from, and its write token, after a link inside the frame drops the query", () => {
    const stored = at("?back=%2F%3Ft%3Dsecret%23demo");
    expect(cameFrom()).toBe("/?t=secret#demo");
    at("?review=x", stored);
    expect(cameFrom()).toBe("/?t=secret#demo");
    expect(writeToken()).toBe("secret");
  });

  it("takes only a path on this host as the way back", () => {
    at("?review=x", new Map([["reviewer.back", "//elsewhere.example/"]]));
    expect(cameFrom()).toBeNull();
    expect(writeToken()).toBeNull();
  });
});
