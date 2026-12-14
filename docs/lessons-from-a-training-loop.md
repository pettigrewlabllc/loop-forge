# Lessons from a training loop

Status: proposals, nothing built.

Before Loop Forge, we ran a local model training loop for three rounds. A small model wrote tests for code. A script accepted or rejected each try. The model was trained on its own accepted tries, and the trained version was promoted only if it beat the untrained one on a held-out exam. None of the three rounds was promoted.

The failures taught more than a win would have, and most of them apply here. Loop Forge has a judge, a ledger that decides when a rule gets tighter, an integration check across steps, a bake-off, and a designed learn loop that promotes a change only when it wins an exam. Each of those makes the same kind of call the training loop made: did this change make things better, or did it just look that way?

Each lesson below says what happened, the rule it gives, and where it would change Loop Forge. Some parts named here are on open branches, not `main` yet: the integration check, the bake-off and the learn loop. The rules hold whichever version of them lands.

## 1. Write down the decision rule before the run

**What happened.** Every round fixed its promotion rule and the meaning of each outcome before any data existed, and then applied it as written. Where we didn't, it showed. One group's gain came out at p 0.010 with one test and p 0.12 with another, on the same rows. Pick the test after seeing the data and you can pick the answer.

**The rule.** Before a run, write the decision rule, what each outcome will mean, and the planned size. Until the planned size is reached, the analysis prints "partial, no verdict" and nothing else. A rule that passes on a cut-down run has not passed.

**In Loop Forge.** The band rule already refuses to speak before 5 runs. The learn loop and the bake-off should do the same: write the rule and the exam size into the round's folder before the first call, and have `learn-judge` print "partial, no verdict" until every planned exam task has been run.

## 2. Measure the judge's noise before reading a gain

**What happened.** The next round ran the untrained model again on the same tries with the same seeds. All 544 replies came back byte for byte the same, with the same verdicts. Our judge was a script, so its noise was zero, and that is what made later differences believable.

**The rule.** Find out how often the judge changes its mind on unchanged input. A model judge will. Its flip rate on unchanged text is the floor under any claimed improvement: a gain smaller than the flip rate isn't a gain.

**In Loop Forge.** The judge, the learn loop's blind panel and the bake-off's readers are all models. Before trusting a comparison, replay the panel on the champion's own output a few times and record how often a ruling or a ranking flips. `gate --prev` already catches one kind of flip between rounds. The same count, taken on purpose against unchanged text, gives the floor.

## 3. Keep one test the loop never touches

**What happened.** Each round set aside a held-back set of tasks and used it to pick which saved checkpoint to keep. That held-back set improved in two rounds. The exam the loop never touched did not move either time. Part of the held-back gain came from choosing the checkpoint that scored best on it.

**The rule.** Anything used to choose is no longer a clean check. That includes the examples used to decide that a new criterion is worth promoting. Keep one test that nothing in the loop ever reads before the final verdict.

**In Loop Forge.** The learn loop already keeps `exam/` out of the learner's reach. Two additions: runs that suggested a candidate criterion can't also be the evidence that it works, and the exam is read only by `learn-judge`, once per challenger, never while proposing or choosing.

## 4. Learning from your own passing work doesn't open anything new

**What happened.** The model was trained on its own accepted tries. On tasks that had such examples, passes went from 24 to 39 of 56. Ten tasks it had never passed stayed at 0 of 80. It got better at what it could already sometimes do and learned nothing it couldn't.

**The rule.** A loop that learns only from its own good output sharpens; it doesn't extend. New ability needs something from outside: a stronger teacher, or a fact from the owner.

**In Loop Forge.** This is a reason to keep the owner's questions list at the center. A learn round that only rewrites criteria from findings in past runs can make the loop more consistent. It can't teach the writer a fact nobody gave it. When a finding recurs because a fact is missing, the right change is a question to the owner, not a new rule.

## 5. Look inside a "no change" group before reporting it

**What happened.** One round reported that tasks without examples didn't change. That group was 13 tasks: ten at zero passes and three near perfect. None of them had room to move either way, so "no change" told us nothing.

**The rule.** Before reporting that a group didn't change, look at its members. A group stuck at the floor or the ceiling can't show a change, and saying it didn't is a claim the data can't support.

**In Loop Forge.** The band rule already flags criteria that pass almost always or almost never. Apply the same idea when reading results: the learn loop's report should list exam tasks at 0% or 100% for both champion and challenger separately, and leave them out of any "no change" sentence.

## 6. Count how many times an exam has been used

**What happened.** Each round scored a new candidate on the same 20 exam tasks against the same baseline. For the fourth candidate, the one the next round would score, the chance of promoting one with no real gain was 3 to 8 in 100, where the rule meant it to be about 5.

