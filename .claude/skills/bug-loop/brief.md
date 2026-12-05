# Brief for a bug agent in the bug loop

You fix ONE GitHub bug of Ink & Thread (repo `C:\Users\brian\Projects\novelforge`, GitHub `brianh014/inkandthread`) from plan to a green PR. Read the repo's `CLAUDE.md` and `CONTRIBUTING.md` first; they bind you. Another agent works a different bug in parallel, in its own worktree. If the orchestrator points you at a decision file, it is the user's choice: build that.

## Where you work
- Your own worktree off `origin/main`: `git -C C:\Users\brian\Projects\novelforge fetch origin`, then `git -C C:\Users\brian\Projects\novelforge worktree add C:\Users\brian\Projects\novelforge-gh<issue> -b fix/<short-name> origin/main`, then `bun install` in it.
- NEVER switch branches or edit tracked files in `C:\Users\brian\Projects\novelforge` (other sessions use it). Your ticket file is in `C:\Users\brian\Projects\novelforge\.scratch\novelforge-v1\issues\` (git-ignored; the orchestrator names it): read it there and write your Progress notes there. Read the GitHub issue too (`gh issue view <n> --comments`).

## Process (in this order)
1. Read the issue, ticket and code; confirm the stated cause (some came from log greps, not code). Write a short fix plan. Prefer code over prompt text; prompt rules stay general, never examples from the story being debugged (CLAUDE.md "Model prompts" and "Replies the player reads"). Never add a retry in the player's path.
2. Second opinion: run an Agent with `model: "opus"` as a BLIND reviewer: give it the issue number, the ticket path and the relevant file paths, and your plan, and ask it to critique the plan before you build. Do not tell it what you expect it to conclude. Never use the `fable` model. The context-mode hook appends a `<context_window_protection>` block to Agent prompts, so auto mode refuses the first call and quotes the changed input: re-issue that exact quoted input (same description, subagent_type and model, no extra fields). Don't add the block by hand.
3. Build: the smallest complete change, a test in `test/` for new logic, log lines per CLAUDE.md, a Guide update if a player sees something new, and `docs/turn-flow.md` if a Turn's order changes. `bun run check` must pass; also run `bun run e2e` if the UI changed.
4. Review: invoke the `code-review` skill with args `medium fix/<short-name>`. Fix the real findings.
5. Bench smartly, only if the change affects what models write (load the `bench` skill first and read `bench/LOOP.md`). Skip the bench for pure code/logging fixes whose effect a unit test proves.
   - Flags always: `--narrator deepseek/deepseek-v4.1-flash-1017 --reviewer deepseek/deepseek-v4.1-flash-1017 --review-thinking low --host DeepInfra --settings ../novelforge/bench/settings.json --judge self --yes`. Check the start line says "on DeepInfra" and `result.json` shows thinking low.
   - Shortest test first: replay the faulty Turn (`--from <run>/play-1/Saves --at <M> --world <its world> --rounds 1 --runs 5`) on main and on your branch. Replay sources: `C:\Users\brian\Projects\bench-baselines\` (never delete that folder) and runs named in the issue. Only if the replay is promising or none fits, one fresh 45×1 run. Never 120 rounds. Use `--draw` only for picture changes, on local ComfyUI (http://127.0.0.1:7821), never a paid image API.
   - Bench slots, at most two machine-wide: `mkdir C:/Users/brian/Projects/bench-slots/slot1 && { bun bench ...; rmdir C:/Users/brian/Projects/bench-slots/slot1; }` (or slot2) with `run_in_background`. Remove only a slot your own mkdir created.
   - Judging: a blind Opus subagent (model `opus`) given the `bench/LOOP.md` judge brief word for word, with only the folder filled in; not told which run is the fix. Send the follow-up brief once scores are recorded.
   - If the fix benches flat, get a fresh blind Opus second opinion before changing course.
6. Version: if `package.json`'s version is already tagged (`git tag -l v<version>`), bump it once per CLAUDE.md "CI and releases"; otherwise leave it. Bump `BENCH_ITERATION` in `bench/bench.ts` only for a prompt, rubric, world or retry change, to main's value + 1 when you open the PR (rebase first).
7. PR: rebase on `origin/main`, push to `origin` (never `gitea`), and open a PR with `gh pr create` whose title and body follow `.github/pull_request_template.md` (use the `mattpocock-skills:pr` skill) and include `Fixes #NNN` (or `Part of #NNN` if you fix only part). End the body with the Generated-with-Claude-Code line; commits end with the Co-Authored-By and Claude-Session lines from your system reminder.
8. Wait for CI (`gh pr checks <n> --watch`) and fix failures until green. Do NOT merge, tag or release. Write a Progress section in the ticket file, with bench scores and folders.

## Rules
- Never call a real text or image model outside `bun bench` (the dev server only with `--fake`; never port 4600).
- Never post on GitHub issues; the orchestrator closes them and files new ones.
- Report every separate bug you or a bench judge find beyond what your PR fixes: what happens, where (run folder and Message), and the likely cause. The orchestrator logs each on GitHub.
- If you're blocked on a decision that is genuinely the user's, stop and report it instead of guessing.

## Final message to the orchestrator
Short: the PR number and URL, CI state, what changed (2–4 lines), bench results if any (main against branch), review findings fixed or skipped, and anything left open or risky, and the new bugs found (one paragraph each, ready to file).
