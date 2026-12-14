# Loop Forge

Loop Forge breaks a big creative task into steps and runs each step as its own loop. One agent writes, a second agent tries to break it, and a third judges it against written rules. A step is done when a script says the rules pass, not when a model says it's finished. Then the part I care most about: every real problem the attacker finds becomes a candidate rule, so the next run is judged harder than the last one.

We built it for Claude Code. It installs as a plugin (one skill and three subagents), and the CLI underneath is plain Node with no install step.

## Why we built this

Most agent loops stop when the model thinks it's done. That works until you run the same task twice and get two different levels of quality. I wanted the opposite. The bar should be written down, it should be the same every run, and it should only move on purpose.

We looked hard at what's already out there. The pieces exist in a lot of places: task graphs, self-critique loops, red-team tools, prompt optimizers, skill libraries. What we couldn't find was one thing that puts an attacker inside every step, turns what it finds into stricter rules over time, and checks whether it has the skills and knowledge for a step before it starts. That's what this is trying to be. The research notes are in [docs/design.md](docs/design.md).

## How a run works

1. **Plan.** `loopforge plan` orders the steps and checks each one is ready: its criteria file exists, the skills it names are installed, the knowledge files it needs are written. Anything missing becomes an acquire task. You research it or write it first, you don't guess around it.
2. **Loop each step.** Write, then the cheap script checks (word limits, banned phrases, reading grade, a required phrase, any shell command). If those pass, the attacker goes after it and the judge rules on every rubric rule with a quote as evidence. `loopforge gate` merges it all into one pass or fail. A rule the judge skipped counts as a fail. The attacker can block a step even when no written rule covers the problem yet. If the judge fails a rule it passed last round, and the lines it quotes haven't changed, the gate keeps the earlier pass and logs it as a flip.
3. **Check the whole thing.** Once every step passes, one more loop reads all of them together, with rules about how they fit. The page can't ask for something it doesn't let you do, and no step can say what another step lists as unknown. Each problem names the step that owns it. That step runs again, and so does everything built on it.
4. **Learn.** Findings the judge confirms land in `criteria/<type>.candidates.yaml`. A person promotes the good ones with `loopforge promote`, which bumps the rules version. Every finished step is written to a ledger.
5. **Tighten.** `loopforge band` reads the ledger. A rule that passes almost every time isn't telling good from great anymore, so it gets flagged to tighten. A rule that almost never passes is probably vague or two rules in one, so it gets flagged to loosen or split. The defaults are the last 10 runs, at least 5 before it says anything, tighten at 95% and loosen at 10%. The idea comes from POET's "minimal criterion": a rule is only useful while it can still fail something. A rule the judge keeps ruling both ways on gets flagged to reword before anything else, since there's no tightening a rule nobody can rule on the same way twice.

Rules only change between runs, never during one, and a person makes that call. That's the trade I think matters. The run is repeatable, and the bar still goes up over time.

## Try it

```bash
git clone https://github.com/pettigrewlabllc/loop-forge
cd loop-forge
node bin/loopforge.mjs plan examples/window-repair/task.yaml
```

That's the landing page copy for Northpane Glass, a made-up window repair company, as four steps: persona, narrative, hero copy, call to action. The plan stops on purpose because the persona step needs a knowledge file. Our first two real runs are in [examples/window-repair/runs-sample](examples/window-repair/runs-sample). Both stopped at step 1 of 4, and I think they're the best demo we have. In [run 1](examples/window-repair/runs-sample/run-1/report.md) the script caught a word count the writer got wrong, and the attacker came up with three new rules nobody had written yet. In [run 2](examples/window-repair/runs-sample/run-2/report.md) those rules kept coming back, and the judge ruled two different ways on the same paragraph. That's the clearest case we have for why a vague rule has to get more specific over time. In [run 3](examples/window-repair/runs-sample/run-3/report.md) we promoted the four rules that kept coming back. The writer got them right from round 1, the judge stopped disagreeing with itself, and the step ran into the next wall: eight rules don't fit in 400 words. In [run 4](examples/window-repair/runs-sample/run-4/report.md) we raised the limit to 500 and the whole page made it through, all four steps. The biggest problem left in it sits between two steps: the headline says call, the button sends a text. No single step's check can see that. So we built the integration check and ran it on run 4's finished page. It found the mismatch on its own and sent the work back to hero copy and the call to action.

In Claude Code:

```
/plugin marketplace add pettigrewlabllc/loop-forge
/plugin install loop-forge@loop-forge
```

Then ask it to run a task through Loop Forge. The skill takes it from there.

## Writing a task

`task.yaml` holds the goal, the facts the writer may use, the facts it must never make up, and the steps:

```yaml
task: window-repair-landing
goal: The words for a one-page site ...
context:
  facts_you_may_use: [Licensed and insured, ...]
  facts_you_may_not_invent: ratings, review counts, prices
nodes:
  persona:
    type: persona-map
    brief: Who is landing on this page and what just happened to them.
    requires: { knowledge: [knowledge/window-repair-customer.md] }
  hero-copy:
    type: copy
    needs: [persona, narrative]
    brief: The hero section and three short sections under it.
    max_rounds: 4
```

`criteria/<type>.yaml` holds the rules for that kind of step, with a version:

```yaml
type: copy
version: 1
criteria:
  - id: answers-top-fear
    kind: rubric
    text: The headline or the supporting line answers the persona's top fear directly.
  - id: plain-reading
    kind: check
    check: { max_reading_grade: 8 }
```

Check kinds: `max_words`, `min_words`, `must_include`, `must_not_match`, `max_sentence_words`, `max_reading_grade`, `command` (exit 0 passes, `{file}` is the output path).

## CLI

| Command | What it does |
|---|---|
| `validate <task.yaml>` | Checks the spec and every criteria file it uses |
| `plan <task.yaml>` | Step order and readiness. Exits 2 if anything needs acquiring |
| `new-run <task.yaml>` | Makes a run folder and prints its path |
| `criteria <task.yaml> <node>` | Prints the step's current rules, for the judge |
| `check <task.yaml> <node> <file>` | Runs only the script checks. Exits 1 on a fail |
| `assemble <task.yaml> <run-dir>` | Joins every step's final output, in order, for the integration check |
| `gate <task.yaml> <node> <file> --judge j.json` | Script checks plus judge rulings, one verdict. Exits 1 on a fail. `--prev` catches judge flips. With `integration` as the node, it also lists the steps to send back |
| `record <task.yaml> <verdict.json> --run <id>` | Adds a finished step to the ledger |
| `band <task.yaml>` | Which rules to tighten, loosen or keep |
| `promote <task.yaml> <type> <id>` | Turns a confirmed finding into a real rule and bumps the version |

## What's here and what isn't

This is the first version: the spec format, the per-step loop, the integration check, the gate, and the ledger with the band rule. Still to come, in roughly this order:

- **A reviewer whose only job is asking what we missed**, on top of the integration check.
- **A creative middle layer** that pitches very different versions of the same page (the whole thing as a pane of glass that cracks and reseals at the button, say) and makes them compete with the safe version under the same judge.
- **An offline improvement loop** that tries new versions of skills and loops against a held-out set of past tasks and keeps one only when it wins.

## Tests

```bash
npm test
```

## Licence

MIT. Bundles [yaml](https://github.com/eemeli/yaml) (ISC) in `vendor/`.
