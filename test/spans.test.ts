import { beforeAll, describe, expect, it } from "vitest";
import {
  asCode,
  DEFAULT_SPAN_PREFERENCES,
  findSpans as findSpansWith,
  listed,
  type SpanPreferences,
} from "../pipeline/spans.ts";
import { loadSyntax, type Syntax } from "../pipeline/syntax.ts";
import type { Hunk } from "../src/diff/parseDiff.ts";

const added = (...texts: string[]): Hunk => ({
  context: "",
  lines: texts.map((text, index) => ["+", null, index + 1, text]),
});

let syntax: Syntax;
beforeAll(async () => {
  syntax = await loadSyntax();
});
/** `findSpans` with the parsers loaded, as the fold step calls it. */
const findSpans = (path: string, hunk: Hunk, preferences: SpanPreferences, fileText?: string) =>
  findSpansWith(path, hunk, preferences, fileText, syntax);

describe("findSpans", () => {
  it("breaks a run of imports where removed lines sit between two, so the removed code isn't folded with them", () => {
    const hunk: Hunk = {
      context: "",
      lines: [
        ["+", null, 1, 'import { a } from "./a";'],
        ["+", null, 2, 'import { b } from "./b";'],
        ["-", 3, null, "const plugin = {"],
        ["-", 4, null, '  name: "reading-log",'],
        ["-", 5, null, "};"],
        ["+", null, 3, 'import { c } from "./c";'],
        ["+", null, 4, 'import { d } from "./d";'],
      ],
    };
    expect(findSpans("vite.config.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("summarises imports, a type with its fields, and a long object with its keys", () => {
    const hunk = added(
      'import { a } from "./a";',
      'import { b } from "./b";',
      "",
      "export interface Context {",
      "  work: Workspace;",
      "  clone: string;",
      "  number: number;",
      "  liveHead: () => string | null;",
      "  project?: string;",
      "}",
      "",
      "const settings = {",
      ...Array.from({ length: 8 }, (_, index) => `  key${index}: ${index},`),
      "};",
    );
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES)).toEqual([
      { from: 1, to: 2, kind: "imports", summary: "2 import lines" },
      {
        from: 4,
        to: 10,
        kind: "types",
        summary: "`interface Context`: `work`, `clone`, `number`, `liveHead` and 1 more",
        preview: {
          lines: ["interface Context { work, clone, number, liveHead, project }"],
          summary: "`interface Context`: `work`, `clone`, `number`, `liveHead` and 1 more",
        },
      },
      {
        from: 12,
        to: 21,
        kind: "object",
        summary: "`const settings` = { `key0`, `key1`, `key2`, `key3` and 4 more }",
        preview: {
          lines: ["const settings = { key0, key1, key2, key3, key4, key5, … }"],
          summary: "`const settings` = { `key0`, `key1`, `key2`, `key3` and 4 more }",
        },
      },
    ]);
  });

  it("finds imports with the parser, so import.meta and import() are code, and a run spans the blank between", () => {
    const hunk = added(
      'import { a } from "./a";',
      "",
      'export { b } from "./b";',
      "if (import.meta.env.DEV) {",
      '  void import("./c");',
      "  run();",
      "}",
    );
    expect(findSpans("src/main.tsx", hunk, DEFAULT_SPAN_PREFERENCES)).toEqual([
      { from: 1, to: 3, kind: "imports", summary: "3 import lines" },
    ]);
  });

  it("doesn't fold an object edited inside: the edit is the change", () => {
    const hunk: Hunk = {
      context: "",
      lines: [
        [" ", 1, 1, "mount({"],
        [" ", 2, 2, "  a: 1,"],
        ["-", 3, null, "  watch: old,"],
        ...Array.from({ length: 8 }, (_, index): Hunk["lines"][number] => [
          "+",
          null,
          3 + index,
          `  key${index}: ${index},`,
        ]),
        [" ", 4, 11, "});"],
      ],
    };
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
  });

  it("doesn't fold a declaration that only gained lines, but folds one that is new throughout", () => {
    const keys = (from: number, count: number, sign: "+" | " ") =>
      Array.from({ length: count }, (_, index): Hunk["lines"][number] => [
        sign,
        sign === "+" ? null : from + index,
        from + index,
        `  key${from + index}: ${index},`,
      ]);
    // An existing object gaining keys, nothing removed.
    const gained: Hunk = {
      context: "",
      lines: [[" ", 1, 1, "const settings = {"], ...keys(2, 4, " "), ...keys(6, 5, "+"), [" ", 6, 11, "};"]],
    };
    expect(findSpans("src/a.ts", gained, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    // An interface gaining a field: the field is the change.
    const field: Hunk = {
      context: "",
      lines: [
        [" ", 1, 1, "export interface Context {"],
        [" ", 2, 2, "  work: Workspace;"],
        ["+", null, 3, "  clone: string;"],
        [" ", 3, 4, "  number: number;"],
        [" ", 4, 5, "}"],
      ],
    };
    expect(findSpans("src/a.ts", field, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    // A new object between unchanged lines still folds: none of its own lines were there before.
    const fresh: Hunk = {
      context: "",
      lines: [
        [" ", 1, 1, "run();"],
        ["+", null, 2, "const settings = {"],
        ...keys(3, 8, "+"),
        ["+", null, 11, "};"],
        [" ", 2, 12, "done();"],
      ],
    };
    expect(findSpans("src/a.ts", fresh, DEFAULT_SPAN_PREFERENCES)).toMatchObject([{ from: 2, to: 11, kind: "object" }]);
  });

  it("leaves function bodies and short objects alone, and follows the reader's lengths", () => {
    const hunk = added("function run() {", "  const x = 1;", "  return x;", "}", "const small = {", "  a: 1,", "};");
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    const component = added(
      "export function Card({",
      ...Array.from({ length: 9 }, (_, index) => `  prop${index},`),
      "}) {",
      "  return null;",
      "}",
    );
    expect(findSpans("src/a.tsx", component, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    const arrow = added(
      "export const Card = ({",
      ...Array.from({ length: 9 }, (_, index) => `  prop${index},`),
      "}: Props) => {",
      "  return null;",
      "};",
    );
    expect(findSpans("src/a.tsx", arrow, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    const typeHunk = added("type A = {", "  a: string;", "};");
    expect(findSpans("src/a.ts", typeHunk, DEFAULT_SPAN_PREFERENCES)).toHaveLength(1);
    expect(findSpans("src/a.ts", typeHunk, { ...DEFAULT_SPAN_PREFERENCES, types: false })).toEqual([]);
  });

  it("does not count brackets inside strings or comments", () => {
    const hunk = added(
      "const messages = {",
      '  open: "a { brace",',
      "  close: `} and ${name}`,",
      "  // a } in a comment",
      '  paren: "(",',
      "  a: 1,",
      "  b: 2,",
      "  c: 3,",
      "};",
      "const after = 1;",
    );
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([[1, 9]]);
  });

  it("keeps an object holding arrow functions an object", () => {
    const hunk = added(
      "export const steps = {",
      "  fetch: {",
      '    by: "code",',
      "    run: async ({ work }) => {",
      "      return work;",
      "    },",
      "  },",
      '  check: { by: "code" },',
      "};",
    );
    expect(
      findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to, span.kind]),
    ).toEqual([[1, 9, "object"]]);
  });

  it("shows an object whose values call or choose, however long: it is logic, not data", () => {
    const response = added(
      "return json({",
      "  at: state.at,",
      "  waiting: state.waiting === true,",
      '  written: existsSync(join(dir, "review.json")),',
      "  number: pr.number,",
      "  title: pr.title,",
      "  repo: pr.repo,",
      "  base: pr.base,",
      "});",
    );
    expect(findSpans("src/a.ts", response, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    const spreads = added(
      "const body = {",
      ...Array.from({ length: 6 }, (_, index) => `  k${index}: ${index},`),
      '  ...(typeof pr.number === "number" ? { number: pr.number } : {}),',
      "};",
    );
    expect(findSpans("src/a.ts", spreads, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    // A call inside a function the object holds is that function's code, not one of the object's values.
    const handlers = added(
      "const routes = {",
      ...Array.from({ length: 6 }, (_, index) => `  r${index}: () => serve(${index}),`),
      "  last: () => serve(6),",
      "};",
    );
    expect(findSpans("src/a.ts", handlers, DEFAULT_SPAN_PREFERENCES).map((span) => span.kind)).toEqual(["object"]);
    const dict = added(
      "settings = {",
      ...Array.from({ length: 6 }, (_, index) => `    "k${index}": load(${index}),`),
      "}",
    );
    expect(findSpans("a.py", dict, DEFAULT_SPAN_PREFERENCES)).toEqual([]);
    // Anything not known to be data keeps it shown: an or, a fallback, a comparison, a negation (an allowlist).
    for (const value of ["a || b", "a ?? b", "count > 0", "!flag", "a + b"]) {
      const chosen = added(
        "const picked = {",
        ...Array.from({ length: 6 }, (_, index) => `  k${index}: ${index},`),
        `  last: ${value},`,
        "};",
      );
      expect(findSpans("src/a.ts", chosen, DEFAULT_SPAN_PREFERENCES), value).toEqual([]);
    }
  });

  it("folds a run of type declarations as one span, naming them", () => {
    const hunk = added(
      "interface A {",
      "  a: string;",
      "}",
      "",
      "/** The second. */",
      "export interface B {",
      "  b: string;",
      "}",
      "export type C = A | B;",
      "type D = {",
      "  d: number;",
      "};",
    );
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES)).toEqual([
      {
        from: 1,
        to: 12,
        kind: "types",
        summary: "types: `A`, `B`, `C`, `D`",
        preview: {
          lines: ["interface A { a }", "interface B { b }", "type C = A | B", "type D = { d }"],
          summary: "types: `A`, `B`, `C`, `D`",
        },
      },
    ]);
  });

  it("joins a one-line type to a run from either end, so none shows beside a folded run", () => {
    const hunk = added(
      "export type Node = TreeSitter.Node;",
      "",
      "export interface Described {",
      "  kind: string;",
      "  name: string;",
      "  keys: string[];",
      "}",
      "export interface SyntaxNode {",
      "  from: number;",
      "  to: number;",
      "  described: Described | null;",
      "  children: () => SyntaxNode[];",
      "}",
      "type Rows = Set<number>;",
      "",
      "const after = 1;",
    );
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES)).toEqual([
      {
        from: 1,
        to: 14,
        kind: "types",
        summary: "types: `Node`, `Described`, `SyntaxNode`, `Rows`",
        preview: {
          lines: [
            "type Node = TreeSitter.Node",
            "interface Described { kind, name, keys }",
            "interface SyntaxNode { from, to, described, … }",
            "type Rows = Set<number>",
          ],
          summary: "types: `Node`, `Described`, `SyntaxNode`, `Rows`",
        },
      },
    ]);
    // A lone declaration beside a one-liner is a run of two; the blank past the last one-liner stays out.
    expect(
      findSpans("src/a.ts", added("type Id = string;", "interface A {", "  a: Id;", "}", ""), DEFAULT_SPAN_PREFERENCES),
    ).toMatchObject([{ from: 1, to: 4, summary: "types: `Id`, `A`" }]);
  });

  it("doesn't join a one-line type at an end across removed lines, or outside the hunk", () => {
    const across: Hunk = {
      context: "",
      lines: [
        ["+", null, 1, "type Id = string;"],
        ["-", 2, null, "const removed = 1;"],
        ["+", null, 2, "interface A {"],
        ["+", null, 3, "  a: Id;"],
        ["+", null, 4, "}"],
      ],
    };
    expect(findSpans("src/a.ts", across, DEFAULT_SPAN_PREFERENCES)).toMatchObject([
      { from: 2, to: 4, summary: "`interface A`: `a`" },
    ]);
    // The one-liner is in the file but above the hunk.
    const file = ["type Id = string;", "interface A {", "  a: Id;", "}"];
    const hunk: Hunk = {
      context: "",
      lines: file.slice(1).map((text, index): Hunk["lines"][number] => ["+", null, index + 2, text]),
    };
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES, file.join("\n"))).toMatchObject([{ from: 2, to: 4 }]);
  });

  it("joins the nearer one-line types at an end when a further one is cut off", () => {
    // Above: A is across a removed line from the run, B is not, so B joins and A stays out.
    const above: Hunk = {
      context: "",
      lines: [
        ["+", null, 1, "type A = string;"],
        ["-", 2, null, "const removed = 1;"],
        ["+", null, 2, "type B = number;"],
        ["+", null, 3, "interface C {"],
        ["+", null, 4, "  c: B;"],
        ["+", null, 5, "}"],
      ],
    };
    expect(findSpans("src/a.ts", above, DEFAULT_SPAN_PREFERENCES)).toMatchObject([
      { from: 2, to: 5, summary: "types: `B`, `C`", preview: { lines: ["type B = number", "interface C { c }"] } },
    ]);
    // Below, the same the other way round.
    const below: Hunk = {
      context: "",
      lines: [
        ["+", null, 1, "interface C {"],
        ["+", null, 2, "  c: string;"],
        ["+", null, 3, "}"],
        ["+", null, 4, "type B = number;"],
        ["-", 5, null, "const removed = 1;"],
        ["+", null, 5, "type A = string;"],
      ],
    };
    expect(findSpans("src/a.ts", below, DEFAULT_SPAN_PREFERENCES)).toMatchObject([
      { from: 1, to: 4, summary: "types: `C`, `B`" },
    ]);
    // A further one-liner in the file but above the hunk leaves the nearer one, inside it, to join.
    const file = ["type A = string;", "type B = number;", "interface C {", "  c: B;", "}"];
    const hunk: Hunk = {
      context: "",
      lines: file.slice(1).map((text, index): Hunk["lines"][number] => ["+", null, index + 2, text]),
    };
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES, file.join("\n"))).toMatchObject([
      { from: 2, to: 5, summary: "types: `B`, `C`" },
    ]);
  });

  it("reads a one-line type the same way between declarations and at an end, whatever its visibility", () => {
    expect(
      findSpans(
        "a.rs",
        added(
          "pub(crate) type A = u8;",
          "pub struct S {",
          "    a: A,",
          "}",
          "pub type T = u8;",
          "pub struct U {",
          "    u: T,",
          "}",
        ),
        DEFAULT_SPAN_PREFERENCES,
      ),
    ).toMatchObject([{ from: 1, to: 8, summary: "types: `A`, `S`, `T`, `U`" }]);
  });

  it("previews a type with nothing to list by its own text, and a Rust struct by its name, not its attribute", () => {
    expect(
      findSpans("src/a.ts", added("export type Status =", '  | "open"', '  | "closed";'), DEFAULT_SPAN_PREFERENCES)[0]
        ?.preview?.lines,
    ).toEqual(['type Status = | "open" | "closed"']);
    expect(
      findSpans(
        "a.rs",
        added("#[derive(Debug)]", "pub struct S {", "    a: u8,", "    b: u8,", "}", "pub type T = u8;"),
        DEFAULT_SPAN_PREFERENCES,
      )[0]?.preview?.lines,
    ).toEqual(["struct S { a, b }", "type T = u8"]);
    // Go's keyword after the name, and Kotlin's parameters, read as the code writes them.
    expect(
      findSpans("a.go", added("type Clip struct {", "\tStart int", "\tEnd   int", "}"), DEFAULT_SPAN_PREFERENCES)[0]
        ?.preview?.lines,
    ).toEqual(["type Clip struct { Start, End }"]);
    expect(
      findSpans(
        "a.kt",
        added("data class Clip(", "    val start: Int,", "    val end: Int,", ")"),
        DEFAULT_SPAN_PREFERENCES,
      )[0]?.preview?.lines,
    ).toEqual(["data class Clip(start, end)"]);
  });

  it("previews an object by its opening and keys, its call's brackets closed, and imports not at all", () => {
    const schema = added(
      "export const findingSchema = z.strictObject({",
      ...Array.from({ length: 8 }, (_, index) => `  key${index}: ${index},`),
      "});",
    );
    expect(findSpans("src/a.ts", schema, DEFAULT_SPAN_PREFERENCES)[0]?.preview?.lines).toEqual([
      "const findingSchema = z.strictObject({ key0, key1, key2, key3, key4, key5, … })",
    ]);
    const imports = findSpans(
      "src/a.ts",
      added('import { a } from "./a";', 'import { b } from "./b";'),
      DEFAULT_SPAN_PREFERENCES,
    );
    expect(imports[0]?.preview).toBeUndefined();
  });

  it("reads strings, regexes and comments in one pass, so none hides the others", () => {
    const hunk = added(
      "const checks = {",
      '  isQuote: /^"/.source,',
      "  joined: /[{(]/.source,",
      '  url: "http://example.com/{id}",',
      ...Array.from({ length: 5 }, (_, index) => `  k${index}: ${index},`),
      "};",
    );
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([
      [1, 10],
    ]);
  });

  it("reads JSX closing and self-closing tags as markup, not the start of a regex", () => {
    const hunk = added(
      "const labels = {",
      "  count: <b>{count}</b>,",
      "  badge: <span>{count}<Icon x={y} /></span>,",
      ...Array.from({ length: 7 }, (_, index) => `  k${index}: <i>{${index}}</i>,`),
      "};",
    );
    expect(findSpans("src/a.tsx", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([
      [1, 11],
    ]);
  });

  it("reads a regex that starts with > as a regex", () => {
    const hunk = added(
      "const parts = {",
      "  split: (s) => s.split(/>/),",
      ...Array.from({ length: 8 }, (_, index) => `  k${index}: ${index},`),
      "};",
    );
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([
      [1, 11],
    ]);
  });

  it("reads a self-closing tag at the start of a line, as Prettier writes long props", () => {
    const hunk = added(
      "const icons = {",
      "  a: (",
      "    <X",
      "      big",
      "    />",
      "  ),",
      ...Array.from({ length: 7 }, (_, index) => `  k${index}: ${index},`),
      "};",
    );
    expect(findSpans("src/a.tsx", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([
      [1, 14],
    ]);
  });

  it("summarises long destructuring with its names", () => {
    const hunk = added("const {", ...Array.from({ length: 7 }, (_, index) => `  name${index},`), "} = props;");
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES)).toEqual([
      {
        from: 1,
        to: 9,
        kind: "object",
        summary: "`const` { `name0`, `name1`, `name2`, `name3` and 3 more }",
        preview: {
          lines: ["const { name0, name1, name2, name3, name4, name5, … }"],
          summary: "`const` { `name0`, `name1`, `name2`, `name3` and 3 more }",
        },
      },
    ]);
  });

  it("never gives two spans sharing a line, and starts a summary at its own node", () => {
    const hunk = added(
      "const {",
      ...Array.from({ length: 7 }, (_, index) => `  n${index},`),
      "} = {",
      ...Array.from({ length: 7 }, (_, index) => `  n${index}: ${index},`),
      "};",
    );
    expect(
      findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to, span.summary]),
    ).toEqual([[1, 9, "`const` { `n0`, `n1`, `n2`, `n3` and 3 more }"]]);
  });

  it("parses the whole file when given it, so a hunk opening inside a comment still finds its spans", () => {
    const file = [
      "/**",
      " * A note with a ` backtick.",
      " */",
      "const settings = {",
      ...Array.from({ length: 8 }, (_, index) => `  k${index}: ${index},`),
      "};",
    ];
    // The hunk starts mid-comment, at line 2.
    const hunk: Hunk = {
      context: "",
      lines: file.slice(1).map((text, index): Hunk["lines"][number] => ["+", null, index + 2, text]),
    };
    expect(
      findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES, file.join("\n")).map((span) => [span.from, span.to]),
    ).toEqual([[4, 13]]);
    // Tree-sitter recovers from the broken opening even without the file; TypeScript's compiler found nothing here.
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([
      [4, 13],
    ]);
  });

  it("looks inside an object the hunk only sits in, rather than dropping it", () => {
    const file = [
      "export const pipeline = {",
      "  review: {",
      "    run: async () => {",
      "      const settings = {",
      ...Array.from({ length: 8 }, (_, index) => `        k${index}: ${index},`),
      "      };",
      "      return settings;",
      "    },",
      "  },",
      "};",
    ];
    // The hunk is the inner object alone, lines 4 to 13.
    const hunk: Hunk = {
      context: "",
      lines: file.slice(3, 13).map((text, index): Hunk["lines"][number] => ["+", null, index + 4, text]),
    };
    expect(
      findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES, file.join("\n")).map((span) => [span.from, span.to]),
    ).toEqual([[4, 13]]);
  });

  it("does not count brackets inside a regex literal", () => {
    const hunk = added(
      "const patterns = {",
      "  open: /[{(]/,",
      ...Array.from({ length: 6 }, (_, index) => `  k${index}: ${index},`),
      "};",
    );
    expect(findSpans("src/a.ts", hunk, DEFAULT_SPAN_PREFERENCES).map((span) => [span.from, span.to])).toEqual([[1, 9]]);
  });

  it("falls back to the regex for imports without the parsers", () => {
    expect(
      findSpansWith(
        "a.rs",
        added("use a::b;", "use c::d;", "struct S {", "  a: u8,", "  b: u8,", "}"),
        DEFAULT_SPAN_PREFERENCES,
      ),
    ).toEqual([{ from: 1, to: 2, kind: "imports", summary: "2 import lines" }]);
  });
});

describe("asCode", () => {
  it("puts a name in backticks, but leaves one holding a backtick bare so the pair can't end inside it", () => {
    expect(asCode("interface Context")).toBe("`interface Context`");
    expect(asCode("`my test`")).toBe("`my test`");
  });
});

describe("listed", () => {
  it("names a few and counts the rest", () => {
    expect(listed(["a", "b"])).toBe("a, b");
    expect(listed(["a", "b", "c", "d", "e", "f"])).toBe("a, b, c, d and 2 more");
  });
});
