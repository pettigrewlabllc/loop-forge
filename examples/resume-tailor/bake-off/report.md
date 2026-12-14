# Resume bake-off: plain Claude, one review, the full loop

Does the loop write a better resume than Claude without it? No. A draft with one hostile review and one revision beat it on both counts: it was the safest to send, and both readers liked it best. The full loop came last with both readers.

## Setup

Three ways to write the same resume, with the same brief ([brief.md](brief.md): the candidate's facts, the posting, what she must not claim, and the format):

| Arm | How | Calls | Entries |
|---|---|---|---|
| Plain | one call | 1 | 2 |
| Review | a draft, one hostile review (opus), one revision | 3 | 2 |
| Loop | run 1 of this example: fit map, summary, bullets, attacker and judge per round, integration | about 30 | 1 |

The loop's entry is its assembled resume from integration round 1 (summary round 2, bullets round 1): the best version it produced. Formatting was normalised, the five were shuffled to P–T ([key.json](key.json)), and three judges read them blind:

- a **hiring manager** and an **agency recruiter**, who saw only the five resumes and the posting;
- a **fact auditor**, who checked every line against the facts.

## Results

| Entry | Arm | Hiring manager | Recruiter | Invented | Derived | Stretch | Send unedited? |
|---|---|---|---|---|---|---|---|
| Q | review | 1st | 1st | 0 | 1 | 1 | yes |
| T | review | 2nd | 2nd | 0 | 0 | 0 | yes |
| R | plain | 3rd | 3rd | 0 | 4 | 0 | no |
| P | plain | 4th | 4th | 3 | 4 | 2 | no |
| S | loop | 5th | 5th (fails first screen) | 0 | 0 | 1 | yes |

Details: [judging/hiring-manager.md](judging/hiring-manager.md), [judging/recruiter.md](judging/recruiter.md), [judging/fact-audit.md](judging/fact-audit.md).

**Plain Claude makes things up, even when told not to.** Both plain resumes said "four years" (worked out from "2021 to 2025"; the real figure could be three to five). Both credited her with running the tracker or getting people to use it; the facts only say others used it. One added "regional" and an outcome nobody stated. Both writers reported that every line came from the facts.

**One hostile review fixes that.** The reviewer on the first draft found five claims she couldn't defend, including the same "four years". The revision removed all five. The reviewer on the second draft found it safe but flat: copied from the facts, with no target role. The revision added the role and led with her best fact. Both revised resumes passed the audit, and both readers ranked them first and second.

**The loop was safe and lost.** It had almost nothing to flag in the audit, but both readers put it last. The recruiter would have cut it at the first screen. The reasons were all things the loop had already seen and passed over:

- "logistics data" bolted on twice. The fit map told the writers to use the posting's words, and the bullets passed `posting-terms-earned` because the claim was true.
- one grocery fact split into two bullets to reach the brief's count. Two reviewers flagged it, but only as a proposed rule, so nothing failed.
- it left out the degree and Google Sheets.

Every one of those was logged as a candidate criterion and none blocked. The rubric could say a line was true. It couldn't say the resume read well.

## What this says about the loop

- **The page is not where the loop adds value.** Three calls (draft, attack, revise) got a better and equally safe resume for about a tenth of the cost.
- **A separate reviewer is the active part.** It caught the made-up claims that plain Claude missed and couldn't see in its own draft. That much of the loop's idea holds up.
- **The rubric makes the writing worse.** A writer working to a dozen rules ("use the posting's terms", "3 to 5 bullets") writes to the rules. Holistic advice from one reviewer produced better writing.
- **What the other arms can't produce is the questions list.** Plain Claude and the review arm leave a gap unmentioned or invent over it. Only the loop hands Dana "did the late-delivery sheet lead to any change?" and the rival's lines to check.

## Limits

Two entries per arm and one for the loop, two readers, one candidate. The loop had the knowledge file on how resumes are read and the other arms didn't, which should have helped it. Its entry is from a run that never passed integration. All judges are Claude, so a human hiring manager might weigh keyword matches differently. Read this as a strong signal, not a measurement.
