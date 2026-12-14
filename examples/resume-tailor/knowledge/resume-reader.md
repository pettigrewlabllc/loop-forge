# Resume reader: who reads a tailored resume and what they distrust

Claims cite a source inline (title, URL, date). "(thin)" marks a single vendor blog or a survey with unclear method. Most surveys are self-reported and vendor-run; treat percentages as rough.

## 1. Who reads, and in what order

Software first, then a recruiter's screen, then the hiring manager. Software is common: 63% of surveyed employers used a recruitment management system, and 94% of those used it for a first cut or ranking of middle-skill applicants (HBS Working Knowledge, "How to Tap the Talent Automated HR Platforms Miss", https://www.library.hbs.edu/working-knowledge/how-to-tap-the-talent-automated-hr-platforms-miss, 5 Nov 2021; 8,720 hidden workers and 2,275 executives). I found no study measuring all three stages end to end.

**The "6 to 7 seconds" claim** comes from TheLadders eye-tracking work. The 2018 version reported an average first screen of 7.4 seconds, up from about 6 in 2012 (HR Dive, "Eye-tracking study shows recruiters look at resumes for 7 seconds", https://www.hrdive.com/news/eye-tracking-study-shows-recruiters-look-at-resumes-for-7-seconds/541582/, 8 Nov 2018). The 2012 study tracked 30 recruiters over 10 weeks (World Economic Forum, "What recruiters look for on your CV", https://weforum.org/agenda/2014/11/what-recruiters-look-your-cv-resume, Nov 2014, secondhand).

- Showed: the first pass is brief, and simple layouts with clear headings and bulleted accomplishments held attention; clutter, multiple columns, long sentences and missing job headers did badly (HR Dive 2018).
- Did not show: the HR Dive write-up gives no 2018 sample size or method. It does not cover who was hired, how long a shortlisted resume is read, or ATS behavior. Read it as "the first pass is brief", not "decisions take 7 seconds". The original PDF would not load, so I could not check methods.

## 2. How ATS matching works: documented vs myth

- **Documented: knockout questions.** Greenhouse Auto-Reject rules act on answers to custom application questions (work authorization, required license), on Plus and Pro tiers; the article does not describe rejection on resume text (Greenhouse, "Application rules overview", https://support.greenhouse.io/hc/en-us/articles/203105595-Application-rules-overview, accessed Dec 2026).
- **Documented: employer-set filters hide capable people.** HBS's example is ranking out candidates with a six-month employment gap (HBS Working Knowledge, 5 Nov 2021).
- **Documented, minority:** in an Oct 2024 survey of 948 business leaders, 21% of AI-using companies reject at all stages without human review and 50% use AI for rejection at initial screening only (Resume Builder, "AI in Hiring Survey", https://www.resumebuilder.com/ai-in-hiring-survey/, Oct 2024) (thin: vendor survey, narrow respondents).
- **Overstated myth:** "an ATS scores your resume and silently discards it." For Greenhouse the documented rejection path is question rules, and its Talent Matching feature is described as not automatically advancing or rejecting candidates (Greenhouse, https://support.greenhouse.io/hc/en-us/articles/41396009937307-Talent-Matching, 2025). I found no official Lever or Workday page either way, so it depends on vendor and configuration.
- **Formatting (thin).** Scanner vendors say tables, columns, text boxes and headers parse badly (Jobscan, https://www.jobscan.co/blog/resume-tables-columns-ats/); I found no ATS vendor documentation for it. A single column with standard headings is cheap and matches the eye-tracking finding.
- **Keyword stuffing, white-text tricks:** no credible measurement found; this file makes no claim beyond "a human reads next".

## 3. What makes a bullet credible

No rigorous experiment on bullet wording turned up; this is thin evidence plus inference.

- Hiring managers preferred action verbs such as Achieved, Improved, Trained/Mentored, Managed, Created (CareerBuilder/Harris Poll, 2,201 US hiring managers and HR staff, Nov-Dec 2013; https://www.cbia.com/news/hr-safety/hiring-managers-rank-best-and-worst-resume-words, 2014) (dated).
- An informal blind ranking of 30 bullets by 12 hiring managers found numbers did not clearly win (DEV Community, https://dev.to/charliemorrison/i-asked-12-hiring-managers-to-rank-30-resume-bullets-blind-5-patterns-that-won-4-that-lost-1gkl) (thin). Implication: a number helps when plausible and attributable, not as decoration.
- Self-reported lies cluster on title (52%), people managed (45%) and length of employment (37%) (ResumeLab survey of 1,900 US workers, via HR Dive, https://www.hrdive.com/news/7-in-10-workers-say-they%E2%80%99ve-lied-on-their-resumes/696119/, 10 Oct 2023) (thin). Readers likely check scope, title and team size hardest, so state the candidate's own role, the size of the thing, and the result.

## 4. What hiring readers distrust

- **Buzzwords:** "best of breed" was the worst term at 38%; "detail-oriented" 11% (CareerBuilder/Harris Poll, Nov-Dec 2013, via the CBIA link above) (dated).
- **AI-sounding text:** surveys conflict. 27% of hiring managers said they would likely reject a candidate they believed used ChatGPT, yet 82% could not identify ChatGPT-written cover letters (Resume Builder, Mar 2023, https://www.resumebuilder.com/82-of-hiring-managers-unable-to-identify-cover-letters-written-by-chatgpt/); 19.6% of recruiters would reject (TopResume, 2025, https://topresume.com/career-advice/ai-in-hiring-survey); 49% (Resume.io, https://resume.io/blog/resume-rejections) (thin). All are vendor surveys. The risk is generic phrasing, not detection.
- **Unverifiable numbers:** no survey tests this directly; it follows from section 5.

## 5. Consequences of fabrication

- HireRight's 2016 benchmark: 88% of employers found a misrepresentation on a resume (Insurance Journal, https://www.insurancejournal.com/news/national/2016/05/13/408407.htm, May 2016); a 2017 SHRM article cited 85%, up from 66% five years earlier, and said only half of employers verify education (SHRM, https://shrm.org/topics-tools/news/talent-acquisition/verify-degrees-protect-company-resume-fraud, 14 Jun 2017). Seller of background checks; dated.
- 92% of organizations ran background checks in SHRM's 2018 survey, mostly pre-employment (SHRM, https://www.shrm.org/mena/topics-tools/news/talent-acquisition/shrm-employers-slow-to-pick-trend-continuous-screening, 2018).
- Of workers who lied and were hired, 41% had the offer rescinded when found, 18% were later fired, 12% reprimanded, 29% faced nothing (Resume Builder, 1,250 workers, in SHRM, https://www.shrm.org/mena/topics-tools/news/managing-smart/dishonesty-in-hiring, 7 Nov 2023) (thin: self-reported).
- Counterpoint: 92% of those who lied said it was never discovered (AI Resume Builder, 7,800+ adults, HR Dive, https://www.hrdive.com/news/younger-workers-lying-on-resumes-got-the-job/749478, 2 Jun 2025) (thin). Detection is uneven, but a caught lie is costly. The pipeline must never invent facts.

## 6. The readers' fears, and what answers each

1. **inflated**: title, team size or credit beyond the real role. Answer: the candidate's own part, with scope that matches dates and title.
2. **keyword-stuffed**: posting terms pasted with no proof. Answer: each term appears only where a bullet shows the work.
3. **can't-do-the-job**: no match to core duties. Answer: lead with the closest real experience; exact-match filters hide capable people (HBS 2021), so use the posting's wording where true.
4. **job-hopper**: short tenures. Surveys split: 42% of 8,000+ UK employers less likely to hire a regular role-switcher, 37% no impact (Hays, https://www.hays.co.uk/media-centre/press-releases/content/employer-attitudes-to-job-hopping, Feb 2025). Answer: show progression or the reason briefly.
5. **ai-written**: interchangeable, polished phrasing. Answer: specific nouns, real projects, the candidate's own vocabulary.
6. **unverifiable**: figures or employers a check can't confirm. Answer: only numbers the candidate can defend in an interview.
7. **buzzword-filled**: adjectives instead of actions. Answer: verb, object, result.

## Sources

HBS Working Knowledge 2021; HR Dive 2018 (7 seconds); World Economic Forum 2014; Greenhouse Application rules and Talent Matching; Resume Builder AI in Hiring 2024; Jobscan (thin); CBIA/CareerBuilder 2014; DEV Community bullet ranking (thin); HR Dive 2023 (ResumeLab); Resume Builder ChatGPT 2023; TopResume 2025; Resume.io (thin); Insurance Journal 2016; SHRM 2017, 2018, 2023; HR Dive 2025; Hays 2025.
