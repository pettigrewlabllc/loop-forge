# Loop Forge

Loop Forge writes things that have to stay true to someone's facts: a resume, a service page, a store listing, a bid. It breaks the job into steps. Each step gets a draft, one hostile review from a separate agent, and one revision. At the end you get the finished page and a list of questions only the owner of the facts can answer, ranked by what they'd unlock.

We built it for Claude Code. It installs as a plugin (one skill and three subagents), and the CLI underneath is plain Node with no install step.

## What we learned building it

The first version had a lot more machinery. Every step ran in rounds: write, attack, judge against a written checklist, repeat until a script said pass. Every problem the attacker found became a candidate rule, so the checklist got stricter each run. I liked the idea a lot. Then we tested it.

We wrote the same resume three ways and judged them blind. All three judges were Claude: one played a hiring manager, one a recruiter, and one checked every line against the facts. It was one made-up candidate and two readers, so I'd read it as a strong signal, not a measurement ([the write-up](examples/resume-tailor/bake-off/report.md)):

- **Plain Claude made things up, even when told not to.** Both plain versions said "four years" when the facts only said 2021 to 2025, and gave the candidate credit for work the facts gave to others. Both writers said every line came from the facts.
- **One hostile review fixed that.** A separate reviewer caught it, and the revised resumes came first and second with both readers.
- **The full loop was just as safe and came last.** The writer was writing to a dozen rules instead of to the reader. It bolted the posting's keywords onto sentences and split one fact into two bullets to hit a count, and the checklist passed both because they were true. It cost about ten times as much.

So we cut it back to what worked. A second agent reading the draft cold is the part that matters, because a model can't see its own made-up claims. One review and one revision is enough. The rounds, the judge and the ever-stricter rules went.

What we kept, because nothing else does it, is the questions list. A plain draft either skips a gap without saying so or makes something up to cover it. This turns each gap into a question for the person who knows, like "did the late-delivery sheet lead to any change?" If the answer is yes, the next run can say it.

## How a run works

1. **Plan.** `loopforge plan` orders the steps and checks each one is ready: its notes file exists, the skills it names are installed, the knowledge files it needs are written. Anything missing becomes a task to do first. You research it or write it, you don't guess around it.
2. **Draft, review, revise.** For each step the writer drafts, a script checks the hard limits (word counts, banned phrases, reading grade, any shell command), a separate reviewer reads it cold, and the writer revises once. The reviewer looks for two things: claims the owner couldn't defend if asked, and anything that would lose the reader.
3. **Check the whole page.** One more review reads every step together, for problems no single step can see: the headline says call while the only button sends a text, or the summary names a skill nothing below it backs. It names the step that owns each problem, and that step revises once.
4. **Ask.** `loopforge questions` gathers every gap the writers listed into one list, most useful first. Answers go back into the task's facts, and the next run starts from there.

Two optional kinds of step help with that last part. A **rival** step writes what a competitor would say with no facts to respect, and turns every claim it can't back into a question. If the owner says yes, the real page gets that line too. A **brief** step (a persona map, a fit map) is working notes for the other writers and never shows up on the page.

## Try it

```bash
git clone https://github.com/pettigrewlabllc/loop-forge
cd loop-forge
node bin/loopforge.mjs plan examples/resume-tailor/task.yaml
```

There are two examples. [resume-tailor](examples/resume-tailor) tailors a made-up dispatcher's resume to an analyst job she's only partly qualified for, without claiming anything she couldn't defend in an interview. [window-repair](examples/window-repair) is landing page copy for a made-up window repair company. Its sample runs come from the older round-based version, so they're the history of how we got here.

In Claude Code:

```
/plugin marketplace add pettigrewlabllc/loop-forge
/plugin install loop-forge@loop-forge
```

Then ask it to run a task through Loop Forge. The skill takes it from there.

## Writing a task

`task.yaml` holds the goal, the facts the writer may use, what it must never make up, and the steps:

```yaml
task: resume-tailor
goal: Tailor the resume ... without claiming anything she couldn't defend in an interview.
context:
  facts_you_may_use: [Dispatch coordinator, Harbor Point Logistics, 2021 to 2025, ...]
  facts_you_may_not_invent: numbers not listed above, job titles, results or savings
  must_not_claim: [Tableau, Power BI or Python experience, SQL used at work]
nodes:
  fit-map:
    type: fit-map
    role: brief
    brief: For each requirement in the posting, the candidate's real proof, or "no proof".
    requires: { knowledge: [knowledge/resume-reader.md] }
  summary:
    type: summary
    needs: [fit-map]
    brief: The 2 to 3 sentence summary at the top of the resume.
```

`criteria/<type>.yaml` holds short notes for that kind of step, plus hard limits a script checks:

```yaml
type: summary
version: 1
criteria:
  - id: leads-with-closest-experience
    kind: rubric
    text: Opens with the candidate's closest real experience to the posting.
  - id: length
    kind: check
    check: { max_words: 60 }
```

