# Run report: window-repair-landing, 2026-12-13

The first real run through Loop Forge. It stopped at step 1 of 4, and that's the useful part of this sample: every gate in it did its job.

## What happened

**Readiness.** `plan` exited 2: the persona step needed `knowledge/window-repair-customer.md` and it didn't exist. A research agent wrote it with a source for each claim and marked the thin parts (forum sites blocked fetching, so phrasings are partly inferred). `plan` then exited 0.

**Persona, round 1.** The generator reported "about 390 words by my count". The script counted 425 against a 400 limit and failed it before the adversary or judge spent anything. Generators misjudge their own counts, so the script count is the only one the loop trusts.

**Round 2.** 366 words, script checks pass. The adversary (separate model) found 1 blocking problem and 6 notes. The judge (pinned model) ruled:

| criterion | ruling |
|---|---|
| length (script) | pass |
| trigger-moment | pass |
| fears-are-specific | pass |
| belief-to-act | **fail**: "they'll fix the glass, not sell me a new window" rests on no allowed fact, and "today" dropped the before-noon condition |
| grounded | **fail**: "weeks" where the source says "months", and two fear quotes that are not in the knowledge file |

It also confirmed three findings no written rule covered. `gate` wrote them to the candidates file (`after-run/persona-map.candidates.yaml`):

- `beliefs-per-visitor`: when there are two kinds of visitor, each belief is tagged to the one it serves.
- `proof-matches-how-they-verify`: proof is stated the way customers check it (a license they can look up), or flagged as something the page can only assert.
- `offer-limits-mapped-to-visitor`: say what the visitor who arrives after noon gets, since same-day doesn't apply to them.

**Round 3 (last).** The generator fixed both failures and also took on the three findings: visitor tags, an after-hours note, gap flags. That pushed it to 414 words, and the script failed it again. Out of rounds, so the step stopped and the downstream steps never ran.

## What it tells us

The adversary is asking for more than 400 words can hold. Either the limit is wrong for a two-visitor persona map, or the map should drop the gap notes into a separate list. That's a decision about the rules, so it waits for a person:

- **Promote any of the three candidates?** `loopforge promote <task.yaml> persona-map <id>`
- **Raise or restructure the length limit for persona maps?** Edit `criteria/persona-map.yaml` and bump `version`.

The ledger has one row (`length`, fail). The band rule waits for 5 runs before it proposes anything.

## Real gaps the loop surfaced about the business

The task context doesn't allow these facts, so the page can't use them until the company confirms them: whether they replace only the glass (the answer to the upsell fear), a license number customers can look up, and when an after-hours photo quote gets answered.
