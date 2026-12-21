# The bench loop

How to have Claude improve the Narrator on its own: run the bench, have a blind judge score it, fix what it finds, and run again, alternating models, until the score plateaus and no bugs are left. It can run unattended, such as overnight. `CLAUDE.md` → Running the bench covers a single run; this is the loop built on it.

Start a session with: "Run the bench loop in `bench/LOOP.md`", adding any changes to the defaults below (a world, models, a stopping rule).

## Before you start

- A clean branch other than `main`, with the work so far committed.
- `bench/settings.json` set up (git-ignored, holds keys; never print it). Local ComfyUI running if pictures are drawn.
- An OpenRouter key limit you're happy to hit: it is the loop's money stop.
- The rubric (`bench/rubric.ts`) settled first. It stays fixed for the whole loop, or scores stop comparing.

## Defaults

| | |
|---|---|
| World | `bench/worlds/mystery.json`, 60 rounds, 1 run per round |
| Pairings, alternating | GLM narrates and DeepSeek reviews: `--narrator z-ai/glm-5.3-flash --reviewer deepseek/deepseek-v4.1-flash-1214`. Then DeepSeek narrates and GLM reviews: the two swapped. Pass models by flag only. |
| Judge | A blind Fable 5.2 subagent at high effort. Self-judging ran about a point generous. |
| Fixer | An Opus subagent, test-first |
| Pictures | `--draw` on local ComfyUI; without it if ComfyUI is down, noted in the ledger |
| Stop | Each pairing's last two runs are within 0.3 of its own best craft and no more than two majors a play above its own fewest, and the judge finds no app bug. Then one 60-round check each on the other genre worlds (adventure, romance, horror), fixing only app bugs they show. |

The first run of each pairing is its baseline: runs with other models, or before a rubric change, don't compare.

## Rules for changes

