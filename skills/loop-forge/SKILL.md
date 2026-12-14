---
name: loop-forge
description: Use when a creative or multi-part task (a landing page, a store listing, a pitch, a set of copy) should be broken into steps that each get generated, attacked by an adversary, and judged against written exit criteria that get stricter every run. Triggers - "run it through loop forge", "forge this", "loop this task", a task.yaml in a loop-forge spec folder, or "why does this keep passing when it isn't good" (the criteria need tightening).
---

# Loop Forge — run a task as nested loops

You are the controller. You never write a node's output yourself and you never judge it. You plan, dispatch three subagents per round, run the deterministic gate, and keep the ledger. The point of the split: the writer, the attacker and the judge cannot share a blind spot, and the only thing that decides "done" is a gate that gives the same answer every time.

`LF` below means the CLI: `node "${CLAUDE_PLUGIN_ROOT}/bin/loopforge.mjs"` when installed as a plugin, otherwise `node <repo>/bin/loopforge.mjs`. It needs no npm install. Run `LF help` for every command.

## 0. Spec

A task is a folder with `task.yaml` (goal, context, nodes, dependencies) and `criteria/<node-type>.yaml` (versioned exit criteria). See `examples/window-repair/` in the repo. If the user gives you a task with no spec, write one: 3–6 nodes, each with a `brief`, a `type` and `needs`. Keep the context's "facts you may use" and "facts you may not invent" explicit — the judge enforces them.

## 1. Readiness — before anything is generated

```
LF validate <task.yaml>
LF plan <task.yaml>
```

`plan` exits 2 and lists **acquire tasks** when a node lacks something. Do each one; never generate around a gap.

