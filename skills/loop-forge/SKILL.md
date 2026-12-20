---
name: loop-forge
description: Use when a writing task that has to stay true to someone's facts (a resume, a service page, a store listing, a bid, a set of copy) should be broken into steps, each drafted, reviewed by a hostile expert and revised once, ending with a list of questions only the owner of the facts can answer. Triggers - "run it through loop forge", "forge this", a task.yaml in a loop-forge spec folder, or "what would we need to know to say more?". Also use for loop folders (a contract.yaml with exam/, champion/, steer.md): "run a round on <loop>", "score the challenger", "make blind pairs", "morning brief", "open the workbench".
---

# Loop Forge: draft, one hostile review, revise

You are the controller. You never write a step's output and you never review it. You plan, dispatch a writer and a reviewer per step, run the script checks, assemble the page, and gather the questions for the owner.

Why this shape: in a blind test on a resume (`examples/resume-tailor/bake-off/report.md`), plain Claude made up claims even when told not to, and couldn't see them in its own draft. One hostile reviewer and one revision fixed that and produced the resume both readers liked best. A many-round loop judged against a checklist was just as safe, but readers ranked it last, because the writer wrote to the rules instead of the reader. So: one separate reviewer, one revision, and no scoring.

`LF` below means the CLI: `node "${CLAUDE_PLUGIN_ROOT}/bin/loopforge.mjs"` when installed as a plugin, otherwise `node <repo>/bin/loopforge.mjs`. It needs no npm install. Run `LF help` for every command.

## 0. Spec

A task is a folder with `task.yaml` (goal, context, steps, dependencies) and `criteria/<type>.yaml` (notes for each kind of step). See `examples/resume-tailor/`. If the user gives you a task with no spec, write one: 2 to 5 steps, each with a `brief`, a `type` and `needs`. Keep the context's "facts you may use", "facts you may not invent" and "must not claim" explicit: the reviewer holds the writer to them.

In a criteria file, `kind: rubric` entries are notes on what this kind of step has to do, for the writer and the reviewer. `kind: check` entries are hard limits a script decides (word counts, banned phrases, reading grade, a required phrase, any `command`). Keep both short. A long list of notes makes the writer write to the list.

## 1. Readiness

```
LF validate <task.yaml>
LF plan <task.yaml>
```

`plan` exits 2 and lists **acquire tasks** when a step lacks something. Do each one; never write around a gap.