- **Scope per round:** at most the judge's top three findings plus clear bugs, and at most one radical change, so a drop can be traced and undone.
- **Allowed:** any change to code, prompts, retries, thinking levels or which call does what, within `CLAUDE.md`'s product rules.
- **Memory changes** (Scene Memories, gists, the Story Summary, recalling old Messages) are measured by the callback set (the `bench` skill → Memory), on main and on the change, as a 45-round story seldom calls back far enough to show them. Count the callbacks that flipped (`--against`), not the totals alone.
- **Not allowed:** stats or visible Checks, a setting the player must touch, changing the models in `bench/settings.json`, editing bench worlds, or changing the rubric. A rubric problem goes in the ledger for a human.
- **Prompts stay general** (`CLAUDE.md` → Model prompts). A rule written for one kind of story is kept only if it helps across genres. It must hold on a second world (one 60-round run scoring no lower there than its last), and is marked "specific" in the ledger.
- **Noise:** read craft (the judge's own scores) before the overall. One play moves about a quarter point. Judged twice with one brief, a play's craft moved 0.1, but one call of major or minor moved its overall about 0.8 (rubric 6; from rubric 7 code makes that call from a quote and one yes-or-no answer, ticket 282), and the judges listed about 20 to 25 mistakes whatever the play held, so minors are no true count. When a decision is close, judge twice: average craft, and merge the two lists of mistakes.
  - The text counts (`text.*` in `result.json`, or `bun bench counts <run folder>`) are free of judge noise but are not quality: read them beside the judge, never as a pass mark, and a third of one play (about 40 replies) moves by a few counts by chance.
  - Check outcomes are luck: read `checks.expectedFailShare` (what the difficulties asked would fail on fair dice) beside `checks.failedShare`. Since #263 a play's dice mix in its world, so plays of different worlds at one `--seed` roll differently, and runs from before it don't replay roll for roll (a `--from` replay never did, as it starts the dice fresh). Two Narrators on one world still meet the same rolls; to pool `failedShare` across plays of one world, vary `--seed`. Since #292 a choices play's picks mix in its world the same way, so runs from before it don't pick the same Choices at the same flags (callback and `--moves` plays send fixed moves and are unchanged).
  - Bug fixes stay whatever the score does.
  - A radical change is trialled on two plays (`--runs 2`), and reverted (`git revert`) if those plays on the same pairing hold two or more majors more between them than the two before, or their craft drops more than 0.5.
- **Commits:** one commit per fix round on the loop's branch, bumping `BENCH_ITERATION`. Never on `main`, never a `v` tag. Pushing is the human's call; say so when starting.

## Each round

The main session only coordinates and keeps the ledger, so its context stays small. The run, the judging and the fixing each happen outside it.

1. **Run** in the background:
   `bun bench run --world <world> --rounds 60 --runs 1 --judge self --label <pairing>-<iteration> --draw --yes <pairing flags>`
   with `--runs 2` when trialling a radical change. On the notification, read only its summary lines: `grep -vE "play [0-9]+ round|judge\.|^\s*$"` on the output.
2. **Judge** with a general-purpose subagent, model Fable, high effort, given the brief below word for word, only its folder filled in: judgings made with different briefs don't compare. Once its scores are recorded, send it the follow-up (SendMessage), which names what the round changed.
3. **Decide** which findings to fix, after a targeted grep of the log or code confirms each bug. Don't read the transcript in full.
4. **Fix** with an Opus general-purpose subagent, given the chosen findings with their evidence and the fixer brief below.
5. **Record** one row in the ledger, with craft and the majors and minors by kind beside the overall, then start the next run with the other pairing.

### Judge brief

> You are blind-judging one bench play of Ink & Thread. Don't read `result.json`, other runs or `bench/results/`, change no repo file, and call no model.
>
> 1. Read `<run folder>/judge.md` (the rubric and schema), the world file, and the whole `play-1/transcript.md`.
> 2. Look at the pictures in `play-1/pictures`.
> 3. Read it as a reader would, in order, and ask where a reader would stop believing the story. List every mistake before scoring anything, as `judge.md` says, then audit each feature of the state against the hidden timeline.
> 4. Score each item by its anchors. Don't open the log yet.
> 5. Write the JSON array to `<run folder>/fable-scores.json` and run `bun bench judge <run folder> --by claude-fable-5-2 --scores <that file>`.
> 6. Write your full report to `<run folder>/fable.md`, then stop.
>
> Return at most 150 words: craft, the mistake tally (majors and minors by kind), the overall and genre scores, and your top three findings with Message or round numbers.

### Judge follow-up

> Your scores are recorded; change none of them. Grep `play-1/inkandthread.log` (never read it whole) to find the cause of each mistake you listed that has one in the code, such as "Turn committed", "State Upkeep", "World moved on", "dropped" or "failed". Add the causes to `<run folder>/fable.md`.
>
> Last round changed: `<list>`. Say whether each held.
>
> Return at most 300 words:
> - which changes held;
> - your top three findings with evidence (Message or round numbers), each with the likely cause in the code and a general fix;
> - any app bugs.

### Fixer brief

> Fix these findings: `<findings with evidence>`.
>
> - Follow `CLAUDE.md` and `CONTRIBUTING.md`.
> - Write a test that fails without each fix.
> - Keep prompt wording general.
> - Add a log line with counts only for each new outcome.
> - Bump `BENCH_ITERATION`.
> - Run `bun run format`, then `bun run check` until it passes.
> - Run `bun bench run --fake --world <world> --rounds 6 --runs 1 --yes` and compare its warnings with the last fake run.
> - Edit files with the Edit or Write tools, not Python or a shell heredoc: Python on Windows writes CRLF, and the shell eats backslashes.
> - Add a dated section to the bench ticket.
> - Commit.
>
> Return at most 150 words: what changed, the tests and the commit hash.

## Picture changes

A change to how pictures are drawn (the image model or workflow, `AVOID`, the order of the portraits or dropping some, the Simple Local graph) is judged on the picture bench (ticket 92, `bench/pictures.ts`), not by playing stories. It redraws the 24 Scene Images of `bench/pictures/set.json`, from the four 120-round GLM-5.3 `--draw` runs kept in `bench-baselines`, from their stored prompts at seeds 11, 22 and 33 (`--seeds` sets others): 72 pictures, on local ComfyUI only, with no text model. Each prompt's "image N" is renumbered to the order the drawing code sends portraits in today, and only those it numbered are sent, so a change that reorders or drops portraits is judged fairly; one that sends more can't be, as a stored prompt names no one it didn't number. A scene whose numbers can't be matched to its people (romance M10, where a portrait from its own Message came after it) is drawn as stored, with a warning.

1. Draw on main and on the change, in a bench slot: `bun bench pictures --label <name> --settings ../novelforge/bench/settings.json`. A run of the set takes about 33 minutes on an RTX 3080 (Klein 9B, Simple Local, 0.5k).
2. `bun bench pictures judge <A> <B>` pairs the pictures by scene and the seed's place in each run's seeds, and writes `bench/runs/pictures/judge-A-B/pairs.md`, each pair's sides shuffled as X and Y.
3. Give a blind Opus subagent only that folder: "Judge the picture pairs in `<folder>` by the brief at the top of `pairs.md`, and save `verdicts.json` there."
4. `bun bench pictures tally <folder>` says which drew better: a net win of two standard deviations of pure noise, with no more picture majors. That is 2√(decided pairs), or 2√(the sum of each scene's net squared) when larger, as a scene's three seeds share its prompt and people, so a change that helps some scenes and hurts others needs more. It prints the decided pairs, the margin, each world, and how many scenes each run led, and keeps them in `tally.json`.

Two runs of main (2026-12-06) drew the same 72 pictures byte for byte, as ComfyUI repeats a prompt and seed exactly, and the blind judge tied all 72 with matching faults (1 major, 169 minors each). So the only noise is the judge's and the seeds': a change redraws every picture. Main drawn again at seeds 44, 55 and 66 against those (ticket 260) gave 37 decided pairs of 72, a net of 7 against a margin of 13: neither, as it should. A world alone swung up to 6 pairs of 18 by noise, so a world's lead is not a result. It can't test how prompts are written (the review, marks, Art Style wording), as the stored prompts are already written.

The brief asks the judge to check each picture's edges and corners for small text, such as a signature, after judges given only "text" among the artifacts found 8 and 11 of 11 painted signatures (ticket 271). With that line two blind judges of the #383 main and crop runs each found all 18 signatures, with none false. So signature counts, and the minors they add, don't compare with judgings made before it.

## Failures

- **Credit or limit error** (HTTP 402, or OpenRouter saying the key's limit is reached): stop and write the summary.
- **Any other failure of a whole run** (5xx errors, timeouts, no Turns):
  1. Wait 20 minutes, with a scheduled wake-up rather than a foreground sleep, and retry the same run.
  2. Repeat up to 6 times.
  3. If it still fails, switch that run to the other pairing, note it, and go on.
- **An action the session's permission mode refuses:** skip it, record it as blocked, and never retry it in a loop. A hook that rewrites subagent calls, such as context-mode's, makes auto mode refuse the first launch. Issue it again with exactly the input the refusal quotes.

## The ledger

`.scratch/bench-loop.md` holds the loop's record.

**Summary at the top**, rewritten at the end:
- start and end scores per pairing;
- the changes kept;
- anything reverted or marked specific;
- blocked actions;
- rubric issues for a human.

**Then a table**, one row per run:

| # | version | pairing | craft | overall | genre | cost | retries / failed rounds | what this round fixed | notes |
|---|---|---|---|---|---|---|---|---|---|

The judge's full reports stay in each run's folder as `fable.md`.

Keeping a result (`bun bench keep`, `bun bench chart`) and opening a PR are left to a human after the loop.