- **knowledge** — research it (web search, the user's files) and write the file with a source for every claim. Thin sources: say so in the file.
- **skill** — find an installed skill that covers it; otherwise write one and **certify** it: run it once on a small sample and check the result before any node relies on it.
- **criteria** — draft `criteria/<type>.yaml`, `version: 1`. Prefer `check` criteria (word limits, banned phrases, reading grade, required phrase, any `command`) wherever a script can decide; `rubric` only for what needs judgement. Tell the user these are provisional.

Re-run `plan` until it exits 0.

## 2. Run

```
RUN=$(LF new-run <task.yaml>)
```

For each node in `plan` order, rounds 1..`max_rounds` (default 3). Paths: `$RUN/<node>/round-<r>/`.

1. **Generate.** Dispatch `lf-generator` with: goal + context from the spec, the node brief, the paths of every upstream `final.md`, `LF criteria <task.yaml> <node>`, the output path `$RUN/<node>/round-<r>/output.md`, and on r>1 the previous output, `verdict.json` and `adversary.json`.
2. **Cheap gate first.** `LF check <task.yaml> <node> <output> > checks.json`. If it exits 1, skip the adversary and judge this round and go to the next round with `checks.json`. Tell the generator the script's count is the one that counts: generators misjudge their own word counts.
3. **Attack.** Dispatch `lf-adversary` with the same context, the criteria and the output; it writes `adversary.json`. Do not show it the generator's reply.
4. **Judge.** Dispatch `lf-judge` with the criteria, the node type's candidates file if one exists, the output, the upstream outputs, the context and `adversary.json`; it writes `judge.json`. Do not show it the generator's reply or your opinion.
5. **Gate.** `LF gate <task.yaml> <node> <output> --judge judge.json --round <r> --out verdict.json`, adding `--prev <round r-1 verdict.json>` from round 2 on. If the judge fails a rule it passed last round and everything it quotes was already in last round's output, the gate keeps the earlier pass and logs a flip (`flips` in the verdict). Don't send the generator after a flip: nothing it wrote changed. Exit 0 = pass. Confirmed adversary findings are added to `criteria/<type>.candidates.yaml` automatically.
6. **Pass:** copy the output to `$RUN/<node>/final.md`, then `LF record <task.yaml> verdict.json --run <run-id>`. Next node.
   **Fail:** next round. **Out of rounds:** record the last verdict anyway (if the last round failed the script checks, make it with `LF gate ... --checks-only --carry <last judged round's verdict.json>`, so the ledger keeps the last real rulings and never logs an unjudged rule as a fail) (failures are what the band rule learns from), stop — downstream nodes depend on this one — and report which criteria never passed.

Dispatch subagents in the foreground, one at a time: each round depends on the last.

**A node with `role: rival`** runs the same rounds, with `lf-rival` in place of `lf-generator`. It writes the output a competitor would write with no facts to respect, and one `GAP:` question in `gaps.md` for every claim the facts don't support. Tell the adversary and the judge it's a rival: inventing is the point, and the defects are a timid output, a claim with no question, or a question the owner can't settle with yes, no or a number. Nothing may `need` a rival, `assemble` leaves it out of the page, and it never owns an integration fix. Its questions reach the owner through `LF questions`, listed after the ones the page already needs.

**A node with `role: brief`** is working material for the other steps, such as a persona map or a fit map. It runs and passes like any step and can own an integration fix, but `assemble` leaves its text off the page, because the reader never sees it. Give the integration adversary and judge its `final.md` as context.

## 2b. Integration — every step's output together

If the task has an `integration` block, run it once every node has a `final.md`. Each step passing on its own doesn't mean they fit: a headline can promise a phone call while the only button sends a text, and no single step's judge can see both. Rounds 1..`integration.max_rounds` (default 2), in `$RUN/integration/round-<r>/`:

1. `LF assemble <task.yaml> $RUN --out $RUN/integration/round-<r>/page.md`, then `LF check <task.yaml> integration <page.md>`. If `assemble` warns that some nodes passed against different task facts (someone changed `goal` or `context` after they ran), rerun those nodes and everything built on them first: they may say things the task no longer says.
2. Dispatch `lf-adversary` and then `lf-judge` with node `integration`, the assembled page, every step's `gaps.md` and `LF criteria <task.yaml> integration`. Both name an `owner` step for each problem.
3. `LF gate <task.yaml> integration <page.md> --judge judge.json --round <r> --out verdict.json` (plus `--prev` from round 2). Exit 0: copy `page.md` to `$RUN/integration/final.md`, record the verdict, done.
4. Fail: the verdict lists `reopen` (the steps that own the problems) and `rerun` (those plus every step built on them, in plan order). For each step in `rerun`, run more node rounds, numbered after its last one, up to its `max_rounds` again. Give a `reopen` step the integration verdict and findings that name it. Give the others their new upstream `final.md` and say only that it changed. Then assemble and judge again.
5. Anything in `unrouted` (a failed check, or a ruling with no valid owner) can't be sent back automatically: report it and stop.

Out of integration rounds: record the last verdict and report what never passed.

## 3. After the run

```
LF band <task.yaml>
```

Write `$RUN/report.md`: per node, rounds taken and final verdict; the integration result and any steps it sent back; any judge flips; the gaps from each node's final round (`gaps.md`), merged and deduplicated, as questions for whoever owns the facts; the candidate criteria added this run (from `criteria/*.candidates.yaml`), each with the finding that produced it; and the band table.

Then put two lists to the user, because both change what every future run is judged on and that is their call:

- **Candidates to promote** — `LF promote <task.yaml> <type> <id>` adds one to the real criteria and bumps the version.
- **Band proposals** — `reword` (the judge ruled both ways on unchanged text: the rule is too vague to judge consistently, so make it more specific before anything else), `tighten` (passes ~always: it no longer separates good from great; propose a harder version), `loosen-or-split` (fails ~always: too vague or two rules in one). Apply by editing the criteria file and bumping `version`, with a `changelog` line.

Never promote or edit criteria inside the same run that is being judged by them.

## Rules that keep it honest

- Done is the gate's exit code, never anyone's opinion, including yours.
- Same task, same criteria version, same pinned judge model: rulings must be comparable. Changing the rubric means a new `version`.
- An empty or all-pass result from a new criterion is unverified until it has failed something real once. When you add a `check`, run `LF check` on an output it should fail before you trust it.
- Keep generation and judgement in separate subagents. If you catch yourself fixing the output between rounds, stop: feed it back through the generator.
