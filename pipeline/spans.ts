/**
 * The runs of lines code can recognise as reading through a summary (FLOW-4): imports, type declarations, and long
 * object literals or destructuring, found by tree-sitter in every language `grammars.ts` has a table for. Each becomes a span with a one-line summary; the judge step adds the ones only
 * judgement finds (near-duplicates, FLOW-11) and may drop or reword these. How long each must be is the reader's
 * `Reading preferences` (KNOW-3), so nothing here is a fixed taste.
 *
 * Read on the new side of the hunk only: added and unchanged lines, by new line number.
 */
import type { Hunk } from "../src/diff/parseDiff.ts";
import type { Span } from "../src/review/schema.ts";
import { importLines } from "./imports.ts";
import { LONGEST_PARSED, type Syntax, type SyntaxNode } from "./syntax.ts";

/** How long each kind must be to fold; `false` never folds it. The reader's preferences override these. */
export interface SpanPreferences {
  imports: boolean;
  /** Lines a type declaration must reach. */
  types: number | false;
  /** Lines an object literal or destructuring must reach. */
  objects: number | false;
}
export const DEFAULT_SPAN_PREFERENCES: SpanPreferences = { imports: true, types: 2, objects: 8 };

interface NewLine {
  number: number;
  text: string;
}

/** "a, b, c and 3 more". */
export const listed = (keys: string[], shown = 4): string =>
  keys.length <= shown ? keys.join(", ") : `${keys.slice(0, shown).join(", ")} and ${keys.length - shown} more`;

/**
 * A name in a summary code wrote, in backticks, so the app draws it as code (FLOW-46): code knows it is a name, where
 * the judge would have to guess, and a summary the judge leaves as written must still equal `preview.summary`. One
 * already holding a backtick (Kotlin's `` `my test` ``) is left bare, since a backtick inside would end the pair.
 */
export const asCode = (name: string): string => (name.includes("`") ? name : `\`${name}\``);

/**
 * Keys on one line of a span's preview before it ends in `…` (FLOW-25): fewer on each line of a run of types, where
 * the lines between them say what is there, and more for a span that is one thing, whose one line is all there is.
 */
export const PREVIEW_KEYS_IN_RUN = 3;
export const PREVIEW_KEYS_ALONE = 6;
/** How long a declaration with nothing to list (`type Status = "a" | "b"` over several lines) runs before `…`. */
const PREVIEW_WIDTH = 80;

/**
 * One thing inside a span, as its preview line will say it: a name or an opening and its keys between brackets, or a
 * line of code already short enough to show as it is (a one-line type). Kept apart until the span is whole, since how
 * many keys a line shows depends on how many lines the span ends up with.
 */
type PreviewPart = { head: string; open: string; close: string; keys: string[] } | { text: string };

/** A span as found, with the parts of its preview. */
interface Found {
  span: Span;
  parts: PreviewPart[];
  /** A type's declared name (`interface Context`), for a run of types to list: the summary holds it in backticks. */
  name?: string;
}

/**
 * A declaration's keyword prefixes that say only where it is visible, which a preview has no room for. One fragment
 * for every pattern that reads past them (`VISIBILITY`, `ONE_LINE_TYPE`, `BETWEEN_TYPES`), so they agree on what a
 * declaration looks like.
 */
const VISIBLE = String.raw`(?:export\s+(?:default\s+)?|pub(?:\([a-z]+\))?\s+)`;
const VISIBILITY = new RegExp(`^${VISIBLE}`);
/** A one-line type (`type Id = string;`), its name captured. Unanchored, so `BETWEEN_TYPES` can embed it. */
const ONE_LINE_TYPE_BODY = String.raw`\s*${VISIBLE}?type\s+(\w+)[^{]*;\s*`;
/** A one-line type, and its name. */
const ONE_LINE_TYPE = new RegExp(`^${ONE_LINE_TYPE_BODY}$`);
/**
 * Lines that can sit between two type declarations and still leave them one run: blank, a comment, an attribute
 * (Rust's `#[derive]`), a one-line type.
 */
const BETWEEN_TYPES = new RegExp(String.raw`^\s*(?:$|\/\/|\/\*|\*|#\[)|^${ONE_LINE_TYPE_BODY}$`);

const CLOSER: Record<string, string> = { "{": "}", "(": ")", "[": "]" };

