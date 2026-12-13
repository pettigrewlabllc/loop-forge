# Run report: window-repair-landing, run 2, 2026-12-13

Run 1 stopped because gap notes (questions for the business) sat inside the persona map and pushed it over its 400-word limit. Between runs we moved them out: gaps now go in `gaps.md` beside the output, and every criteria file went to v2 with a `no-gap-notes` check. The three run-1 candidates stayed candidates; none were promoted.

## What happened

| round | words (script) | gate | failed |
|---|---|---|---|
| 1 | 387 | fail | belief-to-act: "local business" has no allowed fact behind it |
| 2 | 400 | fail | belief-to-act: "the owner stands behind the quote" reads as a guarantee |
| 3 | 353 | fail | grounded: fears labelled "in their words" are paraphrases the source marks thin; "storm-chaser" is not in the source |

The length problem is gone. Every round passed both script checks, and round 3 had 47 words to spare with 10 gaps listed separately.

The step still stopped after 3 rounds. Two things stopped it.

**The writer kept over-reaching on belief 1.** "Local", then "stands behind". Each was a small step past the allowed fact "owner does every quote". The judge caught both, and round 3 finally quoted the allowed facts word for word.

**The judge was not consistent on `grounded`.** The "in their words" header, "storm-chaser" and the primary/secondary ranking are in all three rounds, unchanged. The judges for rounds 1 and 2 passed `grounded`; the judge for round 3 failed it on exactly that text. Same model, same rule, same evidence, different ruling. The rule says "every claim traces to the knowledge file", which leaves room to decide whether a thin, paraphrased source counts. A pinned model doesn't make a vague rule deterministic. Only a more specific rule does.

## What the candidates say now

Seen counts across both runs (`after-run-2/persona-map.candidates.yaml`):

| candidate | seen |
|---|---|
| offer-limits-mapped-to-visitor | 4 |
| beliefs-per-visitor | 3 |
| fear-answer-map | 3 |
| thin-evidence-stays-labelled | 2 |
| proof-matches-how-they-verify | 1 |
| first-fear-matches-trigger | 1 |

Three of them came up in every judged round of run 2 even though they aren't rules yet. That's the signal for promotion. `thin-evidence-stays-labelled` is the one that would have made round 3's `grounded` ruling predictable, because it says in plain terms that a thin paraphrase has to stay labelled as one.

## Tool changes this run caused

- The judge now sees the candidates file and reuses an existing id when a finding repeats one. Before that, `offer-conditions-vs-arrival` would have been logged as a new idea instead of a fourth sighting.
- The adversary no longer reads the run's checks, judge or verdict files. In round 2 it had read the word count.
- Both now know `gaps.md` exists and that leaving a gap out of the output is correct.

## Decisions for a person

- Promote `offer-limits-mapped-to-visitor`, `beliefs-per-visitor`, `fear-answer-map` and `thin-evidence-stays-labelled`? Each one adds a rule and bumps the persona-map version.
- Once they are rules, the writer sees them in round 1 instead of hearing about them from the attacker in round 2, so run 3 should need fewer rounds.
