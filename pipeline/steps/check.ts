/**
 * Step 7: whether the review can be trusted to show the PR. Every problem names the step whose output is wrong, and
 * the runner sends the review back there; going back means correcting that step's file, not redoing its work.
 *
 * - **Fit** (`checkReview`, the app's own load check): steps, block headings and anchors line up with the diff.
 * - **Coverage:** every changed file was reviewed (step 2) and placed (a step, tests, or not-for-review).
 * - **Pin:** the review is of the PR's head as it is now, and `diff.json` is the one fetched there (ARCH-4).
 * - **Signposts:** no block shows more than `LONG_BLOCK` lines in a row without a heading over them, since with comments
 *   hidden there is nothing else to steer by.
 * - **Proofread:** what the proofread step found reading the review as the reader first sees it.
 */
import { readFileSync } from "node:fs";
import { checkReview, foldedRuns, foldReason, loadReview, type Review } from "../../src/review/model.ts";
import { commentMarks, commentsAreProse } from "../../src/review/comments.ts";
import type { Hunk } from "../../src/diff/parseDiff.ts";
import { hashOf, type Artefact, type Workspace } from "../artefacts.ts";
import { MAX_MOVES, MAX_REREVIEWS, reReviewPlan, type CommitSinceReview } from "../loops.ts";
import type { StepId } from "../pipeline.ts";

export interface Problem {
  problem: string;
  /** The step to go back to. */
  back: StepId;
  /** From the proofread: a reading, not a fault, so it sends the review back only once. */
  proofread?: boolean;
  /** Why, when it bounds a loop (`loops.ts`): commits to review, or the PR moving on by itself. */
  reason?: "unreviewed" | "moved";
}

/** The commits since the review last finished, and how many rounds of re-review they have already caused. */
export interface SinceReview {
  commits: CommitSinceReview[];
  rounds: number;
  /** Times the PR has moved on under the run since a person stepped in (`movesSince`). */
  moves?: number;
}

/**
 * The commits since the review, as problems: back to review as the PR moving on when one is new work the fix step
 * didn't make (a fresh round, so the round cap doesn't hide it), or as a round of re-review when a fix needs one.
 * Run at refetch, so judge, narrate and proofread never work on code the review hasn't seen, and again at the check.
 */
export function sinceProblems(since: SinceReview): Problem[] {
  const fresh = since.commits.filter((commit) => !commit.fix);
  if (fresh.length > 0 && (since.moves ?? 0) < MAX_MOVES) {
    const newest = fresh.at(-1)!.sha.slice(0, 7);
    const count = `${fresh.length} commit${fresh.length === 1 ? "" : "s"}`;
    return [
      {
        problem: `${count} since the review the fix step didn't make (newest ${newest}): the PR moved on, so review it again`,
        back: "review",
        reason: "moved",
      },
    ];
  }
  return reReviewPlan(since.commits, since.rounds).review
    ? [
        {
          problem: `${since.commits.length} commits since the review need reviewing (round ${since.rounds + 1} of ${MAX_REREVIEWS})`,
          back: "review",
          reason: "unreviewed",
        },
      ]
    : [];
}

/** Every changed file `findings.json` says nothing about, back to review: whatever the round cap says, since no agent read it. */
export const uncovered = (work: Workspace): Problem[] => {
  const findings = work.read("findings");
  return work
    .read("diff")
    .filter((file) => findings.files[file.path] === undefined)
    .map((file) => ({
      problem: `${file.path} is changed but findings.json says nothing was checked in it`,
      back: "review" as const,
    }));
};

/**
 * Lines a block can show in a row with no heading over them. Alden, 2026-11-22: a block "maybe 10-20 lines long", kept
 * clear and focussed by short storytelling headings, one per part, rather than one heading anywhere excusing the rest.
 * The narrate prompt aims for about 10; past this the check sends it back.
 */
export const LONG_BLOCK = 20;

/**
 * The longest run of code each block shows with no heading over it (the block's title starts one, each section another),
 * as problems for the narrative when past `LONG_BLOCK`. Counted: shown new and unchanged lines, not blank ones, not
 * folded ones, and not comments where comments are hidden.
 */
