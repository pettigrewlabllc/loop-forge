# The learn loop: better skills from finished runs, on the user's own agent

Status: design, not built.

Each run already closes its own knowledge gaps: it asks the owner what it couldn't prove, and the next run uses the answers. Nothing yet improves the loop itself. Recurring review findings, blind-read losses and checks that keep firing get fixed by hand in the criteria, reviewer and knowledge files. The learn loop does that step: it turns finished runs into a proposed change to one skill file, tests the change against a held-out exam, and keeps it only if it wins.

## Who pays: the person running it

Loop Forge never calls a model itself. The CLI is plain Node, with no network access, no API keys and no hosted service. Every model call is a subagent dispatched by the user's own Claude Code session, so it runs on their plan, under their limits and their permission settings. The learn loop follows the same rule:

- No scheduled job of ours, no shared key, no server. A user who wants it on a timer runs their own scheduler against their own Claude Code.
- The CLI prints how many agent calls a round will take before anything starts, and `--budget N` caps it. The controller tells the user that number and waits for a yes before the first call.
- Everything a round produces stays in the user's task folder. Nothing is uploaded or shared back.

## One round

1. **Find a lesson** (`LF learn-plan <task.yaml>`, deterministic). Read the run archive (`runs/*/`): review findings, `gaps.md`, failed checks and any blind-read results. List the findings that recur: the same criterion or failure in two or more runs. A single occurrence is a run detail, not a lesson. No recurring finding means no round.
2. **Propose one change** (one `lf-learner` subagent). For the top recurring finding, write a challenger: a diff to exactly one criteria, reviewer or knowledge file, plus one sentence on the evidence. One change per round, so a result can be traced to its cause.
3. **Take the exam** (subagents, inside the budget). Run the exam tasks twice, once with the current files (the champion) and once with the challenger. The exam is a set of held-out tasks in `exam/`, with known-good outcomes the owner labelled. Runs that taught the lesson never appear in the exam.
4. **Judge** (`LF learn-judge`, deterministic plus a pinned panel). Every script check has to pass for the challenger, with no new failures. Then a blind panel compares the two, using unlabelled files and a reader prompt pinned in the repo. The challenger wins only if the panel prefers it on most exam tasks and loses on none.
5. **Keep or archive** (`LF learn-promote`). A winning change is shown to the user as a diff with the exam result, and is written only after their yes. It also gets a version bump and a line in `learn-log.jsonl`: date, finding, diff hash, exam score. A losing change is archived with its score, so the same idea isn't tried again blind.

## What the learner can never touch

Reward hacking is the known way self-improving loops fail: the loop learns to please its judge instead of getting better. So the judge sits outside the learner's reach:

- `exam/`, `src/checks.mjs`, the panel prompt and the `must_not_claim` rules are read-only to the learner. `learn-promote` refuses any diff that touches them.
- A challenger can't add a check that removes an exam task's pass condition, and can't loosen one.
- The owner's facts files are never edited by the learn loop. New facts only come in through the owner's own answers.

## What a round costs

One round is about: 1 learner call, plus exam tasks × 2 variants × the calls per run (about 4 per step), plus the panel readers. With a three-task exam of two-step runs and three readers, that's roughly 1 + 3 × 2 × 8 + 3 × 3 = 58 subagent calls. That's why the CLI prints the number first, and why a round only starts when a finding recurs.

## Before it can run

- **An exam per task type.** The learn loop can't run until `exam/` holds at least three tasks with labelled outcomes. One person's resume is one task, not an exam: a resume exam needs other people's resumes, with their consent, or synthetic ones written from a fixed fact sheet.
- **Pinned models for the panel**, so a score difference comes from the change and not from a different reader model.

## Build order

1. `learn-plan`: recurring-finding report from the run archive. Useful alone, even before anything is automated.
2. `exam/` format and `learn-judge` on hand-made challengers.
3. The `lf-learner` agent, then `learn-promote` with the ledger.
