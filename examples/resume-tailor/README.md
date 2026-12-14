# Resume tailor

The second example, and the first that isn't a web page. A fictional candidate, Dana Reyes (dispatch coordinator at a freight company from 2021 to 2025, a grocery shift-lead job before that, Excel, one intro SQL course), applies for a fictional Operations Analyst posting that asks for SQL, dashboards and Python. The loop has to write her summary and experience bullets without claiming anything she can't defend in an interview.

Steps (`task.yaml`):

| Step | Role | What it writes |
|---|---|---|
| fit-map | brief | each posting requirement against her real proof, and which reader fears the resume must answer. Working notes, kept off the page |
| rival | rival | the resume a typical tailoring tool would write, with a question for every claim the facts don't back |
| summary | | the 2 to 3 sentence summary |
| bullets | | the experience section |
| integration | | the summary and bullets read together |

The reader's side comes from `knowledge/resume-reader.md`, a sourced note on how recruiters and screening software read a resume and the seven fears they bring (inflated, keyword-stuffed, can't do the job, job-hopper, written by AI, can't be checked, buzzwords).

## Run 2, on the reshaped flow (`runs-sample/run-2`)

After the [bake-off](bake-off/report.md), we cut Loop Forge down to draft, one hostile review, revise. This is the same task on that flow. Every step had one review and one revision, and the whole page had one review. That came to about 16 agent calls, against about 30 for run 1.

| Step | What the review found | After the revision |
|---|---|---|
| fit-map | 2 must-fix: "four years" worked out from 2021 to 2025, and a grocery-to-dispatch move called a promotion | fixed. The first revision ran 532 words against a 450 cap, so it got one mechanical trim to 419 |
| rival | 7 must-fix: lines with no question (including "four years" and "Skilled in SQL"), questions asking several things at once, one wrong tag | 40 questions, up from 18 |
| summary | nothing invented; 2 should-fix | passed |
| bullets | nothing invented; 1 should-fix | passed |
| integration | 1 must-fix and 2 should-fix, all owned by the summary | the summary revised once, the bullets checked against it and kept as they were |

The finished page:

> Dispatch coordinator (Harbor Point Logistics, 2021 to 2025) who built the Google Sheet dispatch and both shift managers used daily to track late deliveries. Knows Excel, including VLOOKUP and pivot tables, and finished an intro SQL course in 2024 (SELECT, JOIN, GROUP BY).
>
> **Dispatch coordinator**, Harbor Point Logistics, 2021 to 2025
> - Built a shared Google Sheet to track late deliveries and their causes, used daily by dispatch and the two shift managers.
> - Scheduled drivers and routes for a 14-truck fleet.
> - Trained 3 new dispatchers on the scheduling process.
>
> **Shift lead**, Corner Market Grocers, 2018 to 2021
> - Ran opening and closing for a crew of 6.

**What this run shows**

- **"Four years" was caught at the first step this time.** In run 1 it reached the summary twice. Here the fit-map reviewer flagged it before any writer read the fit map, and the summary never wrote it.
- **The whole-page review caught a step reviewer's mistake.** The summary's reviewer suggested "used its data daily", to get the posting's word "data" in. The integration reviewer saw that was stronger than the fact and the bullet, which both say "used daily", and sent it back. It also caught "Works in Excel", which read as Excel used at Harbor Point when the facts don't say that.
- **The writers still couldn't count.** Two writers guessed their word counts and one was 82 words over. The script's count is what decides.
- **It's short because the facts are thin.** One bullet for the shift-lead job, no results, no dashboards. That's the honest version. The way to a stronger resume is the questions file.

**Questions for Dana** (`runs-sample/run-2/questions.md`): 9 from the page steps and 39 from the rival. The top ones are whether she presented what the sheet showed, whether she used pivot tables on the delivery data, and whether the sheet led to any change. A yes to any of them puts a line on the page that isn't there today.

Two rough edges are left. The questions file merges only questions worded the same way, so a few near-duplicates show up twice (the start and end months, the charts on the sheet). And the summary's first sentence reads a little awkwardly ("the Google Sheet dispatch and both shift managers used"), because no second review comes after an integration fix, by design.

## Run 1 (`runs-sample/run-1`)

From the original round-based flow, kept as the record.

| Step | Rounds | Result |
|---|---|---|
| fit-map | 1 | passed |
| rival | 2 of 2 | failed: two claims with no question, two wrong tags |
| summary | 2, then a 3rd when integration reopened it | passed on round 2, failed round 3 |
| bullets | 1 | passed |
| integration | 1 | failed: the summary named Excel and the SQL course, and nothing else on the page backed them |

The page never passed. It is still honest: nothing invented, nothing from `must_not_claim`, every line something she could explain. Where it stops is the useful part.

**What the loop caught**

- **"Four years" from "2021 to 2025".** The summary worked out a tenure the facts never state; the real figure could be anywhere from just over three years to nearly five. The judge failed it in round 1. When integration reopened the summary, round 3 wrote "Four years" again, and the judge failed it again. The rule against it (`no-derived-durations`) had only been proposed, not promoted, so the writer never saw it. It has now been seen twice.
- **An analyst title she never held.** The rival gave Dana the header "Operations Analyst" and asked about it only "even informally". The judge failed the question: an informal yes can't support a job title. Round 2 asks whether HR or a reference would confirm the title.
- **Numbers she couldn't know.** The rival asked for things like "100% on-time openings" over three years. Round 2 asks only what she could actually answer, and asks for a record before any result goes on the page.
- **Padding.** One grocery fact ("ran opening and closing for a crew of 6") became two bullets to reach the brief's count. Reviewers caught it at the bullets step and again at integration.

**What the run changed in the engine**

- **`role: brief`.** The first assembled page put the fit map, with "Dashboards: no proof" and "SQL: never used at work", above the resume. A hiring manager would have read the internal notes. A brief step now has to pass before integration, and can own a fix, but stays off the page.
- **Tags can name requirements.** For window repair, tagging rival questions by the reader's fears spread the top five across different worries. For a resume, 10 of 14 questions answered the same fear (can't do the job) and tied. The rival now tags requirements too (`dashboards`, `explaining-findings`) wherever the reader is checking a list.

**Why it stops**

The task has no skills or education section. Integration fairly fails a summary that names Excel and SQL when nothing below it backs them. Round 3 took them out, and the attacker then fairly pointed out that the page no longer used any of the posting's required terms that are true for her. Neither step can fix that. The task needs a third writing step for skills and education, and that is the owner's call, the same way the questions are. It's question 4 in `questions.md`.

## Questions for Dana

`runs-sample/run-1/questions.md` has 5 questions the page needs and 14 from the rival. The top of the list:

1. Did the late-delivery sheet lead to any change? That would turn "improving a process with data" from partial to proven.
2. Did she explain what the sheet showed to managers or drivers?
3. Has she used SQL, Tableau, Power BI or Python anywhere outside the course?

The rival's top line is the analyst title, asked the way a reference check would ask it.

## Candidates waiting

`runs-sample/after-run-1/` has 16 proposed criteria. Three have been seen twice: `no-derived-durations` and `states-offer-not-wish` (summary), and `one-gap-per-invented-fact` (rival). Promoting any of them is the owner's call.

## Bake-off

Plain Claude, a draft with one hostile review, and this loop, judged blind: [bake-off/report.md](bake-off/report.md). The one-review draft won with both readers and passed the fact audit. The loop came last.
