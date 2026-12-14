# Loop Forge: nested agent loops that judge, learn and get stricter

Working name. Research and design notes, 2026-12-13.

**Reshaped the same day.** A blind test on a resume (`examples/resume-tailor/bake-off/report.md`) found the many-round judge loop was as safe as one hostile review but read worse, cost about ten times as much, and lost to the one-review draft with both readers. The repo now ships draft, one hostile review, revise, plus the owner's questions. The judge, the rounds, the ledger and the tightening criteria described below were removed. These notes are kept as the record of what was tried and why.

## The idea in one paragraph

You hand it a big creative task ("marketing site for a window repair company"). It breaks the task into sub-tasks with dependencies (persona map → narrative → IA → copy/type/images/motion → CTA placement). Each sub-task runs its own small loop: generate, get attacked by an adversarial reviewer, revise, until a **written exit criterion** passes. Then the pieces are combined and the whole is checked against criteria no single piece can see (does the motion serve the narrative? does the CTA land where the persona's emotion peaks?). A final adversarial pass asks "what opportunity did we miss?" Before any sub-task starts, the loop checks whether it has the skill and knowledge to do it, and builds them if not. Every run leaves the exit criteria tighter, so the same task gives the same quality next time. A middle layer is allowed to break the rules on purpose: it proposes bold alternatives (the whole page as shattering glass instead of a scroll), and they compete against the safe version under the same judge.

## Does it already exist?

Short answer: the pieces do, the assembly doesn't. Surveyed with `gh api` on 2026-12-13 (stars and licences as GitHub reported them; none were run).

| Need | Best existing pieces |
|---|---|
| Decompose into a DAG | LLMCompiler, LangGraph, CrewAI, MetaGPT, spec-kit, obra/superpowers (plan → subagent per task) |
| Inner generate → critique → revise | Self-Refine, Reflexion, Anthropic's evaluator-optimizer pattern, ralph-claude-code |
| Adversarial review | promptfoo and DeepEval red-team modules (aimed at deployed models, not workflow nodes) |
| Integration validation, multi-criteria | inspect_ai, DeepEval, promptfoo assertion suites |
| Skill-gap detection and acquisition | Voyager (skill library), Alita (builds its own MCP tools), SkillWeaver, ACE / agentic-context-engine ("playbook"/"skillbook") |
| Exit criteria that tighten | Regression suites in promptfoo/DeepEval; DSPy and GEPA optimize *toward* a fixed metric |
| Meta loop that rewrites workflows | ADAS, AFlow (in MetaGPT), Darwin Gödel Machine, SICA, OpenEvolve, ShinkaEvolve |
| Closest single project | **EvoAgentX** (github.com/ANative-Lab/EvoAgentX): builds a workflow from a prompt, evaluates, evolves it. Covers DAG + validation + tightening + meta, but no per-node adversary, no up-front skill check, and it optimizes benchmarks, not creative work |

### What nobody does yet (the opening)

1. **Nothing runs the whole stack.** No project does per-node loops inside a DAG *and* a separate integration check across nodes *and* a "missed opportunity" review.
2. **Skill gaps are found by failing, not checked up front.** Voyager, Alita and ACE acquire skills after a failure. Nothing estimates before a sub-task "can I do this?", routes on the answer, and certifies the new skill with an eval before trusting it.
3. **"Tightening" means better prompts, not stricter gates.** DSPy/GEPA/DGM chase a fixed metric. Nobody turns each run's failures into new, versioned exit criteria per sub-task the way a regression suite grows.
4. **Red-teaming sits outside the workflow.** Nobody wires an adversary into every node with the power to block it.
5. **The meta loop never reached Claude Code.** ADAS/AFlow/DGM live in research harnesses. No Claude Code skill set evolves its own skills and subagents against a held-out exam. superpowers and skill-creator are still hand-improved.

Gap 3 and gap 5 are the strongest reasons this should be its own public repo.

## Loop techniques worth stealing

Grouped by the job each one does. The arXiv IDs marked ✓ were checked against arXiv's API on 2026-12-13; the rest are from the literature survey and not yet opened.

**Inner execution:** ReAct (2210.03629), Plan-and-Execute / LLMCompiler (2312.04511 ✓), orchestrator-workers (anthropic.com/research/building-effective-agents), Ralph loop (ghuntley.com/ralph; same prompt repeated against a spec until a test gate passes).

**Review:** Self-Refine (2303.17651), Reflexion (2303.11366), evaluator-optimizer, constitutional critique against written principles (2212.08073), red-team LM (2202.03286), multi-agent debate (2305.14325), LLM-as-judge with calibrated rubric (2306.05685; criteria drift, 2404.12272).

**Divergence and search:** best-of-N + verifier, self-consistency (2203.11171), Tree/Graph of Thoughts (2305.10601, 2308.09687), LATS (2310.04406), novelty search and **MAP-Elites / Quality-Diversity through AI Feedback** (2310.13032 ✓). QD is the key one for creativity: keep the best candidate *per kind of idea*, not just the single best.

**Self-improvement and meta:** OPRO (2309.03409), DSPy/MIPRO (2310.03714, 2406.11695), **GEPA** (2507.19457 ✓), PromptBreeder (2309.16797), AlphaEvolve/FunSearch, **Voyager** skill library (2305.16291 ✓), **ADAS** (2408.08435 ✓), **Darwin Gödel Machine** (2505.22954 ✓; reward hacking observed), **OMNI** interestingness (2306.01711 ✓), OMNI-EPIC (2405.15568).

**Determinism:** eval-driven development (hamel.dev/blog/posts/evals), temperature 0 is *not* bit-exact (thinkingmachines.ai/blog/defeating-nondeterminism-in-llm-inference), frozen rubric + pinned judge model, golden tests, response caching keyed on (model, prompt, params).

### The two ideas that answer the hard part of the brief

- **Frozen judge, creative generator (AlphaEvolve/FunSearch).** The evaluator never changes during a run; all creativity lives in the generator and in a varied archive of candidates. That is exactly "deterministic inner loops + a creative middle layer" — the glass-breaking idea is allowed, but it's graded by the same rubric as the safe scroll.
- **The minimal-criterion band (POET, 1901.01753 ✓).** This is the rule for tightening vs loosening. Log each criterion's pass rate. If it passes ~always, tighten it or replace it with a harder one. If it ~never passes, loosen or split it. Criteria live in a band where they still discriminate. That is the "changing stopping condition" the brief asks the mid layer to manage.

## Proposed architecture: four layers

```
L3  META (offline, scheduled)        evolves skills, loops, rubrics against a held-out exam
     │   champion/challenger; never edits its own judge
L2  CREATIVE MID-LAYER               diverge → converge; manages the criteria band
     │   proposes bold variants, new sub-tasks, new skills
L1  INTEGRATION                      combine nodes; cross-node criteria; "missed opportunity" adversary
     │
L0  NODE LOOPS (deterministic)       readiness check → generate → adversary → revise → exit gate
```

### L0 — node loop (one per sub-task)

1. **Readiness check, before generating.** The node has a *skill card*: the inputs it needs, the skills it calls, and its exit criteria. The agent answers three questions with evidence, not confidence: do I have the inputs (upstream nodes done)? do I have a skill for this (a named skill exists and has passed its certification eval)? do I have the domain knowledge (e.g. what window-repair customers fear)? Any "no" routes to **acquire**: research task, skill-writing task, or ask-a-human, and the new skill must pass a small eval before the node may use it. This is gap 2.
2. **Generate** at low temperature with pinned model and cached tool calls.
3. **Adversary.** A separate reviewer (different prompt, ideally different model) whose job is to make the node fail. It may only block by citing a criterion or proposing a new one.
4. **Exit gate.** Executable where possible (contrast ratio, LCP, reading grade, CTA above fold at 390px), rubric-judged where not (pinned judge, frozen rubric version). Never "the model says it's done."
5. **Every adversary finding that was real becomes a new candidate criterion** for this node type. This is gap 3: the rubric grows like a regression suite.

### L1 — integration

Assemble the nodes and run criteria that only exist across them: the narrative arc matches the IA order, motion beats land on emotional peaks, the CTA's promise matches the persona's top fear, fonts and imagery tell the same story. Then the **missed-opportunity adversary**: given the persona and the finished whole, what would a great agency have done that we didn't? Findings either reopen a node or go up to L2.

### L2 — creative mid-layer

- **Diverge.** For the chosen axes (structure, metaphor, motion, tone), generate N concepts at high temperature into a MAP-Elites grid. One cell is "standard scroll", another is "the page is a pane of glass that cracks as you scroll and shatters into the CTA". Concepts are cheap: one-paragraph pitch plus a rough prototype.
- **Converge.** Every concept first passes the hard floor (accessibility, performance budget, the CTA is reachable, it works on a phone). Only then is it scored for fit and novelty. The bold idea wins only if it beats the safe one on the persona's criteria, not because it's bold.
- **Manage the criteria band.** L2 owns the pass-rate log and applies the minimal-criterion rule: tighten what's always passing, split what never passes, retire what doesn't discriminate. Rubric changes are versioned and re-calibrated against human labels (a person's picks) before they count.
- **Spawn.** When a winning concept needs a capability nobody has (a WebGL shatter transition), L2 creates the sub-task *and* the skill-acquisition task for it.

### L3 — meta (offline)

Runs in the user's own Claude Code session, on their plan: Loop Forge never calls a model itself and has no keys or service of its own (see `docs/learn-loop.md`). Takes the archive of runs and tries challenger versions of skills, node loops and rubrics (GEPA-style reflective edits, ADAS-style new loop shapes). A challenger is promoted only if it beats the champion on a **held-out exam** it never trained on. The meta layer may never edit the judge or the exam. Reward hacking is the documented failure mode (DGM), so the exam lives outside its reach.

## How it gets deterministic over time

Determinism here means *the same quality bar every time*, not byte-identical output; true bit-exactness needs inference changes no API offers.

- Pinned model IDs, temperature 0 in L0, cached tool and model calls keyed on inputs.
- Rubrics are files with versions. A run records which version judged it.
- Golden examples: approved outputs become fixtures the judge is calibrated against.
- Criteria only ever get added through the band rule and a human-labelled calibration, so they don't drift silently.
- Creativity is quarantined in L2 and L3, both of which write to an archive. Nothing from the archive reaches L0 until a human or the frozen judge promotes it.

## Window repair walk-through (what a run would look like)

1. Decompose: persona (homeowner with a broken pane, cold air, kids, wants it fixed today and not ripped off) → narrative → IA → copy, type, imagery, motion → CTA.
2. Readiness: no skill exists for "glass physics transition" and no knowledge of local window-repair pricing. Two acquire tasks open.
3. L0 nodes run. The copy adversary blocks "Quality you can trust" (criterion: claims must be checkable) → becomes a permanent criterion for copy nodes.
4. L2 diverges: standard trust-badge scroll; before/after slider; **cracked-glass scroll that reseals into a clean pane at the CTA**. All pass the hard floor at 390px. The reseal concept wins on "emotional arc matches persona: broken → fixed".
5. L1: the motion beat (reseal) lands exactly on the CTA "Fixed today". Missed-opportunity adversary: "no same-day guarantee shown at the moment of relief" → reopens the CTA node.
6. After the run, "every claim is checkable" passed 100% for ten runs → the band rule tightens it to "every claim has a source on the page".

## Proposed MVP (one PR at a time)

1. **Spec format.** YAML for a task graph: nodes, dependencies, skill cards, exit criteria (executable + rubric), rubric versions. Plain files, no framework.
2. **L0 runner as a Claude Code skill plus subagents** (generator, adversary, judge), with the run log written to disk. One node type only: marketing copy.
3. **Criteria ledger.** Pass-rate log per criterion plus the band rule, run as a script. Tightening proposals land as a diff a human approves.
4. **L1 integration + missed-opportunity adversary** on a three-node graph (persona → narrative → copy).
5. **L2 diverge/converge** with a small MAP-Elites grid (structure × metaphor), hard floor first.
6. **Readiness check and skill acquisition** with certification evals.
7. **L3 meta** last, offline, champion/challenger against a held-out set of past runs.

Steps 1–3 are already useful on their own: a node loop whose criteria get stricter every time it runs.

## Open decisions

- **Runtime.** Claude Code skills + subagents (fits the fleet, easiest to adopt) vs a standalone Agent SDK harness (runs headless, easier to benchmark). Recommendation: skills first, with the spec format runtime-neutral so a harness can come later.
- **Who labels calibration examples.** The band rule needs human picks to recalibrate rubrics; for the first version that's the repo owner.
- **Exam set.** L3 needs a held-out set of tasks with known-good outcomes before it can run at all.
