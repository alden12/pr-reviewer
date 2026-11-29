import { describe, expect, it } from "vitest";
import diffJson from "./fixtures/example/diff.json";
import annotationsJson from "./fixtures/example/review.json";
import {
  checkReview,
  findOccurrences,
  FOLDED_FILE_BLOCKS,
  foldedFileSummary,
  foldedRuns,
  foldedWhole,
  foldReason,
  linesCount,
  loadReview,
  namePattern,
  previewShown,
} from "../src/review/model.ts";
import { reviewSchema } from "../src/review/schema.ts";
import type { DiffFile } from "../src/diff/parseDiff.ts";

// A made-up PR on a made-up repo, so the suite needs no real review (the committed ones stay out of the public mirror).
describe("the example review", () => {
  it("fits its diff", () => {
    expect(() => loadReview(diffJson, annotationsJson)).not.toThrow();
  });

  it("finds a defined name's definition and its uses", () => {
    const review = loadReview(diffJson, annotationsJson);
    const retryFor = review.occurrences.retryFor ?? [];
    expect(retryFor.filter((place) => place.defines).map((place) => place.path)).toEqual(["src/client.ts"]);
    expect(retryFor.filter((place) => !place.defines).map((place) => place.newNumber)).toEqual([15]);
  });

  it("traces retries through every step but leaves out comments", () => {
    const review = loadReview(diffJson, annotationsJson);
    const places = review.occurrences.retries ?? [];
    expect(new Set(places.map((place) => place.step))).toEqual(new Set(["config", "client", "app"]));
    expect(places.some((place) => /^(\/\/|\/\*)/.test(place.text))).toBe(false);
  });
});

describe("checkReview", () => {
  const file: DiffFile = {
    path: "a.ts",
    added: 1,
    removed: 0,
    hunks: [{ context: "", lines: [["+", null, 1, "const x = 1;"]] }],
  };
  const base = reviewSchema.parse(annotationsJson);
  const minimal = {
    ...base,
    steps: [{ id: "one", title: "One", files: ["a.ts"] }],
    blocks: {},
    comments: [],
    tests: { ...base.tests, files: [] },
  };

  it("passes a review that fits", () => {
    expect(checkReview(minimal, { "a.ts": file })).toEqual([]);
  });

  it("catches a block heading per hunk going out of step", () => {
    const problems = checkReview(
      { ...minimal, blocks: { "a.ts": [{ title: "One" }, { title: "Two" }] } },
      { "a.ts": file },
    );
    expect(problems).toEqual(["a.ts has 2 block headings for 1 hunks"]);
  });

  it("catches a file the review forgot to place", () => {
    expect(checkReview(minimal, { "a.ts": file, "b.ts": { ...file, path: "b.ts" } })).toEqual([
      "b.ts is in the diff but in no step, test group or not-for-review",
    ]);
  });

  it("catches a hint that would never be drawn: outside its block, on a folded span's lines, or on a comment", () => {
    const hinted: DiffFile = {
      path: "a.ts",
      added: 4,
      removed: 0,
      hunks: [
        {
          context: "",
          lines: [
            ["+", null, 1, 'import { a } from "./a";'],
            ["+", null, 2, 'import { b } from "./b";'],
            ["+", null, 3, "// why"],
            ["+", null, 4, "const x = a + b;"],
          ],
        },
      ],
    };
    const hints = [1, 2, 3, 4, 9].map((line) => ({ line, text: "a hint" }));
    const spans = [{ from: 1, to: 2, kind: "imports" as const, summary: "imports" }];
    expect(checkReview({ ...minimal, blocks: { "a.ts": [{ title: "A", hints, spans }] } }, { "a.ts": hinted })).toEqual(
      [
        "a.ts block 1 has a hint at line 9, which is not in it",
        "a.ts block 1 has a hint at line 1, inside a folded span",
        "a.ts block 1 has a hint at line 2, inside a folded span",
        "a.ts block 1 has a hint at line 3, a comment line, hidden with the comments",
      ],
    );
  });

  it("catches a comment whose anchor isn't there", () => {
    const comment = { ...base.comments[0]!, path: "a.ts", match: "nowhere" };
    expect(checkReview({ ...minimal, comments: [comment] }, { "a.ts": file })).toEqual([
      `comment "${comment.id}" matches no line in a.ts`,
    ]);
  });
});