- **knowledge**: research it (web search, the user's files) and write the file with a source for every claim. Thin sources: say so in the file.
- **skill**: find an installed skill that covers it; otherwise write one and run it once on a small sample before any step relies on it.
- **criteria**: draft `criteria/<type>.yaml` with a few notes and any hard limits.

Re-run `plan` until it exits 0.

## 2. Each step: draft, review, revise

```
RUN=$(LF new-run <task.yaml>)
```

For each step in `plan` order, in `$RUN/<step>/`:

1. **Draft.** Dispatch `lf-generator` with: goal and context from the spec, the step brief, the paths of every upstream `final.md`, `LF criteria <task.yaml> <step>`, any knowledge files, and the output path `$RUN/<step>/draft.md`.
2. **Limits.** `LF check <task.yaml> <step> draft.md`. If it exits 1, the review still goes ahead: pass the check results to the reviser along with the review.
3. **Review.** Dispatch `lf-reviewer` with the same context, the step's notes, the draft and its `gaps.md`, and the path `$RUN/<step>/review.md`. Don't show it the writer's reply.
4. **Revise.** Dispatch `lf-generator` again with the draft, `review.md`, any failed checks and the output path `$RUN/<step>/final.md`. It rewrites `gaps.md` to match.
5. **Limits again.** `LF check <task.yaml> <step> final.md`. If a limit still fails, send the writer the check results once more for a mechanical fix. That is the only extra pass: no second review.

Steps that don't depend on each other can be dispatched in parallel.

**A step with `role: rival`** uses `lf-rival` in place of `lf-generator`, for the draft and the revision. It writes what a competitor would write with no facts to respect, and one `GAP:` question in `gaps.md` for every claim the facts don't support. Tell the reviewer it's a rival: inventing is the point, and the defects are a claim with no question, a question the owner can't settle with yes, no or a number, a move a real competitor would make that it missed, or a tag naming something its line doesn't speak to. Nothing may `need` a rival, and `assemble` leaves it off the page. Its questions reach the owner through `LF questions`, after the ones the page needs.

**A step with `role: brief`** is working material for the other steps, such as a persona map or a fit map. It runs like any step and can own an integration problem, but `assemble` leaves it off the page, because the reader never sees it. Give the integration reviewer its `final.md` as context.

## 3. Integration: the whole page, once

If the task has an `integration` block, run it when every step has a `final.md`. Each step reviewed alone can't see that the headline promises a phone call while the only button sends a text.

1. `LF assemble <task.yaml> $RUN --out $RUN/integration/page.md`. If it warns that the task's facts changed since the run started, rerun the steps that rely on what changed first.
2. Dispatch `lf-reviewer` with node `integration`, the assembled page, every brief step's `final.md`, every step's `gaps.md` and `LF criteria <task.yaml> integration`. It names the step that owns each problem.
3. For each step named as an owner, dispatch the writer once more with its `final.md`, the integration review (the points it owns) and the path `final.md`. Then, in plan order, give each step built on a changed step its new upstream and one revision pass. No new review.
4. Assemble again to `$RUN/integration/final.md` and run `LF check <task.yaml> integration` on it.

## 4. After the run

```
LF questions <task.yaml> $RUN --out $RUN/questions.md
```

Write `$RUN/report.md`: per step, what the review found (its must-fix count, and anything the revision chose not to take); what integration sent back; the final page; and the questions. Then put the questions to the user, because they decide what the page can say next time.

The **questions** are the most valuable thing the run makes: the facts that would let the page say more, ranked by how many steps they'd unblock, then the rival's lines, ranked so the first few cover different things the reader needs to believe. A plain draft either leaves those gaps without saying so or makes something up to fill them.

## Rules that keep it honest

- The writer and the reviewer are always separate subagents. If you catch yourself fixing the output, stop and send it back through the writer.
- One review per step. A second review round invites the writer to chase the reviewer instead of the reader.
- A script's count is final. Writers misjudge their own word counts.
- An answer the owner gives goes into `task.yaml`'s facts, and the next run starts from there. That is how the page gets better: from better facts, not from stricter rules.

## Loops: making one thing better against an exam

A loop folder holds one promise (`contract.yaml`), an exam the owner labelled, the current `champion/`, any `challengers/<name>/`, and the three files the owner steers with: `steer.md`, `decisions.md` and blind pair picks. `LF loop-new <dir>` makes one.

The exam is split on disk. `exam/train.yaml` is what you and every subagent may read while improving the loop. `exam/holdout.yaml` is read only by `LF loop-score`. Never open it, never pass it to a subagent, and never name a holdout case in a challenger: `loop-score` refuses a challenger whose files name one. After 3 challengers have been scored on one holdout, `loop-score` refuses a fourth until the owner refreshes the holdout, because a holdout looked at that often stops measuring anything.

A round:

1. Read `steer.md` and `decisions.md`. Answered decisions are instructions. For unanswered ones, run on the default, and say so in the round report.
2. Need something only the owner can decide? Add a block to `decisions.md` (`## D<n>: question`, then `- options:`, `- default:`, `- answer:`) and carry on with the default. Never stop the round to ask.
3. Propose one change, as `challengers/<name>/`, using train cases and past runs. One lesson per challenger, so a result traces back to its cause.
4. Run it: `LF loop-run <dir> <version> train` prints a run folder and the agent-call cost. Dispatch subagents to answer each case into `out/<case>.<ext>`, then `LF loop-score <dir> <run-id>`. Only a train result that beats the champion goes on to holdout.
5. Holdout: run both champion and challenger on holdout (the champion's run is reused while the exam is unchanged), score, then `LF loop-compare <dir> <challenger>`. It needs more wins than losses and a sign test p < 0.05.
6. For outputs a person judges by taste (copy, layouts, art), `LF pairs-make <dir> <run-a> <run-b> --n 10`. Write a separate judge subagent's picks for the same pairs to `pairs/<batch>/judge.jsonl` (`{"pair":"p1","pick":"left"}` per line), without ever seeing which version is which. The owner picks on the workbench. `LF pairs-tally` unblinds both and reports how often the judge agreed with the owner. Below 80%, fix the judge before trusting it on anything else.
7. Never promote on your own. `LF loop-promote <dir> <challenger>` checks the gate, and only `--yes` after the owner says yes in chat or answers a decision for it.

`LF brief <root>` writes the morning brief across every loop. `LF workbench <root> --lan` serves the owner's page (pairs, decisions, steer, brief) to a phone on the same network. Its link carries a token, so share it only with the owner.
