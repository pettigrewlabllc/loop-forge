# Loops reference

A loop is one promise with an exam, a champion and challengers. This page lists
the contract fields, how loops form a tree, how runs are logged, and how a loop
gets into the library and out of it. `docs/design.md` has the why.

## contract.yaml

| Field | Meaning |
|---|---|
| `loop`, `version`, `purpose` | Name, contract version, one line of what it promises. |
| `kind` | `script` (deterministic check), `checked` (model output graded by script), `judgment` (taste, decided by the owner's blind picks), `outcome` (no champion; rolls up other loops). |
| `status` | `candidate` → `active` → `retired`. New loops start as candidates. |
| `exam_author` | `owner`, `tool` or `system`. A system-written exam needs `loop-approve-exam` before the loop can be admitted. |
| `verify` | Command that checks one case. Exit 0 pass, 1 fail, 2 or more error (the run is incomplete, never a fail). |
| `uses` | Outcome only: the loops it rolls up. One loop can sit under several outcomes. (`parent:` on the child still works.) |
| `rollup` | Outcome only: `all`, `any` or `{at_least: n}`, per case, over the children that apply. |
| `applies_to` | Archetypes this loop counts for (from each case's `archetype:`). Empty means all. |
| `consumes`, `produces` | Named things it takes in and hands out. A loop that consumes what another produces comes after it. |
| `needs` | Predecessors that data flow doesn't imply. |
| `holdout_cases` | Case ids that go to holdout when labelled. |
| `pick_plan` | Judgment only: how many blind picks decide a challenger (default 10, at least 5), fixed before the first pick. |
| `auto_promote` | Script only, default true: a challenger that fixes a holdout case and breaks none becomes the champion without asking. |
| `calls_per_case` | Model calls one case costs. |

## What a case says

A check that judges an artifact writes `{"verdict": "pass"|"fail", ...}` or a
first line of `pass`/`fail`. The score keeps both what the check found
(`verdict`) and whether it matched the owner's label (`status`). The tree rolls
up verdicts; the agreement rate is shown beside the check. A loop that makes the
thing (copy, constants) has no separate verdict and just meets its labels or not.

An outcome's own train labels are the owner's verdict on the whole artifact.
Where the roll-up disagrees, the brief asks which check is missing or wrong.

## Scores

Every score records the version's file hash and the executor
(`LOOPFORGE_EXECUTOR`, or `script`). Editing a version in place makes its old
scores stale, and holdout comparisons only pair scores from the same executor.

## Getting in and out

- **Admission.** A candidate becomes active (`loop-admit`) once its exam is
  approved and its champion beats `baseline/` (no skill) on at least 5 holdout
  cases: fixes at least one, breaks none. With no `baseline/` folder, it must
  pass every holdout case.
- **No copies.** `loop-new --purpose` refuses a near-copy of an existing loop,
  skill or tool (`--catalog`), unless `--force`. `loopforge similar` shows the
  matches.
- **Retirement.** An active loop whose champion no longer beats `baseline/`
  shows in the brief. `loop-retire --reason` takes it off the tree and the brief.

## The run log

`events.jsonl` (in `system/` beside the loops folder, or in the loops folder)
holds every event, and the run log rides in it. A span is one step:

```
loopforge span plan  <root> page@r1:cta --kind loop --subject loop:cta-first-screen --parent page@r1 --after page@r1:copy
loopforge span begin <root> page@r1:cta
loopforge span point <root> page@r1:cta:voice --kind skill --subject skill:<name> --parent page@r1:cta
loopforge span end   <root> page@r1:cta --verdict fail --detail "CTA bottom at 912px"
loopforge runs <root>
```

A step's verdict says whether the step did its job (`done`, or `pass`/`fail`
where the step's job is a yes-or-no), not what it found: a champion run over ten
pages that finds two failing is `done` with "8 of 10 pass" in its detail.
Parents roll up their children; a step waits on any `--after` step that hasn't
passed; a begin with no end shows as a stall. `new-run task.yaml --loops <root>`
plans a whole task, and a task node can name the loop it engages with `loop:`.
`loopforge inventory` also writes `history.json`: each recent session as a run,
its agents as bars, and the skills and tools it used. The workbench's Runs tab
draws both.