describe("checkReview's verdict", () => {
  const file: DiffFile = {
    path: "a.ts",
    added: 1,
    removed: 0,
    hunks: [{ context: "", lines: [["+", null, 1, "const x = 1;"]] }],
  };
  const base = reviewSchema.parse(annotationsJson);
  const blocking = { ...base.comments[0]!, kind: "request-changes" as const, path: "a.ts", match: "const x" };
  const review = {
    ...base,
    steps: [{ id: "one", title: "One", files: ["a.ts"] }],
    blocks: {},
    comments: [blocking],
    tests: { ...base.tests, files: [] },
  };

  it("catches a verdict milder than a finding that requests changes", () => {
    expect(checkReview({ ...review, verdict: "comment" }, { "a.ts": file })).toEqual([
      'the verdict is "comment" but a finding requests changes',
    ]);
    expect(checkReview({ ...review, verdict: "request-changes" }, { "a.ts": file })).toEqual([]);
  });
});

describe("findOccurrences", () => {
  it("skips removed lines", () => {
    const file: DiffFile = {
      path: "a.ts",
      added: 1,
      removed: 1,
      hunks: [
        {
          context: "",
          lines: [
            ["-", 1, null, "old(name)"],
            ["+", null, 1, "new(name)"],
          ],
        },
      ],
    };
    const found = findOccurrences({ "a.ts": file }, [{ path: "a.ts", step: "one" }], { name: {} });
    expect(found.name?.map((place) => place.text)).toEqual(["new(name)"]);
  });
});

