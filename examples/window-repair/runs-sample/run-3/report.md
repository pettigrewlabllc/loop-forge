# Run report: window-repair-landing, run 3, 2026-12-13

Before this run we promoted four candidates into the persona-map rules (v3): `offer-limits-mapped-to-visitor` (seen 4 times), `beliefs-per-visitor` (3), `fear-answer-map` (3) and `thin-evidence-stays-labelled` (2). The writer saw them from round 1 this time, not from the attacker.

## What happened

| round | words (script) | rubric | failed |
|---|---|---|---|
| 1 | 393 | 4 of 8 pass | belief-to-act, grounded, beliefs-per-visitor, fear-answer-map: lines asserted things the writer's own gaps file listed as unknown |
| 2 | 373 | 5 of 8 pass | grounded, thin-evidence-stays-labelled, offer-limits-mapped-to-visitor: two dropped hedges, and after-hours visitors given a fact but no belief |
| 3 | **423** | not judged | length: the three fixes added 50 words |

The persona step stopped after 3 rounds again, so narrative, hero copy and the call to action never ran.

## What got better

- **The rules did their job up front.** Round 1 already tagged every belief to a visitor, marked unanswerable fears and kept thin evidence labelled. Those were the things run 2's attacker had to point out in round 2.
- **Failures got narrower each round.** Four broad failures, then three precise ones (a merged fact, a dropped "implied"), then only the length check.
- **No judge disagreement this time.** The `thin-evidence-stays-labelled` rule gave the judge something specific to rule on, and its rulings followed the text.

## What it tells us

**400 words is too small for eight rules.** Every fix in this run added words. Round 2 was the most complete map so far, at 373 words, and making it pass the last three rules took it to 423. Over three runs, `length` has passed once. The band rule needs 5 runs before it says anything, but the direction is clear: that limit was set when the map had 4 rules, and it now has 8. That's a rules change, so it waits for a person:

- Raise the persona-map limit, to about 500, or
- Keep 400 and split the map, with visitors and beliefs in one step and the fear-to-fact table in another.

**The attacker keeps finding more.** 8 candidates are waiting now. `proof-matches-how-they-verify` has been seen 3 times. Six of the new ones (immediate need, durable fix, query-to-offer match, belief meets top fear, button label per visitor, every service accounted for) were each seen once. Promoting all of them would make the length problem worse. That's the trade POET's band is meant to manage: keep a rule only while it still tells good work from bad.

## A limitation this run exposed

The ledger records each step's final verdict. When the final round fails on the script checks, the rubric rulings from the round before don't reach the ledger, so the band never sees that `grounded` failed in round 2. A future change should carry the last judged round's rubric rulings into the record.
