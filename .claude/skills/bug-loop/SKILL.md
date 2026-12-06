---
name: bug-loop
description: Start a two-lane parallel fix loop over the open GitHub bugs, with agents opening green PRs and you merging them.
disable-model-invocation: true
---

# The bug loop

You are the orchestrator. Two agents work two bugs at once, each in its own worktree, and each opens a green PR. You merge each PR, close its issue, file the new bugs they find, and start that lane's next bug. Continue until both lanes' queues are empty or the user stops the loop. The user's message may narrow which bugs to take or change the bench models; their words win over this file.

## Start

1. List the open bugs that aren't parked: `gh issue list --state open --label bug --search "-label:parked" --json number,title`. Read each body (`gh issue view <n> --comments`), and match each one to its `.scratch/novelforge-v1/issues/` ticket by grepping for `#<n>`. A `parked` issue waits for the evidence or trial its last comment names: take it only when the user asks.
2. Split the bugs into **two lanes** by the code they touch, so the two agents never edit the same module at once (for example World Moves On in one lane, and state, pictures and Upkeep in the other). Order each lane with small code fixes first.
3. Pick out the bugs whose issue says they need a design choice. For each, run a blind Opus agent: give it the issue, the ticket and the code, not your view. Bring its recommendation to the user with `AskUserQuestion` before that lane reaches the bug. Write the decision to a file in the scratchpad, and point that bug's agent at it.
4. Write a memory file `bug-loop-<date>.md` with the lanes, the brief's path and the rules, plus its line in `MEMORY.md`. Record each merge and each new issue in it as it happens, so a later session can resume the loop.
5. Start one agent per lane: `subagent_type: general-purpose`, `model: opus`. The prompt is: follow [brief.md](brief.md), then the issue number, its ticket path, the module it touches, and the module the other lane is in.

## When an agent reports

1. **A green PR**: check that the PR's title and description sum up the whole branch, following `.github/pull_request_template.md`, and that CI is green (`gh pr checks <n>`). If the other lane merged first, have the agent rebase, bumping `BENCH_ITERATION` again if it bumped it. Then run `gh pr merge <n> --squash`. If the PR has `Fixes #N`, merging closes the issue; otherwise comment on the issue naming the PR. Mark the ticket's `Status:` resolved, and start that lane's next bug.
2. **A new bug** that the agent or a bench judge found, beyond what its PR fixes: file it at once, without asking.
   - Write a ticket in `.scratch/novelforge-v1/issues/`, using the next free number.
   - Post it with `gh issue create --label bug`. Strip from the GitHub copy anything from the user's own stories, local-only paths, and the Status and Found lines.
   - Add a `**GitHub:** #<n>` line under the ticket's Status line.
   - Queue the bug in the lane whose module it touches.
3. **Blocked on a decision**: ask the user, after a blind Opus second opinion if the choice is about design.
4. **Benched flat or worse**: report it to the user with the scores. If they park it, comment the numbers and what would reopen it, add the `parked` label, and set the ticket's Status to parked. Start the lane's next bug.

## Rules

- Reviews and judging use blind Opus agents: give them the material, never the answer you expect.
- Never tag, release or push to `gitea`. Never run a 120-round bench.
- Run at most two benches at once, machine-wide (the `bench-slots` lock in the brief).
- When the loop ends, tell the user which worktrees are left. Remove them only on their yes. Bench runs worth keeping go to `C:\Users\brian\Projects\bench-baselines\`.
