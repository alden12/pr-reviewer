import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FixedItem } from "../src/ui/PrHeader.tsx";
import { ReviewContext, type ReviewContextValue } from "../src/ui/context.ts";

describe("the header's fixed list", () => {
  it("draws a fixed item's title and detail as prose, so their backticks are code", () => {
    // Only `names` is read by what this draws: no names, so nothing is followable.
    const value = { names: /(?!)/ } as unknown as ReviewContextValue;
    const item = {
      title: "`sendBacksTo` counts every reset",
      detail: "`startingFrom` resets it",
      commit: "abc1234def",
    };
    const html = renderToStaticMarkup(
      createElement(ReviewContext.Provider, { value }, createElement(FixedItem, { item })),
    );
    expect(html).toContain("sendBacksTo</code>");
    expect(html).toContain("startingFrom</code>");
    expect(html).not.toContain("`");
    expect(html).toContain("abc1234");
  });
});