export function unsignposted(review: Review): Problem[] {
  // Only files read in a step: tests are folded into their own group, and their names say what each case is.
  const read = new Set(review.annotations.steps.flatMap((step) => step.files));
  return Object.entries(review.files).flatMap(([path, file]) =>
    file.hunks.flatMap((hunk, hunkIndex) => {
      if (!read.has(path) || foldReason(review, path, hunkIndex) !== null) return [];
      const block = review.annotations.blocks[path]?.[hunkIndex];
      const headings = new Set((block?.sections ?? []).map((section) => section.line));
      const runs = foldedRuns(review, path, hunkIndex);
      const isComment = commentMarks(hunk, path);
      const counts = ([sign, , , text]: (typeof hunk.lines)[number], index: number) =>
        sign !== "-" &&
        text.trim() !== "" &&
        !isComment(index) &&
        !runs.some((run) => index >= run.from && index < run.to);
      // Walk the block: a section's line starts a new stretch, and the longest stretch is kept with where it began.
      const { longest } = hunk.lines.reduce(
        (walk, line, index) => {
          const newNumber = line[2];
          const fresh = newNumber !== null && headings.has(newNumber);
          const current = fresh ? { length: 0, from: newNumber } : walk.current;
          const from = current.from ?? newNumber;
          const grown = counts(line, index) ? { length: current.length + 1, from } : { ...current, from };
          return { current: grown, longest: grown.length > walk.longest.length ? grown : walk.longest };
        },
        {
          current: { length: 0, from: null as number | null },
          longest: { length: 0, from: null as number | null },
        },
      );
      return longest.length > LONG_BLOCK
        ? [
            {
              problem: `${path} block ${hunkIndex + 1} shows ${longest.length} lines in a row with no heading, from line ${longest.from}: give each part a short storytelling heading (about 10 lines each)`,
              back: "narrate" as const,
            },
          ]
        : [];
    }),
  );
}

/** Words in a span's summary that are only its frame, not a name in the code. Compared lower-cased. */
const FRAME_WORDS = new Set(["types", "import", "imports", "lines", "line", "more", "and", "const", "let", "export"]);

const IDENTIFIER = /[A-Za-z_$][\w$]*/g;

/**
 * A code line without its string literals and comments, whose words are prose rather than names: a JSDoc's "the" or
 * a message's "for" would otherwise match any heading using them. A string or block comment still open at the end of
 * the line takes the rest of it. Earlier alternatives win at each position, so a `//` inside a string stays a string.
 */
