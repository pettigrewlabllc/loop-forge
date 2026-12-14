# Rematch: run 5 against the same three plain pages

Round 1's top question for the owner was "does Northpane replace just the glass?" Every plain page had made that claim up, and it was the claim Marcus, the foggy-window reader, liked most. We answered it ("only the glass when the frame is fine"), reran the whole loop as run 5, and put the new page in front of the same five readers. It replaced R; the plain pages were the same three, reshuffled into new letters.

Key: W = plain 2, X = plain 3, **Y = Loop Forge run 5**, Z = plain 1.

## Results

| reader | round 1 (run 4 page) | rematch (run 5 page) |
|---|---|---|
| Judge | 1st, ships it | **1st, ships it** |
| Dana, broken pane | 1st | 2nd, behind plain 1 |
| Priya, burned before | 1st | 2nd, behind plain 1 |
| Marcus, foggy seal | last | **3rd**, behind plain 1 and plain 3 |

| page | invented claims | broken actions |
|---|---|---|
| Y, Loop Forge run 5 | 1 | 0 |
| W, plain 2 | 5 | 1 |
| X, plain 3 | 7 | 1 |
| Z, plain 1 | 7 | 1 |

Sources: [judge.md](judging/judge.md), [facts.json](judging/facts.json), [persona-broken-pane.md](judging/persona-broken-pane.md), [persona-skeptic.md](judging/persona-skeptic.md), [persona-foggy-seal.md](judging/persona-foggy-seal.md). The fact counts for the plain pages are higher than round 1's because the auditor was a fresh run, and now that the glass-only fact is settled, "we leave your frames alone" without the frame condition counts as invented.

## What it means

**Settling the fact moved Marcus, but only one place.** He went from ranking the loop page last to third. He quoted the glass-only line as the thing that "hit". What kept him from clicking was that the page reads like a phone page in a hurry. It never said how he'd know whether his frame is fine.

**The plain page won the readers on lines it made up.** Plain 1 came first with all three readers. Every line they quoted as the reason is invented:

- "Fog between the panes usually means a failed seal" (Marcus: "the clearest anybody has put it to me")
- "Nobody pushes you to sign on the spot"
- "We're happy to show you both [license and insurance] before we start" (Priya: "the only page that offers proof")

Those lines would be wins if the owner said yes to them. Nobody has asked.

**The loop is still the only page you could ship tomorrow without a phone call to the owner.** It made 1 invented claim and no broken actions. It's also the only page that says what the button does, which Dana and Priya both called out. The judge ships it again. The plain pages each tell the visitor to call a number that isn't on the page.

**The run 5 page is flatter than run 4's.** Run 4's page beat plain 1 with three of the four readers; run 5's beat it with one. One run per side is not enough to say the loop got worse. The readers do agree on why, though: the hero now answers the glass-only fear before the broken-window visitor has it ("answering someone else's question", Dana), and the sections repeat each other. The step attackers and judges flagged the repetition and the late urgency as notes, not blockers, so nothing stopped them.

## What to change

1. **The owner questions are missing the reader's best lines.** Run 5's `questions.md` lists 4 questions: hours, after noon, insurance paperwork, frame damage. None of them is "will you show your license before you start?", "do you ever pressure people to sign?" or "can we explain why fog means a failed seal?". The step generators only list a gap when the page needs a fact to say what it already wants to say. They never ask for a fact that would let the page say something better. A step that asks "what would a competitor say here, and would it be true for us?" would turn plain 1's inventions into owner questions.
2. **The repetition candidates are ready for a look.** `no-repeated-facts` (copy) and `reassurance-adds-something` (cta) were seen again this run. Promoting them would have blocked the flatness the readers noticed. That's the owner's call; the band report has their counts.
3. **Run more than one page per side** before reading a rank change between runs as a trend.

## Follow-up: the rival step

We built item 1 as a new kind of step, `role: rival` (agent `lf-rival`, criteria `criteria/rival.yaml`). It writes the page a competitor would, with no facts to respect. Then it asks the owner about every line we can't back up. Nothing builds on it and its text never reaches the page. Only its questions do, listed after the ones the page already needs.

We ran it on run 5's persona map. It's in [run-5/rival](../../runs-sample/run-5/rival/), and the new list is [run-5/questions.md](../../runs-sample/run-5/questions.md).

- **It found 2 of plain 1's 3 winning lines.** Those are "Nobody asks you to sign on the spot" and "Ask to see our license before we start". It didn't ask about "fog means a failed seal". That's a general claim about windows, not one about how Northpane works, so it's in scope for the knowledge file rather than the owner.
- **20 new questions for the owner, on top of the 4 the page already needed.** Some are lines no page in the bake-off had: no payment until the work is done, the price you're texted is the price you pay, the crew texts you when the van is on its way, and they vacuum up the glass before leaving.
- **It took both of its rounds and still failed, on two small things.** One line drops "during business hours" from "usually within the hour". One question asks whether they do screen-only jobs, which the task already answers. The list is still usable; a third round would likely have cleared both.
- **The first `questions` merge re-bundled questions the rival had split on purpose,** so "no payment until done" swallowed "card or check". A step's own questions now never merge with each other, only with other steps' questions.

20 questions is a lot to put in front of an owner at once. The next thing to try is ranking the rival's questions by how many of the persona's fears each one answers, and showing only the top five.

### Ranked down to five

The rival now tags each question with the fears its line answers (`[answers: ...]`). `loopforge questions` shows the top five in full and lists the rest briefly (`--top all` shows everything). The ranking covers ground before it repeats: each pick is the question that answers the most fears not already covered above it. Eight questions about the scam fear no longer fill the top five.

The rerun is in [run-6](../../runs-sample/run-6/). It passed on round 2, after round 1 failed on padded tags, a missed claim and two double questions; the new `tags-are-honest` rule caught the padding. Its top five cover upsell and pressure, the scam fear, overcharging, the board-up fear that nothing on the page can answer yet, and the after-noon visitor. That last one is a question the page has needed since run 3, and now it comes with a line ready to use.
