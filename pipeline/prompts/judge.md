# Judge: are the folds right, both ways?

`folds.json` has, for every hunk, whether it starts folded and why, from the repo's rules and the defaults. Folding
is only where reading starts: the reader can open any fold. The goal is **the minimal set of information the reader
needs, clearly presented, with more a click away**.

## Check both ways

- **Folded but should show:** a config change that alters behaviour (a new compiler flag, a rule turned off, a
  changed script; only incidental config folds), a data file that is the point of the PR, a stylesheet when the
  styling is the point, a doc the reader has to agree with. Set its `fold` to `null`.
- **Never fold the pipeline's own work**: lines from the fix step's commits (`outcomes.json` names them) show, since
  folding them would be the run hiding what it wrote. A hunk that only changes comments starts folded (`comments`):
  show it when the comment is a contract or a decision the code depends on. And where a re-review disagreed with an earlier pass, show the
  code rather than folding over the disagreement.
- **Shown but could fold:** a mechanical change (a rename across files, a reflow, a moved block), boilerplate, a
  long new doc whose title says enough. Give it a short `fold` label (`rename`, `moved`, `reflow`, `docs`).
- Anything holding a finding or decision always shows whatever its fold says, so don't spend time there.

## Inside a block: spans

Each entry may carry `spans`: runs of new lines (`from` and `to`, inclusive new line numbers) folded to one summary
line. Code has already found imports, type declarations and long object literals; read their summaries and fix any
that say less than they could. **A summary says what the thing is for**, not only what's in it: "the imports for
following names" rather than "4 import lines", "the contract between review and fix" for a schema other steps read.
**Name the key types or variables a span hides, in backticks**, so the reader sees at a glance which names the fold
holds: "`SinceState`: `checking`, `current`, `unknown` or `found`". Code's own summaries already put their names in
backticks, so a summary you write reads the same as one you keep. Never say a count twice ("2 more lines (2 lines)").
A span code found carries a `preview`, the lines of code the app draws for what is inside it: keep it as it is when
you keep the span, and leave a summary that would only restate it exactly as code wrote it, backticks included, which
the app then leaves out.

- **Add the ones only judgement finds: near-duplicates** (FLOW-11). The hand-over's `alike:` lines are code's
  candidates (chunks shaped alike once names and strings are blanked), and its `copies:` lines the same code word for word in two places (two files, often): look at each, and fold the ones that really
  do the same thing; code can't tell that, only that they look it. Look beyond them too. Where several blocks of code do essentially the
  same thing (four functions each calling git a slightly different way, a run of near-identical test cases), leave
  the first one shown as the example and fold the rest as one span, kind `repeat`, its summary naming what they are
  and how they differ ("3 more git calls like this: merge-base, diff, rev-parse"). **First means first in the file**,
  across hunks too: the reader meets them in file order, so a repeat folded above the example it names reads as a
  reference to something not yet seen. When the repeats sit in separate hunks, fold each hunk as `repeat` and leave the
  earliest one shown.
- **Drop a span that hides the point**: a type that *is* the change, an object whose keys are what the PR is about.
  A type isn't the change just by being new or in a new file: one that only restates a shape the PR shows elsewhere
  (a response the server's code builds, a row the test spells out) still folds. Being "the module's interface" isn't a
  reason on its own: keeping a type shown needs something this PR changes in it.
- **Removed code on its own**: a span's `from` and `to` are new line numbers, so a range of them takes the removed
  lines between too, and hides new lines either side. To fold only a run of removed lines (a deleted body between two
  new lines), give the span `"side": "old"` and the removed lines' old numbers.
- A span never covers a line with a finding or decision on it; the app splits around those anyway.

Set `source` on every entry you change to `judge: <why>`.

## Learn the reader

The reader's preferences are the `Reading preferences` section of the reviewer's plan (project `pr-reviewer`):
prose for you, and a yaml block the fold step reads (`spans: { imports, types, objects }`, each `false` or a line
count). Follow the prose. **When the tools serve no `pr-reviewer` project, or it has no such section (a run anywhere
but the reviewer's own repo), use the defaults and say so in your hand-back**: imports, types and long objects fold as
the fold step already folded them, and nothing else is assumed about the reader. Then read the reading logs from past
reviews (`*/reading.jsonl` in the folders beside this review's folder: each line one fold the reader opened or folded
back, with its `kind`). Where a pattern holds across more than one review (every `types` span opened, `generated`
folds never opened), **propose** the change to Alden in your hand-back rather than writing it: preferences are his to
set. When he has said one outright, write it in.

## Teach the repo

When a change is about the kind of file rather than this one PR (this repo's plan files always fold; its
`fixtures/` never do), write it into the reviewed repo's attraverso plan so the next review starts from it:
the `Review rules` context item (find its ref with `search_plan` or `list_items` with status `context`, read it with
`get_item`, then `edit_item` with the whole body). It holds prose for the reviewing agent and one fenced yaml block the
code reads:

```yaml
rules:
  - match: "attraverso.yaml"     # a glob: * within a folder, ** across folders
    class: generated             # generated | data | docs | config | test | styles | code
    fold: always                 # optional: always | never, over the class's own policy
    why: "read on the board, not as YAML"
```

Repo rules come before the defaults and the first match wins. Cite the PR as the rule's source
(`sources` on `edit_item`, kind `docs`, detail the PR's URL). A one-off belongs only in `folds.json`.

Write `folds.json` back with the same shape: one entry per hunk, in order.

Check what you wrote with the hand-over's `check:` line, which lists what is wrong and moves nothing on. Never run
`done`: the session driving the run does, once you have finished.
