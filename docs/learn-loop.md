# The learn loop: better skills from finished runs, on the user's own agent

Status: design, not built.

Each run already closes its own knowledge gaps: it asks the owner what it couldn't prove, and the next run uses the answers. Nothing yet improves the loop itself. Recurring review findings, blind-read losses and checks that keep firing get fixed by hand in the criteria, reviewer and knowledge files. The learn loop does that step: it turns finished runs into a proposed change to one skill file, tests the change against a held-out exam, and keeps it only if it wins.

The rules below come partly from an earlier local-model training loop. That loop ran three rounds, trained a small model on its own accepted work, and promoted nothing. The failures are cited inline as (T1) to (T11).

## Who pays: the person running it

Loop Forge never calls a model itself. The CLI is plain Node, with no network access, no API keys and no hosted service. Every model call is a subagent dispatched by the user's own Claude Code session, so it runs on their plan, under their limits and their permission settings. The learn loop follows the same rule:

- No scheduled job of ours, no shared key, no server. A user who wants it on a timer runs their own scheduler against their own Claude Code.
- The CLI prints how many agent calls a round will take before anything starts, and `--budget N` caps it. The controller asks the user once, before the first call, and never partway through (T11).
- Everything a round produces stays in the user's task folder. Nothing is uploaded.

## One round

0. **Write the rule first** (`LF learn-new`, deterministic). This creates `learn/<round>/rule.yaml` before any agent call. It holds the promotion rule, the minimum margin, the exam version and size, and what each outcome will mean. Once the first call is made, the file is read-only. Until every planned exam task has been scored, `learn-judge` prints `partial, no verdict` and nothing else (T1).
1. **Find a lesson** (`LF learn-plan`, deterministic). Read the run archive (`runs/*/`): review findings, `gaps.md` and failed checks. List the findings that recur, meaning the same failure in two or more runs. No recurring finding means no round. Then sort each finding:
   - **A missing fact** (the writer couldn't say it because nobody told it) becomes a question for the owner, not a rule. A loop that learns only from its own output gets sharper but can't learn anything new. New ability needs a fact or a stronger teacher from outside (T4).
   - **A writing or reviewing failure** (the facts were there and got misused) is a lesson the round can work on.
2. **Propose two challengers** (one `lf-learner` subagent).
   - A **file challenger**: a diff to exactly one criteria, reviewer or knowledge file.
   - A **prompt-only challenger**: the same lesson as a single line in the writer's brief. This is the cheapest change that could do the job, and the file change has to beat it, not just the champion (T9).

   One lesson per round, so any result can be traced to its cause. The runs that suggested the lesson can't also be the evidence that it works (T3).
3. **Cheap check first.** Run the file challenger on one exam task, with script checks only. If it breaks a check, the round ends with nothing promoted. Passing this means "not broken", never "better" (T8).
4. **Take the exam** (subagents, inside the budget). Run the exam with the champion (the current files) and with both challengers. The exam is a set of held-out tasks in `exam/` with known-good outcomes the owner labelled. Only `learn-judge` reads `exam/`, once per challenger. The learner never reads it, and nothing reads it while proposing or choosing (T3). Champion runs are cached per exam version, so later rounds pay only for their challengers.
5. **Judge** (`LF learn-judge`). This is a script over the round folder plus a blind panel, using unlabelled files and a reader prompt pinned in the repo. A per-task preference is the panel's majority. A challenger is promoted only when all three of these hold (T7):
   - **Effect:** the panel prefers it over the champion and over the prompt-only challenger on at least the minimum margin of exam tasks.
   - **Chance:** a one-sided sign test across exam tasks gives p < 0.05. With 5 tasks, that means 5 of 5. A 3-task exam can never pass: 3 of 3 gives p = 0.125.
   - **No harm:** every script check still passes. No exam task the changed file doesn't apply to gets worse. These untargeted tasks are judged separately, because the targeted ones would flatter the change.
6. **Keep or archive** (`LF learn-promote`). A winning change is shown to the user as a diff with the exam result, and is written only after their yes. It also gets a version bump and a line in `learn-log.jsonl`. A losing change is archived with its score, so the same idea isn't tried again blind.

## Reading a result honestly

- **Panel noise is the floor.** The panel is a model, and models change their minds. Before a round's first comparison on a new exam version, replay the panel twice on the champion against itself. Record how often a ruling flips. A margin smaller than that flip rate is not a gain, and the verdict says so (T2).
- **Floors and ceilings are listed, not averaged.** Exam tasks where champion and challengers all fail, or all pass, can't show a change either way. The report lists them separately and keeps them out of any "no change" sentence (T5).
- **Exam looks are counted.** `learn-log.jsonl` records the exam version each challenger was scored on. `learn-judge` prints the look count beside every verdict. After 3 looks, the chance threshold no longer means what it says, so the CLI refuses new rounds until the exam is refreshed or replaced (T6).
- **Numbers come from code that checks them.** `learn-judge` writes its report from the raw files in the round folder. A second, independent count over the same files must agree before the report is written. Every sentence that states a number is produced by code that asserts the number first (T10).

## What the learner can never touch

Reward hacking is the known way self-improving loops fail: the loop learns to please its judge instead of getting better. So the judge sits outside the learner's reach:

- `exam/`, `src/checks.mjs`, the panel prompt, the round's `rule.yaml` and the `must_not_claim` rules are read-only to the learner. `learn-promote` refuses any diff that touches them.
- A challenger can't remove or loosen a check that an exam task relies on to pass.
- The owner's facts files are never edited by the learn loop. New facts only come in through the owner's own answers.

## What a round costs

Take a 5-task exam of two-step runs (about 8 calls a run) with 3 panel readers. A round is about:

- 1 learner call
- 8 calls for the cheap check
- 2 challengers × 5 tasks × 8 calls = 80
- 15 panel reads

That's about 104 subagent calls. The first round on a new exam version adds about 40 for the cached champion runs and 30 for the flip-rate replays. The CLI prints the number first, and a round only starts when a finding recurs.

## Resuming

A round is many calls, so every call writes its result to the round folder as it finishes. A stopped round resumes from the last finished call instead of starting over. Anything that can hang gets a time limit, and no step waits on a person except the one yes before the first call (T11).

## Before it can run

- **An exam of at least 5 tasks per task type**, so the sign test can pass at all. One person's resume is one task. A resume exam needs other people's resumes, with their consent, or made-up ones written from a fixed fact sheet.
- **Pinned models for the panel**, so a score difference comes from the change and not from a different reader.

## Build order

1. `learn-plan`: a report of recurring findings from the run archive, already split into missing facts and lessons. It's useful alone, before anything is automated.
2. `exam/` format, `rule.yaml`, and `learn-judge` with the independent recount, tested on hand-made challengers.
3. The `lf-learner` agent, then `learn-promote` with the ledger and the look count.
