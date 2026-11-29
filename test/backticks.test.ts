import { describe, expect, it } from "vitest";
import { namePattern } from "../src/review/model.ts";
import { proseHtml, proseParts } from "../src/ui/backticks.ts";

describe("proseParts", () => {
  it("leaves prose with no backticks as one piece of text", () => {
    expect(proseParts("Where the review goes next")).toEqual([{ kind: "text", text: "Where the review goes next" }]);
  });

  it("cuts out one piece of code", () => {
    expect(proseParts("What `SinceState` can be")).toEqual([
      { kind: "text", text: "What " },
      { kind: "code", text: "SinceState" },
      { kind: "text", text: " can be" },
    ]);
  });

  it("cuts out several, at either end", () => {
    expect(proseParts("`states` feeds `SinceReview`")).toEqual([
      { kind: "code", text: "states" },
      { kind: "text", text: " feeds " },
      { kind: "code", text: "SinceReview" },
    ]);
  });

  it("keeps an unmatched backtick as written", () => {
    expect(proseParts("`a` then `b")).toEqual([
      { kind: "code", text: "a" },
      { kind: "text", text: " then `b" },
    ]);
  });

  it("splits adjacent code, and keeps an empty pair as written", () => {
    expect(proseParts("`a``b`")).toEqual([
      { kind: "code", text: "a" },
      { kind: "code", text: "b" },
    ]);
    expect(proseParts("an empty `` pair")).toEqual([{ kind: "text", text: "an empty `` pair" }]);
  });
});

describe("proseHtml", () => {
  const names = namePattern({ SinceState: {} });

  it("highlights code in the file's language and escapes the words", () => {
    const html = proseHtml("<b> and `type SinceState`", "typescript", names);
    expect(html).toMatch(/^&lt;b&gt; and <code class="prose-code">/);
    expect(html).toContain('<span class="hljs-keyword">type</span>');
  });

  it("keeps a followable name in backticks followable, and never one outside them", () => {
    const html = proseHtml("SinceState, as `SinceState`", "typescript", names);
    expect(html.match(/data-name="SinceState"/g)).toHaveLength(1);
    expect(html.startsWith("SinceState, as ")).toBe(true);
  });

  it("draws code plainly where the prose has no language", () => {
    expect(proseHtml("the `gist`", null)).toBe('the <code class="prose-code">gist</code>');
  });
});