const STRINGS_AND_COMMENTS = /(["'`])(?:\\.|(?!\1).)*(?:\1|$)|\/\*.*?(?:\*\/|$)|\/\/.*$/g;

/**
 * The identifiers on the lines a span folds, on its own side of the diff: code only, so comment lines (the parser's
 * marks, or the prefix guess) are skipped, and in a code file a line's strings and trailing comment are dropped.
 */
const namesFolded = (
  path: string,
  hunk: Hunk | undefined,
  span: { from: number; to: number; side?: "old" },
): Set<string> => {
  if (hunk === undefined) return new Set();
  const numberAt = span.side === "old" ? 1 : 2;
  const isComment = commentMarks(hunk, path);
  const code = (text: string) => (commentsAreProse(path) ? text.replace(STRINGS_AND_COMMENTS, " ") : text);
  return new Set(
    hunk.lines
      .filter((line, index) => {
        const number = line[numberAt];
        return typeof number === "number" && number >= span.from && number <= span.to && !isComment(index);
      })
      .flatMap((line) => [...code(line[3]).matchAll(IDENTIFIER)].map(([word]) => word)),
  );
};

/**
 * Sections that name what a fold below them hides (the declaration, or two or more of its keys): a heading about a type
 * means the type should show (Reading preferences), so the span goes back to the judge to unfold. The judge folds
 * before narrate writes headings, so only a step after both can see it.
 *
 * A name is a word of the span's summary that is also an identifier on the lines it folds: summaries are prose ("the
 * imports for following names"), and taking their every word as a name sent back any section whose heading said "the".
 */
export function headedFolds(work: Workspace): Problem[] {
  if (!work.has("narrative")) return [];
  const folds = work.read("folds");
  const { blocks } = work.read("narrative");
  const hunksOf = new Map(work.read("diff").map((file) => [file.path, file.hunks]));
  return Object.entries(blocks).flatMap(([path, headings]) =>
    headings.flatMap((heading, hunkIndex) =>
      (folds[path]?.[hunkIndex]?.spans ?? []).flatMap((span) => {
        const inCode = namesFolded(path, hunksOf.get(path)?.[hunkIndex], span);
        const names = [...span.summary.matchAll(IDENTIFIER)]
          .map(([word]) => word)
          .filter((word) => word.length > 2 && !FRAME_WORDS.has(word.toLowerCase()) && inCode.has(word));
        const [name, ...keys] = names;
        const said = (text: string, word: string) =>
          new RegExp(`(^|[^\\w$])${word.replace(/\$/g, "\\$")}([^\\w$]|$)`).test(text);
        return (heading.sections ?? [])
          .filter((section) => section.line >= span.from && section.line <= span.to)
          .filter((section) => {
            const text = `${section.title} ${section.why ?? ""}`;
            return (name !== undefined && said(text, name)) || keys.filter((key) => said(text, key)).length >= 2;
          })
          .map((section) => ({
            problem: `${path} line ${section.line}: the section "${section.title}" is about what the span ${span.from}-${span.to} folds (${span.summary}); show it`,
            back: "judge" as const,
          }));
      }),
    ),
  );
}

/** A finding or decision anchored in a file listed as not for review, which draws no diff, so it can't be seen. */
export const hiddenAnchors = (review: Artefact<"review">): Problem[] => {
  const unread = new Set(review.notForReview.map((entry) => entry.path));
  return [
    ...review.comments.map((comment) => ({ path: comment.path, title: comment.title, kind: "finding" })),
    ...review.decisions.flatMap((decision) =>
      decision.path === undefined ? [] : [{ path: decision.path, title: decision.title, kind: "decision" }],
    ),
  ]
    .filter((anchor) => unread.has(anchor.path))
    .map((anchor) => ({
      problem: `${anchor.path} holds the ${anchor.kind} "${anchor.title}" but is listed as not for review, which shows no diff: put it in a step`,
      back: "narrate" as const,
    }));
};

/** Which step's file a `checkReview` message is about. Anchors come from findings; the rest is the narrative's. */
export const ownerOf = (message: string): StepId => (/^(comment|decision) "/.test(message) ? "review" : "narrate");

/**
 * `liveHead` is the PR's head on GitHub now, or null when it could not be asked (offline). `since` is what happened
 * after the review last finished: new work goes back to the review step as the PR moving on, and a fix for a blocking
 * finding for at most `MAX_REREVIEWS` rounds; the rest, and any past the caps, are listed in the review as not
 * re-reviewed (`sinceProblems`, `loops.ts`).
 */
export function checkWorkspace(
  work: Workspace,
  liveHead: string | null,
  since: SinceReview = { commits: [], rounds: 0 },
): Problem[] {
  const pr = work.read("pr");
  const diff = work.read("diff");
  const review = work.read("review");
  const files = Object.fromEntries(diff.map((file) => [file.path, file]));

  const fit = checkReview(review, files).map((problem) => ({ problem, back: ownerOf(problem) }));
  const unreviewed = uncovered(work);
  const placed = new Set([...review.steps.flatMap((step) => step.files), ...review.tests.files]);
  const unplacedButNoted = review.notForReview
    .filter((entry) => placed.has(entry.path))
    .map((entry) => ({ problem: `${entry.path} is both in the review and not for review`, back: "narrate" as const }));
  const unreviewedCommits = sinceProblems(since);
  const anchoredUnread = hiddenAnchors(review);
  const headed = headedFolds(work);
  const pin = [
    ...(liveHead === null || liveHead === pr.headCommit
      ? []
      : [
          {
            problem: `the PR has moved on to ${liveHead} since it was fetched at ${pr.headCommit}`,
            // New commits nobody reviewed: back to the start, so the review step sees them (ARCH-5 makes it cheaper).
            back: "fetch" as const,
            reason: "moved" as const,
          },
        ]),
    ...(review.pr.commit === pr.headCommit
      ? []
      : [
          {
            problem: `the review is of ${review.pr.commit ?? "no commit"} but the PR's head is ${pr.headCommit}`,
            back: "refetch" as const,
          },
        ]),
    ...(hashOf(readFileSync(work.pathOf("diff"), "utf8")) === pr.diffHash
      ? []
      : [
          {
            problem: "diff.json is not the diff fetched at the head (edited, or fetched since)",
            back: "refetch" as const,
          },
        ]),
  ];
  // What the proofread saw in the review as the reader first sees it, each back to the step that made it.
  const proofread = work.has("proofread")
    ? work
        .read("proofread")
        .issues.map((issue) => ({ problem: `${issue.where}: ${issue.problem}`, back: issue.back, proofread: true }))
    : [];
  // Only once the review fits its diff, since drawing it needs that.
  const signposts = fit.length === 0 ? unsignposted(loadReview(diff, review)) : [];
  return [
    ...pin,
    ...unreviewedCommits,
    ...unreviewed,
    ...fit,
    ...unplacedButNoted,
    ...anchoredUnread,
    ...headed,
    ...signposts,
    ...proofread,
  ];
}