describe("foldReason", () => {
  const added = (count: number) => ({
    context: "",
    lines: Array.from({ length: count }, (_, index): DiffFile["hunks"][number]["lines"][number] => [
      "+",
      null,
      index + 1,
      `line ${index}`,
    ]),
  });
  const reviewOf = (files: DiffFile[], extra: Partial<ReturnType<typeof reviewSchema.parse>> = {}) => {
    const base = reviewSchema.parse(annotationsJson);
    const annotations = {
      ...base,
      steps: [{ id: "one", title: "One", files: files.map((file) => file.path) }],
      blocks: {},
      comments: [],
      decisions: [],
      tests: { ...base.tests, files: [], gaps: [] },
      ...extra,
    };
    return loadReview(files, annotations);
  };
  const newFile = (path: string, count: number): DiffFile => ({
    path,
    added: count,
    removed: 0,
    hunks: [added(count)],
  });

  it("folds a run of removed lines on its own by their old numbers, leaving the new lines either side", () => {
    const file: DiffFile = {
      path: "src/inbox.ts",
      added: 2,
      removed: 3,
      hunks: [
        {
          context: "",
          lines: [
            ["+", null, 143, "  const found = await Promise.all(["],
            ["-", 140, null, "  for (const repo of repos) {"],
            ["-", 141, null, "    open.push(await list(repo));"],
            ["-", 142, null, "  }"],
            ["+", null, 144, "  ]);"],
          ],
        },
      ],
    };
    const span = { from: 140, to: 142, kind: "removed", summary: "the old loop over repos", side: "old" as const };
    const review = reviewOf([file], { blocks: { "src/inbox.ts": [{ title: "In parallel", spans: [span] }] } });
    expect(foldedRuns(review, "src/inbox.ts", 0)).toEqual([
      { from: 1, to: 4, kind: "removed", summary: "the old loop over repos", preview: [], summaryShown: true },
    ]);
    // Its ends are checked against the removed lines' numbers, not the new ones.
    const stray = { ...span, from: 143, to: 144 };
    expect(() => reviewOf([file], { blocks: { "src/inbox.ts": [{ title: "In parallel", spans: [stray] }] } })).toThrow(
      /span of removed lines 143-144/,
    );
  });

  it("folds what the review folds, but never a block holding a decision", () => {
    const decision = {
      id: "d",
      title: "Which way?",
      body: "",
      path: "GUIDE.md",
      match: "line 3",
      options: [
        { label: "This", detail: "" },
        { label: "That", detail: "" },
      ],
    };
    const review = reviewOf([newFile("GUIDE.md", 30), newFile("yarn.lock", 3), newFile("src/feature.ts", 30)], {
      decisions: [decision],
      blocks: {
        "GUIDE.md": [{ title: "The guide", fold: "new file" }],
        "yarn.lock": [{ title: "Lockfile", fold: "generated" }],
      },
    });
    expect(foldReason(review, "GUIDE.md", 0)).toBeNull();
    expect(foldReason(review, "yarn.lock", 0)).toBe("generated");
    expect(foldReason(review, "src/feature.ts", 0)).toBeNull();
  });

  it("shows only the lines around a question in a block that would have folded, and folds imports in code", () => {
    const decision = {
      id: "d",
      title: "Which way?",
      body: "",
      path: "GUIDE.md",
      match: "line 20",
      options: [
        { label: "This", detail: "" },
        { label: "That", detail: "" },
      ],
    };
    const code: DiffFile = {
      path: "src/main.ts",
      added: 6,
      removed: 0,
      hunks: [
        {
          context: "",
          lines: [
            ["+", null, 1, 'import { a } from "./a";'],
            ["+", null, 2, 'import { b } from "./b";'],
            ["+", null, 3, 'import { c } from "./c";'],
            ["+", null, 4, ""],
            ["+", null, 5, "const x = a + b + c;"],
            ["+", null, 6, "export default x;"],
          ],
        },
      ],
    };
    const review = reviewOf([newFile("GUIDE.md", 40), code], {
      decisions: [decision],
      blocks: {
        "GUIDE.md": [{ title: "The guide", fold: "new file" }],
        "src/main.ts": [{ title: "Main", spans: [{ from: 1, to: 3, kind: "imports", summary: "3 import lines" }] }],
      },
    });
    // "line 20" is line index 20: four lines either side show, the rest fold.
    expect(foldedRuns(review, "GUIDE.md", 0)).toEqual([
      {
        from: 0,
        to: 16,
        kind: "lines",
        summary: "further from what the review asks about",
        preview: [],
        summaryShown: true,
      },
      {
        from: 25,
        to: 40,
        kind: "lines",
        summary: "further from what the review asks about",
        preview: [],
        summaryShown: true,
      },
    ]);
    expect(foldedRuns(review, "src/main.ts", 0)).toEqual([
      { from: 0, to: 3, kind: "imports", summary: "3 import lines", preview: [], summaryShown: true },
    ]);
  });

  it("folds an edited line's old version with the span over its new one (FLOW-14)", () => {
    const file: DiffFile = {
      path: "src/b.ts",
      added: 2,
      removed: 1,
      hunks: [
        {
          context: "",
          lines: [
            [" ", 15, 15, 'import { x } from "./x";'],
            ["-", 16, null, 'import type { A } from "./a";'],
            ["+", null, 16, 'import { a, type A } from "./a";'],
            ["+", null, 17, 'import { b } from "./b";'],
            [" ", 17, 18, ""],
            ["-", 18, null, "const old = 1;"],
            [" ", 19, 19, "const kept = 2;"],
          ],
        },
      ],
    };
    const review = reviewOf([file], {
      blocks: { "src/b.ts": [{ title: "B", spans: [{ from: 16, to: 17, kind: "imports", summary: "imports" }] }] },
    });
    // The removed import above the span folds with it; a removed line after it, and the context, stay.
    expect(foldedRuns(review, "src/b.ts", 0).map((run) => [run.from, run.to])).toEqual([[1, 4]]);
  });

  it("carries a span's preview, and draws its summary only where the judge said more than the lines do", () => {
    const preview = { lines: ["interface A { a }", "type B = string"], summary: "types: A, B" };
    const spans = [
      { from: 1, to: 3, kind: "types", summary: "types: A, B", preview },
      { from: 5, to: 7, kind: "types", summary: "the contract between steps", preview },
      { from: 9, to: 10, kind: "repeat", summary: "2 more like this" },
    ];
    const review = reviewOf([newFile("src/a.ts", 10)], { blocks: { "src/a.ts": [{ title: "A", spans }] } });
    expect(foldedRuns(review, "src/a.ts", 0).map((run) => [run.summaryShown, run.preview])).toEqual([
      [false, preview.lines],
      [true, preview.lines],
      [true, []],
    ]);
  });

  it("draws a previewed span's summary in each piece when an asked line cuts it, and keeps a whole one's preview", () => {
    const preview = { lines: ["interface A { a }", "interface B { b }", "type C = string"], summary: "types: A, B, C" };
    const decision = {
      id: "d",
      title: "Which way?",
      body: "",
      path: "src/a.ts",
      match: "line 3",
      options: [
        { label: "This", detail: "" },
        { label: "That", detail: "" },
      ],
    };
    const span = { from: 1, to: 6, kind: "types", summary: "types: A, B, C", preview };
    const asked = reviewOf([newFile("src/a.ts", 8)], {
      decisions: [decision],
      blocks: { "src/a.ts": [{ title: "A", spans: [span] }] },
    });
    // Line index 3 holds the decision, so the span folds as [0, 3) and [4, 6), each with the summary, no preview.
    expect(foldedRuns(asked, "src/a.ts", 0).map((run) => [run.from, run.to, run.summaryShown, run.preview])).toEqual([
      [0, 3, true, []],
      [4, 6, true, []],
    ]);
    // Asked at its first line, one piece is left, still without the preview, which would list the line shown open.
    const atEdge = reviewOf([newFile("src/a.ts", 8)], {
      decisions: [{ ...decision, match: "line 0" }],
      blocks: { "src/a.ts": [{ title: "A", spans: [span] }] },
    });
    expect(foldedRuns(atEdge, "src/a.ts", 0).map((run) => [run.from, run.to, run.summaryShown, run.preview])).toEqual([
      [1, 6, true, []],
    ]);
    const whole = reviewOf([newFile("src/a.ts", 8)], { blocks: { "src/a.ts": [{ title: "A", spans: [span] }] } });
    expect(foldedRuns(whole, "src/a.ts", 0).map((run) => [run.from, run.to, run.summaryShown, run.preview])).toEqual([
      [0, 6, false, preview.lines],
    ]);
  });

  it("shows a few preview lines and leaves the rest to a count, and counts a fold's lines", () => {
    const lines = (count: number) => Array.from({ length: count }, (_, index) => `type T${index} = string`);
    expect(previewShown(lines(4))).toEqual({ shown: lines(4), more: 0 });
    expect(previewShown(lines(6))).toEqual({ shown: lines(3), more: 3 });
    expect([linesCount(1), linesCount(12)]).toEqual(["1 line", "12 lines"]);
  });

  it("leaves a deletion longer than the span showing, rather than folding it under the span's summary", () => {
    const file: DiffFile = {
      path: "src/c.ts",
      added: 2,
      removed: 3,
      hunks: [
        {
          context: "",
          lines: [
            ["-", 1, null, "function gone() {"],
            ["-", 2, null, "  return 1;"],
            ["-", 3, null, "}"],
            ["+", null, 1, 'import { a } from "./a";'],
            ["+", null, 2, 'import { b } from "./b";'],
            [" ", 4, 3, ""],
          ],
        },
      ],
    };
    const review = reviewOf([file], {
      blocks: { "src/c.ts": [{ title: "C", spans: [{ from: 1, to: 2, kind: "imports", summary: "imports" }] }] },
    });
    // Three removed lines above a two-line span are not its old version: only the new imports fold.
    expect(foldedRuns(review, "src/c.ts", 0).map((run) => [run.from, run.to])).toEqual([[3, 5]]);
  });

  it("splits a span around a line that asks something, and refuses one that lands outside its block", () => {
    const comment = { ...reviewSchema.parse(annotationsJson).comments[0]!, path: "src/a.ts", match: "line 5" };
    const file = newFile("src/a.ts", 10);
    const review = reviewOf([file], {
      comments: [comment],
      blocks: { "src/a.ts": [{ title: "A", spans: [{ from: 2, to: 9, kind: "types", summary: "interface A" }] }] },
    });
    // New line 6 is index 5, "line 5": the span folds either side of it.
    expect(foldedRuns(review, "src/a.ts", 0).map((run) => [run.from, run.to])).toEqual([
      [1, 5],
      [6, 9],
    ]);
    const annotations = {
      ...review.annotations,
      blocks: {
        "src/a.ts": [
          { title: "A", spans: [{ from: 2, to: 40, kind: "x", summary: "" }], sections: [{ line: 99, title: "Off" }] },
        ],
      },
    };
    expect(checkReview(annotations, review.files)).toEqual([
      "src/a.ts block 1 has a section at line 99, which is not in it",
      "src/a.ts block 1 has a span 2-40 whose ends are not in it",
    ]);
  });

  // A file of `count` hunks of three lines each, numbered on from each other so every hunk is its own.
  const hunked = (path: string, count: number): DiffFile => ({
    path,
    added: count * 3,
    removed: 0,
    hunks: Array.from({ length: count }, (_, hunkIndex) => ({
      context: "",
      lines: [0, 1, 2].map((offset): DiffFile["hunks"][number]["lines"][number] => [
        "+",
        null,
        hunkIndex * 10 + offset + 1,
        `hunk ${hunkIndex} line ${offset}`,
      ]),
    })),
  });
  const foldedBlocks = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      title: `Part ${index + 1}`,
      fold: index === 0 ? "moved" : "generated",
    }));

  it("draws a file as one row only when every one of enough blocks is folded by the review", () => {
    const enough = reviewOf([hunked("big.ts", FOLDED_FILE_BLOCKS)], {
      blocks: { "big.ts": foldedBlocks(FOLDED_FILE_BLOCKS) },
    });
    expect(foldedWhole(enough, "big.ts")).toBe(true);
    const few = FOLDED_FILE_BLOCKS - 1;
    const tooFew = reviewOf([hunked("big.ts", few)], { blocks: { "big.ts": foldedBlocks(few) } });
    expect(foldedWhole(tooFew, "big.ts")).toBe(false);
    const oneOpen = reviewOf([hunked("big.ts", FOLDED_FILE_BLOCKS)], {
      blocks: { "big.ts": [...foldedBlocks(FOLDED_FILE_BLOCKS - 1), { title: "Open" }] },
    });
    expect(foldedWhole(oneOpen, "big.ts")).toBe(false);
  });

  it("keeps a file open when one of its folded blocks holds a finding", () => {
    const comment = {
      id: "c",
      kind: "nit" as const,
      title: "This one",
      recommendation: "",
      path: "big.ts",
      match: "hunk 1 line 1",
      body: "",
    };
    const review = reviewOf([hunked("big.ts", FOLDED_FILE_BLOCKS)], {
      comments: [comment],
      blocks: { "big.ts": foldedBlocks(FOLDED_FILE_BLOCKS) },
    });
    expect(foldedWhole(review, "big.ts")).toBe(false);
  });

  it("sums a folded file up by its fold kinds, its first two titles and how many more", () => {
    const blocks = foldedBlocks(4);
    const review = reviewOf([hunked("big.ts", 4)], { blocks: { "big.ts": blocks } });
    expect(foldedFileSummary(review, "big.ts")).toEqual({
      kinds: ["moved", "generated"],
      shown: "Part 1; Part 2",
      more: " and 2 more",
      blocks: 4,
    });
  });
});

describe("namePattern", () => {
  const matches = (names: string[], text: string) =>
    [...text.matchAll(namePattern(Object.fromEntries(names.map((name) => [name, {}]))))].map((match) => match[1]);

  it("matches whole names, a dollar at either end included", () => {
    expect(matches(["$state"], "let x = $state(1);")).toEqual(["$state"]);
    expect(matches(["el$"], "const el$ = ref; use(el$)")).toEqual(["el$", "el$"]);
    expect(matches(["state"], "let x = $state(1); state.go()")).toEqual(["state"]);
    expect(matches(["run"], "rerun(); run(); runner()")).toEqual(["run"]);
    expect(matches(["work.read"], "work.read(x); work.reads")).toEqual(["work.read"]);
  });
});