`rubric` notes go to the writer and the reviewer as things to look for, not a checklist to score. Keep them few. Check kinds: `max_words`, `min_words`, `must_include`, `must_not_match`, `max_sentence_words`, `max_reading_grade`, `command` (exit 0 passes, `{file}` is the output path).

## CLI

| Command | What it does |
|---|---|
| `validate <task.yaml>` | Checks the spec and every notes file it uses |
| `plan <task.yaml>` | Step order and readiness. Exits 2 if anything needs doing first |
| `new-run <task.yaml>` | Makes a run folder and prints its path |
| `criteria <task.yaml> <step>` | Prints the step's notes and limits, for the writer and reviewer |
| `check <task.yaml> <step> <file>` | Runs the hard limits. Exits 1 on a fail |
| `assemble <task.yaml> <run-dir>` | Joins the page steps' final output, in order, for the whole-page review. Warns if the task's facts changed since the run started |
| `questions <task.yaml> <run-dir>` | Every step's gaps as one ranked list of questions for the owner. `--top N` shows the rival's best few in full |

## Loops and the workbench

A run writes something once. A loop makes one thing better over a week: a check, a prompt, a rubric, a script. Each loop is a folder with a promise (`contract.yaml`), an exam you label, the current best version, and the challengers trying to beat it.

```
my-loop/
  contract.yaml     what goes in, what comes out, how a case is checked
  exam/cases/       one folder per case, with its input
  exam/train.yaml   labels anyone improving the loop can read
  exam/holdout.yaml labels only the scorer reads
  champion/         the current best version
  challengers/      versions trying to beat it
  steer.md          your standing instructions, read every round
  decisions.md      questions only you can answer, each with a default
```

We kept three rules from a training loop that taught us the hard way. A challenger is scored on cases it never saw, and the scorer refuses one whose files name a held-out case. A win has to be bigger than chance (a sign test across the cases where the two versions disagree). And after three challengers have looked at one holdout, it has to be refreshed, because a test you keep retaking stops telling you anything.

The workbench is where you weigh in without reading every run:

```bash
node bin/loopforge.mjs workbench path/to/loops --lan
```

It shows blind pairs (two outputs, sides shuffled, pick the one you'd ship), the open decisions, each loop's steer file and the morning brief. With `--lan` it prints a link with a token for your phone on the same network. Your pair picks are the ground truth: when a model judge does the same pairs, the tally tells you how often it agreed with you.

### The grader

A loop with `rubric:` in its contract gets a grader: a model reads each pair or page against cited yes/no lines and says which side wins, line by line. You only see its read after you've answered, so it can't steer you. When it's wrong, you tap Wrong and say what's right.

Model judges have known biases, so one read is never the whole grade:

- **Both orders.** `grade-prompt --swap` asks again with the sides exchanged. A judge that flips when the sides flip was judging position, and that pair counts as unsure.
- **A second family.** `grade-local --model qwen3:8b` adds a vote from a local Ollama model, because judges favour writing from their own family. It runs offline.
- **The script check.** Where the loop has one, a model verdict that contradicts it is flagged.
- **Length.** `grade-report` counts how often the grader picked the longer side when it had the choice.

Page loops need two more things:

- **The version of the page.** Pages change after they're graded, so every vote and every answer of yours records the screenshot it was about. Once the page changes, old votes stop counting and `grade-pages-prompt --stale` writes a brief for just the pages that need a new read. Small movement, like an animated first screen, doesn't count as a change. Neither does a very small edit such as one word, so re-grade by hand after one of those. Set `looks_at: first-screen` in the contract if the question is only about the first screen.
- **One plain question for a local model.** We gave two local vision models six screenshots, the whole rubric and "pass or fail?", and both passed all 50 checks. So a loop now writes its own `local_vote`, with what to `describe` first and one yes-or-no question to `ask`. Then run `grade-local <loops-root> <loop,loop> --pages --model qwen2.5vl:32b`. A loop without a `local_vote` gets no local vote. If you change the question, answers to the old one stop counting.

`review-queue` decides what you see next: split votes, then grader against script check, then the rest. Until the grader agrees with you on 10 or more answers at 80% or better, you see everything, because that's how its agreement gets measured. After that, items where every vote agrees are left to it, except a fixed 1 in 10 spot check.

Nothing changes the grader on its own say-so. A new grader prompt or rubric line is a candidate (`grade-prompt --candidate name`), it re-grades everything you've already answered, and `grade-gate` accepts it only if it agrees with you at least as often as the current one and gets nothing wrong that you corrected and the current one now gets right. Both outcomes go in the ledger.

## Tests

```bash
npm test
```

## Licence

MIT. Bundles [yaml](https://github.com/eemeli/yaml) (ISC) in `vendor/`.
