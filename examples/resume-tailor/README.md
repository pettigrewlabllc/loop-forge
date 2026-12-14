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

## Run 1 (`runs-sample/run-1`)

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
