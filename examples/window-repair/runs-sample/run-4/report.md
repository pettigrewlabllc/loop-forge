# Run report: window-repair-landing, run 4, 2026-12-13

Before this run we raised the persona map's limit from 400 to 500 words (persona-map v4), because eight rules no longer fit in 400.

## What happened

All four steps passed. This is the first run to get past the persona step.

| step | rounds | what failed along the way |
|---|---|---|
| persona | 3 | round 1: two lines claimed things the gaps list says are unknown ("not new windows", when after-hours photos get answered). Round 2: two lines the judge had passed in round 1, word for word |
| narrative | 1 | nothing |
| hero copy | 1 | nothing (146 words, reading grade 3.7) |
| call to action | 2 | round 1: the hero line said "Call before noon" while the button sends a text |

Persona used 419, 392 and 388 words, nowhere near 500. Once the fixes had room, none of them made the map longer.

## What it tells us

**The judge still rules two ways on the same text.** In round 2 the judge failed `belief-to-act` and `thin-evidence-stays-labelled` on two lines that were identical in round 1, where it passed them. This is the second run where that's happened (run 2 did the same on `grounded`). The fixes it asked for were fair, so nothing was lost here. But it means a pass in one round doesn't promise a pass in the next on unchanged text. Specific rules help, and pinning the model doesn't fix it.

**The attacker argues both sides when nothing pins it down.** In round 1 it blocked the persona map for answering an unknown ("not new windows"). In round 3, after that fear was marked unanswerable, it said marking it unanswerable was the mistake. The judge rejected that second finding, which is the judge doing its job.

**The biggest problem in the page belongs to no single step.** The hero headline says "Call before noon and get new glass today." The only button sends a text, and the page has no phone number. The task's own offer says "when the call comes in before noon", so the hero step faithfully copied it, and its judge passed it. The call-to-action step caught the conflict, but it couldn't change the headline. So the page passed with that mismatch still in it. This is the job the integration layer in the design (L1) is for: checking the steps against each other. That layer wasn't built when this ran, and this run showed it was needed (see below). Whether a texted photo counts toward the noon cutoff is now listed as a gap.

**Rules people keep tripping over.** `proof-matches-how-they-verify` has now been confirmed 6 times across runs: "licensed and insured" with no license number, when the research says people check the license themselves. `belief-meets-top-fear` and `cta-label-checked-per-visitor` have 3 each. These are the next candidates worth a look.

## Integration, run afterwards

After this report we built the integration check and ran it on this run's four finished outputs (`integration/round-1/`). The attacker found the call-versus-text problem without being told about it, and traced where it started: persona turned the offer's "when the call comes in before noon" into plain "before noon". The judge failed all four integration rules. The gate sent the work back to the steps that own it:

| rule | owner |
|---|---|
| asks-match-actions | hero copy |
| conditions-travel-with-promises | hero copy |
| facts-agree | hero copy |
| unknowns-stay-unknown | call to action |

So `reopen` is hero copy and call to action, and `rerun` is the same two, since nothing else is built on them. We didn't rerun them. The real fix needs a fact nobody has: whether a texted photo counts toward the noon cutoff. Rerunning without it would only make the copy hedge. That question goes to the business owner first.

The same check also tested the flip handling. Run 4's persona round 2, gated again with `--prev`, keeps both rules the judge flipped on (`belief-to-act`, `thin-evidence-stays-labelled`) and logs them as flips. That's now a test.

## Integration round 2, after the fact was settled

We settled the missing fact (Northpane is made up, so it's ours to decide): a texted photo counts toward the noon cutoff. We added it to the task and let the loop do what the integration verdict said, rerunning hero copy and then call to action.

| step | rounds | what happened |
|---|---|---|
| hero copy | 2 more (rounds 2 and 3) | round 2 dropped "call" and tied the headline to the button, then failed `no-invented-facts` for saying how the button works ("texts your photo to the owner"). Round 3 passed |
| call to action | 1 more (round 3) | dropped the "does a text count" gap and stopped promising the button "opens a text". Passed |

Then integration round 2 read the whole page again. The call-versus-text mismatch is gone from the hero and the call to action, and `conditions-travel-with-promises` passes now. Three rules still fail, and it was the last integration round allowed, so the run stops here:

| rule | owner | what's wrong |
|---|---|---|
| asks-match-actions | persona | persona still says "when the call comes in before noon". It ran before the task changed, and narrative copied it |
| unknowns-stay-unknown | hero copy | hero copy tells everyone to "send a photo with the button", but how the button sends a photo, and whether that works on a desktop, is listed as unknown |
| facts-agree | hero copy | "the owner does every quote" became "so you know who looked at your window", and the page never names the owner |

The verdict sends it all back: `reopen` persona and hero copy, `rerun` all four steps.

Two lessons:

- **Changing a fact mid-run leaves earlier steps stale, and nothing noticed.** Persona and narrative never saw the new offer. Every verdict now records a fingerprint of the task's goal and context, and `assemble` warns about any step that passed against different facts. Verdicts made before the fingerprint existed count as stale too, so on this run it lists all four.
- **The next missing fact is what the button does.** A text to a number? An upload form? It's the same pattern as before: the copy can't be right until someone who owns the business says.

## Changes made during the run

- `gate --carry`: when the last round fails only on script checks and the judge never sees it, the ledger keeps the last judged round's rulings instead of losing them.
- The judge now rules only on what its step controls. Problems in upstream text get logged as findings, not counted as this step's failure.

## The page

The four outputs are in this folder under `persona/`, `narrative/`, `hero-copy/` and `cta/`; each step's `final.md` is the version that passed. The company, Northpane Glass, is made up for the example.
