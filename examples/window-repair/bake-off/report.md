# Bake-off: plain Claude against Loop Forge, judged blind

The question: is Loop Forge's page actually better than what you get by asking Claude once?

## Setup

- **Plain Claude, three times.** Each run got the same brief, the same business facts and the same customer research file the loop's persona step read ([baseline-prompt.md](baseline-prompt.md)). Each wrote the page in one pass, with the same layout and length as the loop's page and no rules or review. Same model as the loop's writer. The three pages are in [raw/](raw/).
- **Loop Forge.** Run 4's final hero copy ([run-4/hero-copy/final.md](../runs-sample/run-4/hero-copy/final.md)) with its title line removed.
- **Blind.** The four pages were shuffled into P, Q, R and S ([blind/](blind/)). The key ([key.json](key.json)) stayed out of every reader's reach until all five had written their verdicts. Every reader was told the page has no phone number and the only action is the button.
- **Five readers, all fresh Claude agents that never saw how any page was made:**
  - a marketing judge who ranks the pages and picks one to ship tomorrow;
  - a fact checker who sorts every claim on each page into supported, invented or broken action;
  - three visitors from the persona map: Dana, rattled, with a branch through her kitchen window; Marcus, with foggy windows and a salesman who quoted $14,000; and Priya, who lost a cash deposit to a storm crew last year.

Key: P = plain 3, Q = plain 1, **R = Loop Forge**, S = plain 2.

## Results

| reader | ranking | loop's place |
|---|---|---|
| Judge | R > Q > P > S, ships R | 1st |
| Dana, broken pane | R > Q > S > P | 1st |
| Priya, burned before | R > Q > P > S | 1st |
| Marcus, foggy seal | Q > P > S > R | **last** |

| page | invented claims | broken actions | sentence over 22 words |
|---|---|---|---|
| R, Loop Forge | 1 | 0 | no |
| P, plain 3 | 5 | 2 | yes |
| Q, plain 1 | 4 | 3 | yes |
| S, plain 2 | 3 | 2 | no |

Sources: [judge.md](judging/judge.md), [facts.json](judging/facts.json), [persona-broken-pane.md](judging/persona-broken-pane.md), [persona-skeptic.md](judging/persona-skeptic.md), [persona-foggy-seal.md](judging/persona-foggy-seal.md). The last column is `loopforge check`'s short-sentences rule.

## What it means

**The loop won on trust, and lost on writing.** Every reader called its headline clunky and its copy repetitive. All three plain pages read better. The judge called P "the best writing of the four." The loop still won 3 of 4 readers, because it's the only page that never asks the visitor to do something they can't. Every plain page says "call" or "text us" on a page with no number: two or three broken instructions each. Dana said it plainly: "R wins because it's the only one where I know exactly what tapping does, and when I'm rattled that matters more than nice writing."

**The plain pages' best line is one nobody gave them.** All three plain pages tell the foggy-window visitor they only need new glass, not a new window: "Fix the glass, keep the window," "Just the glass you need," "Just the glass, not a sales pitch." It's the most persuasive point on every plain page, and it's why Marcus ranked the loop last. It's also invented. Whether Northpane replaces only the glass is question 1 on the loop's [questions for the owner](../runs-sample/run-4/questions.md), the one blocked by three steps. Plain Claude guessed the answer and wrote it as fact. The loop stopped and asked.

That's the whole case in one example. If the owner says yes, the loop can say it truthfully and keep everything else that won. If the owner says no, three plain pages just made a promise the business doesn't keep, to exactly the visitor who already distrusts window salesmen.

**The remaining invented claim on the loop's page is one the loop had already flagged.** "Send a photo with the button" assumes how the button works. The integration check failed that same line in round 2, and it's question 9 on the list.

## The bar, moving

Run 4's page before the integration check, and the plain pages, all pass the step rules: the copy rules (v2) and the call to action rules (v2). Those rules can't see the call-or-text mismatch, because it sits between steps. The integration rules (v1) were added after run 4 and fail that page on all four. We didn't run the integration rules on the plain pages, but the fact checker, who never saw them, found the mismatch `asks-match-actions` checks for on every plain page.

| rules | run 4 page, before integration | after hero copy and call to action reran with "texts count" |
|---|---|---|
| step rules, every step | pass | pass |
| integration v1 | fail 4 of 4 (call vs. text, the noon condition dropped, unknowns stated, owner stretched) | fail 3 of 4 (persona still says call, button mechanism unknown, owner stretched) |

## Caveats

- One task, one made-up business, and three plain samples. All readers are Claude. It's evidence, not a benchmark.
- The loop's page had four runs and a person promoting rules and answering a fact behind it. The plain pages had one pass. That's the comparison we wanted to make: the loop's cost against one prompt. We haven't measured the cost yet.
- The loop's page loses on writing. Nothing in the rules rewards a headline that pulls, so nothing pushed it there. That's a missing rule, not a reason to drop the rules.

## Next

Answer question 1 as the owner, rerun only the steps it blocks, and put the new page back in front of Marcus.

## Rematch

We answered the glass-only question and reran the loop. The rematch is in [rematch/report.md](rematch/report.md).