/** `interface Described { kind, name, keys }`, `const schema = z.strictObject({ id, kind, path, … })`. */
const previewLine = (part: PreviewPart, keysShown: number): string => {
  if ("text" in part) return part.text;
  const keys = part.keys.length <= keysShown ? part.keys : [...part.keys.slice(0, keysShown), "…"];
  // Spaced inside braces, as the code's own formatting writes them, and not inside a parameter list's parentheses.
  const pad = part.open.endsWith("{") ? " " : "";
  return `${part.head}${part.open}${pad}${keys.join(", ")}${pad}${part.close}`;
};

/** An object's opening line as a preview part: the text before its brackets, and the brackets it opened. */
const openingPart = (opening: string, keys: string[]): PreviewPart => {
  const [, head = opening, open = ""] = /^(.*?\s*)([({[]+)$/.exec(opening) ?? [];
  const opened = open === "" ? "{" : open;
  const close = [...opened]
    .reverse()
    .map((bracket) => CLOSER[bracket] ?? "")
    .join("");
  return { head: open === "" ? `${head} ` : head, open: opened, close, keys };
};

/** A declaration with no keys, said by its own text on one line, shortened past `PREVIEW_WIDTH`. */
const textPart = (text: string): PreviewPart => {
  const flat = text.replace(/\s+/g, " ").trim().replace(VISIBILITY, "").replace(/;$/, "");
  return { text: flat.length <= PREVIEW_WIDTH ? flat : `${flat.slice(0, PREVIEW_WIDTH).trimEnd()} …` };
};

/** The preview a span carries: its lines, and the summary code wrote beside them (see `spanSchema`). */
const withPreview = ({ span, parts }: Found): Span => {
  if (parts.length === 0) return span;
  const keysShown = parts.length > 1 ? PREVIEW_KEYS_IN_RUN : PREVIEW_KEYS_ALONE;
  return { ...span, preview: { lines: parts.map((part) => previewLine(part, keysShown)), summary: span.summary } };
};

/**
 * The spans code finds in one hunk of `path`. A real parser reads the code, so strings, regexes, templates
 * and JSX are what they are, not guessed from the characters around a bracket (an earlier scanner was, and broke
 * three ways in three fixes). Given the whole file at the head (`fileText`), it parses that and keeps the spans inside
 * the hunk, so a hunk that starts inside a comment or a template string reads right; without it, the hunk's own lines.
 * Outermost first, and never two spans sharing a line: a span found is not looked inside.
 */
export function findSpans(
  path: string,
  hunk: Hunk,
  preferences: SpanPreferences,
  fileText?: string,
  /** Tree-sitter's parsers (`loadSyntax`); without them, or for a language with no grammar, imports fall back to the regex. */
  syntax?: Syntax,
): Span[] {
  const hunkLines: NewLine[] = hunk.lines.flatMap(([sign, , number, text]) =>
    sign !== "-" && number !== null ? [{ number, text }] : [],
  );
  // New lines straight after removed ones: a span is a range of new lines, so one running across them would fold the
  // removed lines too (#163 hid a whole removed plugin under "6 import lines"). A run of imports breaks there.
  const afterRemoved = new Set(
    hunk.lines.flatMap(([sign, , number], index) =>
      sign !== "-" && number !== null && hunk.lines[index - 1]?.[0] === "-" ? [number] : [],
    ),
  );
  // Imports by the regex only where no parser can read the file (no grammar for it, or too long); otherwise by one.
  // The regex's guess at imports, for when the file can't be parsed: worked out only then.
  const byRegex = (): Span[] => {
    if (!preferences.imports) return [];
    const guessed = importLines(
      path,
      hunkLines.map((line) => line.text),
    );
    return importSpans(hunkLines, (_, index) => guessed[index]!, afterRemoved);
  };
  // The whole file when it is given and not too long to parse; otherwise the hunk's own lines.
  const whole = fileText !== undefined && fileText.length <= LONGEST_PARSED;
  const lines = whole ? fileText.split("\n").map((text, index) => ({ number: index + 1, text })) : hunkLines;
  const source = lines.map((line) => line.text).join("\n");
  if (source.length > LONGEST_PARSED) return byRegex();
  const parsed = syntax?.parse(path, source) ?? null;
  if (parsed === null) return byRegex();
  const inHunk = new Set(hunkLines.map((line) => line.number));
  // A declaration that was there before and changed inside (a key added, removed or edited, beside lines that stayed)
  // is looked inside rather than folded whole, since the edit is the point of the hunk. One that is new from its first
  // line to its last can fold. Unchanged lines say "it was there"; added lines, or a new line straight after a removed
  // one, say "and it changed".
  const signs = new Map(
    hunk.lines.flatMap(([sign, , number]) => (sign !== "-" && number !== null ? [[number, sign] as const] : [])),
  );
  const editedInside = (span: Span) => {
    const numbers = Array.from({ length: span.to - span.from + 1 }, (_, offset) => span.from + offset);
    const removedInside = numbers.some((number) => number > span.from && afterRemoved.has(number));
    const kept = numbers.some((number) => signs.get(number) === " ");
    const added = numbers.some((number) => signs.get(number) === "+");
    return removedInside || (kept && added);
  };
  const importNumbers = new Set([...parsed.importRows].map((row) => lines[row]!.number));
  const imports = preferences.imports
    ? importSpans(hunkLines, (line) => importNumbers.has(line.number), afterRemoved)
    : [];
  const spanOf = (node: SyntaxNode): Found | null => {
    const found = node.described;
    if (found === null) return null;
    const minimum = preferences[found.kind === "types" ? "types" : "objects"];
    const { from, to } = node;
    if (minimum === false || to - from + 1 < minimum) return null;
    // The summary starts where the node's own line does, never with a neighbour's closer (`} = {`).
    const opening = lines[from]!.text.trim().replace(/^[}\])]+[,;]?\s*(=\s*)?/, "");
    const summary =
      found.kind === "types"
        ? `${asCode(found.name)}${found.keys.length > 0 ? `: ${listed(found.keys.map(asCode))}` : ""}`
        : objectSummary(opening.replace(/\s*[({]+\s*$/, ""), found.keys);
    // A type is previewed by the line that names it, opening its members (`type X struct {`, `interface B extends A
    // {`), which a Rust struct's first line is not (its `#[derive]`); by its name where that line opens nothing
    // (Python's `class Foo:`), and one with no members by its own text, which is what it says.
    const text = () =>
      lines
        .slice(from, to + 1)
        .map((line) => line.text)
        .join(" ");
    const word = found.name.split(" ").at(-1) ?? found.name;
    const naming = lines
      .slice(from, to + 1)
      .map((line) => line.text.trim().replace(VISIBILITY, ""))
      .find((line) => new RegExp(`(^|\\W)${word.replace(/[$]/g, "\\$&")}(\\W|$)`).test(line));
    const typePart = (): PreviewPart => {
      if (found.keys.length === 0) return textPart(text());
      return naming !== undefined && /[({[]$/.test(naming)
        ? openingPart(naming, found.keys)
        : { head: `${found.name} `, open: "{", close: "}", keys: found.keys };
    };
    const part = found.kind === "types" ? typePart() : openingPart(opening.replace(VISIBILITY, ""), found.keys);
    return {
      span: { from: lines[from]!.number, to: lines[to]!.number, kind: found.kind, summary },
      parts: [part],
      name: found.name,
    };
  };
  // A span that reaches past the hunk (the object a hunk sits inside) isn't this hunk's: look inside it instead.
  const visit = (node: SyntaxNode): Found[] => {
    const found = spanOf(node);
    const fits =
      found !== null && inHunk.has(found.span.from) && inHunk.has(found.span.to) && !editedInside(found.span);
    return fits ? [found] : node.children().flatMap(visit);
  };
  const found = visit(parsed.root)
    .sort((a, b) => a.span.from - b.span.from)
    .reduce<Found[]>((kept, each) => {
      const last = kept.at(-1);
      return last !== undefined && each.span.from <= last.span.to ? kept : [...kept, each];
    }, []);
  // A one-line type can join a run from either end only over the hunk's own new lines, and never across removed ones,
  // which would fold with it.
  const joinable = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, offset) => from + offset).every(
      (number, index) => inHunk.has(number) && (index === 0 || !afterRemoved.has(number)),
    );
  return [...imports, ...runsOfTypes(found, lines, joinable).map(withPreview)].sort((a, b) => a.from - b.from);
}

/**
 * An object's summary, its opening and keys as code: `` `const settings` = { `a`, `b` and 2 more } ``. The `=` stays
 * outside, so the name it binds reads as a name rather than a fragment of a statement.
 */
const objectSummary = (head: string, keys: string[]): string => {
  const bound = /^(.*?)\s*=$/.exec(head)?.[1];
  const opening = bound !== undefined ? `${asCode(bound)} = ` : head === "" ? "" : `${asCode(head)} `;
  return `${opening}{ ${listed(keys.map(asCode))} }`;
};

/** Runs of import lines, at least two long, broken where removed lines sit between two (`breaksBefore`). */
function importSpans(
  lines: NewLine[],
  isImport: (line: NewLine, index: number) => boolean,
  breaksBefore: Set<number>,
): Span[] {
  return lines
    .reduce<{ from: number; to: number; count: number }[]>((runs, line, index) => {
      if (!isImport(line, index)) return runs;
      const last = runs.at(-1);
      const previous = lines[index - 1];
      return last !== undefined &&
        previous !== undefined &&
        last.to === previous.number &&
        isImport(previous, index - 1) &&
        !breaksBefore.has(line.number)
        ? [...runs.slice(0, -1), { ...last, to: line.number, count: last.count + 1 }]
        : [...runs, { from: line.number, to: line.number, count: 1 }];
    }, [])
    .filter((run) => run.to > run.from)
    .map((run) => ({ from: run.from, to: run.to, kind: "imports", summary: `${run.count} import lines` }));
}

/** A run of types being built: the span, the names its summary lists, and its preview's parts. */
interface Run extends Found {
  names: string[];
}

/**
 * Type declarations next to each other fold as one span, ``types: `Context`, `Earlier`, `StepBase` and 2 more``,
 * rather than one each: a reader skimming past types wants to skip them once, and a heading over the run doesn't then
 * sit above a mix of shown and folded types. A one-line type joins the run wherever it sits beside it, between two declarations or
 * at either end (FLOW-25): one left out at an end showed above a folded run as if it were the one that mattered.
 */
function runsOfTypes(found: Found[], lines: NewLine[], joinable: (from: number, to: number) => boolean): Found[] {
  const textAt = new Map(lines.map((line) => [line.number, line.text]));
  const oneLiner = (number: number): PreviewPart[] => {
    const text = textAt.get(number) ?? "";
    return ONE_LINE_TYPE.test(text) ? [textPart(text)] : [];
  };
  const oneLinerName = (number: number) => ONE_LINE_TYPE.exec(textAt.get(number) ?? "")?.[1] ?? [];
  // A declaration's name is the last word before its members, whatever its keyword (`enum class Mode: PLAY, STOP`).
  const nameOf = (each: Found) => (each.name ?? "").split(" ").at(-1) ?? "";
  const runs = found.reduce<Run[]>((built, each) => {
    const last = built.at(-1);
    const between =
      last === undefined
        ? []
        : Array.from({ length: each.span.from - last.span.to - 1 }, (_, offset) => last.span.to + 1 + offset);
    const adjacent =
      last !== undefined &&
      last.span.kind === "types" &&
      each.span.kind === "types" &&
      between.every((number) => BETWEEN_TYPES.test(textAt.get(number) ?? ""));
    if (!adjacent) return [...built, { ...each, names: [nameOf(each)] }];
    // A one-line type between them folds with the run, so it is named in the summary and previewed too.
    return [
      ...built.slice(0, -1),
      {
        span: { ...last.span, to: each.span.to },
        names: [...last.names, ...between.flatMap(oneLinerName), nameOf(each)],
        parts: [...last.parts, ...between.flatMap(oneLiner), ...each.parts],
      },
    ];
  }, []);
  return runs.map((run) => {
    if (run.span.kind !== "types") return run;
    // The one-line types beside the run at each end: the furthest one reached over lines that could sit between types
    // and still joinable to the run, so a nearer one joins when one further off is cut off by a removed line.
    const reach = (start: number, step: 1 | -1): number[] => {
      const walked = Array.from({ length: lines.length }, (_, offset) => start + step * (offset + 1));
      const stop = walked.findIndex((number) => !textAt.has(number) || !BETWEEN_TYPES.test(textAt.get(number)!));
      const over = stop === -1 ? walked : walked.slice(0, stop);
      const furthest = over.findLastIndex(
        (number) =>
          ONE_LINE_TYPE.test(textAt.get(number)!) && (step === -1 ? joinable(number, start) : joinable(start, number)),
      );
      return furthest === -1 ? [] : over.slice(0, furthest + 1);
    };
    const above = reach(run.span.from, -1).reverse();
    const below = reach(run.span.to, 1);
    const from = above[0] ?? run.span.from;
    const to = below.at(-1) ?? run.span.to;
    const names = [...above.flatMap(oneLinerName), ...run.names, ...below.flatMap(oneLinerName)];
    const span = { ...run.span, from, to };
    return {
      span: names.length > 1 ? { ...span, summary: `types: ${listed(names.map(asCode))}` } : span,
      parts: [...above.flatMap(oneLiner), ...run.parts, ...below.flatMap(oneLiner)],
    };
  });
}