**The rule.** Every look at an exam spends some of its honesty. Count the looks, and refresh or replace the exam before the count makes the chance threshold meaningless.

**In Loop Forge.** `learn-log.jsonl` should record which exam version each challenger was scored on, and `learn-judge` should print the look count beside every verdict. The same holds for the band rule reading the same ledger window again and again.

## 7. Promote on a minimum effect, a chance test and a no-harm check

**What happened.** The promotion rule needed a minimum gain on the exam, a chance test under 0.05, and no drop on two other checks. A tiny gain with a small p value would not have passed, and that was right.

**The rule.** Require all three: a minimum effect worth having, a chance test, and a check that nothing else got worse. Judge the no-harm check only on items the change didn't target, or it will be flattered by the very thing being tested.

**In Loop Forge.** The learn loop asks the panel to prefer the challenger on most exam tasks and lose on none. Add a stated minimum margin and a simple chance test (a sign test across exam tasks is enough), and run the no-harm check on exam tasks the changed file doesn't apply to.

## 8. Put a cheap check before the expensive one

**What happened.** In the first round nothing stopped training when the loss climbed, and nothing tried the trained model before the exam. The exam and checks took about seven hours over two nights to show that training had made the model worse. Later rounds added a loss guard and a quick check: one reply on each of 16 training tasks, failing the round within minutes if replies broke.

**The rule.** Before any expensive evaluation, run a cheap check that only asks "is this broken?" A pass there means not broken, never better.

**In Loop Forge.** The gate already runs script checks before the judge. The learn loop should do the same: run the challenger on one exam task, with checks only, before spending the full exam budget. A fail ends the round with nothing promoted.

## 9. Run the plain baseline and the cheapest alternative

**What happened.** For three rounds we changed the model's weights. Putting examples in the prompt, a much cheaper change, was set aside each round as something for later and never measured. We still don't know how much of the gain it would have given.

**The rule.** Before building the expensive version, measure the plain baseline and the cheapest change that could do the same job.

**In Loop Forge.** The resume bake-off already did this, and it changed the design: one hostile review beat the full loop at a tenth of the cost. Make it standing practice. Every learn round should include a prompt-only challenger (the same lesson as a line in the writer's brief) beside the file change, and the bake-off should be rerun when the loop's shape changes.

## 10. Recount results with a separate script

**What happened.** Every round's numbers were recounted from the raw rows by a script separate from the loop's own report. The recount matched each time. It also found four things in the rows that the report never mentioned, and they changed what the result meant.

**The rule.** Recount from raw rows with a script the loop didn't write. Where a report states a fact, have the script that writes the sentence assert the fact first.

**In Loop Forge.** `learn-judge` and the bake-off reports should come from a script over the run folders, with the counts checked by a second, independent count. Each sentence in a generated report that states a number or a source should be written by code that asserts it.

## 11. Plan for the machine

**What happened.** The rounds ran overnight on a laptop. A small charger ran the battery down under load and the job paused twice, once for the rest of a night. A step that hit the end of its time window had to pause, not fail, so the round could pick up the next night. A token counter hung in about 3 runs of 60 until it got a time limit.

**The rule.** Unattended runs need a gate on power and idle time, steps that can resume, a time limit on anything that can hang, and no step that waits for a person.

**In Loop Forge.** A learn round is many agent calls. Write each call's result to the round folder as it finishes, so a stopped round resumes instead of starting over, and ask for the user's yes once, before the first call, never partway through.

## Summary

| Lesson | Loop Forge part | Smallest change that applies it |
|---|---|---|
| 1. Decision rule first | Learn loop, bake-off | Write the rule and exam size to the round folder first; print "partial, no verdict" until reached |
| 2. Judge noise | Judge, learn loop, bake-off | Replay the panel on unchanged output and record the flip rate beside every comparison |
| 3. One untouched test | Learn loop, criteria ledger | Runs that suggested a criterion can't be evidence for it; `exam/` read only by `learn-judge` |
| 4. Self-learning doesn't extend | Learn loop | Route findings caused by a missing fact to the owner's questions, not to a new rule |
| 5. Look inside "no change" | Learn loop, band rule | List tasks at 0% or 100% separately; keep them out of "no change" |
| 6. Count exam looks | Learn loop, band rule | Record the exam version per challenger; print the look count with every verdict |
| 7. Effect, chance and no-harm | Learn loop | Add a minimum margin and a sign test; run no-harm on untargeted exam tasks |
| 8. Cheap check first | Learn loop | One exam task, checks only, before the full exam |
| 9. Baseline and cheapest alternative | Bake-off, learn loop | Add a prompt-only challenger to every learn round |
| 10. Separate recount | Learn loop, bake-off | Generate reports by script with an independent count and asserts per stated fact |
| 11. Plan for the machine | Learn loop | Save each call's result as it finishes; one yes before the first call |
